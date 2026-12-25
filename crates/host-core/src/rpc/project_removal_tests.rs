use super::*;
use std::fs;

#[tokio::test]
async fn projects_remove_ignores_only_tombstoned_turns_and_preserves_sibling() {
    let data = tempfile::tempdir().unwrap();
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let mut app = AppState::open(data.path()).unwrap();
    app.handshook = true;
    let paths = [a.path(), b.path()].map(|p| {
        fs::write(p.join("source"), "keep").unwrap();
        p.canonicalize().unwrap().to_string_lossy().into_owned()
    });
    app.db.create_project_group("Pair", &paths).unwrap();
    let [old, live] = paths.clone().map(|path| {
        sessions::create_session_with_options(
            &app.db,
            sessions::SessionCreateOptions {
                project_path: Some(path),
                ..Default::default()
            },
        )
        .unwrap()
        .id
    });
    let state = Arc::new(Mutex::new(app));
    for id in [&old, &live] {
        handle_request(
            state.clone(),
            "session.beginTurn",
            json!({ "sessionId": id }),
            mpsc::unbounded_channel().0,
        )
        .await
        .unwrap();
    }
    state
        .lock()
        .await
        .db
        .conn()
        .execute("UPDATE sessions SET deleted_at=1 WHERE id=?1", [&old])
        .unwrap();
    let removed = handle_request(
        state.clone(),
        "projects.remove",
        json!({ "path": format!("{}/./", paths[0]) }),
        mpsc::unbounded_channel().0,
    )
    .await
    .unwrap();
    assert_eq!(removed["removedSessionIds"], json!([old]));
    assert_eq!(removed["removedPath"], paths[0]);
    let app = state.lock().await;
    assert!(sessions::session_has_running_turn(&app.db, &live).unwrap());
    assert_eq!(
        app.db.list_project_groups().unwrap()[0].primary_path,
        paths[1]
    );
    assert_eq!(fs::read_to_string(a.path().join("source")).unwrap(), "keep");
    assert_eq!(fs::read_to_string(b.path().join("source")).unwrap(), "keep");
}

#[tokio::test]
async fn projects_remove_moved_root_rolls_back_path_repair_on_failed_preflight() {
    let data = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path().canonicalize().unwrap().join("original");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("source"), "keep").unwrap();
    let path = root.to_string_lossy().into_owned();
    let mut app = AppState::open(data.path()).unwrap();
    app.handshook = true;
    let id = app.db.ensure_project(&path, true).unwrap();
    let moved = workspace.path().join("moved");
    fs::rename(&root, &moved).unwrap();
    let legacy = format!("{path}/");
    app.db
        .conn()
        .execute(
            "UPDATE projects SET path=?1 WHERE id=?2",
            rusqlite::params![legacy, id],
        )
        .unwrap();
    // A malformed persisted group fails validation after path reconciliation.
    app.db
        .kv_set("projectGroups", "broken", &json!({}))
        .unwrap();
    let state = Arc::new(Mutex::new(app));
    let remove = || {
        handle_request(
            state.clone(),
            "projects.remove",
            json!({ "path": path }),
            mpsc::unbounded_channel().0,
        )
    };
    assert_eq!(remove().await.unwrap_err().code, 1000);
    {
        let app = state.lock().await;
        assert_eq!(app.db.project_path(id).unwrap(), Some(legacy));
        app.db.kv_delete("projectGroups", "broken").unwrap();
    }
    assert_eq!(remove().await.unwrap()["removed"], true);
    assert_eq!(fs::read_to_string(moved.join("source")).unwrap(), "keep");
}
