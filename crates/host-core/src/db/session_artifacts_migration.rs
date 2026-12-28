use super::{create_migration_backup, Connection, Context, Path, Result};

const SCHEMA: &str = r#"
-- Existing sessions deliberately have no row. Never scan or rewrite transcripts.
CREATE TABLE IF NOT EXISTS session_artifact_state (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    missed TEXT NOT NULL DEFAULT '[]'
);
CREATE TRIGGER IF NOT EXISTS session_artifact_enroll AFTER INSERT ON sessions
BEGIN
    INSERT INTO session_artifact_state(session_id) VALUES(new.id);
END;
-- Numbers belong to requests, including empty rounds. Rewrites replace the
-- current messages index but must never reuse a discarded request's number.
CREATE TABLE IF NOT EXISTS session_artifact_rounds (
    session_id TEXT NOT NULL REFERENCES session_artifact_state(session_id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    PRIMARY KEY(session_id, message_id),
    UNIQUE(session_id, number)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS session_artifact_objects (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    object_id TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size >= 0),
    PRIMARY KEY(session_id, digest)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS session_artifact_versions (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    admission_turn_id TEXT NOT NULL,
    origin_message TEXT NOT NULL,
    origin_number INTEGER NOT NULL,
    tool_call_id TEXT NOT NULL,
    execution_id TEXT NOT NULL,
    job_id TEXT,
    source TEXT NOT NULL CHECK(source IN ('native','managed-output','declared')),
    path TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK(outcome IN ('completed','failed','stopped')),
    digest TEXT,
    size INTEGER NOT NULL CHECK(size >= 0),
    unavailable TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY(session_id, digest) REFERENCES session_artifact_objects(session_id, digest),
    UNIQUE(session_id, execution_id, path),
    UNIQUE(session_id, admission_turn_id, tool_call_id, source, path)
);
CREATE INDEX IF NOT EXISTS idx_session_artifact_recent
    ON session_artifact_versions(session_id, revision DESC);
CREATE INDEX IF NOT EXISTS idx_session_artifact_turn
    ON session_artifact_versions(turn_id, session_id);
CREATE INDEX IF NOT EXISTS idx_session_artifact_digest
    ON session_artifact_versions(session_id, digest);
"#;

pub(super) fn initialize(transaction: &rusqlite::Transaction<'_>) -> Result<()> {
    let has_round: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('messages') WHERE name='user_round')",
        [],
        |row| row.get(0),
    )?;
    if !has_round {
        transaction.execute_batch(
            "ALTER TABLE messages ADD COLUMN user_round INTEGER CHECK(user_round IN (0,1))",
        )?;
    }
    transaction.execute_batch(SCHEMA)?;
    transaction.execute_batch("CREATE INDEX IF NOT EXISTS idx_messages_round ON messages(session_id,user_round,seq) WHERE role='user'")?;
    Ok(())
}

pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 34)?;
    let transaction = conn.unchecked_transaction()?;
    initialize(&transaction)?;
    transaction.pragma_update(None, "user_version", 35)?;
    transaction.commit().with_context(|| {
        format!(
            "commit session artifact migration; backup {} remains",
            backup.display()
        )
    })
}
