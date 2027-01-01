//! Shared folders are project capabilities, not path-keyed project owners.
use super::{canonical_project_path, Database};
use anyhow::{anyhow, ensure, Result};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SharedProjectRoot {
    pub path: String,
    pub granted: bool,
}

pub(crate) fn paths_overlap(left: &Path, right: &Path) -> bool {
    crate::workspace::lexically_inside(right, &left.to_string_lossy())
        || crate::workspace::lexically_inside(left, &right.to_string_lossy())
}

pub(crate) fn check_shareable_project_folder(data_dir: &Path, path: &Path) -> Result<()> {
    let managed = [
        crate::scratch::base_dir(data_dir),
        crate::visualizations::base_dir(data_dir),
        crate::session_worktrees::lifecycle::worktrees_dir(data_dir),
        crate::transcripts::base_dir(data_dir),
        data_dir.join(crate::review::REVIEW_DIR),
        crate::session_artifacts::base_dir(data_dir),
    ];
    for folder in managed {
        let canonical = canonical_project_path(&folder.to_string_lossy());
        ensure!(
            !paths_overlap(path, &folder)
                && canonical.is_none_or(|canonical| !paths_overlap(path, Path::new(&canonical))),
            "shared folder overlaps application-managed session storage"
        );
    }
    Ok(())
}

impl Database {
    pub(crate) fn shared_project_root_paths(&self) -> Result<HashSet<String>> {
        let mut query = self.conn.prepare_cached(
            "SELECT DISTINCT json_extract(root.value, '$.path')
             FROM kv, json_each(kv.value_json, '$.sharedRoots') AS root
             WHERE kv.ns = 'projectGroups'",
        )?;
        let paths = query.query_map([], |row| row.get::<_, String>(0))?;
        Ok(paths.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn check_exclusive_project_path(&self, path: &str) -> Result<()> {
        if path.starts_with(super::REMOTE_PROJECT_PREFIX) {
            return Ok(());
        }
        for shared in self.shared_project_root_paths()? {
            let target = canonical_project_path(&shared);
            if paths_overlap(Path::new(path), Path::new(&shared))
                || target.is_some_and(|target| paths_overlap(Path::new(path), Path::new(&target)))
            {
                return Err(anyhow!("project folder overlaps a shared folder: {shared}"));
            }
        }
        Ok(())
    }

    pub(super) fn validate_shared_project_roots(
        &self,
        requested: &[SharedProjectRoot],
        previous: &[SharedProjectRoot],
        exclusive: &[String],
    ) -> Result<Vec<SharedProjectRoot>> {
        if requested.is_empty() {
            return Ok(Vec::new());
        }
        let owned = self.list_projects()?;
        let shared = self.shared_project_root_paths()?;
        let mut seen = HashSet::new();
        let mut roots = Vec::with_capacity(requested.len());
        for root in requested {
            let canonical = canonical_project_path(&root.path)
                .ok_or_else(|| anyhow!("shared folder path must not be blank"))?;
            let path = Path::new(&canonical);
            ensure!(path.is_absolute(), "shared folder path must be absolute");
            let existing = previous.iter().find(|old| old.path == root.path);
            if existing.is_none() || root.granted {
                check_shareable_project_folder(self.data_dir(), path)?;
            }
            // An unavailable folder can still be revoked. A changed symlink
            // target needs a new registration and must never inherit a grant.
            let stored = if let Some(old) = existing {
                if root.granted && !old.granted {
                    ensure!(
                        old.path == canonical && path.is_dir(),
                        "shared folder is unavailable or has moved: {}",
                        old.path
                    );
                }
                old.path.clone()
            } else {
                ensure!(path.is_dir(), "shared folder does not exist: {canonical}");
                canonical.clone()
            };
            ensure!(
                seen.insert(stored.clone()),
                "duplicate shared folder: {stored}"
            );
            // Block nested roots as well as exact matches so the exclusive
            // workspace cannot reach a shared folder through recursive search.
            if existing.is_none() {
                ensure!(
                    !owned
                        .iter()
                        .map(|project| &project.path)
                        .chain(exclusive)
                        .any(|other| paths_overlap(path, Path::new(other))),
                    "shared folder overlaps an existing project folder: {stored}"
                );
                ensure!(
                    !shared
                        .iter()
                        .chain(&seen)
                        .any(|other| other != &stored && paths_overlap(path, Path::new(other))),
                    "shared folders cannot overlap: {stored}"
                );
            }
            roots.push(SharedProjectRoot {
                path: stored,
                granted: root.granted,
            });
        }
        Ok(roots)
    }
}
