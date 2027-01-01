//! Resolve a shared folder before ordinary external-path permissions apply.
use super::{rpc_err, AppState, JsonRpcError};
use crate::{
    db::{canonical_project_path, shared_project_roots::paths_overlap},
    workspace,
};
use serde_json::Value;
use std::path::Path;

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

pub(super) fn resolve(
    state: &AppState,
    workspace_root: &str,
    raw_path: &str,
    may_use_project_grant: bool,
) -> Result<Option<String>, JsonRpcError> {
    let paths = state.db.shared_project_root_paths().map_err(internal)?;
    if paths.is_empty() {
        return Ok(None);
    }
    let input = Path::new(raw_path);
    let supplied = workspace::normalize_lexical(&Path::new(workspace_root).join(input));
    let target = workspace::resolve_external_path(Path::new(workspace_root), raw_path)
        .unwrap_or_else(|_| supplied.clone());
    let mut granted = None;
    for root in paths {
        let original = Path::new(&root);
        if !paths_overlap(&target, original) && !paths_overlap(&supplied, original) {
            continue;
        }
        // An ancestor can expose the shared root through recursive tools.
        // Do not allow it, or follow a registration whose directory now points
        // somewhere else. As with ordinary secondary roots, use absolute paths.
        if may_use_project_grant
            && input.is_absolute()
            && workspace::lexically_inside(original, &target.to_string_lossy())
            && original.is_dir()
            && canonical_project_path(&root).as_deref() == Some(root.as_str())
            && state
                .db
                .project_group_for_path(workspace_root)
                .map_err(internal)?
                .is_some_and(|group| {
                    group
                        .shared_roots
                        .iter()
                        .any(|entry| entry.path == root && entry.granted)
                })
        {
            granted = Some(root);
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
