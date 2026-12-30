# Pie Code 0.25.0 → 0.25.2 on offline Kylin ARM64

Issue [#119](https://github.com/w4yne00/Pie-Code/issues/119) covers direct
installation over 0.25.0 and paired package/profile rollback. Keep the
[installation and Office checks](kylin-arm64-offline-install.md) and
[glibc 2.31 baseline](../../adr/0347-kylin-arm64-glibc-231-baseline.md).
Use the same inspected, Office-enabled DEB on a disposable clean system and
a disposable upgrade system before deployment. Record both results.

## Prepare while still on 0.25.0

1. On the build host run `node scripts/check-linux-deb.mjs arm64 "$new" --with-offline-office`
   with the candidate path in `new`. Bring that package, its separately
   authenticated SHA-256, the [qualified old DEB](https://github.com/w4yne00/Pie-Code/issues/84#issuecomment-8108406917),
   any missing dependencies and `scripts/kylin-profile.py` offline. Keep a
   protected copy of both packages. Check dependencies with `dpkg-deb -f "$new" Depends`
   and the local package database. Resolve gaps from approved offline media.
2. In Settings record storage paths, model bindings, permission mode, project
   grants and denials, plugin versions and settings, Skill and Office project
   scopes, custom modes, fonts and recent sessions. Finish pending storage
   moves. Stop new logins and automatic relaunch. Quit every instance for
   every affected account, including background agents, plugins and other
   writers. Keep the machine offline. Never copy a running profile.
3. Use Bash and Python 3.8+ as each profile owner. Only package installation
   uses sudo. Use canonical absolute paths on trusted local filesystems.
   Example paths below assume an existing private backup volume, a read-only
   kit and migrated storage with sibling `data/` and `browser/`. For default
   storage set `location=()`. Use the original HOME and XDG_CONFIG_HOME.
   Stop for path overrides, symlinked roots, missing mounts, stale locks,
   nonempty WAL/journal or active storage recovery. Resolve those conditions
   on the old installation before backing up. Never discard a WAL or lock.
4. Allow space for the complete backup and another staged copy on each
   original volume. Protect the backup like credentials. It includes the
   data root, browser state, Pie Code lock anchor and location pointer,
   `~/.agents/skills` and `~/.pi/modes`. The latter two may be shared with
   other tools. Freeze their writers too. Separately protect external projects,
   external symlink targets, previous inactive storage locations, custom
   resources and OS keyrings. Links are preserved without copying their targets.
   Use a system snapshot as well if ownership, ACLs or hard links matter.

Run the setup block again after a shell restart. Supply the approved digest
through `NEW_SHA256`. Use a unique backup path per account and attempt.

```bash
set -euo pipefail
umask 077
kit=/media/offline/pie
old="$kit/pie-code_0.25.0_arm64.deb"
new="$kit/pie-code_0.25.2_arm64.deb"
old_sha=98b16becfcc8456afb1c804ac57feb1da0083c7d30fbc3d63d66e4f61948f920
backup="/mnt/private/$USER/pie-0250"
location=(--relocated "/mnt/work/Pie Storage")
profile() { python3 "$kit/kylin-profile.py" "$1" "$backup" --stopped "${location[@]}" "${@:2}"; }
check_deb() {
  test "$(sha256sum "$1" | cut -d' ' -f1)" = "$2"
  test "$(dpkg-deb -f "$1" Package)" = pie-code
  test "$(dpkg-deb -f "$1" Version)" = "$3"
  test "$(dpkg-deb -f "$1" Architecture)" = arm64
}
installed() {
  test "$(dpkg-query -W -f='${Status} ${Version} ${Architecture}' pie-code)" = "install ok installed $1 arm64"
}
```

Back up **all accounts before replacing the system package**. Save each
printed manifest digest independently in trusted offline records. Check the
copy again after flushing and remounting the backup volume read-only.
Verification covers names, types, permission bits, symlink text and file
contents. It does not authenticate an untrusted digest or repair SQLite.

```bash
installed 0.25.0
check_deb "$old" "$old_sha" 0.25.0
check_deb "$new" "${NEW_SHA256:?supply approved candidate digest}" 0.25.2
digest=$(profile backup)
sync
printf '%s\n' "$digest"
profile verify --sha256 "$digest"
```

## Overlay and interruption

With every account stopped and verified, run once as the administrator.

```bash
check_deb "$new" "${NEW_SHA256:?}" 0.25.2
sudo dpkg -i "$new"
installed 0.25.2
```

If backup stops before the digest is recorded, leave that directory alone
and repeat into a fresh location. If installation stops, inspect `dpkg --audit`,
ensure no package manager is running, resolve dependency failures offline
and repeat the checked overlay before launching. Never purge or remove the
profile. For first-launch interruption testing use only a disposable system.
Stop the application after Host initialization, restart and inspect the
same state twice. If checks fail, keep users out and roll back.

Launch from UKUI as the profile owner. Check the Pie Code title, isolated
paths, fonts, recent list and ordering, model endpoints and context choices,
grants and denials, custom mode contents, user plugin settings, Skill and
Office scope in selected and unselected projects. Check local release notes
and disabled public updates. Create a new session and restart. Check that
the old conversation rows remain unchanged and historical capture stays
off, including after continuing an old session on the disposable copy.
Run the linked offline workbench, Office and egress checks. Record target
build, architecture, glibc, candidate and base commits, both package hashes,
interruption point, observed results and rollback outcome. Keep profile
contents, paths, secrets and traces out of public evidence.

## Roll back as a pair

Stop all writers again. Reconnect the same volumes and check mount identity.
Keep a separate snapshot of post-upgrade work. Set `digest` from the trusted
record for each account. Run setup above if needed. Verify all backups and
the old DEB **before** changing anything. An old binary must never open v35 or a newer schema.

```bash
profile verify --sha256 "${digest:?supply saved manifest digest}"
check_deb "$old" "$old_sha" 0.25.0
# Once per machine, with all users still locked out
sudo dpkg -i "$old"
installed 0.25.0
# Repeat as each original profile owner, with their own paths and digest
profile restore --sha256 "$digest"
sync
profile verify --sha256 "$digest"
```

Restore stages and verifies changed trees beside their destinations. Each
replaced tree stays in a private `.pie-recovery-*/previous` sibling. The
pointer is restored last. Changes across volumes are not atomic. After any
failure keep the application stopped, preserve all recovery directories,
resolve disk or mount problems and rerun the same verified restore. Never
merge the new tree into the backup. Reopen only after every account passes.
Verify UKUI reports 0.25.0, the original settings and sessions are present
and candidate-only sessions are absent. Retain backup and recovery copies
until the owner signs off.

See [local evidence and reproducible checks](../../project/pie-code-0.25.2-upgrade.md).
