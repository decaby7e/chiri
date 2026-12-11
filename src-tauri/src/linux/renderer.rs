//! Linux renderer preferences must be read before GTK/WebKit starts. These are
//! machine-local settings, not WebView localStorage or portable account settings.
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;

const SETTINGS_FILE: &str = "renderer-settings.json";
const RENDERER_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedPreferences {
    compatibility_mode: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RendererPreferencesSnapshot {
    compatibility_mode: bool,
    applied_compatibility_mode: bool,
}

pub struct RendererPreferences {
    path: Option<PathBuf>,
    compatibility_mode: Mutex<bool>,
    applied_compatibility_mode: bool,
}

// A saved choice takes precedence over inherited environment settings: relaunch
// inherits the old process's environment, which must not defeat a pending change.
fn resolve_mode(saved: Option<bool>, environment: Option<&str>) -> bool {
    saved.unwrap_or(environment != Some("0"))
}

fn read_preference(path: &Path) -> io::Result<Option<bool>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let saved: SavedPreferences = serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Invalid renderer preferences"))?;
    Ok(Some(saved.compatibility_mode))
}

fn write_preference(path: &Path, compatibility_mode: bool) -> io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Missing configuration directory",
        )
    })?;
    fs::create_dir_all(parent)?;
    let temporary = parent.join(format!(
        ".renderer-settings-{}-{}.tmp",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let bytes = serde_json::to_vec_pretty(&SavedPreferences { compatibility_mode })?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)?;
    let result = (|| {
        file.write_all(&bytes)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

impl RendererPreferences {
    fn load(path: Option<PathBuf>, environment: Option<&str>) -> Self {
        let saved = path
            .as_deref()
            .and_then(|path| match read_preference(path) {
                Ok(value) => value,
                Err(_) => {
                    // Never include configuration contents in startup diagnostics.
                    eprintln!(
                        "[Renderer] Could not load renderer preferences; using startup defaults"
                    );
                    None
                }
            });
        let applied = resolve_mode(saved, environment);
        Self {
            path,
            compatibility_mode: Mutex::new(applied),
            applied_compatibility_mode: applied,
        }
    }

    fn snapshot(&self) -> RendererPreferencesSnapshot {
        RendererPreferencesSnapshot {
            compatibility_mode: *self.compatibility_mode.lock(),
            applied_compatibility_mode: self.applied_compatibility_mode,
        }
    }

    fn save(&self, compatibility_mode: bool) -> io::Result<RendererPreferencesSnapshot> {
        let path = self.path.as_deref().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "Configuration directory unavailable",
            )
        })?;
        let mut current = self.compatibility_mode.lock();
        write_preference(path, compatibility_mode)?;
        *current = compatibility_mode;
        Ok(RendererPreferencesSnapshot {
            compatibility_mode,
            applied_compatibility_mode: self.applied_compatibility_mode,
        })
    }
}

pub fn configure_process_environment(identifier: &str) -> RendererPreferences {
    let path = dirs::config_dir().map(|directory| directory.join(identifier).join(SETTINGS_FILE));
    let environment = std::env::var(RENDERER_ENV).ok();
    let preferences = RendererPreferences::load(path, environment.as_deref());
    // Preserve the conservative NVIDIA/Wayland workaround for unconfigured
    // installations. Disabling compatibility mode enables the normal DMA-BUF path.
    std::env::set_var(
        RENDERER_ENV,
        if preferences.applied_compatibility_mode {
            "1"
        } else {
            "0"
        },
    );
    preferences
}

#[tauri::command]
pub fn get_linux_renderer_preferences(
    preferences: tauri::State<'_, RendererPreferences>,
) -> RendererPreferencesSnapshot {
    preferences.snapshot()
}

#[tauri::command]
pub async fn set_linux_renderer_preferences(
    app: tauri::AppHandle,
    compatibility_mode: bool,
) -> Result<RendererPreferencesSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<RendererPreferences>()
            .save(compatibility_mode)
            .map_err(|_| "Could not save renderer preferences.".to_string())
    })
    .await
    .map_err(|_| "Could not save renderer preferences.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "chiri-renderer-test-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn settings_path(&self) -> PathBuf {
            self.0.join("config").join(SETTINGS_FILE)
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn defaults_preserve_compatibility_and_allow_initial_environment_override() {
        assert!(resolve_mode(None, None));
        assert!(resolve_mode(None, Some("1")));
        assert!(resolve_mode(None, Some("invalid")));
        assert!(!resolve_mode(None, Some("0")));
    }

    #[test]
    fn saved_choice_overrides_environment_inherited_on_relaunch() {
        assert!(!resolve_mode(Some(false), Some("1")));
        assert!(resolve_mode(Some(true), Some("0")));
    }

    #[test]
    fn saving_does_not_claim_the_renderer_changed_until_next_start() {
        let directory = TestDirectory::new();
        let path = directory.settings_path();
        let preferences = RendererPreferences::load(Some(path.clone()), None);
        let pending = preferences.save(false).unwrap();
        assert!(!pending.compatibility_mode);
        assert!(pending.applied_compatibility_mode);
        let restarted = RendererPreferences::load(Some(path), Some("1"));
        assert_eq!(
            restarted.snapshot(),
            RendererPreferencesSnapshot {
                compatibility_mode: false,
                applied_compatibility_mode: false,
            }
        );
    }

    #[test]
    fn returning_to_applied_choice_clears_restart_requirement() {
        let directory = TestDirectory::new();
        let preferences = RendererPreferences::load(Some(directory.settings_path()), None);
        preferences.save(false).unwrap();
        let reverted = preferences.save(true).unwrap();
        assert_eq!(
            reverted.compatibility_mode,
            reverted.applied_compatibility_mode
        );
    }

    #[test]
    fn preference_file_is_private_atomic_and_contains_only_renderer_choice() {
        let directory = TestDirectory::new();
        let path = directory.settings_path();
        write_preference(&path, false).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let json: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(json, serde_json::json!({"compatibilityMode": false}));
        write_preference(&path, true).unwrap();
        assert_eq!(read_preference(&path).unwrap(), Some(true));
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn malformed_preference_uses_safe_default_and_is_repairable() {
        let directory = TestDirectory::new();
        let path = directory.settings_path();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"{invalid").unwrap();
        let preferences = RendererPreferences::load(Some(path.clone()), None);
        assert!(preferences.snapshot().compatibility_mode);
        preferences.save(false).unwrap();
        assert_eq!(read_preference(&path).unwrap(), Some(false));
    }

    #[test]
    fn failed_save_keeps_previous_state_and_leaves_no_partial_file() {
        let directory = TestDirectory::new();
        let path = directory.settings_path();
        let preferences = RendererPreferences::load(Some(path.clone()), None);
        fs::write(path.parent().unwrap(), b"not a directory").unwrap();
        assert!(preferences.save(false).is_err());
        assert!(preferences.snapshot().compatibility_mode);
        assert!(preferences.snapshot().applied_compatibility_mode);
        assert!(!path.exists());
    }
}
