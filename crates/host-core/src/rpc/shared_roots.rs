//! Resolve local file tool operands before ordinary external-path permissions.
use super::{local_contained_roots, rpc_err, sessions, worktree_rpc, AppState, JsonRpcError};
use crate::{
    db::{
        canonical_project_path,
        shared_project_roots::{check_shareable_project_folder, paths_overlap},
        ProjectGroupRecord, REMOTE_PROJECT_PREFIX,
    },
    session_worktrees, tools, workspace,
};
use serde_json::Value;
use std::{collections::HashSet, path::Path};

#[derive(PartialEq, Eq)]
pub(super) struct ToolWorkspace {
    pub root: String,
    pub delegate_worktree: bool,
    pub edit_move: Option<tools::EditMove>,
}

pub(super) fn session_root(
    state: &AppState,
    session_id: &str,
) -> Result<(String, bool), JsonRpcError> {
    let summary = sessions::session_summary(&state.db, session_id)
        .map_err(internal)?
        .ok_or_else(|| rpc_err(1007, "session not found", "SESSION_NOT_FOUND"))?;
    if let Some(root) = session_worktrees::lifecycle::tool_root(&state.db, session_id)
        .map_err(worktree_rpc::to_rpc)?
    {
        return Ok((root.to_string_lossy().into_owned(), false));
    }
    if let Some(path) = summary.project_path {
        return Ok((path, true));
    }
    let scratch = crate::scratch::session_dir(&state.data_dir, session_id)
        .ok_or_else(|| rpc_err(1000, "temporary session has an invalid id", "INTERNAL"))?;
    std::fs::create_dir_all(&scratch).map_err(|error| internal(error.into()))?;
    Ok((scratch.to_string_lossy().into_owned(), false))
}

pub(super) fn tool_path<'a>(name: &str, args: &'a Value) -> Option<&'a str> {
    if !crate::file_resources::is_file_tool(name) {
        return None;
    }
    let path = args.get("path").and_then(Value::as_str)?;
    // Search tools trim whitespace and treat a blank path as the workspace.
    if matches!(name, "Glob" | "Grep") {
        let path = path.trim();
        (!path.is_empty()).then_some(path)
    } else {
        Some(path)
    }
}

pub(super) fn resolve_workspace(
    state: &AppState,
    session_id: &str,
    delegation_id: Option<&str>,
    tool_name: &str,
    args: &Value,
) -> Result<ToolWorkspace, JsonRpcError> {
    let delegated = session_worktrees::delegate::tool_root(&state.db, session_id, delegation_id)
        .map_err(worktree_rpc::to_rpc)?;
    let delegate_worktree = delegated.is_some();
    let (root, project_bound) = match delegated {
        Some(root) => (root.to_string_lossy().into_owned(), false),
        None => session_root(state, session_id)?,
    };
    let mut workspace = ToolWorkspace {
        root,
        delegate_worktree,
        edit_move: None,
    };
    if workspace.root.starts_with(REMOTE_PROJECT_PREFIX) {
        workspace.root = state
            .db
            .remote_workspace_for_path(&workspace.root)
            .map_err(|e| rpc_err(1002, e.to_string(), "INVALID_PARAMS"))?
            .ok_or_else(|| rpc_err(1002, "remote workspace binding missing", "INVALID_PARAMS"))?
            .path;
        return Ok(workspace);
    }
    let Some(raw_path) = args.get("path").and_then(Value::as_str) else {
        return Ok(workspace);
    };
    let source = tool_path(tool_name, args);
    let registered = if source.is_some() {
        state.db.shared_project_root_paths().map_err(internal)?
    } else {
        HashSet::new()
    };
    let group = if project_bound
        && !registered.is_empty()
        && (source.is_some_and(|path| Path::new(path).is_absolute()) || tool_name == "Edit")
    {
        state
            .db
            .project_group_for_session_path(&workspace.root)
            .map_err(internal)?
    } else {
        None
    };
    let shared = source
        .map(|path| {
            shared_root(
                state,
                &workspace.root,
                path,
                group.as_ref(),
                &registered,
                false,
            )
        })
        .transpose()?
        .flatten();
    if let Some(root) = &shared {
        workspace.root.clone_from(root);
    } else if project_bound && Path::new(raw_path).is_absolute() {
        let fallback;
        let exclusive_group = match &group {
            Some(group) => Some(group),
            None => {
                fallback = state
                    .db
                    .project_group_for_path(&workspace.root)
                    .map_err(internal)?;
                fallback.as_ref()
            }
        };
        if let Some(group) = exclusive_group {
            let target = workspace::resolve_external_path(Path::new(&workspace.root), raw_path)
                .unwrap_or_else(|_| raw_path.into());
            if let Some(root) = group.roots.iter().find(|root| {
                workspace::lexically_inside(Path::new(&root.path), &target.to_string_lossy())
            }) {
                workspace.root.clone_from(&root.path);
            }
        }
    }

    if tool_name == "Edit"
        && !registered.is_empty()
        && args.get("tag").and_then(Value::as_str).is_some()
    {
        let ops = args.get("ops").and_then(Value::as_str);
        if let Some(parsed) = ops.and_then(|ops| tools::hashline::parse_ops(ops).ok()) {
            if let Some(dest) = tools::hashline::mv_dest(&parsed) {
                let base = Path::new(&workspace.root);
                let within_selected_shared_root =
                    shared.is_some() && workspace::resolve_in_workspace(base, dest).is_ok();
                let shared = shared_root(
                    state,
                    &workspace.root,
                    dest,
                    group.as_ref(),
                    &registered,
                    within_selected_shared_root,
                )?;
                let roots = local_contained_roots(&state.data_dir, session_id, false);
                let resolve = |path| {
                    workspace::resolve_tool_path_with_external(base, &roots, path, true)
                        .map(|(path, _)| path)
                        .map_err(|error| rpc_err(1003, error, "WORKSPACE_PATH_DENIED"))
                };
                workspace.edit_move = Some(tools::EditMove {
                    source: resolve(raw_path)?,
                    destination: resolve(dest)?,
                    shared_destination: shared.is_some(),
                });
            }
        }
    }
    Ok(workspace)
}

fn shared_root(
    state: &AppState,
    workspace_root: &str,
    raw_path: &str,
    group: Option<&ProjectGroupRecord>,
    roots: &HashSet<String>,
    within_selected_shared_root: bool,
) -> Result<Option<String>, JsonRpcError> {
    if roots.is_empty() {
        return Ok(None);
    }
    let input = Path::new(raw_path);
    let supplied = workspace::normalize_lexical(&Path::new(workspace_root).join(input));
    let target = workspace::resolve_external_path(Path::new(workspace_root), raw_path)
        .unwrap_or_else(|_| supplied.clone());
    let mut granted = None;
    for root in roots {
        let original = Path::new(root);
        if !paths_overlap(&target, original) && !paths_overlap(&supplied, original) {
            continue;
        }
        // An ancestor can expose the shared root through recursive tools.
        // Relative moves may stay in the shared root already selected by the source.
        if (input.is_absolute() || within_selected_shared_root)
            && workspace::lexically_inside(original, &target.to_string_lossy())
            && original.is_dir()
            && canonical_project_path(root).as_deref() == Some(root.as_str())
            && check_shareable_project_folder(&state.data_dir, original).is_ok()
            && group.is_some_and(|group| {
                group
                    .shared_roots
                    .iter()
                    .any(|entry| &entry.path == root && entry.granted)
            })
        {
            granted = Some(root.clone());
            continue;
        }
        return Err(rpc_err(
            1003,
            "Shared folder access is not granted for this project or path",
            "WORKSPACE_PATH_DENIED",
        ));
    }
    Ok(granted)
}

fn internal(error: anyhow::Error) -> JsonRpcError {
    rpc_err(1000, error.to_string(), "INTERNAL")
}
