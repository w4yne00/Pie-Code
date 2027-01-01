use super::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::model::{ProjectMemoryEntryRecord, ProjectMemoryRecord, ProjectRecord};
use super::project_path_migration::SidebarProjectRelocation;
use super::repositories::{
    canonical_project_path, normalize_project_memory_entries, project_display_name,
    render_project_memory_entries, MAX_PROJECT_MEMORY_BYTES,
};
use super::shared_project_roots::SharedProjectRoot;

const GROUP_NAMESPACE: &str = "projectGroups";
const GROUP_MEMORY_NAMESPACE: &str = "projectGroupMemory";
const GROUP_INSTRUCTIONS_NAMESPACE: &str = "projectGroupInstructions";
pub const MAX_PROJECT_GROUP_NAME_CHARS: usize = 80;
pub const MAX_PROJECT_GROUP_INSTRUCTIONS_BYTES: usize = 32 * 1024;

pub const REMOTE_PROJECT_PREFIX: &str = "remote-project:";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoteWorkspace {
    pub host_key: String,
    pub path: String,
}

impl RemoteWorkspace {
    pub fn validate(&self) -> Result<()> {
        if self.host_key.trim().is_empty()
            || self.host_key.len() > 200
            || self.host_key.contains(':')
            || self.host_key.chars().any(char::is_control)
            || !self.path.starts_with('/')
            || self.path.len() > 4096
            || self.path.chars().any(char::is_control)
        {
            return Err(anyhow!("invalid remote workspace binding"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGroupRoot {
    pub path: String,
    pub name: String,
    pub position: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGroupRecord {
    pub id: String,
    pub name: String,
    pub primary_path: String,
    pub roots: Vec<ProjectGroupRoot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shared_roots: Vec<SharedProjectRoot>,
    pub created_at: i64,
    pub updated_at: i64,
    pub pinned: bool,
    pub last_opened_at: i64,
    #[serde(default)]
    pub legacy: bool,
    /// Roots removed without chats remain suppressed as legacy projections.
    #[serde(default)]
    pub detached_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteWorkspace>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGroupContextRecord {
    pub group_id: String,
    pub roots: Vec<ProjectGroupRoot>,
    pub instructions: String,
    pub memory: ProjectMemoryRecord,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteWorkspace>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectGroupUpdate {
    pub group: ProjectGroupRecord,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relocated_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sidebar_relocations: Option<Vec<SidebarProjectRelocation>>,
}

pub(crate) struct ProjectFolderPolicy<'a> {
    pub protected_paths: &'a [&'a str],
    pub shared_roots: Option<&'a [SharedProjectRoot]>,
}

fn group_from_value(raw: &str) -> Result<ProjectGroupRecord> {
    let group: ProjectGroupRecord = serde_json::from_str(raw)?;
    if group.id.trim().is_empty() || group.name.trim().is_empty() {
        return Err(anyhow!("project group record is missing an id or name"));
    }
    if group.roots.is_empty() || group.primary_path.trim().is_empty() {
        return Err(anyhow!("project group record must contain a primary root"));
    }
    if group.roots[0].path != group.primary_path {
        return Err(anyhow!("project group primary root must be first"));
    }
    if let Some(remote) = &group.remote {
        remote.validate()?;
        if group.primary_path != format!("{REMOTE_PROJECT_PREFIX}{}", group.id)
            || group.roots.len() != 1
            || !group.shared_roots.is_empty()
        {
            return Err(anyhow!("invalid remote project identity"));
        }
    } else if group.primary_path.starts_with(REMOTE_PROJECT_PREFIX) {
        return Err(anyhow!("remote project identity requires a binding"));
    }
    Ok(group)
}

fn legacy_group(project: &ProjectRecord) -> ProjectGroupRecord {
    ProjectGroupRecord {
        id: format!("legacy:{}", project.path),
        name: project.name.clone(),
        primary_path: project.path.clone(),
        roots: vec![ProjectGroupRoot {
            path: project.path.clone(),
            name: project.name.clone(),
            position: 0,
        }],
        shared_roots: Vec::new(),
        created_at: project.created_at,
        updated_at: project.last_opened_at,
        pinned: project.pinned,
        last_opened_at: project.last_opened_at,
        legacy: true,
        detached_paths: Vec::new(),
        remote: None,
    }
}

impl Database {
    pub fn remote_workspace_for_path(&self, path: &str) -> Result<Option<RemoteWorkspace>> {
        if !path.starts_with(REMOTE_PROJECT_PREFIX) {
            return Ok(None);
        }
        let group = self
            .group_by_id(&path[REMOTE_PROJECT_PREFIX.len()..])?
            .ok_or_else(|| anyhow!("remote project not found"))?;
        if group.primary_path != path {
            return Err(anyhow!("invalid remote project identity"));
        }
        group
            .remote
            .map(Some)
            .ok_or_else(|| anyhow!("remote project binding missing"))
    }

    pub fn create_remote_project_group(
        &self,
        name: &str,
        remote: RemoteWorkspace,
    ) -> Result<ProjectGroupRecord> {
        remote.validate()?;
        let name = name.trim();
        if name.is_empty() || name.chars().count() > MAX_PROJECT_GROUP_NAME_CHARS {
            return Err(anyhow!("project group name is invalid"));
        }
        if self
            .stored_project_groups()?
            .iter()
            .any(|group| group.remote.as_ref() == Some(&remote))
        {
            return Err(anyhow!("folder already belongs to a project group"));
        }
        let id = Uuid::new_v4().to_string();
        let primary_path = format!("{REMOTE_PROJECT_PREFIX}{id}");
        let now = now_ms();
        let group = ProjectGroupRecord {
            id,
            name: name.to_string(),
            primary_path: primary_path.clone(),
            roots: vec![ProjectGroupRoot {
                path: primary_path.clone(),
                name: name.to_string(),
                position: 0,
            }],
            shared_roots: Vec::new(),
            created_at: now,
            updated_at: now,
            pinned: false,
            last_opened_at: now,
            legacy: false,
            detached_paths: Vec::new(),
            remote: Some(remote),
        };
        // The synthetic row owns local session metadata; no remote directory is
        // ever probed, canonicalized or created on this machine.
        let transaction = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO projects(path,name,created_at,last_opened_at) VALUES(?1,?2,?3,?3)",
            params![primary_path, name, now],
        )?;
        self.kv_set(GROUP_NAMESPACE, &group.id, &serde_json::to_value(&group)?)?;
        transaction.commit()?;
        Ok(group)
    }

    fn stored_project_groups(&self) -> Result<Vec<ProjectGroupRecord>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT value_json FROM kv WHERE ns = ?1 ORDER BY key")?;
        let rows = stmt.query_map(params![GROUP_NAMESPACE], |row| row.get::<_, String>(0))?;
        rows.map(|row| group_from_value(&row?)).collect()
    }

    fn group_by_id(&self, id: &str) -> Result<Option<ProjectGroupRecord>> {
        Ok(self
            .list_project_groups()?
            .into_iter()
            .find(|group| group.id == id))
    }

    // Keep a group's stored identity when a directory becomes a link.
    // Only a proven case alias without its own project row may follow the
    // filesystem spelling, matching project path reconciliation.
    fn group_path(&self, raw: &str) -> Result<Option<String>> {
        let Some(path) = normalize_project_path(raw) else {
            return Ok(None);
        };
        if let Some(canonical) = canonical_project_path(&path) {
            if path != canonical
                && super::project_path_migration::same_project_spelling(&path, &canonical)
            {
                let has_row: bool = self.conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM projects WHERE path=?1)",
                    [&path],
                    |row| row.get(0),
                )?;
                if !has_row {
                    return Ok(Some(canonical));
                }
            }
        }
        Ok(Some(path))
    }

    pub fn list_project_groups(&self) -> Result<Vec<ProjectGroupRecord>> {
        let projects = self.list_projects()?;
        let stored = self.stored_project_groups()?;
        let stored_ids: std::collections::HashSet<_> =
            stored.iter().map(|group| group.id.clone()).collect();
        let mut used_paths = std::collections::HashSet::new();
        let mut groups = Vec::with_capacity(stored.len() + projects.len());

        for mut group in stored {
            for root in &mut group.roots {
                let path = self
                    .group_path(&root.path)?
                    .ok_or_else(|| anyhow!("project group root path must not be blank"))?;
                root.path = path.clone();
                used_paths.insert(path);
            }
            group.primary_path = group.roots[0].path.clone();
            for path in &group.detached_paths {
                if let Some(path) = self.group_path(path)? {
                    used_paths.insert(path);
                }
            }
            groups.push(group);
        }
        for project in projects {
            if !used_paths.contains(&project.path) {
                let mut group = legacy_group(&project);
                // A legacy ID can outlive its original path after a shared
                // folder is saved and the persisted group moves.
                if stored_ids.contains(&group.id) {
                    group.id = format!("legacy-project:{}", project.id);
                }
                groups.push(group);
            }
        }
        groups.sort_by(|left, right| {
            right
                .pinned
                .cmp(&left.pinned)
                .then(right.last_opened_at.cmp(&left.last_opened_at))
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        Ok(groups)
    }

    pub fn project_group_for_path(&self, path: &str) -> Result<Option<ProjectGroupRecord>> {
        let Some(canonical) = canonical_project_path(path) else {
            return Ok(None);
        };
        Ok(self
            .list_project_groups()?
            .into_iter()
            .find(|group| group.roots.iter().any(|root| root.path == canonical)))
    }

    /// Resolve a durable session's owner without following a redirected project path.
    pub(crate) fn project_group_for_session_path(
        &self,
        path: &str,
    ) -> Result<Option<ProjectGroupRecord>> {
        use super::project_path_migration::same_project_spelling;

        if !Path::new(path).is_dir() {
            return Ok(None);
        }
        let canonical = crate::workspace::simple_canonicalize(Path::new(path))
            .ok()
            .and_then(|path| normalize_project_path(&path.to_string_lossy()));
        let Some(canonical) = canonical.filter(|canonical| same_project_spelling(path, canonical))
        else {
            return Ok(None);
        };
        let groups = self.stored_project_groups()?;
        if let Some(index) = groups
            .iter()
            .position(|group| group.roots.iter().any(|root| root.path == path))
        {
            return Ok(groups.into_iter().nth(index));
        }
        for group in groups {
            for root in &group.roots {
                if self.group_path(&root.path)?.as_deref() == Some(&canonical) {
                    return Ok(Some(group));
                }
            }
        }
        Ok(None)
    }

    /// The stored (non-legacy) project group that owns `path` as one of its
    /// roots, if any. A legacy group is only the projection of the project row
    /// itself, so it is never returned here.
    pub fn stored_project_group_for_path(&self, path: &str) -> Result<Option<ProjectGroupRecord>> {
        Ok(self
            .project_group_for_path(path)?
            .filter(|group| !group.legacy))
    }

    /// Delete a stored project group record together with its group-scoped
    /// memory and instructions. The underlying project rows are left untouched;
    /// callers remove those separately when appropriate.
    pub fn delete_project_group_record(&self, id: &str) -> Result<()> {
        self.kv_delete(GROUP_NAMESPACE, id)?;
        self.kv_delete(GROUP_MEMORY_NAMESPACE, id)?;
        self.kv_delete(GROUP_INSTRUCTIONS_NAMESPACE, id)?;
        Ok(())
    }

    pub fn create_project_group(&self, name: &str, paths: &[String]) -> Result<ProjectGroupRecord> {
        let name = name.trim();
        if name.is_empty() {
            return Err(anyhow!("project group name must not be blank"));
        }
        if name.chars().count() > MAX_PROJECT_GROUP_NAME_CHARS {
            return Err(anyhow!(
                "project group name exceeds {MAX_PROJECT_GROUP_NAME_CHARS} characters"
            ));
        }
        let mut canonical_paths = Vec::with_capacity(paths.len());
        for raw in paths {
            let path = canonical_project_path(raw)
                .ok_or_else(|| anyhow!("project group root path must not be blank"))?;
            if !Path::new(&path).is_dir() {
                return Err(anyhow!("project group root is not a directory: {path}"));
            }
            if canonical_paths.iter().any(|candidate| candidate == &path) {
                continue;
            }
            if self
                .project_group_for_path(&path)?
                .is_some_and(|group| !group.legacy)
            {
                return Err(anyhow!("folder already belongs to a project group: {path}"));
            }
            canonical_paths.push(path);
        }
        if canonical_paths.is_empty() {
            return Err(anyhow!("project group requires at least one folder"));
        }

        let now = now_ms();
        let roots = canonical_paths
            .iter()
            .enumerate()
            .map(|(position, path)| ProjectGroupRoot {
                path: path.clone(),
                name: project_display_name(path),
                position: position as i64,
            })
            .collect::<Vec<_>>();
        let tx = self.conn.unchecked_transaction()?;
        for path in &canonical_paths {
            self.ensure_project(path, false)?;
        }
        let group = ProjectGroupRecord {
            id: Uuid::new_v4().to_string(),
            name: name.to_string(),
            primary_path: canonical_paths[0].clone(),
            roots,
            shared_roots: Vec::new(),
            created_at: now,
            updated_at: now,
            pinned: false,
            last_opened_at: now,
            legacy: false,
            detached_paths: Vec::new(),
            remote: None,
        };
        self.kv_set(GROUP_NAMESPACE, &group.id, &serde_json::to_value(&group)?)?;
        tx.commit()?;
        Ok(group)
    }

    /// Edits a stored group's display name and ordered roots.
    ///
    /// `primary` selects which selected root becomes the primary root; the
    /// stored primary is kept when it is `None`, and dropping it from `paths`
    /// without naming a replacement is refused. The primary root always stays
    /// first, so naming another root reorders the group around it.
    #[cfg(test)]
    pub(crate) fn update_project_group(
        &self,
        id: &str,
        name: &str,
        paths: &[String],
        primary: Option<&str>,
        protected_paths: &[&str],
        check_relocation: impl FnOnce(&str, &str) -> Result<()>,
    ) -> Result<ProjectGroupUpdate> {
        self.update_project_group_with_sharing(
            id,
            name,
            paths,
            primary,
            ProjectFolderPolicy {
                protected_paths,
                shared_roots: None,
            },
            check_relocation,
        )
    }

    pub(crate) fn update_project_group_with_sharing(
        &self,
        id: &str,
        name: &str,
        paths: &[String],
        primary: Option<&str>,
        policy: ProjectFolderPolicy<'_>,
        check_relocation: impl FnOnce(&str, &str) -> Result<()>,
    ) -> Result<ProjectGroupUpdate> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > MAX_PROJECT_GROUP_NAME_CHARS {
            return Err(anyhow!("project group name is invalid"));
        }
        let tx = self.conn.unchecked_transaction()?;
        let Some(current) = self.group_by_id(id.trim())? else {
            return Err(anyhow!("project group not found"));
        };
        if current.remote.is_some() {
            let keeps_current_primary = primary.is_none_or(|path| path == current.primary_path);
            if paths != [current.primary_path.clone()]
                || !keeps_current_primary
                || policy.shared_roots.is_some_and(|roots| !roots.is_empty())
            {
                return Err(anyhow!("remote project folder binding cannot be changed"));
            }
            let group = self.rename_project_group(&current.id, name)?;
            tx.commit()?;
            return Ok(ProjectGroupUpdate {
                group,
                relocated_from: None,
                sidebar_relocations: None,
            });
        }
        let current_primary = canonical_project_path(&current.primary_path)
            .ok_or_else(|| anyhow!("project group primary path is invalid"))?;
        let requested_primary = primary
            .map(|path| {
                canonical_project_path(path)
                    .ok_or_else(|| anyhow!("project group primary path must not be blank"))
            })
            .transpose()?;
        let mut selected = Vec::with_capacity(paths.len());
        for raw in paths {
            let path = canonical_project_path(raw)
                .ok_or_else(|| anyhow!("project group root path must not be blank"))?;
            // A root this group already owns may have been renamed or unmounted
            // externally since it was stored; editing the group must still be
            // able to keep, reorder, or drop it (#1869). Only folders that are
            // new to the group must exist on disk.
            let is_current_root = current.roots.iter().any(|root| root.path == path);
            if !is_current_root && !Path::new(&path).is_dir() {
                return Err(anyhow!("project group root is not a directory: {path}"));
            }
            if selected.iter().any(|candidate| candidate == &path) {
                continue;
            }
            selected.push(path);
        }
        let primary = match requested_primary {
            Some(requested) if selected.iter().any(|path| path == &requested) => requested,
            Some(requested) => {
                return Err(anyhow!(
                    "the primary folder must be one of the group folders: {requested}"
                ))
            }
            None if selected.iter().any(|path| path == &current_primary) => current_primary.clone(),
            None => return Err(anyhow!("the primary folder cannot be removed")),
        };
        let mut ordered = vec![primary.clone()];
        ordered.extend(selected.into_iter().filter(|path| path != &primary));

        self.check_exclusive_project_path(&primary)?;
        let shared_roots = match policy.shared_roots {
            Some(requested) => {
                self.validate_shared_project_roots(requested, &current.shared_roots, &ordered)?
            }
            None => current.shared_roots.clone(),
        };

        let removed = current
            .roots
            .iter()
            .map(|root| root.path.as_str())
            .filter(|path| !ordered.iter().any(|candidate| candidate == path))
            .collect::<Vec<_>>();
        let folder_missing = |path: &str| match std::fs::metadata(path) {
            Ok(_) => Ok(false),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
            Err(error) => Err(error).context("inspect original project folder"),
        };
        let relocated_from = if ordered.len() != 1 {
            None
        } else if current.roots.len() == 1 {
            (primary != current_primary && folder_missing(&current_primary)?)
                .then(|| current_primary.clone())
        } else {
            // A replacement can already be in the group when the stale root
            // is removed. Only an unambiguous source can relocate.
            let mut stale = Vec::new();
            for path in &removed {
                if folder_missing(path)?
                    && super::project_path_migration::project_path_owns_data(&tx, path)?
                {
                    stale.push(path.to_string());
                }
            }
            if stale.len() == 1
                && !super::project_path_migration::project_path_owns_data(&tx, &primary)?
            {
                stale.pop()
            } else {
                None
            }
        };

        if relocated_from.is_some()
            && policy
                .protected_paths
                .iter()
                .any(|path| canonical_project_path(path).as_deref() == Some(primary.as_str()))
        {
            return Err(super::ProjectRelocationConflict(primary).into());
        }

        for other in self.stored_project_groups()? {
            if other.id == current.id {
                continue;
            }
            for path in &ordered {
                let owns_path = other
                    .roots
                    .iter()
                    .any(|root| canonical_project_path(&root.path).as_ref() == Some(path));
                if relocated_from.is_some()
                    && (owns_path
                        || other.detached_paths.iter().any(|detached| {
                            canonical_project_path(detached).as_ref() == Some(path)
                        }))
                {
                    return Err(super::ProjectRelocationConflict(path.clone()).into());
                }
                if owns_path {
                    return Err(anyhow!("folder already belongs to a project group: {path}"));
                }
            }
        }

        let mut removed_without_sessions = Vec::new();
        for path in &removed {
            if relocated_from.as_deref() == Some(*path) {
                continue;
            }
            let has_sessions: bool = self.conn.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM sessions s
                    JOIN projects p ON p.id = s.project_id
                    WHERE p.path = ?1
                )",
                params![path],
                |row| row.get(0),
            )?;
            if !has_sessions {
                removed_without_sessions.push(*path);
            }
        }
        let sidebar_relocations = if let Some(source) = relocated_from.as_deref() {
            check_relocation(source, &primary)?;
            super::project_path_migration::relocate_project_path(self, &tx, source, &primary)?;
            Some(self.record_sidebar_relocation(source, &primary, name)?)
        } else {
            for path in &ordered {
                self.ensure_project(path, false)?;
            }
            None
        };

        if current.legacy && ordered.len() == 1 && shared_roots.is_empty() {
            self.conn
                .prepare_cached("UPDATE projects SET name = ?1 WHERE path = ?2")?
                .execute(params![name, primary])?;
            let mut legacy = current;
            legacy.name = name.to_string();
            if relocated_from.is_some() {
                legacy.id = self
                    .list_project_groups()?
                    .into_iter()
                    .find(|group| group.legacy && group.primary_path == primary)
                    .ok_or_else(|| anyhow!("relocated legacy project group missing"))?
                    .id;
                legacy.primary_path = primary.clone();
                legacy.roots[0].path = primary;
                legacy.roots[0].name = name.to_string();
            }
            tx.commit()?;
            return Ok(ProjectGroupUpdate {
                group: legacy,
                relocated_from,
                sidebar_relocations,
            });
        }

        let now = now_ms();
        let roots = ordered
            .iter()
            .enumerate()
            .map(|(position, path)| ProjectGroupRoot {
                path: path.clone(),
                name: project_display_name(path),
                position: position as i64,
            })
            .collect::<Vec<_>>();
        let mut detached_paths = current.detached_paths;
        for path in removed_without_sessions {
            if !detached_paths.iter().any(|candidate| candidate == path) {
                detached_paths.push(path.to_string());
            }
        }
        detached_paths.retain(|path| !ordered.iter().any(|candidate| candidate == path));

        let group = ProjectGroupRecord {
            id: if current.legacy && shared_roots.is_empty() {
                Uuid::new_v4().to_string()
            } else {
                current.id
            },
            name: name.to_string(),
            primary_path: primary,
            roots,
            shared_roots,
            created_at: current.created_at,
            updated_at: now,
            pinned: current.pinned,
            last_opened_at: current.last_opened_at,
            legacy: false,
            detached_paths,
            remote: None,
        };
        if current.legacy {
            // A legacy project may already have path-scoped memory. Merge the
            // memory of every selected legacy root into the new group so
            // upgrading a project never silently discards user context.
            let mut merged_entries = Vec::new();
            for (root_index, path) in ordered.iter().enumerate() {
                let memory = self.get_project_memory(path)?;
                if let Some(entries) = memory.entries {
                    merged_entries.extend(entries.into_iter().map(|entry| {
                        ProjectMemoryEntryRecord {
                            id: format!("root-{root_index}-{}", entry.id),
                            title: entry.title,
                            content: entry.content,
                        }
                    }));
                } else if !memory.content.is_empty() {
                    merged_entries.push(ProjectMemoryEntryRecord {
                        id: format!("root-{root_index}-legacy"),
                        title: project_display_name(path),
                        content: memory.content,
                    });
                }
            }
            if !merged_entries.is_empty() {
                let content = render_project_memory_entries(&merged_entries);
                self.kv_set(
                    GROUP_MEMORY_NAMESPACE,
                    &group.id,
                    &serde_json::json!({
                        "format": "entries-v1",
                        "content": content,
                        "entries": merged_entries,
                        "updatedAt": now_ms()
                    }),
                )?;
            }
        }
        self.kv_set(GROUP_NAMESPACE, &group.id, &serde_json::to_value(&group)?)?;
        tx.commit()?;
        Ok(ProjectGroupUpdate {
            group,
            relocated_from,
            sidebar_relocations,
        })
    }

    /// Use persisted roots, not the live filesystem projection of the group.
    pub(crate) fn detach_stored_root(&self, path: &str) -> Result<Option<ProjectGroupRecord>> {
        let mut owner = None;
        let folded = path.to_uppercase();
        'groups: for group in self.stored_project_groups()? {
            for root in &group.roots {
                let Some(stored) = normalize_project_path(&root.path) else {
                    continue;
                };
                if stored == path
                    || (stored.to_uppercase() == folded
                        && self.group_path(&stored)?.as_deref() == Some(path))
                {
                    let removed = root.path.clone();
                    owner = Some((group, removed));
                    break 'groups;
                }
            }
        }
        let Some((current, removed)) = owner else {
            return Ok(None);
        };
        let remaining: Vec<String> = current
            .roots
            .iter()
            .map(|root| root.path.clone())
            .filter(|candidate| candidate != &removed)
            .collect();
        if remaining.is_empty() {
            self.delete_project_group_record(&current.id)?;
            return Ok(None);
        }
        // The primary moves to the first remaining root when it is removed.
        let primary = if current.primary_path == removed {
            remaining[0].clone()
        } else {
            current.primary_path.clone()
        };
        let ordered = vec![primary.clone()];
        let mut ordered = ordered;
        ordered.extend(
            remaining
                .into_iter()
                .filter(|candidate| candidate != &primary),
        );

        let now = now_ms();
        let roots = ordered
            .iter()
            .enumerate()
            .map(|(position, candidate)| ProjectGroupRoot {
                path: candidate.clone(),
                name: project_display_name(candidate),
                position: position as i64,
            })
            .collect::<Vec<_>>();
        let group = ProjectGroupRecord {
            id: current.id,
            name: current.name,
            primary_path: primary,
            roots,
            shared_roots: if current.primary_path == removed {
                Vec::new()
            } else {
                current.shared_roots
            },
            created_at: current.created_at,
            updated_at: now,
            pinned: current.pinned,
            last_opened_at: current.last_opened_at,
            legacy: false,
            detached_paths: current.detached_paths,
            remote: current.remote,
        };
        self.kv_set(GROUP_NAMESPACE, &group.id, &serde_json::to_value(&group)?)?;
        Ok(Some(group))
    }

    pub fn rename_project_group(&self, id: &str, name: &str) -> Result<ProjectGroupRecord> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > MAX_PROJECT_GROUP_NAME_CHARS {
            return Err(anyhow!("project group name is invalid"));
        }
        let Some(mut group) = self.group_by_id(id.trim())? else {
            return Err(anyhow!("project group not found"));
        };
        if group.legacy {
            self.conn
                .prepare_cached("UPDATE projects SET name = ?1 WHERE path = ?2")?
                .execute(params![name, group.primary_path])?;
        } else {
            group.name = name.to_string();
            if group.remote.is_some() {
                group.roots[0].name = name.to_string();
                self.conn.execute(
                    "UPDATE projects SET name = ?1 WHERE path = ?2",
                    params![name, group.primary_path],
                )?;
            }
            group.updated_at = now_ms();
            self.kv_set(GROUP_NAMESPACE, &group.id, &serde_json::to_value(&group)?)?;
        }
        group.name = name.to_string();
        Ok(group)
    }

    pub fn get_project_group_memory(&self, id: &str) -> Result<ProjectMemoryRecord> {
        let Some(group) = self.group_by_id(id)? else {
            return Err(anyhow!("project group not found"));
        };
        if group.legacy {
            return self.get_project_memory(&group.primary_path);
        }
        let value = self.kv_get(GROUP_MEMORY_NAMESPACE, &group.id)?;
        let content = value
            .as_ref()
            .and_then(|item| item.get("content"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let updated_at = value
            .as_ref()
            .and_then(|item| item.get("updatedAt"))
            .and_then(Value::as_i64)
            .unwrap_or_default();
        let entries = value
            .as_ref()
            .and_then(super::repositories::parse_project_memory_entries);
        Ok(ProjectMemoryRecord {
            content,
            entries,
            updated_at,
        })
    }

    pub fn set_project_group_memory(
        &self,
        id: &str,
        raw_entries: &Value,
    ) -> Result<ProjectMemoryRecord> {
        let Some(group) = self.group_by_id(id)? else {
            return Err(anyhow!("project group not found"));
        };
        if group.legacy {
            return self.set_project_memory_entries(&group.primary_path, raw_entries);
        }
        let entries = normalize_project_memory_entries(raw_entries)?;
        let content = render_project_memory_entries(&entries);
        if content.len() > MAX_PROJECT_MEMORY_BYTES {
            return Err(anyhow!(
                "project memory exceeds {MAX_PROJECT_MEMORY_BYTES} bytes"
            ));
        }
        let updated_at = now_ms();
        self.kv_set(
            GROUP_MEMORY_NAMESPACE,
            &group.id,
            &serde_json::json!({
                "format": "entries-v1",
                "content": content,
                "entries": entries,
                "updatedAt": updated_at
            }),
        )?;
        Ok(ProjectMemoryRecord {
            content,
            entries: Some(entries),
            updated_at,
        })
    }

    pub fn get_project_group_instructions(&self, id: &str) -> Result<String> {
        let Some(group) = self.group_by_id(id)? else {
            return Err(anyhow!("project group not found"));
        };
        if group.legacy {
            return Ok(String::new());
        }
        Ok(self
            .kv_get(GROUP_INSTRUCTIONS_NAMESPACE, &group.id)?
            .and_then(|value| {
                value
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_default())
    }

    pub fn set_project_group_instructions(&self, id: &str, content: &str) -> Result<String> {
        let Some(group) = self.group_by_id(id)? else {
            return Err(anyhow!("project group not found"));
        };
        if group.legacy {
            return Err(anyhow!("legacy project groups use folder instructions"));
        }
        if content.len() > MAX_PROJECT_GROUP_INSTRUCTIONS_BYTES {
            return Err(anyhow!(
                "project instructions exceed {MAX_PROJECT_GROUP_INSTRUCTIONS_BYTES} bytes"
            ));
        }
        self.kv_set(
            GROUP_INSTRUCTIONS_NAMESPACE,
            &group.id,
            &serde_json::json!({ "content": content, "updatedAt": now_ms() }),
        )?;
        Ok(content.to_string())
    }

    pub fn project_group_context_for_path(
        &self,
        path: &str,
    ) -> Result<Option<ProjectGroupContextRecord>> {
        let Some(group) = self.project_group_for_path(path)? else {
            return Ok(None);
        };
        if group.legacy {
            return Ok(None);
        }
        let mut roots = group.roots;
        let shared_roots = if !group.shared_roots.is_empty()
            && self
                .project_group_for_session_path(path)?
                .is_some_and(|owner| owner.id == group.id)
        {
            group.shared_roots
        } else {
            Vec::new()
        };
        for shared in shared_roots.into_iter().filter(|root| root.granted) {
            if Path::new(&shared.path).is_dir()
                && canonical_project_path(&shared.path).as_deref() == Some(&shared.path)
                && super::shared_project_roots::check_shareable_project_folder(
                    self.data_dir(),
                    Path::new(&shared.path),
                )
                .is_ok()
            {
                roots.push(ProjectGroupRoot {
                    name: project_display_name(&shared.path),
                    path: shared.path,
                    position: roots.len() as i64,
                });
            }
        }
        Ok(Some(ProjectGroupContextRecord {
            group_id: group.id.clone(),
            roots,
            instructions: self.get_project_group_instructions(&group.id)?,
            memory: self.get_project_group_memory(&group.id)?,
            remote: group.remote,
        }))
    }
}
