use super::*;
#[cfg(unix)]
use crate::background_tasks::jobs;
use crate::{rpc::handle_request, sessions};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::fs;
use tokio::sync::mpsc;
mod continuations;
mod review;

struct Fixture {
    data: tempfile::TempDir,
    project: tempfile::TempDir,
    state: Arc<Mutex<AppState>>,
}

impl Fixture {
    fn new() -> Self {
        let data = tempfile::tempdir().unwrap();
        let mut app = AppState::open(data.path()).unwrap();
        app.handshook = true;
        Self {
            data,
            project: tempfile::tempdir().unwrap(),
            state: Arc::new(Mutex::new(app)),
        }
    }

    async fn call(&self, method: &str, params: Value) -> Value {
        handle_request(
            self.state.clone(),
            method,
            params,
            mpsc::unbounded_channel().0,
        )
        .await
        .unwrap()
    }

    async fn session(&self, project: bool) -> String {
        let created = self
            .call(
                "session.create",
                json!({"mode":"agent", "projectPath":project.then_some(self.project.path())}),
            )
            .await;
        let session = created["session"]["id"].as_str().unwrap().to_owned();
        self.call(
            "session.configure",
            json!({"id":session,"mode":"agent","permissionMode":"auto"}),
        )
        .await;
        session
    }

    async fn turn(&self, session: &str, user: &str) -> String {
        let turn = sessions::begin_turn(&self.state.lock().await.db, session, None, None).unwrap();
        self.call("session.appendMessage", json!({"sessionId":session,"turnId":turn,
            "message":{"id":user,"role":"user","content":"make report","createdAt":"2026-12-20T00:00:00Z"}})).await;
        turn
    }

    async fn end(&self, turn: &str) {
        sessions::end_turn(
            &self.state.lock().await.db,
            turn,
            "completed",
            None,
            None,
            false,
        )
        .unwrap();
    }

    #[cfg(unix)]
    async fn bash(&self, session: &str, turn: &str, command: &str, background: bool) -> Value {
        let shell = crate::tools::shell::default_shell_id();
        self.call("tools.execute", json!({"sessionId":session,"turnId":turn,
            "toolCallId":Uuid::new_v4().to_string(),"toolName":"Bash","mode":"agent",
            "expectedCommandShellId":shell,"expectedCommandShellDialect":crate::tools::shell::dialect_for_id(shell),
            "runInBackground":background,"args":{"command":command}})).await
    }

    async fn list(&self, session: &str, recent: Option<usize>) -> Value {
        self.call(
            "sessionArtifacts.list",
            json!({"sessionId":session,"recentTurns":recent}),
        )
        .await
    }

    async fn preview(&self, session: &str, item: &Value) -> Value {
        self.call(
            "sessionArtifacts.preview",
            json!({"sessionId":session,"versionId":item["versionId"]}),
        )
        .await
    }
}

#[tokio::test]
async fn internal_turn_without_a_user_round_does_not_publish_or_retain_files() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = sessions::begin_turn(&fixture.state.lock().await.db, &session, None, None).unwrap();
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let response = handle_request(fixture.state.clone(), "tools.execute", json!({
        "sessionId":session, "turnId":turn, "toolCallId":"internal", "toolName":"Write", "mode":"agent",
        "args":{"path":"internal.txt", "content":"internal"}
    }), sender).await.unwrap();
    assert_eq!(response["ok"], true);
    assert!(response["content"]["review"].is_object());
    assert_eq!(
        response["content"]["artifactError"]["code"],
        "ARTIFACT_UNAVAILABLE"
    );
    assert!(!std::iter::from_fn(|| receiver.try_recv().ok())
        .any(|raw| raw.contains("sessionArtifacts.changed")));
    let current = fixture.state.lock().await;
    let retained: i64 = current.db.conn().query_row(
        "SELECT (SELECT count(*) FROM session_artifact_versions) + (SELECT count(*) FROM session_artifact_objects)",
        [], |row| row.get(0),
    ).unwrap();
    assert_eq!(retained, 0);
}

#[tokio::test]
async fn ordinary_reads_and_protected_or_foreign_presentations_do_not_create_versions() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let other = fixture.session(true).await;
    let turn = fixture.turn(&session, "request").await;
    let foreign = scratch::session_dir(fixture.data.path(), &other)
        .unwrap()
        .join("private.txt");
    fs::create_dir_all(foreign.parent().unwrap()).unwrap();
    fs::write(&foreign, "other").unwrap();
    fs::write(fixture.project.path().join(".env"), "private").unwrap();
    fs::write(fixture.project.path().join("input.txt"), "input").unwrap();
    for (args, expected) in [
        (json!({"path":"input.txt"}), true),
        (json!({"path":".env","present":true}), false),
        (json!({"path":foreign,"present":true}), false),
    ] {
        let response = fixture
            .call(
                "tools.execute",
                json!({"sessionId":session,"turnId":turn,
            "toolCallId":Uuid::new_v4().to_string(),"toolName":"Read","mode":"agent","args":args}),
            )
            .await;
        assert_eq!(response["ok"], expected, "{response}");
    }
    assert_eq!(fixture.list(&session, None).await["items"], json!([]));
}

#[tokio::test]
async fn large_retained_files_are_exportable_but_not_previewable() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "export").await;
    let root = simple_canonicalize(fixture.project.path()).unwrap();
    let bytes = vec![37; 2 * 1024 * 1024 + 1];
    fs::write(root.join("large.bin"), &bytes).unwrap();
    let result = fixture.call("tools.execute", json!({"sessionId":session,"turnId":turn,
        "toolCallId":"large", "toolName":"Read","mode":"agent","args":{"path":"large.bin","present":true}})).await;
    assert_eq!(result["ok"], true);
    let item = &fixture.list(&session, None).await["items"][0];
    assert_eq!(
        fixture.preview(&session, item).await["unavailable"],
        "previewLimit"
    );
    let destination = root.join("export.bin");
    let saved = fixture
        .call(
            "sessionArtifacts.saveCopy",
            json!({"sessionId":session,"versionId":item["versionId"],"destination":destination}),
        )
        .await;
    assert_eq!(saved["saved"], true);
    assert!(fs::read(destination).unwrap() == bytes);
}

#[tokio::test]
async fn presenting_an_authorized_file_notifies_and_exports_only_the_selected_snapshot() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "deliver").await;
    let root = simple_canonicalize(fixture.project.path()).unwrap();
    let original = root.join("report.bin");
    let copy = root.join("copy.bin");
    fs::write(&original, [0, 255, 1]).unwrap();
    let (sender, mut receiver) = mpsc::unbounded_channel();
    let response = handle_request(fixture.state.clone(), "tools.execute", json!({
        "sessionId":session, "turnId":turn, "toolCallId":"deliver", "toolName":"Read", "mode":"agent",
        "args":{"path":"report.bin", "present":true}
    }), sender).await.unwrap();
    assert_eq!(response["ok"], true, "{response}");
    let item = fixture.list(&session, None).await["items"][0].clone();
    assert_eq!(item["source"], "declared");
    let notice = std::iter::from_fn(|| receiver.try_recv().ok())
        .find(|raw| raw.contains("sessionArtifacts.changed"))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&notice).unwrap()["params"],
        json!({"sessionId":session,"revision":item["revision"]})
    );
    let selector = json!({"sessionId":session, "versionId":item["versionId"]});
    assert_eq!(
        fixture
            .call("sessionArtifacts.target", selector.clone())
            .await["path"],
        json!(original)
    );
    fs::remove_file(&original).unwrap();
    assert_eq!(
        fixture
            .call("sessionArtifacts.target", selector.clone())
            .await["unavailable"],
        "notFound"
    );
    let mut save = selector;
    save["destination"] = json!(copy);
    assert_eq!(
        fixture
            .call("sessionArtifacts.saveCopy", save.clone())
            .await["saved"],
        true
    );
    assert_eq!(fs::read(&copy).unwrap(), [0, 255, 1]);
    fs::write(&copy, b"keep").unwrap();
    assert_eq!(
        fixture.call("sessionArtifacts.saveCopy", save).await["unavailable"],
        "exists"
    );
    assert_eq!(fs::read(&copy).unwrap(), b"keep");
}

#[tokio::test]
async fn save_copy_rejects_the_resolved_host_storage_directory() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "deliver").await;
    fs::write(fixture.project.path().join("report.txt"), "report").unwrap();
    fixture.call("tools.execute", json!({
        "sessionId":session, "turnId":turn, "toolCallId":"deliver", "toolName":"Read", "mode":"agent",
        "args":{"path":"report.txt", "present":true}
    })).await;
    let item = fixture.list(&session, None).await["items"][0].clone();
    let root = simple_canonicalize(fixture.data.path()).unwrap();
    fixture.state.lock().await.data_dir = root.join("session-artifacts").join("..");
    let destination = root.join("private-copy.txt");
    let saved = fixture
        .call(
            "sessionArtifacts.saveCopy",
            json!({
                "sessionId":session, "versionId":item["versionId"], "destination":destination
            }),
        )
        .await;
    assert_eq!(saved["unavailable"], "saveFailed");
    assert!(!destination.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn bash_generated_binary_is_immutable_scoped_and_independent_of_scratch() {
    let fixture = Fixture::new();
    let session = fixture.session(false).await;
    let other = fixture.session(false).await;
    let turn = fixture.turn(&session, "report").await;
    let result = fixture
        .bash(
            &session,
            &turn,
            r#"
        set -eu
        test "$PI_OUTPUT_DIR" != "$PI_SCRATCH_DIR"
        mkdir "$PI_OUTPUT_DIR/exports"
        name="report-$$.bin"
        printf '\000\001\377' > "$PI_OUTPUT_DIR/exports/$name"
        printf 'private' > "$PI_OUTPUT_DIR/.env"
        printf 'not an output' > "$PI_SCRATCH_DIR/draft.txt"
        ln -s "$PI_SCRATCH_DIR/draft.txt" "$PI_OUTPUT_DIR/link"
        ln "$PI_SCRATCH_DIR/draft.txt" "$PI_OUTPUT_DIR/hardlink"
        printf '%s' "$PI_OUTPUT_DIR"
    "#,
            false,
        )
        .await;
    assert_eq!(result["ok"], true, "{result}");
    assert_eq!(result["content"]["exitCode"], 0, "{result}");
    assert!(result["content"].get("review").is_none());
    let list = fixture.list(&session, None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1, "{list}");
    let item = &list["items"][0];
    assert!(item["path"]
        .as_str()
        .unwrap()
        .starts_with("exports/report-"));
    assert_eq!(item["source"], "managed-output");
    let output = PathBuf::from(result["content"]["stdout"].as_str().unwrap());
    assert!(output.starts_with(session_root(fixture.data.path(), &session).unwrap()));
    assert!(output.join("exports").is_dir());
    assert!(output.join(item["path"].as_str().unwrap()).is_file());
    assert!(!output.join(".env").exists());
    assert!(!output.join("link").exists());
    assert!(!output.join("hardlink").exists());
    fs::remove_dir_all(output).unwrap();
    assert_eq!(
        fixture.preview(&session, item).await["base64"],
        STANDARD.encode([0, 1, 255])
    );
    assert_eq!(fixture.list(&other, None).await["items"], json!([]));
    assert_eq!(
        fixture.preview(&other, item).await["unavailable"],
        "notFound"
    );
    let objects = session_root(fixture.data.path(), &session)
        .unwrap()
        .join("objects");
    let object = fs::read_dir(objects)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(object, [1, 2, 3]).unwrap();
    assert_eq!(
        fixture.preview(&session, item).await["unavailable"],
        "missingOrChanged"
    );
    let recovery = fixture
        .bash(
            &session,
            &turn,
            r#"printf '\000\001\377' > "$PI_OUTPUT_DIR/recovered.bin""#,
            false,
        )
        .await;
    assert_eq!(recovery["content"]["exitCode"], 0);
    assert_eq!(
        fixture.preview(&session, item).await["base64"],
        STANDARD.encode([0, 1, 255])
    );
}

#[tokio::test]
async fn native_history_counts_empty_rounds_deduplicates_bytes_and_survives_restart() {
    let mut fixture = Fixture::new();
    let session = fixture.session(true).await;
    let other = fixture.session(true).await;
    let external = tempfile::tempdir().unwrap();
    let paths = [
        fixture.project.path().join("same.txt"),
        external.path().join("same.txt"),
        crate::scratch::session_dir(fixture.data.path(), &session)
            .unwrap()
            .join("same.txt"),
    ];
    for (index, target) in paths.iter().enumerate() {
        let turn = fixture.turn(&session, &format!("user-{index}")).await;
        let result = fixture
            .call(
                "tools.execute",
                json!({"sessionId":session,"turnId":turn,"toolCallId":format!("write-{index}"),
            "toolName":"Write","mode":"agent","args":{"path":target,"content":"original"}}),
            )
            .await;
        assert_eq!(result["ok"], true, "{result}");
        assert!(result["content"]["review"].is_object());
        fixture.end(&turn).await;
    }
    let empty = fixture.turn(&session, "empty").await;
    fixture.end(&empty).await;
    fs::write(&paths[0], "user edit").unwrap();
    fs::remove_file(&paths[1]).unwrap();
    let mut reopened = AppState::open(fixture.data.path()).unwrap();
    reopened.handshook = true;
    fixture.state = Arc::new(Mutex::new(reopened));
    assert_eq!(fixture.list(&session, Some(1)).await["items"], json!([]));
    let recent = fixture.list(&session, Some(2)).await;
    assert_eq!(recent["items"].as_array().unwrap().len(), 1);
    assert_eq!(recent["items"][0]["turnId"], "user-2");
    let all = fixture.list(&session, None).await;
    assert_eq!(all["turnCount"], 4);
    assert_eq!(all["items"].as_array().unwrap().len(), 3);
    for item in all["items"].as_array().unwrap() {
        assert_eq!(
            fixture.preview(&session, item).await["base64"],
            STANDARD.encode("original")
        );
        assert_eq!(
            fixture.preview(&other, item).await["unavailable"],
            "notFound"
        );
    }
    let root = session_root(fixture.data.path(), &session).unwrap();
    assert_eq!(fs::read_dir(root.join("objects")).unwrap().count(), 1);
    fixture.call("session.delete", json!({"id":session})).await;
    assert!(!root.exists());
    assert_eq!(fs::read_to_string(&paths[0]).unwrap(), "user edit");
}

#[cfg(unix)]
#[tokio::test]
async fn oversized_output_is_metadata_only_locatable_and_a_replaced_output_root_is_rejected() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "large").await;
    let result = fixture
        .bash(
            &session,
            &turn,
            r#"
        set -eu
        dd if=/dev/zero of="$PI_OUTPUT_DIR/big" bs=1 count=1 seek=16777216 2>/dev/null
        printf 'private' > "$PI_OUTPUT_DIR/.env"
        printf 'draft' > "$PI_SCRATCH_DIR/draft.txt"
        ln -s "$PI_SCRATCH_DIR/draft.txt" "$PI_OUTPUT_DIR/link"
        ln "$PI_SCRATCH_DIR/draft.txt" "$PI_OUTPUT_DIR/hardlink"
        printf '%s' "$PI_OUTPUT_DIR"
    "#,
            false,
        )
        .await;
    assert_eq!(result["content"]["exitCode"], 0, "{result}");
    let output = PathBuf::from(result["content"]["stdout"].as_str().unwrap());
    let big = output.join("big");
    assert!(big.is_file());
    assert_eq!(fs::metadata(&big).unwrap().len(), 16_777_217);
    assert!(!output.join(".env").exists());
    assert!(!output.join("link").exists());
    assert!(!output.join("hardlink").exists());
    let items = fixture.list(&session, None).await;
    let item = &items["items"][0];
    assert_eq!(item["size"], 16_777_217);
    assert_eq!(item["unavailable"], "tooLarge");
    let usage = fixture
        .call("sessionArtifacts.usage", json!({"sessionId":session}))
        .await;
    assert_eq!(usage["count"], 0);
    assert_eq!(usage["bytes"], 0);
    assert!(!usage["missed"].as_array().unwrap().is_empty());
    assert_eq!(
        fixture.preview(&session, item).await["unavailable"],
        "tooLarge"
    );
    let selector = json!({"sessionId": session, "versionId": item["versionId"]});
    assert_eq!(
        fixture
            .call("sessionArtifacts.target", selector.clone())
            .await["path"],
        json!(big)
    );
    fs::remove_file(&big).unwrap();
    assert_eq!(
        fixture.call("sessionArtifacts.target", selector).await["unavailable"],
        "notFound"
    );
    fs::write(fixture.project.path().join("private.txt"), "not a delivery").unwrap();
    let result = fixture
        .bash(
            &session,
            &turn,
            r#"rmdir "$PI_OUTPUT_DIR" && ln -s "$PWD" "$PI_OUTPUT_DIR""#,
            false,
        )
        .await;
    assert_eq!(result["content"]["exitCode"], 0, "{result}");
    assert_eq!(fixture.list(&session, None).await, items);
    let replaced = fixture.bash(&session, &turn,
        r#"mv "$PI_OUTPUT_DIR" "$PI_OUTPUT_DIR.old" && mkdir "$PI_OUTPUT_DIR" && echo other > "$PI_OUTPUT_DIR/foreign.txt""#, false).await;
    assert_eq!(replaced["content"]["exitCode"], 0);
    assert_eq!(fixture.list(&session, None).await, items);
}

#[tokio::test]
async fn native_edit_preserves_both_versions_and_omits_identical_content() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "prompt").await;
    let execute = |call: &str, tool: &str, args: Value| {
        fixture.call("tools.execute",
        json!({"sessionId":session,"turnId":turn,"toolCallId":call,"toolName":tool,"args":args,"mode":"agent"}))
    };
    let write = execute(
        "initial",
        "Write",
        json!({"path":"sample.txt","content":"before\n"}),
    )
    .await;
    assert_eq!(write["ok"], true, "{write}");
    let edit = execute(
        "edit",
        "Edit",
        json!({"path":"sample.txt","tag":write["content"]["tag"],"ops":"PUT 1.=1:\n+after\n"}),
    )
    .await;
    assert_eq!(edit["ok"], true, "{edit}");
    let repeated = execute(
        "same",
        "Write",
        json!({"path":"sample.txt","content":"after\n"}),
    )
    .await;
    assert_eq!(repeated["ok"], true, "{repeated}");
    let list = fixture.list(&session, None).await;
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(
        fixture.preview(&session, &items[0]).await["base64"],
        STANDARD.encode("after\n")
    );
    assert_eq!(
        fixture.preview(&session, &items[1]).await["base64"],
        STANDARD.encode("before\n")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn failed_background_job_keeps_origin_turn_and_never_claims_workspace_writes() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "original").await;
    let result = fixture
        .bash(
            &session,
            &turn,
            r#"
        while [ ! -e ready ]; do :; done
        printf 'partial' > "$PI_OUTPUT_DIR/partial.csv"
        exit 7
    "#,
            true,
        )
        .await;
    assert_eq!(result["ok"], true, "{result}");
    let id = result["content"]["backgroundTaskId"].as_str().unwrap();
    let task = jobs::find(&fixture.state.lock().await.background_tasks, &session, id).unwrap();
    fixture.end(&turn).await;
    fixture.turn(&session, "later").await;
    fs::write(fixture.project.path().join("ready"), "unrelated user file").unwrap();
    jobs::wait(&task, 10_000).await;
    assert_eq!(jobs::snapshot(&task, false).await["state"], "failed");
    let list = fixture.list(&session, None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1, "{list}");
    assert_eq!(list["items"][0]["turnId"], "original");
    assert_eq!(list["items"][0]["outcome"], "failed");
    assert_eq!(fixture.list(&session, Some(1)).await["items"], json!([]));
}

#[cfg(unix)]
#[tokio::test]
async fn captures_retain_bytes_beyond_the_removed_capture_budget() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "batch").await;
    let result = fixture
        .bash(
            &session,
            &turn,
            r#"
        set -eu
        for i in 1 2 3 4 5; do
            dd if=/dev/zero of="$PI_OUTPUT_DIR/file-$i.bin" bs=1048576 count=13 2>/dev/null
        done
        printf '%s' "$PI_OUTPUT_DIR"
    "#,
            false,
        )
        .await;
    assert_eq!(result["content"]["exitCode"], 0, "{result}");
    let list = fixture.list(&session, None).await;
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 5, "{list}");
    for item in items {
        assert!(item["unavailable"].is_null(), "{item}");
    }
    assert_eq!(
        fixture.preview(&session, &items[0]).await["unavailable"],
        "previewLimit"
    );
    let current = fixture.state.lock().await;
    let (objects, bytes, versions, source_bytes, unavailable): (i64, i64, i64, i64, i64) =
        current
            .db
            .conn()
            .query_row(
                "SELECT
                   (SELECT count(*) FROM session_artifact_objects WHERE session_id=?1),
                   (SELECT COALESCE(sum(size),0) FROM session_artifact_objects WHERE session_id=?1),
                   (SELECT count(*) FROM session_artifact_versions WHERE session_id=?1 AND digest IS NOT NULL),
                   (SELECT COALESCE(sum(size),0) FROM session_artifact_versions WHERE session_id=?1 AND digest IS NOT NULL),
                   (SELECT count(*) FROM session_artifact_versions WHERE session_id=?1 AND unavailable IS NOT NULL)",
                [&session],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
    assert_eq!(
        objects, 1,
        "identical zero-filled outputs deduplicate to one object"
    );
    assert_eq!(bytes, 13 * 1024 * 1024);
    assert_eq!(versions, 5);
    assert_eq!(source_bytes, 5 * 13 * 1024 * 1024);
    assert_eq!(unavailable, 0);
}

#[cfg(unix)]
#[tokio::test]
async fn output_sweep_rejects_symlinked_roots_and_unlinks_nested_symlinks() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let root = session_root(fixture.data.path(), &session).unwrap();
    let outside = fixture.project.path();
    fs::write(outside.join("keep.txt"), "keep").unwrap();
    fs::create_dir_all(root.join("outputs")).unwrap();
    let link = root.join("outputs/linked");
    std::os::unix::fs::symlink(outside, &link).unwrap();
    {
        let state = fixture.state.lock().await;
        super::outputs::sweep(&state.db, &session).unwrap();
    }
    assert!(!link.exists());
    assert_eq!(
        fs::read_to_string(outside.join("keep.txt")).unwrap(),
        "keep"
    );
    fs::remove_dir(root.join("outputs")).unwrap();
    std::os::unix::fs::symlink(outside, root.join("outputs")).unwrap();
    {
        let state = fixture.state.lock().await;
        let error = super::outputs::sweep(&state.db, &session).unwrap_err();
        assert!(error.to_string().contains("ordinary directory"), "{error}");
    }
    assert_eq!(
        fs::read_to_string(outside.join("keep.txt")).unwrap(),
        "keep"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn timed_out_bash_output_is_recorded_as_stopped_and_locatable() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    let turn = fixture.turn(&session, "timeout").await;
    let shell = crate::tools::shell::default_shell_id();
    let result = fixture
        .call(
            "tools.execute",
            json!({
                "sessionId": session, "turnId": turn, "toolCallId": "timeout-call",
                "toolName": "Bash", "mode": "agent",
                "expectedCommandShellId": shell,
                "expectedCommandShellDialect": crate::tools::shell::dialect_for_id(shell),
                "timeoutMs": 1000,
                "args": {
                    "command": r#"printf 'partial' > "$PI_OUTPUT_DIR/partial.txt"; sleep 5"#
                }
            }),
        )
        .await;
    assert_eq!(result["ok"], false, "{result}");
    assert_eq!(result["errorCode"], "TOOL_TIMEOUT");
    let list = fixture.list(&session, None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1, "{list}");
    let item = &list["items"][0];
    assert_eq!(item["outcome"], "stopped");
    assert_eq!(item["path"], "partial.txt");
    let target = fixture
        .call(
            "sessionArtifacts.target",
            json!({"sessionId": session, "versionId": item["versionId"]}),
        )
        .await;
    let path = PathBuf::from(target["path"].as_str().unwrap());
    assert_eq!(fs::read_to_string(path).unwrap(), "partial");
}

mod lifecycle;

#[tokio::test]
async fn resend_filters_current_request_ids_and_preserves_historical_numbers_and_bytes() {
    let fixture = Fixture::new();
    let session = fixture.session(true).await;
    for id in ["A", "B", "C", "D"] {
        if id == "D" {
            fixture
                .call(
                    "session.truncateFrom",
                    json!({"sessionId":session,"fromMessageId":"B"}),
                )
                .await;
        }
        let turn = fixture.turn(&session, id).await;
        let result = fixture
            .call(
                "tools.execute",
                json!({
                    "sessionId":session,"turnId":turn,"toolName":"Write","toolCallId":id,
                    "mode":"agent","args":{"path":"file.txt","content":id}
                }),
            )
            .await;
        assert_eq!(result["ok"], true, "{result}");
        fixture.end(&turn).await;
    }
    for (recent, ids) in [
        (Some(1), vec!["D"]),
        (Some(2), vec!["D", "A"]),
        (None, vec!["D", "C", "B", "A"]),
    ] {
        let list = fixture.list(&session, recent).await;
        let items = list["items"].as_array().unwrap();
        assert_eq!(
            items
                .iter()
                .map(|item| item["turnId"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ids
        );
        assert_eq!(list["turnCount"], 2);
        if recent.is_some() {
            continue;
        }
        for (item, number) in items.iter().zip((1..=4).rev()) {
            let id = item["turnId"].as_str().unwrap();
            assert_eq!(item["turnNumber"], number);
            assert_eq!(
                fixture.preview(&session, item).await["base64"],
                STANDARD.encode(id)
            );
            let copy = simple_canonicalize(fixture.project.path())
                .unwrap()
                .join(format!("{id}.txt"));
            assert_eq!(
                fixture
                    .call(
                        "sessionArtifacts.saveCopy",
                        json!({
                            "sessionId":session,"versionId":item["versionId"],"destination":copy
                        })
                    )
                    .await["saved"],
                true
            );
            assert_eq!(fs::read_to_string(copy).unwrap(), id);
        }
    }
    let empty = fixture.turn(&session, "empty").await;
    fixture.end(&empty).await;
    assert_eq!(fixture.list(&session, Some(1)).await["items"], json!([]));
}
