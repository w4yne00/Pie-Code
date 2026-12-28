use super::*;
use crate::session_artifacts::{query, Capture};

pub(super) fn check_revision(st: &AppState, id: &str, params: &Value) -> Result<(), JsonRpcError> {
    let Some(value) = params.get("artifactRevision") else {
        return Ok(());
    };
    let expected = value
        .as_i64()
        .filter(|n| *n >= 0)
        .ok_or_else(|| rpc_err(1002, "Invalid artifact revision", "INVALID_PARAMS"))?;
    let current = crate::session_artifacts::storage::revision(st, id)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    if current != expected {
        return Err(rpc_err(1008, "Session artifacts changed", "CONFLICT"));
    }
    Ok(())
}

pub(super) fn presents_file(request: &ToolsExecuteParams) -> bool {
    request.tool_name == "Read" && request.args.get("present") == Some(&Value::Bool(true))
}

pub(super) async fn bind_capture(
    state: &Arc<Mutex<AppState>>,
    data: &Path,
    request: &ToolsExecuteParams,
    tx: &mpsc::UnboundedSender<String>,
    local: bool,
    reviewing: bool,
) -> Option<Capture> {
    if !local
        || !(reviewing
            || request.tool_name == "Bash"
            || (presents_file(request) && !request.workspace_only))
    {
        return None;
    }
    Capture::bind(state, data, request, tx).await
}

pub(super) async fn present(
    capture: Option<Capture>,
    request: &ToolsExecuteParams,
    workspace: Option<&Path>,
    scratch: Option<&Path>,
    visualization: Option<&Path>,
    external: bool,
    started: Instant,
) -> tools::ToolsExecuteResult {
    use crate::workspace::{resolve_tool_path_with_external, ContainedRoots, ToolRoot};
    let roots = ContainedRoots::scratch_only(scratch)
        .with(ToolRoot::Visualization, visualization.map(Path::to_owned));
    let workspace = workspace.map(Path::to_owned);
    let input = request
        .args
        .get("path")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let result = tokio::task::spawn_blocking(move || {
        let (Some(capture), Some(input), Some(root)) = (capture, input, workspace) else {
            return false;
        };
        let Ok((path, _)) = resolve_tool_path_with_external(&root, &roots, &input, external) else {
            return false;
        };
        capture.declare(&path).is_ok()
    })
    .await;
    let ok = matches!(result, Ok(true));
    tools::ToolsExecuteResult {
        tool_call_id: request.tool_call_id.clone(),
        ok,
        is_error: (!ok).then_some(true),
        content: if ok {
            json!({"presented":true,"path":request.args["path"]})
        } else {
            json!({"error":"Cannot present this file", "code":"ARTIFACT_UNAVAILABLE"})
        },
        duration_ms: started.elapsed().as_millis() as u64,
        denied: None,
        error_code: (!ok).then(|| "ARTIFACT_UNAVAILABLE".into()),
        command_shell_id: None,
    }
}

pub(super) async fn finalize_review(
    capture: Option<Capture>,
    request: &tools::ToolsExecuteParams,
    pending: anyhow::Result<Option<review::PendingChange>>,
    result: &mut tools::ToolsExecuteResult,
) -> Result<(), JsonRpcError> {
    let pending = match pending {
        Ok(Some(pending)) => pending,
        Ok(None) => return Ok(()),
        Err(error) => {
            report_review_failure(capture, request, result, &error).await;
            return Ok(());
        }
    };
    if !result.ok {
        review::discard_change(pending);
        return Ok(());
    }
    match review::finalize_with_artifact(&pending) {
        Ok((change, postimage)) => {
            if let (Some((path, digest)), Some(capture)) = (postimage, capture) {
                if capture
                    .native(change.snapshot_id.clone(), path, digest)
                    .await
                    .is_err()
                {
                    result.content["artifactError"] = crate::session_artifacts::capture_error();
                }
            }
            if let Some(object) = result.content.as_object_mut() {
                object.insert(
                    "review".to_string(),
                    serde_json::to_value(change)
                        .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?,
                );
            }
        }
        Err(error) => {
            tracing::warn!(session_id = %request.session_id, tool_call_id = %request.tool_call_id,
                %error, "review snapshot finalization failed");
            review::discard_change(pending);
            report_review_failure(capture, request, result, &error).await;
        }
    }
    Ok(())
}

async fn report_review_failure(
    capture: Option<Capture>,
    request: &ToolsExecuteParams,
    result: &mut tools::ToolsExecuteResult,
    error: &anyhow::Error,
) {
    let Some(capture) = capture.filter(|_| result.ok) else {
        return;
    };
    result.content["artifactError"] = crate::session_artifacts::capture_error();
    let low = error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|io| io.kind() == std::io::ErrorKind::StorageFull);
    let name = request.args["path"].as_str().unwrap_or_default();
    if let Err(error) = capture.report_review_miss(name, low).await {
        tracing::warn!(%error, "could not report missing review artifact");
    }
}

pub(super) async fn handle(
    state: &Arc<Mutex<AppState>>,
    tx: &mpsc::UnboundedSender<String>,
    method: &str,
    params: Value,
) -> Result<Value, JsonRpcError> {
    let request = query::Request::parse(method, params)
        .map_err(|_| rpc_err(1002, "Invalid session artifact query", "INVALID_PARAMS"))?;
    {
        let current = state.lock().await;
        // Usage is also needed for the purge dialog after trash, when
        // ordinary live-session lookups no longer resolve the session.
        if !matches!(request, query::Request::Usage(_))
            && remote_tools::session_remote_workspace(&current, request.session())?.is_some()
        {
            return Err(rpc_err(
                1002,
                "Remote session artifacts unavailable",
                "CAPABILITY_UNAVAILABLE",
            ));
        }
    }
    let state = state.clone();
    let cleared = match &request {
        query::Request::Clear(id, revision) => Some((id.clone(), revision + 1)),
        _ => None,
    };
    let result = tokio::task::spawn_blocking(move || request.execute(&state))
        .await
        .map_err(|_| rpc_err(1000, "Session artifact query interrupted", "INTERNAL"))?
        .map_err(|_| rpc_err(1000, "Session artifact query failed", "INTERNAL"))?;
    if let Some((id, revision)) = cleared {
        if result["cleared"] == true {
            send_notification(
                tx,
                "sessionArtifacts.changed",
                json!({"sessionId":id,"revision":revision}),
            );
        }
    }
    Ok(result)
}

#[cfg(test)]
#[tokio::test]
async fn snapshot_finalization_failure_and_full_disk_report_omissions_without_failing_writes() {
    use crate::workspace::ContainedRoots;
    let data = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let app = AppState::open(data.path()).unwrap();
    let session = sessions::create_session(&app.db, None, None, None, None, None)
        .unwrap()
        .id;
    let turn = sessions::begin_turn(&app.db, &session, None, None).unwrap();
    let user = serde_json::from_value(json!({
        "id":"prompt","role":"user","content":"deliver","createdAt":"2026-12-20T00:00:00Z"
    }))
    .unwrap();
    sessions::append_message(&app.db, &session, &user, Some(&turn)).unwrap();
    let state = Arc::new(Mutex::new(app));
    let (tx, mut rx) = mpsc::unbounded_channel();
    for name in ["final.txt", "full.txt", "fresh.txt"] {
        let request: ToolsExecuteParams = serde_json::from_value(json!({
            "sessionId":session,"turnId":turn,"mode":"agent","toolName":"Write","toolCallId":name,
            "args":{"path":name,"content":"written"}
        }))
        .unwrap();
        let capture = bind_capture(&state, data.path(), &request, &tx, true, true).await;
        let pending = if name == "full.txt" {
            Err(std::io::Error::from(std::io::ErrorKind::StorageFull).into())
        } else {
            review::prepare_change(
                data.path(),
                &session,
                name,
                Some(project.path()),
                &ContainedRoots::scratch_only(None),
                "Write",
                &request.args,
                false,
            )
        };
        let mut result =
            tools::execute_tool(Some(project.path()), None, "Write", &request.args, 5000).await;
        if name == "final.txt" {
            // Break only the metadata publication, after the actual tool write.
            let dir = data.path().join("review-changes").join(&session);
            std::fs::rename(&dir, dir.with_extension("detached")).unwrap();
        }
        finalize_review(capture, &request, pending, &mut result)
            .await
            .unwrap();
        assert!(result.ok, "{result:?}");
        assert_eq!(
            std::fs::read_to_string(project.path().join(name)).unwrap(),
            "written"
        );
        let usage =
            query::Request::parse("sessionArtifacts.usage", json!({"sessionId":session})).unwrap();
        let current = state.clone();
        let usage = tokio::task::spawn_blocking(move || usage.execute(&current))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(usage["paused"], name == "full.txt");
        if name == "fresh.txt" {
            assert_eq!(usage["count"], 1);
            assert!(result.content["artifactError"].is_null());
        } else {
            assert_eq!(
                result.content["artifactError"]["code"],
                "ARTIFACT_UNAVAILABLE"
            );
            assert_eq!(usage["count"], 0);
            assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(|line| {
                let event: Value = serde_json::from_str(&line).unwrap();
                event["method"] == "sessionArtifacts.missed"
                    && event["params"]
                        == json!({"sessionId":session,"missed":[name],"paused":name=="full.txt"})
            }));
        }
    }
}
