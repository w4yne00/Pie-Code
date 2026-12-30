//! Continuation intents pin bounded job results until delivery or withdrawal.
use super::*;
use crate::state::AppState;
use rusqlite::OptionalExtension;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ContinuationState {
    Pending,
    Started,
    Consumed,
    Cancelled,
    Failed,
}

#[derive(Debug)]
pub struct Continuation {
    pub source_turn_id: String,
    pub request_id: String,
    pub state: ContinuationState,
}

pub fn enabled(st: &AppState) -> Result<bool, String> {
    Ok(st
        .db
        .get_setting("app")
        .map_err(|e| e.to_string())?
        .and_then(|v| {
            v.get("backgroundJobContinuationEnabled")
                .and_then(serde_json::Value::as_bool)
        })
        == Some(true))
}

pub fn turn_status(
    st: &AppState,
    session_id: &str,
    turn_id: &str,
) -> Result<Option<String>, String> {
    st.db
        .conn()
        .query_row(
            "SELECT status FROM turns WHERE id = ?1 AND session_id = ?2",
            rusqlite::params![turn_id, session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
}

pub fn agent_session(st: &AppState, session_id: &str) -> Result<bool, String> {
    let mode: Option<String> = st
        .db
        .conn()
        .query_row(
            "SELECT mode FROM sessions WHERE id = ?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(mode.as_deref() == Some("agent"))
}

pub fn authorize_registration(
    st: &AppState,
    session_id: &str,
    turn_id: &str,
) -> Result<(), (String, String)> {
    let internal = |e| ("INTERNAL".to_owned(), e);
    if !enabled(st).map_err(internal)? || !agent_session(st, session_id).map_err(internal)? {
        return Err((
            "PERMISSION_DENIED".into(),
            "Background completion continuation is disabled in settings; use TaskWait instead"
                .into(),
        ));
    }
    if turn_status(st, session_id, turn_id)
        .map_err(internal)?
        .as_deref()
        != Some("running")
    {
        return Err((
            "TOOL_ABORTED".into(),
            "The originating turn is no longer running".into(),
        ));
    }
    if st
        .background_tasks
        .continuations
        .values()
        .filter(|entry| entry.state == ContinuationState::Pending)
        .count()
        >= 64
    {
        return Err((
            "TOOL_FAILED".into(),
            "Too many pending background continuations; wait for or cancel an existing one".into(),
        ));
    }
    Ok(())
}

impl AppState {
    pub(crate) fn finish_continuation(
        &mut self,
        id: &str,
        state: ContinuationState,
    ) -> Result<(), String> {
        let entry = self
            .background_tasks
            .continuations
            .get_mut(id)
            .ok_or("missing continuation")?;
        recovery::withdraw(&self.db, id)?;
        entry.state = state;
        bump_change_counter();
        Ok(())
    }

    pub fn cancel_continuations(
        &mut self,
        session_id: Option<&str>,
        source_turn: Option<&str>,
        id: Option<&str>,
    ) -> Result<(), String> {
        let mut ids = Vec::new();
        for (job_id, entry) in &self.background_tasks.continuations {
            if entry.state != ContinuationState::Pending
                || id.is_some_and(|id| id != job_id)
                || source_turn.is_some_and(|turn| turn != entry.source_turn_id)
                || session_id.is_some_and(|session| {
                    self.background_tasks
                        .tasks
                        .get(job_id)
                        .is_none_or(|task| task.session_id != session)
                })
            {
                continue;
            }
            ids.push(job_id.clone());
        }
        if ids.is_empty() {
            return Ok(());
        }
        let tx = self
            .db
            .conn()
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for job_id in &ids {
            recovery::withdraw(&self.db, job_id)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        for id in ids {
            if let Some(entry) = self.background_tasks.continuations.get_mut(&id) {
                entry.state = ContinuationState::Cancelled;
            }
        }
        bump_change_counter();
        Ok(())
    }
}
