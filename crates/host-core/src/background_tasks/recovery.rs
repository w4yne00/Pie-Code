//! Persist only opt-in results. A supervisor may finish after cancellation:
//! updating the original row can never recreate a withdrawn intent.
use super::*;
use crate::db::Database;
use rusqlite::{params, Connection, OpenFlags};
use std::path::PathBuf;

#[derive(Serialize, Deserialize)]
struct SettledResult {
    command: String,
    command_shell_id: String,
    elapsed: Duration,
    shared: TaskShared,
    stopped: bool,
}

pub(super) fn register(
    db: &Database,
    id: &str,
    session: &str,
    source: &str,
    request: &str,
) -> anyhow::Result<PathBuf> {
    let path = db
        .conn()
        .path()
        .ok_or_else(|| anyhow::anyhow!("missing Host database path"))?;
    db.conn().execute(
        "INSERT INTO pending_background_results(id,session_id,source_turn_id,request_id)
         VALUES (?1,?2,?3,?4)",
        params![id, session, source, request],
    )?;
    Ok(PathBuf::from(path))
}

pub(super) async fn save(
    path: PathBuf,
    task: &BackgroundTask,
    shared: &TaskShared,
    elapsed: Duration,
) -> anyhow::Result<()> {
    let result = serde_json::to_string(&SettledResult {
        command: task.command.clone(),
        command_shell_id: task.command_shell_id.clone(),
        elapsed,
        shared: shared.clone(),
        stopped: *task.stop.borrow(),
    })?;
    let id = task.id.clone();
    tokio::task::spawn_blocking(move || {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        conn.execute(
            "UPDATE pending_background_results SET result = ?1 WHERE id = ?2",
            params![result, id],
        )
    })
    .await??;
    Ok(())
}

pub(super) fn withdraw(db: &Database, id: &str) -> Result<(), String> {
    db.conn()
        .execute("DELETE FROM pending_background_results WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

impl BackgroundTaskRegistry {
    pub(crate) fn recover(db: &Database) -> anyhow::Result<Self> {
        let mut registry = Self::default();
        // A dead supervisor cannot publish a trustworthy exit code or output.
        db.conn().execute(
            "DELETE FROM pending_background_results WHERE result IS NULL",
            [],
        )?;
        let mut stmt = db.conn().prepare(
            "SELECT id, session_id, source_turn_id, request_id, result
             FROM pending_background_results ORDER BY rowid",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let encoded = row.get_ref(4)?.as_bytes()?;
            let SettledResult {
                command,
                command_shell_id,
                elapsed,
                shared,
                stopped,
            } = match serde_json::from_slice::<SettledResult>(encoded) {
                Ok(result) if result.shared.state != BackgroundTaskState::Running => result,
                _ => {
                    tracing::error!(%id, "skipping unreadable pending background result");
                    continue;
                }
            };
            let task = BackgroundTask {
                id: id.clone(),
                session_id: row.get(1)?,
                command,
                command_shell_id,
                started_at: Instant::now(),
                shared: Arc::new(Mutex::new(shared)),
                stop: watch::channel(stopped).0,
                settled: watch::channel(Some(elapsed)).0,
            };
            registry.tasks.insert(id.clone(), task);
            registry.order.push(id.clone());
            registry.continuations.insert(
                id,
                continuations::Continuation {
                    source_turn_id: row.get(2)?,
                    request_id: row.get(3)?,
                    state: continuations::ContinuationState::Pending,
                },
            );
        }
        Ok(registry)
    }
}
