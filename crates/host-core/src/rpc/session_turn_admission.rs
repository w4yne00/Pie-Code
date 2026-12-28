//! Turn admission RPC, shared by the desktop and headless runtime adapters.
use super::{rpc_err, session_collaboration_rpc_err, JsonRpcError};
use crate::{db::Database, sessions, state::AppState};
use serde_json::{json, Value};

/// Attach execution ownership only after a real durable turn was admitted.
pub(super) fn begin_owned(st: &mut AppState, params: &Value) -> Result<Value, JsonRpcError> {
    let execution = params.get("executionId").and_then(Value::as_str);
    if let Some(execution) = execution {
        let valid: bool = st
            .db
            .conn()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM plan_approvals WHERE execution_id = ?1
             AND session_id = ?2 AND execution_state = 'running')",
                rusqlite::params![execution, params.get("sessionId").and_then(Value::as_str)],
                |row| row.get(0),
            )
            .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
        if !valid {
            return Err(rpc_err(
                1002,
                "execution is not claimed",
                "PLAN_CONFIGURATION_BLOCKED",
            ));
        }
    }
    let session = params.get("sessionId").and_then(Value::as_str);
    if session
        .and_then(|id| st.delivery_gates.get(id))
        .is_some_and(|gate| gate.try_read().is_err())
    {
        return Err(rpc_err(1008, "Session deletion in progress", "CONFLICT"));
    }
    let owner = match (
        session,
        params.get("continuationRequestId").and_then(Value::as_str),
    ) {
        (Some(session), Some(owner)) if crate::scratch::safe_session_id(owner) => {
            crate::session_artifacts::visible_owner(st.db.conn(), session, owner)
                .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?
                .then_some(owner)
        }
        _ => None,
    };
    let result = begin(&st.db, params)?;
    if let (Some(session), Some(turn)) = (session, result["turnId"].as_str()) {
        if let Some(owner) = owner {
            st.continuation_roots
                .insert((session.to_owned(), turn.to_owned()), owner.to_owned());
        }
        if let Some(execution) = execution {
            st.model_execution_turns.insert(execution, session, turn);
        }
    }
    Ok(result)
}

/// Release only this admitted turn after settlement succeeds, including replays.
pub(super) fn end_owned(st: &mut AppState, params: &Value) -> Result<Value, JsonRpcError> {
    let turn_id = params
        .get("turnId")
        .and_then(Value::as_str)
        .ok_or_else(|| rpc_err(1002, "turnId required", "INVALID_PARAMS"))?;
    let status = params
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("completed");
    let result = sessions::end_turn_settling(
        &st.db,
        turn_id,
        status,
        params.get("errorCode").and_then(Value::as_str),
        params.get("usage"),
        params
            .get("createNotification")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        params
            .get("recoverInflight")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    )
    .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    st.model_execution_turns.release_turn(turn_id);
    st.continuation_roots.retain(|(_, turn), _| turn != turn_id);
    let mut response = json!({ "ok": result.updated });
    if let Some(notification) = result.notification {
        response["notification"] = json!(notification);
    }
    if let Some(recovered) = result.recovered {
        response["recovered"] = json!(recovered);
    }
    Ok(response)
}

fn begin(db: &Database, params: &Value) -> Result<Value, JsonRpcError> {
    let session_id = params
        .get("sessionId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| rpc_err(1002, "sessionId required", "INVALID_PARAMS"))?;
    if let Some(value) = params.get("revisionOfProposalId") {
        let id = value
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| rpc_err(1002, "proposal id required", "INVALID_PARAMS"))?;
        if !crate::plans::can_begin_revision(db, session_id, id)
            .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?
        {
            return Err(rpc_err(
                1008,
                "session or Plan proposal changed before revision",
                "CONFLICT",
            ));
        }
    }
    if let Some(expected) = params.get("expectedProjectPath").and_then(Value::as_str) {
        let session = sessions::session_summary(db, session_id)
            .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?;
        if session.is_some_and(|session| session.project_path.as_deref() != Some(expected)) {
            return Err(rpc_err(
                1008,
                "session project changed before launch",
                "CONFLICT",
            ));
        }
    }
    let provider = params.get("providerId").and_then(Value::as_str);
    let model = params.get("modelId").and_then(Value::as_str);
    let turn_id = match params.get("sessionMessageId").and_then(Value::as_str) {
        Some(message_id) => {
            crate::session_collaboration::begin_turn(db, session_id, message_id, provider, model)
        }
        None => sessions::begin_turn(db, session_id, provider, model),
    }
    .map_err(session_collaboration_rpc_err)?;
    Ok(json!({ "turnId": turn_id }))
}
