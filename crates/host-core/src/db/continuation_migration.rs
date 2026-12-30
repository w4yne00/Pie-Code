use super::{create_migration_backup, Connection, Context, Path, Result};

pub(super) fn initialize(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pending_background_results (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            source_turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
            request_id TEXT NOT NULL,
            result TEXT
        )",
    )?;
    Ok(())
}

pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 36)?;
    let tx = conn.unchecked_transaction()?;
    initialize(&tx)?;
    tx.pragma_update(None, "user_version", 37)?;
    tx.commit()
        .with_context(|| format!("commit schema v37; backup {}", backup.display()))?;
    Ok(())
}

#[test]
fn upgrades_v36_without_creating_intents() {
    let dir = tempfile::tempdir().unwrap();
    let db = super::Database::open_in_dir(dir.path()).unwrap();
    db.conn()
        .execute_batch("DROP TABLE pending_background_results; PRAGMA user_version = 36;")
        .unwrap();
    drop(db);
    let db = super::Database::open_in_dir(dir.path()).unwrap();
    let count: i64 = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM pending_background_results",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    let version: i64 = db
        .conn()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, super::SCHEMA_VERSION);
}
