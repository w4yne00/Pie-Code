use super::*;

#[tokio::test]
async fn retains_output_when_the_process_exits_before_supervision_starts() {
    let dir = tempfile::tempdir().unwrap();
    let shell = crate::tools::shell::default_shell_id();
    let command = if cfg!(windows) {
        "[Console]::Out.Write('final-stdout'); [Console]::Error.Write('final-stderr')"
    } else {
        "printf final-stdout; printf final-stderr >&2"
    };
    let config = resolve_runner_config(shell, command, dir.path(), None).unwrap();
    #[cfg(unix)]
    let mut config = config;
    #[cfg(unix)]
    crate::tools::shell::isolate_test_shell(&mut config.extra_env, dir.path());
    let runner = tools::spawn_tool_runner(&config, None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !runner.wait_task.is_finished() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let mut registry = BackgroundTaskRegistry::default();
    let changed = Arc::new(tokio::sync::Notify::new());
    let notify = changed.clone();
    let task = register_spawned_task(
        &mut registry,
        "session-output",
        command,
        shell,
        runner,
        Arc::new(move || notify.notify_one()),
        (uuid::Uuid::new_v4().to_string(), None),
    );
    // On this current-thread runtime the stop is queued before the
    // supervisor first polls the already-finished child.
    assert!(jobs::stop(&task).await.unwrap());
    tokio::time::timeout(Duration::from_secs(5), changed.notified())
        .await
        .expect("the process must settle after draining both pipes");
    let output = task_output(&registry, &task.id).await.unwrap().unwrap();
    assert_eq!(output["state"], "exited");
    assert_eq!(output["stdout"], "final-stdout");
    assert_eq!(output["stderr"], "final-stderr");
    let elapsed = jobs::snapshot(&task, false).await["elapsedMs"].clone();
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(jobs::snapshot(&task, false).await["elapsedMs"], elapsed);
    assert_eq!(
        serde_json::json!(registry.summaries()[0].elapsed_ms),
        elapsed
    );
}
