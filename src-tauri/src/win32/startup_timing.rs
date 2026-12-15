//! Local timings for the two most recent sign-ins. A manual launch never
//! replaces them. Windows timestamps and session identifiers are not stored.
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use windows::Win32::Foundation::FILETIME;
use windows::Win32::System::RemoteDesktop::{
    WTS_CURRENT_SESSION, WTSFreeMemory, WTSINFOW, WTSQuerySessionInformationW, WTSSessionInfo,
};
use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
use windows::core::PWSTR;

use crate::AppState;
use super::scheduled_start::{self, Schedule};

pub const SIGN_IN_FLAG: &str = "--orbit-sign-in";
const KEY: &str = "sign_in_timings_v1";
static TRAY_SEEN: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignIn {
    exclusive: bool,
    #[serde(default)]
    scheduled: bool,
    #[serde(default)]
    priority: bool,
    wait_ms: Option<u64>,
    dock_ms: u64,
    tray_seen: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    dock_ms: Option<u64>,
    sign_ins: Vec<SignIn>,
    trial_available: bool,
    trial_pending: bool,
    priority_enabled: bool,
}

fn automatic(exclusive: bool, args: &[std::ffi::OsString]) -> bool {
    exclusive || matches!(args, [flag] if flag == SIGN_IN_FLAG) || Schedule::from_args(args).is_some()
}

/// A visible window style is evidence to investigate, not a screen recording.
pub fn observe_taskbar() {
    if !TRAY_SEEN.load(Ordering::Relaxed)
        && super::taskbar::find_taskbars().into_iter().any(|h| unsafe { IsWindowVisible(h).as_bool() })
    {
        TRAY_SEEN.store(true, Ordering::Relaxed);
    }
}

fn wait_ms(logon: i64, created: u64) -> Option<u64> {
    // Both timestamps are 100 ns ticks since 1601. Reject a missing session
    // time, backwards clock jumps and implausible delayed launch samples.
    let delta = created.checked_sub(u64::try_from(logon).ok()?)?;
    (logon > 0 && delta <= 24 * 3600 * 10_000_000).then_some(delta / 10_000)
}

fn session_wait_ms() -> Option<u64> {
    let mut created = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let mut buffer = PWSTR::null();
    let mut bytes = 0;
    unsafe {
        GetProcessTimes(GetCurrentProcess(), &mut created, &mut exit, &mut kernel, &mut user).ok()?;
        WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfo, &mut buffer, &mut bytes).ok()?;
        if buffer.is_null() {
            return None;
        }
        // The WTS allocation belongs to the caller, including on short reads.
        let logon = (bytes as usize >= std::mem::size_of::<WTSINFOW>())
            .then(|| std::ptr::addr_of!((*buffer.0.cast::<WTSINFOW>()).LogonTime).read_unaligned());
        WTSFreeMemory(buffer.0.cast());
        wait_ms(logon?, (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
}

fn history(stored: Option<&str>, latest: Option<SignIn>) -> Vec<SignIn> {
    let old = stored.and_then(|s| serde_json::from_str::<Vec<SignIn>>(s).ok()).unwrap_or_default();
    latest.into_iter().chain(old).take(2).collect()
}

pub fn record(app: &AppHandle, exclusive: bool, dock_ms: u64) {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    if !automatic(exclusive, &args) {
        return;
    }
    let schedule = if exclusive { None } else { Schedule::from_args(&args) };
    let tray_seen = TRAY_SEEN.load(Ordering::Relaxed);
    let handle = app.clone();
    // WTS and disk I/O must never delay the handoff or the recovery signal.
    tauri::async_runtime::spawn_blocking(move || {
        let db = &handle.state::<AppState>().db;
        if schedule == Some(Schedule::Trial) && scheduled_start::set(Schedule::Trial, false).is_err() {
            crate::diagnostics::note("startup", "warn", "could not restore normal sign-in after trial");
        }
        let entry = SignIn {
            exclusive, scheduled: schedule.is_some(), priority: schedule == Some(Schedule::Priority),
            wait_ms: session_wait_ms(), dock_ms, tray_seen,
        };
        let entries = history(db.kv_get(KEY).as_deref(), Some(entry));
        if let Ok(json) = serde_json::to_string(&entries) {
            if db.kv_set(KEY, &json).is_err() {
                crate::diagnostics::note("startup", "warn", "could not save sign-in timings");
            }
        }
    });
}

#[tauri::command]
pub fn startup_report(state: State<'_, AppState>) -> Report {
    let schedule = scheduled_start::active();
    Report {
        dock_ms: crate::diagnostics::dock_startup_ms(),
        sign_ins: history(state.db.kv_get(KEY).as_deref(), None),
        trial_available: !state.is_session_shell() && state.settings.read().launch_at_login && scheduled_start::available(),
        trial_pending: schedule == Some(Schedule::Trial),
        priority_enabled: schedule == Some(Schedule::Priority),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_manual_and_helper_launches() {
        assert!(!automatic(false, &[]));
        assert!(!automatic(false, &["--helper".into(), SIGN_IN_FLAG.into()]));
        assert!(automatic(false, &[SIGN_IN_FLAG.into()]));
        assert!(automatic(false, &[Schedule::Trial.flag().into()]));
        assert!(automatic(false, &[Schedule::Priority.flag().into()]));
        assert!(!automatic(false, &[Schedule::Priority.flag().into(), "extra".into()]));
        assert!(automatic(true, &["--orbit-session-dock".into(), "123".into()]));
    }

    #[test]
    fn priority_preserves_the_previous_trial_without_relabelling_it() {
        let trial = r#"[{"exclusive":false,"scheduled":true,"waitMs":500,"dockMs":750,"traySeen":true}]"#;
        let stored = history(Some(trial), None);
        assert!(stored[0].scheduled && !stored[0].priority);
        let priority = SignIn { priority: true, ..stored[0].clone() };
        let both = history(Some(trial), Some(priority.clone()));
        let encoded = serde_json::to_string(&both).unwrap();
        assert_eq!(history(Some(&encoded), None), [priority, stored[0].clone()]);
    }

    #[test]
    fn windows_ticks_preserve_real_wait_and_reject_invalid_clocks() {
        let start = 133_456_789_000_000_000;
        assert_eq!(wait_ms(start, start as u64 + 391_230_000), Some(39_123));
        assert_eq!(wait_ms(start, start as u64), Some(0));
        assert_eq!(wait_ms(0, 1000), None);
        assert_eq!(wait_ms(-1, 1000), None);
        assert_eq!(wait_ms(start, start as u64 - 1), None);
        assert_eq!(wait_ms(start, start as u64 + 900_000_000_000), None);
    }

    #[test]
    fn history_is_bounded_and_survives_missing_timing_and_relaunches() {
        let one = SignIn { exclusive: false, scheduled: false, priority: false, wait_ms: Some(70), dock_ms: 980, tray_seen: true };
        let two = SignIn { exclusive: true, scheduled: false, priority: false, wait_ms: None, dock_ms: 720, tray_seen: false };
        assert_eq!(history(Some(r#"[{"exclusive":false,"waitMs":70,"dockMs":980,"traySeen":true}]"#), None), [one.clone()]);
        let stored = serde_json::to_string(&[one.clone(), two.clone()]).unwrap();
        assert_eq!(history(Some("bad"), None), []);
        assert_eq!(history(Some(&stored), None), [one.clone(), two.clone()]);
        assert_eq!(history(Some(&stored), Some(two.clone())), [two, one]);
    }

    #[test]
    #[ignore = "requires a real interactive Windows session less than 24 hours old"]
    fn current_windows_session_has_a_usable_timestamp() {
        assert!(session_wait_ms().is_some());
    }
}
