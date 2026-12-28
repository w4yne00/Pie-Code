use std::{
    ffi::OsStr,
    fs,
    io::{self, Write},
    path::{Component, Path},
};
#[cfg(unix)]
use unix as platform;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
use windows as platform;
#[cfg(windows)]
mod windows;
fn open_pinned<'a>(path: &'a Path, create_from: Option<&Path>) -> io::Result<ScopedTarget<'a>> {
    if !path.is_absolute() || !plain_path(path) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let volume = path.ancestors().last().ok_or(io::ErrorKind::InvalidInput)?;
    let relative = parent.strip_prefix(volume).map_err(io::Error::other)?;
    let mut pinned = platform::Parent::open_root(volume)?;
    let mut address = volume.to_owned();
    for component in relative.components() {
        let Component::Normal(child) = component else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        address.push(child);
        let may_create = create_from.is_some_and(|from| address.starts_with(from));
        pinned.open_dir(child, may_create)?;
        pinned.verify_address(&address)?;
    }
    Ok(ScopedTarget {
        parent: pinned,
        name,
        path,
    })
}

pub(crate) struct ArtifactDirectory(platform::Parent);

impl ArtifactDirectory {
    pub(crate) fn verify(&self, path: &Path) -> io::Result<()> {
        self.0.verify_address(path)
    }
}

pub(crate) fn pin_artifact_directory(
    directory: &Path,
    base: &Path,
) -> io::Result<ArtifactDirectory> {
    let anchor = directory.join(".anchor");
    Ok(ArtifactDirectory(open_pinned(&anchor, Some(base))?.parent))
}

pub(crate) fn check_artifact_directory(
    directory: &Path,
    create_from: Option<&Path>,
) -> io::Result<()> {
    open_pinned(&directory.join(".anchor"), create_from).map(drop)
}

/// Whether `path` currently names one ordinary, single-link file. This
/// classifies links before artifact capture so their rejection is treated as
/// intentional cleanup rather than a transient capture failure.
pub(crate) fn artifact_entry_single_link(path: &Path) -> io::Result<bool> {
    let target = open_pinned(path, None)?;
    let file = target.parent.open_read(target.name)?;
    platform::is_single_link(&file)
}

pub(crate) fn open_artifact_file(path: &Path) -> io::Result<fs::File> {
    let target = open_pinned(path, None)?;
    let file = target.parent.open_read(target.name)?;
    require_single_link(&file)?;
    platform::verify_file_address(&file, path)?;
    Ok(file)
}

pub(crate) fn create_artifact_object(path: &Path, base: &Path, bytes: &[u8]) -> io::Result<()> {
    write_new_file(path, Some(base), bytes)
}

pub(crate) fn save_artifact_copy(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_new_file(path, None, bytes)
}

fn write_new_file(path: &Path, base: Option<&Path>, bytes: &[u8]) -> io::Result<()> {
    let target = open_pinned(path, base)?;
    let mut file = target.parent.open_write(target.name, true)?;
    require_single_link(&file)?;
    platform::verify_file_address(&file, path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    let result = file.write_all(bytes).and_then(|_| file.sync_data());
    if result.is_err() {
        drop(file);
        if let Err(error) = target.remove() {
            tracing::warn!(%error,"could not discard incomplete artifact write");
        }
    }
    result
}

pub(crate) fn discard_artifact_object(path: &Path) -> io::Result<()> {
    open_pinned(path, None)?.remove()
}

/// Remove one non-directory entry beneath pinned artifact directories. The
/// final component is never followed, so a symlink or hard link is unlinked
/// as the entry itself, never through its target.
pub(crate) fn remove_artifact_entry(path: &Path) -> io::Result<()> {
    open_pinned(path, None)?.remove_entry()
}

/// Remove one ordinary directory beneath pinned artifact directories after
/// its contents have been reconciled. An ancestor swap fails the pin.
pub(crate) fn remove_artifact_directory(path: &Path) -> io::Result<()> {
    open_pinned(path, None)?.remove_directory()
}

/// A checked pathname anchored to its actual parent object, not a second
/// lookup through potentially replaced ancestor names.
pub(super) struct ScopedTarget<'a> {
    parent: platform::Parent,
    name: &'a OsStr,
    path: &'a Path,
}

impl ScopedTarget<'_> {
    pub(super) fn remove(&self) -> io::Result<()> {
        self.parent.remove_file(self.name, self.path)
    }

    fn remove_entry(&self) -> io::Result<()> {
        self.parent.remove_entry(self.name)
    }

    fn remove_directory(&self) -> io::Result<()> {
        self.parent.remove_directory(self.name)
    }
}
fn require_single_link(file: &fs::File) -> io::Result<()> {
    if platform::is_single_link(file)? {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "not a single-link regular file",
        ))
    }
}

#[cfg(not(windows))]
fn plain_path(path: &Path) -> bool {
    path.to_str().is_some_and(|name| !name.contains('\0'))
}

#[cfg(windows)]
fn plain_path(path: &Path) -> bool {
    use std::path::Prefix;

    // Drive-relative, network/device namespaces, alternate streams and DOS
    // name rewrites are not provably ordinary workspace addresses.
    let mut components = path.components().peekable();
    if let Some(Component::Prefix(prefix)) = components.peek() {
        if !matches!(prefix.kind(), Prefix::Disk(_)) || !path.is_absolute() {
            return false;
        }
        components.next();
    } else if path.has_root() {
        return false;
    }
    components.all(|part| match part {
        Component::Normal(name) => name.to_str().is_some_and(|name| {
            let stem = name.split('.').next().unwrap_or("").trim_end();
            !name.contains([':', '\0'])
                && !name.ends_with([' ', '.'])
                && !matches!(
                    stem.to_ascii_uppercase().as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "CONIN$"
                        | "CONOUT$"
                        | "CLOCK$"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                        | "COM¹"
                        | "COM²"
                        | "COM³"
                        | "LPT¹"
                        | "LPT²"
                        | "LPT³"
                )
        }),
        _ => true,
    })
}
