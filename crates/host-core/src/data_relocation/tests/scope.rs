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
    let moved_project =
        crate::db::canonical_project_path(&destination.join("project").to_string_lossy()).unwrap();
    assert!(selection.matches(Some(&moved_project)));
    assert!(selection.matches(sibling.to_str()));
    assert!(!selection.matches(destination.join("unrelated").to_str()));
}

#[cfg(unix)]
#[test]
fn aliased_destination_parent_must_not_activate_incoming_project() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let real = root.join("real");
    let alias = root.join("alias");
    fs::create_dir_all(real.join("selected")).unwrap();
    symlink(&real, &alias).unwrap();
    let source = root.join("old");
    let destination = real.join("selected/new");
    let original =
        json!([{"enabled":true,"scope":{"mode":"projects","projects":[alias.join("selected")]}}]);
    fixture(&source, &real.join("stationary"), original.clone());
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), original);
}

#[cfg(unix)]
#[test]
fn aliased_destination_must_not_activate_missing_stationary_project() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let real = root.join("real");
    let alias = root.join("alias");
    fs::create_dir_all(&real).unwrap();
    symlink(&real, &alias).unwrap();
    let source = root.join("old");
    let destination = alias.join("new");
    let stationary = real.join("new/project/missing");
    let original =
        json!([{"enabled":true,"scope":{"mode":"projects","projects":[source.join("project")]}}]);
    fixture(&source, &stationary, original.clone());
    copy_directory(&source, &destination);

    assert!(!stationary.exists());
    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), original);
}

#[cfg(unix)]
#[test]
fn dangling_scope_alias_refuses_relocation() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let alias = root.join("alias");
    symlink(root.join("missing"), &alias).unwrap();
    let source = root.join("old");
    let destination = root.join("new");
    let original =
        json!([{"enabled":true,"scope":{"mode":"projects","projects":[alias.join("project")]}}]);
    fixture(&source, &root.join("stationary"), original.clone());
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("cannot resolve symlink"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), original);
}

#[cfg(unix)]
#[test]
fn ambiguous_stationary_alias_refuses_relocation() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let real = root.join("real");
    let alias = root.join("alias");
    fs::create_dir_all(real.join("project")).unwrap();
    symlink(&real, &alias).unwrap();
    let source = root.join("old");
    let destination = root.join("new");
    let original = json!([{"enabled":true,"scope":{"mode":"projects","projects":[real]}}]);
    fixture(&source, &alias.join("project"), original.clone());
    copy_directory(&source, &destination);

    let error = relocate(&source, &destination).unwrap_err();
    assert!(
        error.to_string().contains("expand plugin activation"),
        "{error:#}"
    );
    assert_eq!(read_json(&source.join("plugins/registry.json")), original);
}
