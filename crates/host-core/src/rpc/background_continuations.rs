//! Main-only control plane. Never add these methods to the model proxy allowlist.
use super::*;
use crate::background_tasks::{
    continuations::{self, ContinuationState},
    jobs,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    session_id: Option<String>,
    id: Option<String>,
    turn_id: Option<String>,
}

pub(super) async fn handle(
    state: Arc<Mutex<AppState>>,
    method: &str,
    params: Value,
) -> Result<Value, JsonRpcError> {
    let request: Request = serde_json::from_value(params)
        .map_err(|e| rpc_err(1002, e.to_string(), "INVALID_PARAMS"))?;
    let mut st = state.lock().await;
    if method == "backgroundContinuations.cancel" {
        if request.id.is_none() && request.session_id.is_none() {
            return Err(rpc_err(1002, "id or sessionId required", "INVALID_PARAMS"));
        }
        st.cancel_continuations(
            request.session_id.as_deref(),
            request.turn_id.as_deref(),
            request.id.as_deref(),
        )
        .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
        return Ok(json!({"ok": true}));
    }
    if !continuations::enabled(&st).map_err(|e| rpc_err(1000, e, "INTERNAL"))? {
        st.cancel_continuations(None, None, None)
            .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
    }
    // Explicit cancellation and a disabled setting win. A source turn that
    // stops, errors, or is interrupted does not: its settled result is still
    // delivered once, and a manual process stop is reported as stopped.
    let mut pending: Vec<_> = st
        .background_tasks
        .continuations
        .iter()
        .filter(|(_, entry)| entry.state == ContinuationState::Pending)
        .map(|(id, entry)| {
            (
                id.clone(),
                entry.source_turn_id.clone(),
                entry.request_id.clone(),
            )
        })
        .collect();
    pending.sort_by_key(|(id, _, _)| {
        st.background_tasks
            .tasks
            .get(id)
            .map(|task| task.started_at)
    });
    let mut ready = Vec::new();
    let mut waiting = Vec::new();
    for (id, source_turn, request_id) in pending {
        let Some(task) = st.background_tasks.tasks.get(&id).cloned() else {
            continue;
        };
        let source_status = continuations::turn_status(&st, &task.session_id, &source_turn)
            .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
        let policy = sessions::tool_policy(&st.db, &task.session_id)
            .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
        if policy != Some(sessions::ToolPolicy::Agent)
            || !continuations::agent_session(&st, &task.session_id)
                .map_err(|e| rpc_err(1000, e, "INTERNAL"))?
            || source_status.is_none()
        {
            st.cancel_continuations(None, None, Some(&id))
                .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
            continue;
        }
        let identity = json!({
            "id": id,
            "sessionId": task.session_id,
            "sourceTurnId": source_turn,
            "requestId": request_id,
        });
        if source_status.as_deref() == Some("running") || task.settled.borrow().is_none() {
            waiting.push(identity);
            continue;
        }
        let snapshot = jobs::snapshot(&task, false).await;
        let mut item = identity;
        item["state"] = snapshot["state"].clone();
        item["exitCode"] = snapshot["exitCode"].clone();
        ready.push(item);
    }
    if method == "backgroundContinuations.list" {
        return Ok(json!({"tasks": ready, "pending": waiting}));
    }
    let session_id = request
        .session_id
        .as_deref()
        .ok_or_else(|| rpc_err(1002, "sessionId required", "INVALID_PARAMS"))?;
    let id = request
        .id
        .as_deref()
        .ok_or_else(|| rpc_err(1002, "id required", "INVALID_PARAMS"))?;
    let task = jobs::find(&st.background_tasks, session_id, id)
        .ok_or_else(|| rpc_err(1007, "task not found", "NOT_FOUND"))?;
    let current = st
        .background_tasks
        .continuations
        .get(id)
        .map(|entry| entry.state);
    match method {
        "backgroundContinuations.consume" => {
            if task.settled.borrow().is_some() && current == Some(ContinuationState::Pending) {
                st.finish_continuation(id, ContinuationState::Consumed)
                    .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
            }
            Ok(json!({"ok": true}))
        }
        "backgroundContinuations.claim" => {
            let turn_id = request
                .turn_id
                .as_deref()
                .ok_or_else(|| rpc_err(1002, "turnId required", "INVALID_PARAMS"))?;
            if !ready.iter().any(|entry| entry["id"] == id)
                || current != Some(ContinuationState::Pending)
                || continuations::turn_status(&st, session_id, turn_id)
                    .map_err(|e| rpc_err(1000, e, "INTERNAL"))?
                    .as_deref()
                    != Some("running")
            {
                return Err(rpc_err(
                    1001,
                    "continuation no longer available",
                    "PERMISSION_DENIED",
                ));
            }
            // One-shot claim immediately before sidecar dispatch. Ambiguous
            // failures are never automatically retried into duplicate turns.
            st.finish_continuation(id, ContinuationState::Started)
                .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
            Ok(jobs::snapshot(&task, true).await)
        }
        "backgroundContinuations.fail" => {
            if matches!(
                current,
                Some(ContinuationState::Pending | ContinuationState::Started)
            ) {
                st.finish_continuation(id, ContinuationState::Failed)
                    .map_err(|e| rpc_err(1000, e, "INTERNAL"))?;
            }
            Ok(json!({"ok": true}))
        }
        _ => Err(rpc_err(-32601, "method not found", "METHOD_NOT_FOUND")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::background_tasks;
    async fn fixture(enabled: bool) -> (tempfile::TempDir, Arc<Mutex<AppState>>, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let st = AppState::open(dir.path()).unwrap();
        st.db
            .set_setting("app", &json!({"backgroundJobContinuationEnabled": enabled}))
            .unwrap();
        let session =
            sessions::create_session(&st.db, Some("continuation".into()), None, None, None, None)
                .unwrap()
                .id;
        let turn = sessions::begin_turn(&st.db, &session, None, None).unwrap();
        (dir, Arc::new(Mutex::new(st)), session, turn)
    }
    async fn spawn(
        state: &Mutex<AppState>,
        dir: &Path,
        session: &str,
        turn: &str,
    ) -> Result<String, (String, String)> {
        let command = if cfg!(windows) {
            "[Console]::Out.Write('final-output'); [Console]::Error.Write('final-error'); exit 7"
        } else {
            "printf final-output; printf final-error >&2; exit 7"
        };
        spawn_command(state, dir, session, turn, command).await
    }

    async fn spawn_command(
        state: &Mutex<AppState>,
        dir: &Path,
        session: &str,
        turn: &str,
        command: &str,
    ) -> Result<String, (String, String)> {
        let shell = tools::shell::default_shell_id();
        let config = background_tasks::tests::resolve_runner_config(shell, command, dir, None)?;
        background_tasks::spawn_background_task_with_continuation(
            state,
            session,
            command,
            shell,
            &config,
            None,
            (Some(turn), None),
        )
        .await
    }
    async fn settle(state: &Mutex<AppState>, session: &str, id: &str) {
        let task = jobs::find(&state.lock().await.background_tasks, session, id).unwrap();
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                jobs::wait(&task, 1000).await;
                if jobs::snapshot(&task, false).await["state"] != "running" {
                    break;
                }
            }
        })
        .await
        .unwrap();
    }
    async fn end(state: &Mutex<AppState>, turn: &str, reason: &str) {
        sessions::end_turn(&state.lock().await.db, turn, reason, None, None, false).unwrap();
    }
    async fn claim_once(state: &Arc<Mutex<AppState>>, session: &str, id: &str) -> Value {
        let next = sessions::begin_turn(&state.lock().await.db, session, None, None).unwrap();
        let args = json!({"sessionId":session,"id":id,"turnId":next});
        let result = handle(state.clone(), "backgroundContinuations.claim", args.clone())
            .await
            .unwrap();
        assert!(handle(state.clone(), "backgroundContinuations.claim", args)
            .await
            .is_err());
        result
    }

    #[tokio::test]
    async fn restart_recovers_only_unclaimed_results_in_the_original_session() {
        let (dir, state, session, turn) = fixture(true).await;
        let id = spawn(&state, dir.path(), &session, &turn).await.unwrap();
        settle(&state, &session, &id).await;
        let running = "unfinished";
        state
            .lock()
            .await
            .db
            .conn()
            .execute(
                "INSERT INTO pending_background_results(id,session_id,source_turn_id,request_id)
             VALUES (?1,?2,?3,?3)",
                rusqlite::params![running, session, turn],
            )
            .unwrap();
        // A crash can leave the source turn running in the database.
        drop(state);
        let state = Arc::new(Mutex::new(AppState::open(dir.path()).unwrap()));
        assert!(!state
            .lock()
            .await
            .background_tasks
            .tasks
            .contains_key(running));
        for _ in 0..2 {
            let list = handle(state.clone(), "backgroundContinuations.list", json!({}))
                .await
                .unwrap();
            assert_eq!(list["tasks"][0]["id"], id);
            assert_eq!(list["tasks"][0]["sessionId"], session);
        }
        let result = claim_once(&state, &session, &id).await;
        assert_eq!(result["stdout"], "final-output");
        assert_eq!(result["exitCode"], 7);
        drop(state);
        let state = Arc::new(Mutex::new(AppState::open(dir.path()).unwrap()));
        assert_eq!(
            handle(state, "backgroundContinuations.list", json!({}))
                .await
                .unwrap()["tasks"],
            json!([])
        );
    }

    #[tokio::test]
    async fn disabled_registration_is_rejected() {
        let (dir, state, session, turn) = fixture(false).await;
        assert_eq!(
            spawn(&state, dir.path(), &session, &turn)
                .await
                .unwrap_err()
                .0,
            "PERMISSION_DENIED"
        );
        assert!(state.lock().await.background_tasks.tasks.is_empty());
    }
    #[tokio::test]
    async fn completion_waits_for_source_turn_and_claims_original_output_once() {
        let (dir, state, session, turn) = fixture(true).await;
        let id = spawn(&state, dir.path(), &session, &turn).await.unwrap();
        settle(&state, &session, &id).await;
        let waiting = handle(state.clone(), "backgroundContinuations.list", json!({}))
            .await
            .unwrap();
        assert_eq!(waiting["tasks"], json!([]));
        assert_eq!(waiting["pending"][0]["sessionId"], session);
        assert_eq!(waiting["pending"][0]["id"], id);
        end(&state, &turn, "completed").await;
        assert_eq!(
            handle(state.clone(), "backgroundContinuations.list", json!({}))
                .await
                .unwrap()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let result = claim_once(&state, &session, &id).await;
        assert_eq!(result["stdout"], "final-output");
        assert!(result["stderr"].as_str().unwrap().contains("final-error"));
        assert_eq!(result["exitCode"], 7);
    }
    #[tokio::test]
    async fn consumed_cancelled_and_disabled_never_resume() {
        for scenario in ["consumed", "cancelled", "disabled"] {
            let (dir, state, session, turn) = fixture(true).await;
            let id = spawn(&state, dir.path(), &session, &turn).await.unwrap();
            settle(&state, &session, &id).await;
            if scenario == "consumed" {
                handle(
                    state.clone(),
                    "backgroundContinuations.consume",
                    json!({"sessionId":session,"id":id}),
                )
                .await
                .unwrap();
            } else if scenario == "cancelled" {
                handle(
                    state.clone(),
                    "backgroundContinuations.cancel",
                    json!({"sessionId":session,"id":id}),
                )
                .await
                .unwrap();
            } else if scenario == "disabled" {
                state
                    .lock()
                    .await
                    .db
                    .set_setting("app", &json!({"backgroundJobContinuationEnabled":false}))
                    .unwrap();
            }
            end(&state, &turn, "completed").await;
            assert_eq!(
                handle(state.clone(), "backgroundContinuations.list", json!({}))
                    .await
                    .unwrap()["tasks"],
                json!([]),
                "{scenario}"
            );
            // Revocation never discards the original result.
            let task = jobs::find(&state.lock().await.background_tasks, &session, &id).unwrap();
            assert_eq!(jobs::snapshot(&task, true).await["exitCode"], 7);
            drop(state);
            let reopened = Arc::new(Mutex::new(AppState::open(dir.path()).unwrap()));
            assert!(
                reopened
                    .lock()
                    .await
                    .background_tasks
                    .continuations
                    .is_empty(),
                "{scenario}"
            );
        }
    }
    #[tokio::test]
    async fn an_aborted_source_turn_delivers_the_settled_result_once() {
        let (dir, state, session, turn) = fixture(true).await;
        let id = spawn(&state, dir.path(), &session, &turn).await.unwrap();
        end(&state, &turn, "aborted").await;
        settle(&state, &session, &id).await;
        let listed = handle(state.clone(), "backgroundContinuations.list", json!({}))
            .await
            .unwrap();
        assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(listed["tasks"][0]["sessionId"], session);
        assert_eq!(listed["tasks"][0]["state"], "failed");
        assert_eq!(listed["tasks"][0]["exitCode"], 7);
        let duplicate = handle(state.clone(), "backgroundContinuations.list", json!({}))
            .await
            .unwrap();
        assert_eq!(duplicate["tasks"].as_array().unwrap().len(), 1);
        let result = claim_once(&state, &session, &id).await;
        assert_eq!(result["exitCode"], 7);
        assert_eq!(result["state"], "failed");
        assert_eq!(
            handle(state.clone(), "backgroundContinuations.list", json!({}))
                .await
                .unwrap()["tasks"],
            json!([])
        );
    }
    #[tokio::test]
    async fn manual_stop_reports_stopped_instead_of_dropping_the_result() {
        for method in ["backgroundTasks.stop", "backgroundJobs.stop"] {
            let (dir, state, session, turn) = fixture(true).await;
            let command = if cfg!(windows) {
                "Start-Sleep -Seconds 30"
            } else {
                "sleep 30"
            };
            let id = spawn_command(&state, dir.path(), &session, &turn, command)
                .await
                .unwrap();
            state.lock().await.handshook = true;
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            let params = if method == "backgroundJobs.stop" {
                json!({"id": id, "sessionId": session})
            } else {
                json!({"id": id})
            };
            crate::rpc::handle_request(state.clone(), method, params, tx)
                .await
                .unwrap();
            settle(&state, &session, &id).await;
            end(&state, &turn, "completed").await;
            let listed = handle(state.clone(), "backgroundContinuations.list", json!({}))
                .await
                .unwrap();
            assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);
            assert_eq!(listed["tasks"][0]["state"], "stopped");
            assert_eq!(
                state.lock().await.background_tasks.continuations[&id].state,
                ContinuationState::Pending
            );
            let result = claim_once(&state, &session, &id).await;
            assert_eq!(result["state"], "stopped");
        }
    }
    #[tokio::test]
    async fn a_clean_exit_is_reported_as_exited_with_code_zero() {
        let (dir, state, session, turn) = fixture(true).await;
        let command = "exit 0";
        let id = spawn_command(&state, dir.path(), &session, &turn, command)
            .await
            .unwrap();
        settle(&state, &session, &id).await;
        end(&state, &turn, "completed").await;
        let listed = handle(state.clone(), "backgroundContinuations.list", json!({}))
            .await
            .unwrap();
        assert_eq!(listed["tasks"][0]["state"], "exited");
        assert_eq!(listed["tasks"][0]["exitCode"], 0);
    }
    #[tokio::test]
    async fn the_sixty_fifth_pending_continuation_is_refused_and_not_started() {
        let (dir, state, session, turn) = fixture(true).await;
        {
            let mut st = state.lock().await;
            for index in 0..64 {
                st.background_tasks.continuations.insert(
                    format!("pending-{index}"),
                    continuations::Continuation {
                        source_turn_id: turn.clone(),
                        request_id: turn.clone(),
                        state: ContinuationState::Pending,
                    },
                );
            }
        }
        let error = spawn(&state, dir.path(), &session, &turn)
            .await
            .unwrap_err();
        assert_eq!(error.0, "TOOL_FAILED");
        assert!(error
            .1
            .contains("Too many pending background continuations"));
        assert!(state.lock().await.background_tasks.tasks.is_empty());
    }
    #[tokio::test]
    async fn another_session_cannot_claim_or_consume_the_result() {
        let (dir, state, session, turn) = fixture(true).await;
        let id = spawn(&state, dir.path(), &session, &turn).await.unwrap();
        settle(&state, &session, &id).await;
        for method in [
            "backgroundContinuations.claim",
            "backgroundContinuations.consume",
        ] {
            assert!(handle(
                state.clone(),
                method,
                json!({"sessionId":"other","id":id,"turnId":turn})
            )
            .await
            .is_err());
        }
        assert_eq!(
            state.lock().await.background_tasks.continuations[&id].state,
            ContinuationState::Pending
        );
    }
}
