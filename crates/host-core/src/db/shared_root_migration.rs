use super::{create_migration_backup, Connection, Context, Path, Result};

/// The JSON records can now contain shared grants. Builds that do not know
/// about them must refuse the database instead of treating the roots as external.
pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 37)?;
    let tx = conn.unchecked_transaction()?;
    tx.pragma_update(None, "user_version", 38)?;
    tx.commit()
        .with_context(|| format!("commit schema v38; backup {}", backup.display()))?;
    Ok(())
}

#[test]
fn shared_roots_upgrade_v37_without_granting_existing_folders() {
    use crate::db::{migration_backup_path, Database, SCHEMA_VERSION};

    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("pi.sqlite");
    let folders = ["primary", "secondary"].map(|name| {
        let folder = temp.path().join(name);
        std::fs::create_dir(&folder).unwrap();
        folder
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned()
    });
    let db = Database::open(&path).unwrap();
    let before = db.create_project_group("Existing", &folders).unwrap();
    db.conn().pragma_update(None, "user_version", 37).unwrap();
    drop(db);

    let db = Database::open(&path).unwrap();
    let groups = db.list_project_groups().unwrap();
    assert_eq!(groups[0].id, before.id);
    assert_eq!(groups[0].roots[1].path, folders[1]);
    assert!(groups[0].shared_roots.is_empty());
    let version = |conn: &Connection| {
        conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .unwrap()
    };
    assert_eq!(version(db.conn()), SCHEMA_VERSION);
    let backup = Connection::open(migration_backup_path(&path, 37)).unwrap();
    assert_eq!(version(&backup), 37);
}
