//! Silent self-update from GitHub Releases (`latest.json`, signed with the Tauri updater key).
//!
//! Only on demand, from the button in Settings (`check_for_update`): never on its own. A newer release is
//! downloaded (tried up to three times when the connection drops), the native taskbar is restored (invariant 2),
//! then the passive NSIS installer replaces the exe and relaunches Orbit. Each phase is sent to the Settings
//! window as `update:status`, a failure included. A dev / cargo build (`debug_assertions`) never installs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::AppState;
use crate::win32::taskbar::{self, TaskbarMode};
use crate::win32::window_manager;

/// One check (and install) at a time: the loop and the Settings button share it.
static BUSY: AtomicBool = AtomicBool::new(false);
/// The version downloading / installing in the background, while it does.
static INSTALLING: Mutex<Option<String>> = Mutex::new(None);

/// What the update running in the background is doing (`update:status`, read by the Settings window).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum UpdateStatus {
    /// `percent` is None while the server gives no size; `attempt` counts from 1.
    Downloading { version: String, percent: Option<u8>, attempt: u32 },
    /// Downloaded and verified: the installer is starting and will close Orbit.
    Installing { version: String },
    /// Nothing was installed and Orbit keeps running.
    Failed { version: String, error: String },
}

/// `None`: this is the latest version. `Some(version)`: that release is downloading and installs on its own.
pub async fn check(app: &AppHandle) -> Result<Option<String>, String> {
    if !app.config().plugins.0.contains_key("updater") {
        return Err("Signed Orbit updates are not configured. See the SV-DATCORE/datcore-orbit releases on GitHub.".into());
    }
    if app.state::<AppState>().is_session_shell() {
        return Err("Restore Explorer before updating Orbit in this session.".into());
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return busy_answer(INSTALLING.lock().clone());
    }
    let found = match app.updater() {
        Ok(updater) => updater.check().await.map_err(|e| e.to_string()),
        Err(err) => Err(err.to_string()),
    };
    let update = match found {
        Ok(Some(update)) if !cfg!(debug_assertions) => update,
        other => {
            BUSY.store(false, Ordering::SeqCst);
            return other.map(|u| u.map(|u| u.version));
        }
    };
    let version = update.version.clone();
    crate::win32::exit_log(&format!("update: installing {version}"));
    *INSTALLING.lock() = Some(version.clone());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = install(&app, &update).await {
            crate::win32::exit_log(&format!("update install failed: {err}"));
            emit(&app, UpdateStatus::Failed { version: update.version.clone(), error: err.to_string() });
        }
        *INSTALLING.lock() = None;
        BUSY.store(false, Ordering::SeqCst);
    });
    Ok(Some(version))
}

/// A check while another runs: a Settings window reopened during a download follows that download (its
/// `update:status` keeps coming); two checks at once is an error.
fn busy_answer(installing: Option<String>) -> Result<Option<String>, String> {
    installing.map(Some).ok_or_else(|| "an update check is already running".into())
}

fn emit(app: &AppHandle, status: UpdateStatus) {
    if let Err(err) = app.emit("update:status", &status) {
        crate::win32::exit_log(&format!("update: status not sent ({err})"));
    }
}

/// Whole percent of a download, None without a known size.
fn percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|t| *t > 0)?;
    Some((downloaded.saturating_mul(100) / total).min(100) as u8)
}

/// Wait before download attempt `failed + 1`, None once three attempts failed.
fn retry_delay(failed: u32) -> Option<Duration> {
    match failed {
        1 => Some(Duration::from_secs(2)),
        2 => Some(Duration::from_secs(5)),
        _ => None,
    }
}

/// A dropped or refused connection (« error decoding response body », a 502…) may work on the next try; a bad
/// signature or a release without this platform never will.
fn retryable(err: &Error) -> bool {
    match err {
        Error::Reqwest(_) => true,
        // « Download request failed with status: 404 Not Found »: a 4xx answer will not change on the next try.
        Error::Network(message) => !message.contains("status: 4"),
        _ => false,
    }
}

/// Download (and verify) the release, starting over after a dropped connection.
async fn download(app: &AppHandle, update: &Update) -> tauri_plugin_updater::Result<Vec<u8>> {
    let mut attempt = 1;
    loop {
        let mut downloaded = 0u64;
        let mut shown = None;
        emit(app, UpdateStatus::Downloading { version: update.version.clone(), percent: None, attempt });
        let on_chunk = |len: usize, total: Option<u64>| {
            downloaded += len as u64;
            let now = percent(downloaded, total);
            if now != shown {
                shown = now;
                emit(app, UpdateStatus::Downloading { version: update.version.clone(), percent: now, attempt });
            }
        };
        match update.download(on_chunk, || {}).await {
            Ok(bytes) => return Ok(bytes),
            Err(err) if retryable(&err) => {
                let Some(wait) = retry_delay(attempt) else { return Err(err) };
                crate::win32::exit_log(&format!("update: download attempt {attempt} failed ({err}), retrying"));
                tokio::time::sleep(wait).await;
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

async fn install(app: &AppHandle, update: &Update) -> tauri_plugin_updater::Result<()> {
    let bytes = download(app, update).await?;
    emit(app, UpdateStatus::Installing { version: update.version.clone() });
    taskbar::restore_for_exit();
    // On success the installer is started and this process exits.
    let result = update.install(&bytes);
    if result.is_err() && taskbar::quitting() {
        // The installer never took over (an antivirus blocked it...) and Orbit keeps running: hand the taskbar back
        // to the user's mode instead of leaving Windows' bar out next to the dock, unable to hide it again until the
        // next start (#13).
        taskbar::cancel_quit();
        let mode = app.state::<AppState>().settings.read().taskbar_mode.clone();
        taskbar::apply(TaskbarMode::parse(&mode));
        window_manager::layout_windows(app);
    }
    result
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;
    use tauri_plugin_updater::Error;

    use super::{UpdateStatus, busy_answer, percent, retry_delay, retryable};

    #[test]
    fn progress_is_a_whole_percent() {
        assert_eq!(percent(0, Some(200)), Some(0));
        assert_eq!(percent(50, Some(200)), Some(25));
        assert_eq!(percent(250, Some(200)), Some(100), "never past 100");
        assert_eq!(percent(10, None), None, "no Content-Length: no percent");
        assert_eq!(percent(10, Some(0)), None);
    }

    #[test]
    fn a_dropped_download_is_tried_three_times() {
        assert_eq!(retry_delay(1), Some(Duration::from_secs(2)));
        assert_eq!(retry_delay(2), Some(Duration::from_secs(5)));
        assert_eq!(retry_delay(3), None);
    }

    #[test]
    fn only_network_failures_are_retried() {
        assert!(retryable(&Error::Network("Download request failed with status: 502 Bad Gateway".into())));
        assert!(!retryable(&Error::Network("Download request failed with status: 404 Not Found".into())), "a missing file stays missing");
        assert!(!retryable(&Error::ReleaseNotFound));
        assert!(!retryable(&Error::TargetNotFound("windows-x86_64".into())));
    }

    #[test]
    fn a_second_check_joins_the_download_under_way() {
        // Settings reopened while an update downloads: its badge follows that download instead of reporting a failure.
        assert_eq!(busy_answer(Some("2.1.6".into())), Ok(Some("2.1.6".into())));
        assert!(busy_answer(None).is_err(), "two checks at once");
    }

    #[test]
    fn the_settings_window_reads_each_phase() {
        let downloading = UpdateStatus::Downloading { version: "2.1.6".into(), percent: Some(42), attempt: 2 };
        assert_eq!(serde_json::to_value(downloading).unwrap(), json!({ "phase": "downloading", "version": "2.1.6", "percent": 42, "attempt": 2 }));
        let installing = UpdateStatus::Installing { version: "2.1.6".into() };
        assert_eq!(serde_json::to_value(installing).unwrap(), json!({ "phase": "installing", "version": "2.1.6" }));
        let failed = UpdateStatus::Failed { version: "2.1.6".into(), error: "error decoding response body".into() };
        assert_eq!(serde_json::to_value(failed).unwrap(), json!({ "phase": "failed", "version": "2.1.6", "error": "error decoding response body" }));
    }
}
