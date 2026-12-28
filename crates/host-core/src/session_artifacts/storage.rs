use super::{session_root, AppState, Capture};
use crate::tools::write_scope;
use anyhow::{ensure, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

#[derive(Clone, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(untagged)]
enum Miss {
    Delivery { name: String, turn: i64 },
    Name(String),
}

#[derive(Default, Clone)]
pub(crate) struct Status {
    revision: i64,
    missed: Vec<Miss>,
    paused: bool,
}

fn status(state: &AppState, id: &str) -> Result<Status> {
    if let Some(value) = state.artifact_warnings.get(id) {
        return Ok(value.clone());
    }
    let row = state
        .db
        .conn()
        .query_row(
            "SELECT revision,missed,paused FROM session_artifact_state WHERE session_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((revision, missed, paused)) = row else {
        return Ok(Status::default());
    };
    Ok(Status {
        revision,
        missed: serde_json::from_str(&missed)?,
        paused,
    })
}

pub(crate) fn revision(state: &AppState, id: &str) -> Result<i64> {
    Ok(status(state, id)?.revision)
}

pub(super) fn usage(state: &AppState, id: &str) -> Result<Value> {
    let current = status(state, id)?;
    let (count, bytes): (i64, i64) = state.db.conn().query_row(
        "SELECT (SELECT count(digest) FROM session_artifact_versions WHERE session_id=?1),
                coalesce(sum(size),0) FROM session_artifact_objects WHERE session_id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let (names, turns): (Vec<_>, Vec<_>) = current
        .missed
        .iter()
        .map(|miss| match miss {
            Miss::Delivery { name, turn } => (name, Some(*turn)),
            Miss::Name(name) => (name, None),
        })
        .unzip();
    let mut usage = json!({"count":count,"bytes":bytes,"revision":current.revision,"missed":names,"paused":current.paused});
    let has_worktree: bool = state.db.conn().query_row(
        "SELECT EXISTS(SELECT 1 FROM worktrees WHERE session_id=?1)",
        [id],
        |r| r.get(0),
    )?;
    if has_worktree {
        usage["hasWorktree"] = json!(true);
    }
    if !turns.is_empty() {
        usage["missedTurns"] = json!(turns);
    }
    Ok(usage)
}

/// Use the same locked project rows as removal, including archived sessions.
/// Hash the identities and revisions so even equal-size replacements invalidate review.
pub(crate) fn project_impact(state: &AppState, path: &str) -> Result<Value> {
    use sha2::{Digest, Sha256};
    let mut stmt = state.db.conn().prepare(
        "SELECT s.id,
            (SELECT count(digest) FROM session_artifact_versions WHERE session_id=s.id),
            (SELECT coalesce(sum(size),0) FROM session_artifact_objects WHERE session_id=s.id)
         FROM sessions s JOIN projects p ON p.id=s.project_id
         WHERE p.path=?1 ORDER BY s.id",
    )?;
    let mut rows = stmt.query([path])?;
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(path)?);
    let (mut sessions, mut count, mut bytes) = (0_i64, 0_i64, 0_i64);
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        digest.update(serde_json::to_vec(&(&id, revision(state, &id)?))?);
        sessions += 1;
        count += row.get::<_, i64>(1)?;
        bytes += row.get::<_, i64>(2)?;
    }
    // Worktrees survive session removal as orphans until reconciliation.
    // Bind the warning to their identities, even when no versions are saved.
    let mut trees = state.db.conn().prepare(
        "SELECT w.id, s.id FROM worktrees w JOIN sessions s ON w.session_id=s.id
         JOIN projects p ON p.id=s.project_id WHERE p.path=?1 ORDER BY w.id",
    )?;
    let mut rows = trees.query([path])?;
    let mut worktrees = 0_i64;
    while let Some(row) = rows.next()? {
        digest.update(serde_json::to_vec(&(
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
        ))?);
        worktrees += 1;
    }
    Ok(
        json!({"sessionCount":sessions, "worktreeCount":worktrees, "count":count, "bytes":bytes,
        "revision":hex::encode(digest.finalize())}),
    )
}

fn store(conn: &rusqlite::Connection, id: &str, current: &Status) -> Result<()> {
    ensure!(
        conn.execute(
            "UPDATE session_artifact_state SET revision=?2,missed=?3,paused=?4 WHERE session_id=?1",
            params![
                id,
                current.revision,
                serde_json::to_string(&current.missed)?,
                current.paused
            ]
        )? == 1,
        "missing enrollment"
    );
    Ok(())
}

pub(super) fn recorded(state: &AppState, id: &str) -> Result<i64> {
    let mut current = status(state, id)?;
    current.revision += 1;
    current.paused = false;
    store(state.db.conn(), id, &current)?;
    Ok(current.revision)
}

impl Capture {
    pub(super) fn missed(&self, name: &str, low: bool) -> Result<()> {
        self.report_missed(&mut self.state.blocking_lock(), name, low)
    }

    pub(super) fn report_missed(&self, state: &mut AppState, name: &str, low: bool) -> Result<()> {
        let id = &self.session_id;
        if !super::visible_owner(state.db.conn(), id, &self.owner_turn_id)? {
            return Ok(());
        }
        let mut current = status(state, id)?;
        let name = Path::new(name)
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|name| !name.chars().any(char::is_control) && !name.contains('\\'))
            .unwrap_or("PI_OUTPUT_DIR");
        let turn = state
            .db
            .conn()
            .query_row(
                "SELECT r.number FROM messages m JOIN session_artifact_rounds r
                ON r.session_id=m.session_id AND r.message_id=m.id
             WHERE m.session_id=?1 AND m.turn_id=?2 AND m.user_round=1 ORDER BY m.seq LIMIT 1",
                params![id, self.owner_turn_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?;
        let miss = match turn {
            Some(turn) => Miss::Delivery {
                name: name.to_owned(),
                turn,
            },
            None => Miss::Name(name.to_owned()),
        };
        if !current.missed.contains(&miss) {
            current.missed.push(miss);
        } else if !low || current.paused {
            return Ok(());
        }
        current.paused |= low;
        current.revision += 1;
        let revision = current.revision;
        let paused = current.paused;
        // The database itself can be full. Keep the warning visible until the
        // next successful transaction can persist it.
        if let Err(error) = store(state.db.conn(), id, &current) {
            tracing::warn!(%error,"artifact warning pending persistence");
            state.artifact_warnings.insert(id.clone(), current);
        } else {
            state.artifact_warnings.remove(id);
        }
        crate::rpc::send_notification(
            &self.notifications,
            "sessionArtifacts.changed",
            json!({"sessionId":id,"revision":revision}),
        );
        crate::rpc::send_notification(
            &self.notifications,
            "sessionArtifacts.missed",
            json!({"sessionId":id,"missed":[name],"paused":paused}),
        );
        Ok(())
    }
}

pub(super) fn clear(state: &mut AppState, id: &str, expected: i64) -> Result<Value> {
    if state
        .delivery_gates
        .get(id)
        .is_some_and(|gate| gate.try_read().is_err())
        || revision(state, id)? != expected
    {
        return Ok(json!({"cleared":false}));
    }
    let tx = state.db.conn().unchecked_transaction()?;
    let directory = session_root(state.db.data_dir(), id)?.join("objects");
    let ids = {
        let mut stmt =
            tx.prepare("SELECT object_id FROM session_artifact_objects WHERE session_id=?1")?;
        let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    tx.execute(
        "DELETE FROM session_artifact_versions WHERE session_id=?1",
        [id],
    )?;
    tx.execute(
        "DELETE FROM session_artifact_objects WHERE session_id=?1",
        [id],
    )?;
    let changed = tx.execute(
        "UPDATE session_artifact_state SET revision=?2,missed='[]',paused=0 WHERE session_id=?1",
        params![id, expected + 1],
    )?;
    tx.commit()?;
    state.artifact_warnings.remove(id);
    // Limit unlink to committed IDs. A capture may be staging a new file.
    for id in ids {
        let path = directory.join(Uuid::parse_str(&id)?.to_string());
        if let Err(error) = write_scope::discard_artifact_object(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(%error,"artifact cleanup deferred to startup");
            }
        }
    }
    Ok(json!({"cleared":changed==1}))
}

#[cfg(unix)]
fn available(data: &Path) -> std::io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(data.as_os_str().as_bytes())?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and statvfs initializes stat on success.
    if unsafe { libc::statvfs(path.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let stat = unsafe { stat.assume_init() };
    // statvfs field widths differ between Darwin and Linux.
    fn bytes(blocks: impl Into<u64>, size: impl Into<u64>) -> u64 {
        blocks.into().saturating_mul(size.into())
    }
    Ok(bytes(stat.f_bavail, stat.f_frsize))
}

#[cfg(windows)]
fn available(data: &Path) -> std::io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<_> = data.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free = 0;
    // SAFETY: path is terminated, free is writable, and both unused outputs are optional.
    if unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(free)
}

pub(super) fn check_space(data: &Path, size: u64) -> std::io::Result<()> {
    // Leave headroom for SQLite, transcripts and the warning itself.
    let free = available(data)?;
    #[cfg(test)]
    let free = if data.join("simulate-full").exists() {
        0
    } else {
        free
    };
    if free < size.saturating_add(32 * 1024 * 1024) {
        return Err(std::io::ErrorKind::StorageFull.into());
    }
    Ok(())
}
