use super::*;

impl Fixture {
    async fn usage(&self, id: &str) -> Value {
        self.call("sessionArtifacts.usage", json!({"sessionId":id}))
            .await
    }
    async fn present(&self, id: &str, turn: &str, call: &str, path: &str) -> Value {
        self.call(
            "tools.execute",
            json!({
                "sessionId":id, "turnId":turn, "mode":"agent", "toolName":"Read",
                "toolCallId":call, "args":{"present":true,"path":path}
            }),
        )
        .await
    }
    fn reopen(&mut self) {
        let mut app = AppState::open(self.data.path()).unwrap();
        app.handshook = true;
        self.state = Arc::new(Mutex::new(app));
    }
}

#[tokio::test]
async fn upgrade_does_not_enroll_or_backfill_existing_sessions() {
    let mut fixture = Fixture::new();
    let old = fixture.session(true).await;
    let first = fixture.turn(&old, "legacy").await;
    fixture.end(&first).await;
    fixture
        .state
        .lock()
        .await
        .db
        .conn()
        .execute_batch(
            "DROP TRIGGER session_artifact_enroll; DROP TABLE session_artifact_rounds; DROP TABLE session_artifact_state;
         DROP TABLE session_artifact_versions; DROP TABLE session_artifact_objects;
         DROP INDEX idx_messages_round; ALTER TABLE messages DROP COLUMN user_round;
         PRAGMA user_version=34;",
        )
        .unwrap();
    // Fail the last DDL statement after the column and ledger have been
    // created. A retry must start from an intact v34 transaction boundary.
    {
        let state = fixture.state.lock().await;
        let conn = state.db.conn();
        conn.execute_batch("CREATE TABLE idx_messages_round (fixture INTEGER)")
            .unwrap();
        let path = state.db.data_dir().join("pi.sqlite");
        assert!(crate::db::Database::open(&path).is_err());
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            34
        );
        assert_eq!(
            conn.query_row(
                "SELECT (SELECT count(*) FROM sqlite_master WHERE name='session_artifact_state')
                 + (SELECT count(*) FROM pragma_table_info('messages') WHERE name='user_round')",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        conn.execute_batch("DROP TABLE idx_messages_round").unwrap();
    }
    fixture.reopen();
    let next = fixture.turn(&old, "continued").await;
    fs::write(fixture.project.path().join("a.pdf"), "document").unwrap();
    assert_eq!(
        fixture.present(&old, &next, "old", "a.pdf").await["ok"],
        false
    );
    fixture.end(&next).await;
    let new = fixture.session(true).await;
    fixture.reopen();
    let turn = fixture.turn(&new, "fresh").await;
    assert_eq!(
        fixture.present(&new, &turn, "new", "a.pdf").await["ok"],
        true
    );
    assert_eq!(fixture.usage(&new).await["count"], 1);
    assert_eq!(
        fixture.usage(&old).await,
        json!({"count":0,"bytes":0,"revision":0,"missed":[],"paused":false})
    );
    assert_eq!(fixture.list(&old, None).await["eligible"], false);
    assert_eq!(fixture.list(&new, None).await["eligible"], true);
    assert_eq!(fixture.list(&old, None).await["items"], json!([]));
    let state = fixture.state.lock().await;
    assert!(state
        .db
        .conn()
        .query_row(
            "SELECT user_round IS NULL FROM messages WHERE id='legacy'",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert!(!session_root(fixture.data.path(), &old).unwrap().exists());
}

#[tokio::test]
async fn cleanup_is_revision_checked_and_scoped_to_deduplicated_copies() {
    let fixture = Fixture::new();
    let a = fixture.session(true).await;
    let b = fixture.session(true).await;
    let turn = fixture.turn(&a, "a").await;
    let foreign = fixture.turn(&b, "b").await;
    let file = fixture.project.path().join("report.docx");
    let copy = simple_canonicalize(fixture.project.path())
        .unwrap()
        .join("saved.docx");
    fs::write(&file, b"first").unwrap();
    for (id, t, call) in [
        (&a, &turn, "one"),
        (&a, &turn, "one"),
        (&a, &turn, "two"),
        (&b, &foreign, "one"),
    ] {
        assert_eq!(
            fixture.present(id, t, call, "report.docx").await["ok"],
            true
        );
    }
    let usage = fixture.usage(&a).await;
    assert_eq!(
        usage,
        json!({"count":2,"bytes":5,"revision":2,"missed":[],"paused":false})
    );
    let item = fixture.list(&a, None).await["items"][0].clone();
    let other = fixture.list(&b, None).await["items"][0].clone();
    let mut save = json!({"sessionId":b,"versionId":item["versionId"],"destination":copy});
    assert_eq!(
        fixture
            .call("sessionArtifacts.saveCopy", save.clone())
            .await["unavailable"],
        "notFound"
    );
    assert!(!copy.exists());
    save["sessionId"] = json!(a);
    assert_eq!(
        fixture.call("sessionArtifacts.saveCopy", save).await["saved"],
        true
    );
    fs::write(&file, "second").unwrap();
    fixture.present(&a, &turn, "next", "report.docx").await;
    fixture.end(&turn).await;
    let clear = json!({"sessionId":a,"revision":usage["revision"]});
    assert_eq!(
        fixture.call("sessionArtifacts.clear", clear).await["cleared"],
        false
    );
    assert!(handle_request(
        fixture.state.clone(),
        "session.delete",
        json!({"id":a,"artifactRevision":usage["revision"]}),
        mpsc::unbounded_channel().0
    )
    .await
    .is_err());
    assert_eq!(
        fixture.preview(&a, &item).await["base64"],
        STANDARD.encode("first")
    );
    let current = fixture.usage(&a).await;
    assert_eq!(current["bytes"], 11);
    assert_eq!(
        fixture
            .call(
                "sessionArtifacts.clear",
                json!({"sessionId":a,"revision":current["revision"]})
            )
            .await["cleared"],
        true
    );
    assert_eq!(fixture.usage(&a).await["count"], 0);
    assert_eq!(
        fs::read_dir(
            session_root(fixture.data.path(), &a)
                .unwrap()
                .join("objects")
        )
        .unwrap()
        .count(),
        0
    );
    assert_eq!(fixture.preview(&a, &item).await["unavailable"], "notFound");
    assert_eq!(
        fixture.preview(&b, &other).await["base64"],
        STANDARD.encode("first")
    );
    fixture.end(&foreign).await;
    assert_eq!(
        fixture
            .call("session.delete", json!({"id":b,"artifactRevision":1}))
            .await["ok"],
        true
    );
    assert!(!session_root(fixture.data.path(), &b).unwrap().exists());
    assert_eq!(fs::read(file).unwrap(), b"second");
    assert_eq!(fs::read(copy).unwrap(), b"first");
}

#[tokio::test]
async fn project_removal_requires_the_reviewed_sessions_and_delivery_revisions() {
    let fixture = Fixture::new();
    let path = fixture.project.path();
    let file = path.join("delivery");
    fs::write(&file, "data").unwrap();
    let a = fixture.session(true).await;
    let b = fixture.session(true).await;
    let turn = fixture.turn(&a, "first").await;
    fixture.present(&a, &turn, "one", "delivery").await;
    fixture.end(&turn).await;
    let impact = || fixture.call("projects.removalImpact", json!({"path":path}));
    let original = impact().await;
    assert_eq!(original["sessionCount"], 2);
    assert_eq!(original["count"], 1);
    assert_eq!(original["bytes"], 4);
    let item = fixture.list(&a, None).await["items"][0].clone();
    let turn = fixture.turn(&b, "second").await;
    fixture.present(&b, &turn, "two", "delivery").await;
    fixture.end(&turn).await;
    let refreshed = impact().await;
    assert_eq!(refreshed["count"], 2);
    assert_eq!(refreshed["bytes"], 8);
    fixture.session(true).await;
    for revision in [
        Value::Null,
        original["revision"].clone(),
        refreshed["revision"].clone(),
    ] {
        let error = handle_request(
            fixture.state.clone(),
            "projects.remove",
            json!({"path":path, "historyRevision":revision}),
            mpsc::unbounded_channel().0,
        )
        .await
        .unwrap_err();
        assert_eq!(json!(error)["code"], 1008);
        assert_eq!(
            fixture.preview(&a, &item).await["base64"],
            STANDARD.encode("data")
        );
    }
    let latest = impact().await;
    let result = fixture
        .call(
            "projects.remove",
            json!({"path":path, "historyRevision":latest["revision"]}),
        )
        .await;
    assert_eq!(result["sessionsRemoved"], 3);
    assert_eq!(fs::read(file).unwrap(), b"data");
    assert!(!session_root(fixture.data.path(), &a).unwrap().exists());
    assert!(!session_root(fixture.data.path(), &b).unwrap().exists());
}

#[tokio::test]
async fn isolated_deletion_requires_review_even_without_retained_versions() {
    let fixture = Fixture::new();
    let path = crate::session_worktrees::test_support::init_repo(fixture.project.path());
    let created = fixture
        .call(
            "session.create",
            json!({"projectPath":path,"isolated":true}),
        )
        .await;
    let id = created["session"]["id"].as_str().unwrap();
    let trees = crate::session_worktrees::registry::for_session(&fixture.state.lock().await.db, id)
        .unwrap();
    let file = PathBuf::from(&trees[0].path).join("unmerged");
    fs::write(&file, "keep").unwrap();
    let impact = fixture
        .call("projects.removalImpact", json!({"path":path}))
        .await;
    assert_eq!(impact["worktreeCount"], 1);
    assert_eq!(impact["count"], 0);
    let err = handle_request(
        fixture.state.clone(),
        "projects.remove",
        json!({"path":path}),
        mpsc::unbounded_channel().0,
    )
    .await
    .unwrap_err();
    assert_eq!(json!(err)["code"], 1008);
    let input = json!({"sessionId":id,"scope":"all","pluginId":"pi.test","mode":"purge"});
    assert!(fixture.call("plugin.session.delete", input).await["reviewTitle"].is_string());
    assert_eq!(fixture.usage(id).await["hasWorktree"], true);
    assert_eq!(fs::read(&file).unwrap(), b"keep");
    let removed = fixture
        .call(
            "projects.remove",
            json!({"path":path,"historyRevision":impact["revision"]}),
        )
        .await;
    assert_eq!(removed["sessionsRemoved"], 1);
    assert_eq!(fs::read(path.join("README.md")).unwrap(), b"init\n");
}

#[tokio::test]
async fn plugin_purge_requires_review_even_after_trashing_the_session() {
    let fixture = Fixture::new();
    let id = fixture.session(true).await;
    let turn = fixture.turn(&id, "delivery").await;
    let path = fixture.project.path().join("invoice");
    fs::write(&path, "paid").unwrap();
    fixture.present(&id, &turn, "call", "invoice").await;
    fixture.end(&turn).await;
    let mut input = json!({"sessionId":id, "scope":"all", "pluginId":"pi.test", "mode":"trash"});
    assert_eq!(
        fixture.call("plugin.session.delete", input.clone()).await["deleted"],
        true
    );
    input["mode"] = json!("purge");
    let review = fixture.call("plugin.session.delete", input.clone()).await;
    assert!(review["reviewTitle"].is_string());
    assert_eq!(fixture.usage(&id).await["count"], 1);
    input["artifactRevision"] = json!(1);
    assert_eq!(
        fixture.call("plugin.session.delete", input).await["deleted"],
        true
    );
    assert!(!session_root(fixture.data.path(), &id).unwrap().exists());
    assert_eq!(fs::read(path).unwrap(), b"paid");
}

#[tokio::test]
async fn low_space_pauses_notifies_and_recovers_after_restart_without_losing_versions() {
    let mut fixture = Fixture::new();
    let id = fixture.session(true).await;
    let turn = fixture.turn(&id, "prompt").await;
    let path = fixture.project.path().join("report.xlsx");
    fs::write(&path, "before").unwrap();
    fixture.present(&id, &turn, "before", "report.xlsx").await;
    let item = fixture.list(&id, None).await["items"][0].clone();
    fs::write(&path, "after").unwrap();
    let marker = fixture.data.path().join("simulate-full");
    fs::write(&marker, []).unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let response = handle_request(
        fixture.state.clone(),
        "tools.execute",
        json!({
            "sessionId":id,"turnId":turn,"mode":"agent","toolName":"Read",
            "toolCallId":"after","args":{"path":"report.xlsx","present":true}
        }),
        tx,
    )
    .await
    .unwrap();
    assert_eq!(response["ok"], false);
    let notices: Vec<Value> = std::iter::from_fn(|| rx.try_recv().ok())
        .map(|raw| serde_json::from_str(&raw).unwrap())
        .collect();
    assert!(notices
        .iter()
        .any(|note| note["method"] == "sessionArtifacts.changed"));
    let warning = notices
        .iter()
        .find(|note| note["method"] == "sessionArtifacts.missed")
        .unwrap();
    assert_eq!(
        warning["params"],
        json!({"sessionId":id,"missed":["report.xlsx"],"paused":true})
    );
    fixture.end(&turn).await;
    let orphan = session_root(fixture.data.path(), &id)
        .unwrap()
        .join("objects")
        .join(Uuid::new_v4().to_string());
    fs::write(&orphan, b"partial").unwrap();
    fixture.reopen();
    sweep(&fixture.state.lock().await.db, &HashSet::from([id.clone()]));
    assert!(!orphan.exists());
    assert_eq!(
        fixture.usage(&id).await,
        json!({"count":1,"bytes":6,"revision":2,"missed":["report.xlsx"],"missedTurns":[1],"paused":true})
    );
    assert_eq!(
        fixture.preview(&id, &item).await["base64"],
        STANDARD.encode("before")
    );
    assert_eq!(fs::read(&path).unwrap(), b"after");
    fs::remove_file(marker).unwrap();
    let turn = fixture.turn(&id, "retry").await;
    for _ in 0..2 {
        assert_eq!(
            fixture.present(&id, &turn, "after", "report.xlsx").await["ok"],
            true
        );
    }
    let usage = fixture.usage(&id).await;
    assert_eq!(usage["paused"], false);
    assert_eq!(usage["missedTurns"], json!([1]));
    assert_eq!(usage["count"], 2);
    let latest = fixture.list(&id, None).await["items"][0].clone();
    assert_eq!(
        fixture.preview(&id, &latest).await["base64"],
        STANDARD.encode("after")
    );
}

#[tokio::test]
async fn publication_rollback_and_replay_never_publish_partial_or_duplicate_bytes() {
    let mut fixture = Fixture::new();
    let id = fixture.session(true).await;
    let turn = fixture.turn(&id, "origin").await;
    fs::write(fixture.project.path().join("retry.pdf"), "exact bytes").unwrap();
    fixture
        .state
        .lock()
        .await
        .db
        .conn()
        .execute_batch(
            "CREATE TEMP TRIGGER interrupt BEFORE INSERT ON session_artifact_versions
         BEGIN SELECT RAISE(ABORT,'interrupted publication'); END;",
        )
        .unwrap();
    assert_eq!(
        fixture.present(&id, &turn, "retry", "retry.pdf").await["ok"],
        false
    );
    assert_eq!(fixture.usage(&id).await["count"], 0);
    let objects = session_root(fixture.data.path(), &id)
        .unwrap()
        .join("objects");
    assert_eq!(fs::read_dir(&objects).unwrap().count(), 0);
    fixture
        .state
        .lock()
        .await
        .db
        .conn()
        .execute_batch("DROP TRIGGER interrupt")
        .unwrap();
    for _ in 0..2 {
        assert_eq!(
            fixture.present(&id, &turn, "retry", "retry.pdf").await["ok"],
            true
        );
    }
    fixture.end(&turn).await;
    fixture.reopen();
    let list = fixture.list(&id, None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(fs::read_dir(objects).unwrap().count(), 1);
    assert_eq!(
        fixture.preview(&id, &list["items"][0]).await["base64"],
        STANDARD.encode("exact bytes")
    );
}
