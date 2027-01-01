use super::*;
use crate::activation::{ActivationMode, ActivationScope};

fn fixture(source: &Path, stationary: &Path, registry: Value) {
    fs::create_dir_all(source.join("plugins")).unwrap();
    fs::create_dir_all(source.join("project")).unwrap();
    fs::write(source.join("plugins/registry.json"), registry.to_string()).unwrap();
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE projects(path TEXT UNIQUE, stationary INTEGER);
         CREATE TRIGGER keep_stationary BEFORE UPDATE ON projects WHEN OLD.stationary = 1
         BEGIN SELECT RAISE(ABORT, 'unexpected stationary update'); END;",
    )
    .unwrap();
    db.execute(
        "INSERT INTO projects VALUES (?1,0),(?2,1)",
        params![
            source.join("project").to_string_lossy(),
            stationary.to_string_lossy()
        ],
    )
    .unwrap();
}

fn reject_expansion(inherited: bool, global: bool) {
    let temp = tempfile::tempdir().unwrap();
    let parent = temp.path().join("old");
    let source = parent.join("data");
    let destination = temp.path().join("new/data");
    let missing = destination.join("project/missing");
    let selected = if inherited {
        parent
    } else {
        source.join("project")
    };
    let mode = if global { "global" } else { "projects" };
    let original = json!([{"enabled":true, "scope":{"mode":mode, "projects":[selected]}}]);
    fixture(&source, &missing, original.clone());
    let before = fs::read(source.join("pi.sqlite")).unwrap();
    copy_directory(&source, &destination);
    assert!(!missing.exists());
    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), original);
    assert_eq!(fs::read(source.join("pi.sqlite")).unwrap(), before);
}

#[test]
fn explicit_scope_must_not_activate_stationary_descendant() {
    reject_expansion(false, false);
}

#[test]
fn inherited_scope_must_not_activate_stationary_descendant() {
    reject_expansion(true, false);
}

#[cfg(unix)]
#[test]
fn inherited_scope_rejects_expansion_through_a_directory_alias() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    let alias = temp.path().join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let source = alias.join("old/data");
    let destination = alias.join("new/data");
    let missing = destination.join("project/missing");
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[alias.join("old")]}}]);
    fixture(&source, &missing, registry.clone());
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), registry);
}

#[cfg(unix)]
#[test]
fn scope_alias_does_not_grant_a_previously_unmatched_project() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    let alias = temp.path().join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let source = alias.join("old");
    let destination = alias.join("new");
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[source.join("project")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry.clone());
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute(
        "UPDATE projects SET path = ?1 WHERE stationary = 0",
        params![source
            .join("project")
            .canonicalize()
            .unwrap()
            .to_string_lossy()],
    )
    .unwrap();
    drop(db);
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), registry);
}

#[cfg(unix)]
#[test]
fn relocated_scope_does_not_grant_an_external_symlink_target() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("old");
    let destination = temp.path().join("new");
    let external = temp.path().join("external");
    fs::create_dir(&external).unwrap();
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[source.join("link")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry);
    copy_directory(&source, &destination);
    symlink(&external, source.join("link")).unwrap();
    symlink(&external, destination.join("link")).unwrap();

    relocate(&source, &destination).unwrap();
    let moved = read_json(&destination.join("plugins/registry.json"));
    let scope: ActivationScope = serde_json::from_value(moved[0]["scope"].clone()).unwrap();
    assert!(!scope.matches(external.canonicalize().unwrap().to_str()));
    assert_eq!(
        scope.projects,
        vec![destination
            .canonicalize()
            .unwrap()
            .join("link")
            .to_string_lossy()]
    );
}

#[cfg(unix)]
#[test]
fn relocated_registered_project_does_not_grant_an_external_symlink_target() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("old");
    let destination = temp.path().join("new");
    let external = temp.path().join("external");
    fs::create_dir_all(external.join("project")).unwrap();
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[source.join("link")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry.clone());
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute(
        "UPDATE projects SET path = ?1 WHERE stationary = 0",
        params![source.join("link/project").to_string_lossy()],
    )
    .unwrap();
    drop(db);
    copy_directory(&source, &destination);
    symlink(&external, source.join("link")).unwrap();
    symlink(&external, destination.join("link")).unwrap();

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), registry);
}

#[cfg(unix)]
#[test]
fn missing_project_alias_does_not_gain_access_when_it_returns() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    let alias = temp.path().join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let source = alias.join("old");
    let destination = alias.join("new");
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[source.join("missing")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry.clone());
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute(
        "UPDATE projects SET path = ?1 WHERE stationary = 0",
        params![real
            .canonicalize()
            .unwrap()
            .join("old/missing")
            .to_string_lossy()],
    )
    .unwrap();
    drop(db);
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), registry);
}

#[cfg(unix)]
#[test]
fn authorized_missing_project_survives_a_root_alias() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    let alias = temp.path().join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let source = alias.join("old");
    let destination = alias.join("new");
    let old_project = real.canonicalize().unwrap().join("old/missing");
    let registry = json!([{"enabled":true, "scope":{"mode":"projects", "projects":[old_project]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry);
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute(
        "UPDATE projects SET path = ?1 WHERE stationary = 0",
        params![old_project.to_string_lossy()],
    )
    .unwrap();
    drop(db);
    copy_directory(&source, &destination);

    relocate(&source, &destination).unwrap();
    let moved = read_json(&destination.join("plugins/registry.json"));
    let scope: ActivationScope = serde_json::from_value(moved[0]["scope"].clone()).unwrap();
    fs::create_dir(destination.join("missing")).unwrap();
    assert!(scope.matches(destination.join("missing").canonicalize().unwrap().to_str()));
}

#[cfg(unix)]
#[test]
fn inherited_scope_keeps_a_missing_project_after_its_directory_returns() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    let alias = temp.path().join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let real = real.canonicalize().unwrap();
    let source = alias.join("parent/old");
    let destination = alias.join("new");
    let old_project = real.join("parent/old/missing");
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[real.join("parent")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry);
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute(
        "UPDATE projects SET path = ?1 WHERE stationary = 0",
        params![old_project.to_string_lossy()],
    )
    .unwrap();
    drop(db);
    copy_directory(&source, &destination);

    relocate(&source, &destination).unwrap();
    let moved = read_json(&destination.join("plugins/registry.json"));
    let scope: ActivationScope = serde_json::from_value(moved[0]["scope"].clone()).unwrap();
    fs::create_dir(destination.join("missing")).unwrap();
    assert!(scope.matches(destination.join("missing").canonicalize().unwrap().to_str()));
}

#[cfg(unix)]
#[test]
fn inherited_missing_project_keeps_access_when_destination_alias_is_already_selected() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    let alias = temp.path().join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let real = real.canonicalize().unwrap();
    let source = alias.join("parent/old");
    let destination = alias.join("new");
    let old_project = real.join("parent/old/missing");
    let registry = json!([{"enabled":true, "scope":{"mode":"projects", "projects":[real.join("parent"), destination.join("missing")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry);
    let db = Connection::open(source.join("pi.sqlite")).unwrap();
    db.execute(
        "UPDATE projects SET path = ?1 WHERE stationary = 0",
        params![old_project.to_string_lossy()],
    )
    .unwrap();
    drop(db);
    copy_directory(&source, &destination);

    relocate(&source, &destination).unwrap();
    let moved = read_json(&destination.join("plugins/registry.json"));
    let scope: ActivationScope = serde_json::from_value(moved[0]["scope"].clone()).unwrap();
    fs::create_dir(destination.join("missing")).unwrap();
    assert!(scope.matches(destination.join("missing").canonicalize().unwrap().to_str()));
}

#[cfg(unix)]
#[test]
fn unchanged_alias_cannot_hide_a_new_moved_scope() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("real");
    fs::create_dir(&real).unwrap();
    let real = real.canonicalize().unwrap();
    let first = temp.path().join("first");
    let second = temp.path().join("second");
    symlink(&real, &first).unwrap();
    symlink(&real, &second).unwrap();
    let source = real.join("old");
    let destination = real.join("new");
    let registry = json!([{"enabled":true, "scope":{"mode":"projects", "projects":[first.join("new"), source]}}]);
    fixture(&source, &second.join("new/missing"), registry.clone());
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), registry);
}

#[cfg(unix)]
#[test]
fn unchanged_external_alias_does_not_reject_unrelated_relocation() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let real = temp.path().join("external");
    let alias = temp.path().join("alias");
    fs::create_dir_all(real.join("project")).unwrap();
    symlink(&real, &alias).unwrap();
    let source = temp.path().join("old");
    let destination = temp.path().join("new");
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[alias.join("project")]}}]);
    fixture(
        &source,
        &real.join("project").canonicalize().unwrap(),
        registry.clone(),
    );
    copy_directory(&source, &destination);

    relocate(&source, &destination).unwrap();
    assert_eq!(
        read_json(&destination.join("plugins/registry.json")),
        registry
    );
}

#[test]
fn unavailable_external_scope_under_a_file_does_not_block_relocation() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("old");
    let destination = temp.path().join("new");
    let file = temp.path().join("external-file");
    fs::write(&file, "not a directory").unwrap();
    let registry =
        json!([{"enabled":true, "scope":{"mode":"projects", "projects":[file.join("project")]}}]);
    fixture(&source, &temp.path().join("unrelated"), registry.clone());
    copy_directory(&source, &destination);

    relocate(&source, &destination).unwrap();
    assert_eq!(
        read_json(&destination.join("plugins/registry.json")),
        registry
    );
}

#[test]
fn remembered_scope_must_not_expand_when_switching_back() {
    reject_expansion(false, true);
    reject_expansion(true, true);
}

#[test]
fn remembered_destination_parent_must_not_activate_incoming_project() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("old");
    let parent = temp.path().join("external");
    let destination = parent.join("new");
    let original = json!([{"enabled":false,"scope":{"mode":"global","projects":[parent]}}]);
    fixture(&source, &parent, original.clone());
    copy_directory(&source, &destination);
    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), original);
}

#[test]
fn remembered_parent_keeps_coverage_without_changing_modes_or_empty_selections() {
    let temp = tempfile::tempdir().unwrap();
    let parent = temp.path().join("old");
    let source = parent.join("data");
    let sibling = parent.join("sibling");
    let destination = temp.path().join("new/data");
    let original = json!([
        {"enabled":false,"scope":{"mode":"global","projects":[parent]}},
        {"enabled":true,"scope":{"mode":"global","projects":[]}},
        {"enabled":false,"scope":{"mode":"projects","projects":[]}}
    ]);
    fixture(&source, &sibling, original.clone());
    copy_directory(&source, &destination);
    relocate(&source, &destination).unwrap();
    let moved = read_json(&destination.join("plugins/registry.json"));
    assert_eq!(moved[1], original[1]);
    assert_eq!(moved[2], original[2]);
    assert_eq!(moved[0]["enabled"], false);
    let mut selection: ActivationScope = serde_json::from_value(moved[0]["scope"].clone()).unwrap();
    assert_eq!(selection.mode, ActivationMode::Global);
    selection.mode = ActivationMode::Projects;
    assert!(selection.matches(destination.join("project").canonicalize().unwrap().to_str()));
    assert!(selection.matches(sibling.to_str()));
    assert!(!selection.matches(destination.join("unrelated").to_str()));
}
