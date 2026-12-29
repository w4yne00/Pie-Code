use super::*;
use std::collections::BTreeSet;

/// Directory holding the plugins this application build ships, if any.
///
/// Electron resolves the packaged location and passes it down, because only it
/// knows whether the app is running from `resources/` or a source checkout.
fn builtin_plugins_dir() -> Option<PathBuf> {
    let raw = std::env::var("PI_DESKTOP_BUILTIN_PLUGINS_DIR").ok()?;
    let path = PathBuf::from(raw.trim());
    if path.as_os_str().is_empty() || !path.is_dir() {
        return None;
    }
    Some(path)
}

pub struct PluginManager {
    pub(crate) data_dir: PathBuf,
    pub(crate) runtime: Vec<PluginSummary>,
    /// Ids this build ships from `resources/plugins` (ADR 0241).
    ///
    /// Recomputed from disk on every launch and never persisted: a plugin this
    /// build stops shipping must stop being protected immediately, whatever the
    /// row that survives it looks like.
    pub(crate) bundled_ids: BTreeSet<String>,
    /// Catalog channel pinned by app settings.
    pub(crate) market_channel: MarketChannel,
    /// Cancel token of the install currently running, when one is.
    ///
    /// The renderer's cancel action flips it and the download loop reads it.
    /// Only one install runs at a time — the RPC that starts one holds the
    /// state lock — so a single slot is enough.
    pub(crate) install_cancel: Option<CancelToken>,
    /// Locale a row's display fields are resolved against.
    ///
    /// The desktop shell owns the app language — `settings.language`, or the
    /// OS locale while it is `auto` — and pushes it here. Until it does, rows
    /// read English, which is the source language of the plugin contract.
    pub(crate) locale: String,
}

impl PluginManager {
    /// Build a manager against the official catalog channel.
    ///
    /// The legacy custom URL argument is accepted and ignored for compatibility.
    pub fn new(
        data_dir: &Path,
        market_channel: MarketChannel,
        _legacy_custom_url: Option<String>,
    ) -> Self {
        let mut mgr = Self {
            data_dir: data_dir.to_path_buf(),
            runtime: Vec::new(),
            bundled_ids: BTreeSet::new(),
            market_channel,
            install_cancel: None,
            locale: "en".into(),
        };
        let _ = mgr.ensure_dirs();
        if std::env::var("PI_DESKTOP_DISABLE_PLUGIN_MARKET").as_deref() != Ok("1") {
            let _ = mgr.ensure_default_catalog();
        }
        let _ = mgr.reload_from_disk();
        let _ = mgr.sync_builtin(builtin_plugins_dir().as_deref());
        mgr
    }

    /// Reconcile the registry with the plugins this application build ships.
    ///
    /// Bundled plugins are not installed by the user and cannot be uninstalled,
    /// but they are ordinary plugins in every other respect — the whole point of
    /// ADR 0104 is that first-party panel surfaces go through the same
    /// contribution channel third parties use. Their row is therefore rebuilt
    /// from the shipped manifest on every launch (so an app update refreshes the
    /// version and contributions). Existing enablement, activation scope and
    /// grants carry across. A bundled plugin that disappears from a newer build leaves the
    /// registry with it.
    ///
    /// An installed copy wins at any version until the user chooses otherwise.
    /// Apply choices only at startup so the loaded code and its grants agree.
    pub fn sync_builtin(&mut self, dir: Option<&Path>) -> Result<()> {
        let mut shipped: Vec<PluginSummary> = Vec::new();
        if let Some(dir) = dir {
            let entries = match fs::read_dir(dir) {
                Ok(entries) => entries,
                // A build without bundled plugins is valid, not an error.
                Err(_) => {
                    self.bundled_ids.clear();
                    for plugin in &mut self.runtime {
                        plugin.bundled = false;
                    }
                    return self.drop_missing_builtin(&shipped);
                }
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.join("manifest.json").exists() {
                    continue;
                }
                let manifest = match Self::read_manifest(&path) {
                    Ok(manifest) => manifest,
                    // A malformed bundled plugin is a build defect. Skip it
                    // rather than refusing to start the whole host.
                    Err(_) => continue,
                };
                let previous = self.runtime.iter().find(|p| p.id == manifest.id);
                let now = Utc::now().to_rfc3339();
                let enabled = previous
                    .map(|p| p.enabled)
                    .unwrap_or(manifest.enabled_by_default.unwrap_or(true));
                shipped.push(PluginSummary {
                    id: manifest.id.clone(),
                    name: manifest.name.clone(),
                    version: manifest.version.clone(),
                    enabled,
                    scope: previous.map(|p| p.scope.clone()).unwrap_or_default(),
                    source: "builtin".into(),
                    bundled: true,
                    alternate_version: None,
                    next_builtin: None,
                    installed_copy: None,
                    status: if enabled {
                        "ready".into()
                    } else {
                        "disabled".into()
                    },
                    error_message: None,
                    permissions: manifest
                        .permissions
                        .iter()
                        .filter(|permission| {
                            previous.is_none_or(|plugin| {
                                plugin.permissions.contains(permission)
                                    && (!permission.starts_with("fs.") || plugin.fs == manifest.fs)
                            })
                        })
                        .cloned()
                        .collect(),
                    path: Some(path.to_string_lossy().to_string()),
                    capabilities: derive_capabilities(&manifest),
                    description: manifest.description.clone(),
                    author: manifest.author.clone(),
                    installed_at: previous
                        .and_then(|p| p.installed_at.clone())
                        .or(Some(now.clone())),
                    updated_at: Some(now),
                    marketplace: None,
                    auto_update: None,
                    update_available: None,
                    // A bundled plugin has no publisher to yank it; its
                    // lifecycle is the application's own release cycle.
                    yanked: None,
                    ui: manifest.ui.clone(),
                    fs: manifest.fs.clone(),
                    settings: derive_settings(&manifest),
                    i18n: manifest.i18n.clone(),
                });
            }
        }

        self.bundled_ids = shipped.iter().map(|p| p.id.clone()).collect();
        self.drop_missing_builtin(&shipped)?;
        for summary in shipped {
            let Some(index) = self.runtime.iter().position(|p| p.id == summary.id) else {
                self.runtime.push(summary);
                continue;
            };
            let current = self.runtime.remove(index);
            self.runtime.push(Self::resolve_copy(current, summary));
        }
        // What this build ships decides the flag, not what the row says: a
        // plugin dropped from a newer build stops being bundled on the same
        // launch that drops it.
        let bundled_ids = self.bundled_ids.clone();
        for plugin in &mut self.runtime {
            plugin.bundled = bundled_ids.contains(&plugin.id);
        }
        self.save()
    }

    fn resolve_copy(mut current: PluginSummary, mut shipped: PluginSummary) -> PluginSummary {
        let builtin = current
            .next_builtin
            .take()
            .unwrap_or(current.source == "builtin");
        let mut installed = if current.source == "builtin" {
            let Some(mut saved) = current.installed_copy.take() else {
                return shipped;
            };
            saved.enabled = current.enabled;
            saved.scope = current.scope;
            saved.status = current.status;
            *saved
        } else {
            current
        };
        installed.bundled = true;
        installed.alternate_version = Some(shipped.version.clone());
        if !builtin {
            return installed;
        }
        shipped.alternate_version = Some(installed.version.clone());
        shipped.installed_copy = Some(Box::new(installed));
        shipped
    }

    pub fn select_copy(&mut self, id: &str, builtin: bool) -> Result<()> {
        let index = self
            .runtime
            .iter()
            .position(|p| p.id == id && p.bundled && p.alternate_version.is_some())
            .context("No alternate plugin copy")?;
        let row = &mut self.runtime[index];
        let previous = row.next_builtin;
        row.next_builtin = (builtin != (row.source == "builtin")).then_some(builtin);
        if let Err(error) = self.save() {
            self.runtime[index].next_builtin = previous;
            return Err(error);
        }
        Ok(())
    }

    /// Forget bundled rows this build no longer ships.
    fn drop_missing_builtin(&mut self, shipped: &[PluginSummary]) -> Result<()> {
        let keep: Vec<&str> = shipped.iter().map(|p| p.id.as_str()).collect();
        for row in &mut self.runtime {
            if keep.contains(&row.id.as_str()) {
                continue;
            }
            if let Some(saved) = row.installed_copy.take() {
                let scope = row.scope.clone();
                *row = *saved;
                row.scope = scope;
                // Losing the selected build must not launch different code.
                row.enabled = false;
                row.status = "disabled".into();
            }
            row.alternate_version = None;
            row.next_builtin = None;
            row.bundled = false;
        }
        self.runtime
            .retain(|p| p.source != "builtin" || keep.contains(&p.id.as_str()));
        Ok(())
    }

    pub(crate) fn ensure_dirs(&self) -> Result<()> {
        for rel in [
            "plugins/installed",
            "plugins/disabled",
            "plugins/data",
            "plugins/logs",
            "plugins/cache/download",
            "plugins/cache/backup",
            "plugins/market",
        ] {
            fs::create_dir_all(self.data_dir.join(rel))?;
        }
        Ok(())
    }

    pub(crate) fn registry_path(&self) -> PathBuf {
        self.data_dir.join("plugins/registry.json")
    }

    pub(crate) fn catalog_path(&self) -> PathBuf {
        self.data_dir.join("plugins/market/catalog.json")
    }

    pub(crate) fn installed_dir(&self, id: &str) -> PathBuf {
        self.data_dir
            .join("plugins/installed")
            .join(sanitize_id(id))
    }

    pub(crate) fn data_dir_for(&self, id: &str) -> PathBuf {
        self.data_dir.join("plugins/data").join(sanitize_id(id))
    }

    pub fn list(&self) -> Vec<PluginSummary> {
        self.runtime
            .iter()
            .map(|plugin| plugin.localized(&self.locale))
            .collect()
    }

    /// Refuses an id whose install / data directory and session partition
    /// would resolve to those of a different registered plugin. Rows written
    /// by older versions may carry ids the manifest check now refuses (such
    /// as `e2e.foo!bar`, stored under `e2e.foo_bar`), so the comparison runs
    /// on the storage name, not the raw id. Existing rows and directories
    /// keep their names; only the new id is refused.
    pub(crate) fn ensure_storage_identity_free(&self, id: &str) -> Result<()> {
        let identity = storage_identity(id);
        let Some(other) = self
            .runtime
            .iter()
            .find(|p| p.id != id && storage_identity(&p.id) == identity)
        else {
            return Ok(());
        };
        if other.id.eq_ignore_ascii_case(id) {
            bail!(
                "PLUGIN_INVALID: id {id} differs from installed plugin {} only in letter case",
                other.id
            );
        }
        bail!(
            "PLUGIN_INVALID: id {id} would share storage with installed plugin {}",
            other.id
        );
    }

    pub fn get(&self, id: &str) -> Option<PluginSummary> {
        self.runtime
            .iter()
            .find(|p| p.id == id)
            .map(|plugin| plugin.localized(&self.locale))
    }

    /// Follow the app language pushed down by the desktop shell.
    ///
    /// Stored rows keep the author's own strings; only reads are resolved, so
    /// switching language never rewrites the registry.
    pub fn set_locale(&mut self, locale: &str) {
        let next = locale.trim();
        // `auto` is a setting, not a locale: the desktop shell resolves it
        // before pushing. Storing it would only make every lookup read English.
        if next.is_empty() || next.eq_ignore_ascii_case("auto") {
            return;
        }
        if next != self.locale {
            self.locale = next.to_string();
        }
    }

    /// Locale a row's display text is resolved against.
    pub fn locale(&self) -> &str {
        &self.locale
    }

    pub fn reload_from_disk(&mut self) -> Result<()> {
        let path = self.registry_path();
        if !path.exists() {
            self.runtime.clear();
            return Ok(());
        }
        let raw = fs::read_to_string(path)?;
        self.runtime = serde_json::from_str(&raw).unwrap_or_default();
        for plugin in &mut self.runtime {
            if let Some(saved) = plugin.installed_copy.as_mut() {
                Self::refresh_display(saved);
            }
            Self::refresh_display(plugin);
        }
        Ok(())
    }

    fn refresh_display(plugin: &mut PluginSummary) {
        let Some(plugin_path) = plugin.path.as_deref() else {
            return;
        };
        let manifest_path = Path::new(plugin_path).join("manifest.json");
        let Ok(manifest_raw) = fs::read_to_string(manifest_path) else {
            return;
        };
        let Ok(manifest) = serde_json::from_str::<PluginManifest>(&manifest_raw) else {
            return;
        };
        plugin.settings = derive_settings(&manifest);
        plugin.i18n = manifest.i18n.clone();
    }

    pub(crate) fn save(&self) -> Result<()> {
        let path = self.registry_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        // A failed selection must leave both copies and their grants readable.
        let bytes = serde_json::to_vec_pretty(&self.runtime)?;
        let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        if let Err(error) = fs::write(&temp, bytes).and_then(|_| fs::rename(&temp, &path)) {
            let _ = fs::remove_file(temp);
            return Err(error.into());
        }
        Ok(())
    }

    pub(crate) fn upsert_summary(&mut self, summary: PluginSummary) -> Result<PluginSummary> {
        let previous = self
            .runtime
            .iter()
            .position(|p| p.id == summary.id)
            .map(|index| (index, self.runtime.remove(index)));
        // The row is stored as the author wrote it and localized on the way
        // out, so every reader of this summary gets the same treatment as
        // `list()` and `get()`.
        let response = summary.localized(&self.locale);
        self.runtime.push(summary);
        if let Err(error) = self.save() {
            self.runtime.pop();
            if let Some((index, row)) = previous {
                self.runtime.insert(index, row);
            }
            return Err(error);
        }
        Ok(response)
    }

    pub fn load_dev(&mut self, plugin_path: &str) -> Result<PluginSummary> {
        let path = PathBuf::from(plugin_path);
        let manifest = Self::read_manifest(&path)?;
        self.ensure_storage_identity_free(&manifest.id)?;
        let now = Utc::now().to_rfc3339();
        let summary = PluginSummary {
            id: manifest.id.clone(),
            name: manifest.name.clone(),
            version: manifest.version.clone(),
            enabled: true,
            scope: ActivationScope::default(),
            source: "dev".into(),
            bundled: false,
            alternate_version: None,
            next_builtin: None,
            installed_copy: None,
            status: "ready".into(),
            error_message: None,
            permissions: manifest.permissions.clone(),
            path: Some(path.to_string_lossy().to_string()),
            capabilities: derive_capabilities(&manifest),
            description: manifest.description.clone(),
            author: manifest.author.clone(),
            installed_at: Some(now.clone()),
            updated_at: Some(now),
            marketplace: None,
            auto_update: Some(false),
            update_available: None,
            yanked: None,
            ui: manifest.ui.clone(),
            fs: manifest.fs.clone(),
            settings: derive_settings(&manifest),
            i18n: manifest.i18n.clone(),
        };
        self.upsert_summary(summary)
    }

    pub fn set_enabled(&mut self, id: &str, enabled: bool) -> Result<Option<PluginSummary>> {
        if let Some(plugin) = self.runtime.iter_mut().find(|p| p.id == id) {
            plugin.enabled = enabled;
            plugin.status = if enabled {
                "ready".into()
            } else {
                "disabled".into()
            };
            plugin.updated_at = Some(Utc::now().to_rfc3339());
            let out = plugin.localized(&self.locale);
            self.save()?;
            return Ok(Some(out));
        }
        Ok(None)
    }

    /// Move a plugin between "everywhere" and "these projects". Kept separate
    /// from `set_enabled` so switching a plugin off never discards its list.
    pub fn set_scope(&mut self, id: &str, scope: ActivationScope) -> Result<Option<PluginSummary>> {
        if let Some(plugin) = self.runtime.iter_mut().find(|p| p.id == id) {
            plugin.scope = scope.normalized();
            plugin.updated_at = Some(Utc::now().to_rfc3339());
            let out = plugin.localized(&self.locale);
            self.save()?;
            return Ok(Some(out));
        }
        Ok(None)
    }

    pub fn set_auto_update(&mut self, id: &str, enabled: bool) -> Result<Option<PluginSummary>> {
        if let Some(plugin) = self.runtime.iter_mut().find(|p| p.id == id) {
            plugin.auto_update = Some(enabled);
            plugin.updated_at = Some(Utc::now().to_rfc3339());
            let out = plugin.localized(&self.locale);
            self.save()?;
            return Ok(Some(out));
        }
        Ok(None)
    }

    pub fn uninstall(&mut self, id: &str) -> Result<bool> {
        let existing = self.get(id);
        // A bundled plugin is part of the application, so there is nothing to
        // remove and its files are not ours to delete. Disabling is the
        // supported way to turn one off (ADR 0104).
        //
        // The id decides this, not the row: a bundled plugin the user updated
        // from the marketplace stays uninstallable even though it now lives
        // under `plugins/installed` and carries a marketplace source (ADR 0241).
        if self.bundled_ids.contains(id) {
            bail!("PLUGIN_INVALID: a bundled plugin cannot be uninstalled; disable it instead");
        }
        let before = self.runtime.len();
        self.runtime.retain(|p| p.id != id);
        self.save()?;
        if let Some(plugin) = existing {
            if plugin.source != "dev" {
                let installed = self.installed_dir(id);
                if installed.exists() {
                    let _ = fs::remove_dir_all(installed);
                }
            }
            // Default policy: delete plugin private data on uninstall.
            let data = self.data_dir_for(id);
            if data.exists() {
                let _ = fs::remove_dir_all(data);
            }
            let log = self
                .data_dir
                .join("plugins/logs")
                .join(format!("{}.log", sanitize_id(id)));
            let _ = fs::remove_file(log);
        }
        Ok(self.runtime.len() < before)
    }

    pub fn grant_permissions(
        &mut self,
        id: &str,
        permissions: Vec<String>,
    ) -> Result<Option<PluginSummary>> {
        if let Some(plugin) = self.runtime.iter_mut().find(|p| p.id == id) {
            for perm in permissions {
                if !plugin.permissions.iter().any(|p| p == &perm) {
                    plugin.permissions.push(perm);
                }
            }
            plugin.updated_at = Some(Utc::now().to_rfc3339());
            let out = plugin.localized(&self.locale);
            self.save()?;
            return Ok(Some(out));
        }
        Ok(None)
    }

    pub fn revoke_permissions(
        &mut self,
        id: &str,
        permissions: Vec<String>,
    ) -> Result<Option<PluginSummary>> {
        if let Some(plugin) = self.runtime.iter_mut().find(|p| p.id == id) {
            plugin.permissions.retain(|p| !permissions.contains(p));
            if let Some(saved) = plugin.installed_copy.as_mut() {
                saved.permissions.retain(|p| !permissions.contains(p));
            }
            plugin.updated_at = Some(Utc::now().to_rfc3339());
            let out = plugin.localized(&self.locale);
            self.save()?;
            return Ok(Some(out));
        }
        Ok(None)
    }
}

/// Name a plugin id resolves to on disk and in its session partition, folded
/// the way the platforms fold it: characters outside `[A-Za-z0-9._-]` become
/// `_` (`sanitize_id`), Windows drops trailing dots, and case-insensitive file
/// systems ignore letter case. Two ids with the same identity share storage.
fn storage_identity(id: &str) -> String {
    sanitize_id(id).trim_end_matches('.').to_ascii_lowercase()
}
