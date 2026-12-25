use super::{plan_rpc_err, remote_tools, rpc_err, JsonRpcError};
use crate::{sessions, state::AppState};
use serde_json::{json, Value};
use tokio::sync::Mutex;

#[cfg(test)]
mod model_configuration_tests;

pub(super) async fn configure_model(
    state: &Mutex<AppState>,
    params: Value,
) -> Result<Value, JsonRpcError> {
    if params.as_object().is_none_or(|p| {
        p.keys().any(|key| {
            !matches!(
                key.as_str(),
                "id" | "providerId" | "modelId" | "thinkingLevel" | "turnId" | "executionId"
            )
        })
    }) {
        return Err(rpc_err(
            1002,
            "model-only configuration required",
            "INVALID_PARAMS",
        ));
    }
    let required = |key: &str| {
        params
            .get(key)
            .and_then(Value::as_str)
            .filter(|v| !v.trim().is_empty())
            .ok_or_else(|| rpc_err(1002, format!("{key} required"), "INVALID_PARAMS"))
    };
    let id = required("id")?;
    let provider = required("providerId")?;
    let model = required("modelId")?;
    let thinking = required("thinkingLevel")?;
    let turn = params.get("turnId").and_then(Value::as_str);
    let st = state.lock().await;
    let claim = params
        .get("executionId")
        .and_then(Value::as_str)
        .and_then(|execution| {
            st.model_execution_turns
                .get(execution)
                .map(|turn| (execution, turn.as_str()))
        });
    let session = sessions::configure_model(&st.db, id, provider, model, thinking, turn, claim)
        .map_err(|e| {
            let message = e.to_string();
            if message.starts_with("PLAN_") {
                plan_rpc_err(message)
            } else {
                rpc_err(1002, message, "INVALID_PARAMS")
            }
        })?
        .ok_or_else(|| rpc_err(1007, "session not found", "NOT_FOUND"))?;
    Ok(json!({ "session": remote_tools::decorate_session(&st.db,
        serde_json::to_value(session).map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?)? }))
}
