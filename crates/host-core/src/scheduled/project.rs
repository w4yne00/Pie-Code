use crate::db::{normalize_project_path, now_ms, Database};
use anyhow::Result;

/// The normal task projection resolves live symlinks. Removal needs the
/// workspace identity recorded when the task was bound instead.
pub fn bound_tasks(db: &Database, path: &str) -> Result<Vec<String>> {
    let mut stmt = db
        .conn()
        .prepare("SELECT id, config_json FROM scheduled_tasks")?;
    let mut rows = stmt.query([])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        let config = super::config_json_value(&row.get::<_, String>(1)?);
        if config
            .get("workspacePath")
            .and_then(|v| v.as_str())
            .and_then(normalize_project_path)
            .as_deref()
            == Some(path)
        {
            ids.push(row.get(0)?);
        }
    }
    Ok(ids)
}

/// Admission owns a task before its session has opened a turn.
pub fn has_running_tasks(db: &Database, ids: &[String]) -> Result<bool> {
    for id in ids {
        if super::automation::running(db, id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Keep definitions and history, but require explicit user action to run again.
pub fn pause(transaction: &rusqlite::Transaction<'_>, ids: &[String]) -> Result<()> {
    for id in ids {
        transaction.execute(
            "UPDATE scheduled_tasks SET enabled = 0, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now_ms(), id],
        )?;
    }
    Ok(())
}
