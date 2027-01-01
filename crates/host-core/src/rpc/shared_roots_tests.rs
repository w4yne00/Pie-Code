use super::*;
use std::fs;

struct Fixture {
    profile: PathBuf,
    a: String,
    b: String,
    shared: String,
    saved: PathBuf,
    state: Arc<Mutex<AppState>>,
    _temp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let profile = root.join("profile");
        let [a, b, shared] = [root.join("a"), root.join("b"), profile.join("shared")].map(|p| {
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join("original.txt"), b"original").unwrap();
            p.to_string_lossy().into_owned()
        });
        let saved = root.join("saved.txt");
        fs::copy(Path::new(&shared).join("original.txt"), &saved).unwrap();
        Self {
            state: open(&profile),
            profile,
            a,
            b,
            shared,
            saved,
            _temp: temp,
        }
    }

    async fn create(&self, name: &str, path: &str) -> (String, String) {
        let group = rpc(
            &self.state,
            "project.group.create",
            json!({ "name": name, "folders": [path] }),
        )
        .await
        .unwrap();
        let session = rpc(
            &self.state,
            "session.create",
            json!({ "projectPath": path }),
        )
        .await
        .unwrap();
        (
            group["group"]["id"].as_str().unwrap().to_owned(),
            session["session"]["id"].as_str().unwrap().to_owned(),
        )
    }

    async fn grant(&self, group: &str, primary: &str, granted: bool) {
        rpc(
            &self.state,
            "project.group.update",
            json!({
                "groupId": group, "name": "Project", "folders": [primary],
                "sharedRoots": [{ "path": self.shared, "granted": granted }],
            }),
        )
        .await
        .unwrap();
    }
}

fn open(profile: &Path) -> Arc<Mutex<AppState>> {
    let mut app = AppState::open(profile).unwrap();
    app.handshook = true;
    Arc::new(Mutex::new(app))
}

async fn rpc(
    state: &Arc<Mutex<AppState>>,
    method: &str,
    args: Value,
) -> Result<Value, JsonRpcError> {
    handle_request(state.clone(), method, args, mpsc::unbounded_channel().0).await
}

async fn file_tool(
    state: &Arc<Mutex<AppState>>,
    session: &str,
    tool: &str,
    path: &Path,
) -> Result<Value, JsonRpcError> {
    rpc(state, "tools.execute", json!({
        "sessionId": session, "toolCallId": uuid::Uuid::new_v4().to_string(), "toolName": tool,
        "args": { "path": path, "content": "written" }, "mode": "agent", "permissionScope": "auto"
    })).await
}

async fn assert_access(state: &Arc<Mutex<AppState>>, session: &str, root: &Path, granted: bool) {
    let original = root.join("original.txt");
    let probe = root.join(format!("{session}.txt"));
    let read = file_tool(state, session, "Read", &original).await;
    let write = file_tool(state, session, "Write", &probe).await;
    if granted {
        assert_eq!(read.unwrap()["ok"], true);
        assert_eq!(write.unwrap()["ok"], true);
        assert_eq!(fs::read(&probe).unwrap(), b"written");
    } else {
        for error in [read.unwrap_err(), write.unwrap_err()] {
            assert_eq!(error.data.unwrap()["errorCode"], "WORKSPACE_PATH_DENIED");
        }
    }
    assert_eq!(fs::read(&original).unwrap(), b"original");
}

#[tokio::test]
async fn shared_roots_grants_are_independent_and_primary_claims_are_refused() {
    let f = Fixture::new();
    let (a, a_session) = f.create("A", &f.a).await;
    let (b, b_session) = f.create("B", &f.b).await;
    f.grant(&a, &f.a, false).await;
    f.grant(&b, &f.b, false).await;
    let shared = Path::new(&f.shared);
    assert_access(&f.state, &a_session, shared, false).await;
    assert_access(&f.state, &b_session, shared, false).await;
    f.grant(&a, &f.a, true).await;
    assert_access(&f.state, &a_session, shared, true).await;
    assert_access(&f.state, &b_session, shared, false).await;
    f.grant(&b, &f.b, true).await;
    assert_access(&f.state, &b_session, shared, true).await;
    f.grant(&a, &f.a, false).await;
    rpc(&f.state, "workspace.set", json!({ "path": f.b }))
        .await
        .unwrap();
    assert_access(&f.state, &a_session, shared, false).await;
    assert_access(&f.state, &b_session, shared, true).await;
    let padded = format!(" {} ", shared.display());
    let denied_search = file_tool(&f.state, &a_session, "Glob", Path::new(&padded))
        .await
        .unwrap_err();
    assert_eq!(
        denied_search.data.unwrap()["errorCode"],
        "WORKSPACE_PATH_DENIED"
    );
    #[cfg(unix)]
    {
        let alias = Path::new(&f.a).join("alias");
        std::os::unix::fs::symlink(shared, &alias).unwrap();
        assert_access(&f.state, &a_session, &alias, false).await;
    }
    let unrelated = f.profile.with_file_name("c");
    fs::create_dir(&unrelated).unwrap();
    let (_, outsider) = f.create("C", unrelated.to_str().unwrap()).await;
    assert_access(&f.state, &outsider, shared, false).await;

    for (method, args) in [
        (
            "project.group.update",
            json!({ "groupId": a, "name": "A", "folders": [f.a], "sharedRoots": [{"path": f.b, "granted": true}] }),
        ),
        (
            "project.group.update",
            json!({ "groupId": a, "name": "A", "folders": [f.a, f.b] }),
        ),
        (
            "project.group.update",
            json!({ "groupId": a, "name": "A", "folders": [f.a, f.shared], "primary": f.shared }),
        ),
        (
            "project.group.create",
            json!({ "name": "C", "folders": [f.b] }),
        ),
        ("session.create", json!({ "projectPath": f.shared })),
    ] {
        assert!(rpc(&f.state, method, args).await.is_err(), "{method}");
    }
}

#[tokio::test]
async fn shared_roots_survive_profile_migration_and_project_removal() {
    let mut f = Fixture::new();
    let (a, a_session) = f.create("A", &f.a).await;
    let (b, b_session) = f.create("B", &f.b).await;
    f.grant(&a, &f.a, false).await;
    f.grant(&b, &f.b, true).await;
    let destination = f.profile.with_file_name("destination");
    drop(f.state);
    fs::create_dir(&destination).unwrap();
    fs::copy(f.profile.join("pi.sqlite"), destination.join("pi.sqlite")).unwrap();
    // A partial copy cannot move the grant to a missing directory. Retry from
    // the same copy after the missing bytes are in place.
    assert!(crate::data_relocation::relocate(&f.profile, &destination).is_err());
    f.state = open(&f.profile);
    assert_access(&f.state, &a_session, Path::new(&f.shared), false).await;
    assert_access(&f.state, &b_session, Path::new(&f.shared), true).await;
    drop(f.state);
    fs::create_dir(destination.join("shared")).unwrap();
    fs::copy(
        Path::new(&f.shared).join("original.txt"),
        destination.join("shared/original.txt"),
    )
    .unwrap();
    crate::data_relocation::relocate(&f.profile, &destination).unwrap();
    f.state = open(&destination);
    let shared = destination.join("shared");
    assert_access(&f.state, &a_session, &shared, false).await;
    assert_access(&f.state, &b_session, &shared, true).await;
    f.shared = shared.to_string_lossy().into_owned();
    f.grant(&a, &f.a, true).await;
    assert_access(&f.state, &a_session, &shared, true).await;

    assert!(rpc(&f.state, "projects.remove", json!({"path": shared}))
        .await
        .is_err());
    let impact = rpc(&f.state, "projects.removalImpact", json!({"path": f.a}))
        .await
        .unwrap();
    let removal = rpc(
        &f.state,
        "projects.remove",
        json!({"path": f.a, "historyRevision": impact["revision"]}),
    )
    .await
    .unwrap();
    assert_eq!(removal["removedSessionIds"], json!([a_session]));
    let groups = rpc(&f.state, "project.groups.list", json!({}))
        .await
        .unwrap();
    assert_eq!(groups["groups"].as_array().unwrap().len(), 1);
    assert_eq!(groups["groups"][0]["id"], b);
    assert_eq!(
        groups["groups"][0]["sharedRoots"],
        json!([{ "path": shared, "granted": true }])
    );
    let app = f.state.lock().await;
    assert!(!sessions::session_exists(&app.db, &a_session).unwrap());
    assert_eq!(
        sessions::get_session(&app.db, &b_session)
            .unwrap()
            .unwrap()
            .summary
            .project_path
            .as_deref(),
        Some(f.b.as_str())
    );
    drop(app);
    assert_access(&f.state, &b_session, &shared, true).await;
    for file in [
        Path::new(&f.a).join("original.txt"),
        Path::new(&f.b).join("original.txt"),
        f.profile.join("shared/original.txt"),
        f.saved,
    ] {
        assert_eq!(fs::read(file).unwrap(), b"original");
    }
}

#[tokio::test]
async fn shared_roots_revocation_blocks_a_write_waiting_for_approval() {
    let f = Fixture::new();
    let (group, session) = f.create("A", &f.a).await;
    f.grant(&group, &f.a, true).await;
    let path = Path::new(&f.shared).join("pending.txt");
    let (tx, mut notifications) = mpsc::unbounded_channel();
    let state = f.state.clone();
    let args = json!({
        "sessionId": session, "toolCallId": "pending", "toolName": "Write",
        "mode": "agent", "permissionScope": "ask",
        "args": { "path": path, "content": "pending" }
    });
    let call = tokio::spawn(async move { handle_request(state, "tools.execute", args, tx).await });
    let message = tokio::time::timeout(std::time::Duration::from_secs(10), notifications.recv())
        .await
        .unwrap()
        .unwrap();
    let notification: Value = serde_json::from_str(&message).unwrap();
    assert_eq!(notification["method"], "permissions.request");
    f.grant(&group, &f.a, false).await;
    rpc(
        &f.state,
        "permissions.resolve",
        json!({
            "requestId": notification["params"]["requestId"], "decision": "allow-once"
        }),
    )
    .await
    .unwrap();
    let error = call.await.unwrap().unwrap_err();
    assert_eq!(error.data.unwrap()["errorCode"], "WORKSPACE_PATH_DENIED");
    assert!(!path.exists());
}
