//! « Signaler un bug »: a snapshot of Orbit's state and of the PC, taken the moment it is asked for. Ctrl+Alt+Shift+B
//! takes it before Settings opens, so a stuck auto-hide or a window eating clicks is caught as it is. Nothing is ever
//! sent: the user previews it, then copies it into a GitHub issue or saves it. The user-profile path, the user name and
//! anything that looks like a key or a token are masked here (`sanitize`), before the UI or a file sees it.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::AppState;
use crate::win32::{genie, os, telemetry, win_key, window_manager};

const RING: usize = 50;
const MASK: &str = "***REDACTED***";
/// A snapshot taken by the hotkey is the one shown if Settings asks for it within this time.
const HOTKEY_SNAPSHOT_FRESH: Duration = Duration::from_secs(120);

static ERRORS: Lazy<Mutex<VecDeque<Value>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(RING)));
static ACTIVITY: Lazy<Mutex<VecDeque<Value>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(RING)));
static HOTKEY_SNAPSHOT: Lazy<Mutex<Option<(Instant, Value)>>> = Lazy::new(|| Mutex::new(None));
static STARTED: Lazy<Instant> = Lazy::new(Instant::now);
static DOCK_READY_MS: std::sync::OnceLock<u64> = std::sync::OnceLock::new();

/// Starts the uptime clock (called first thing in `run`; lazily it would start at the first report).
pub fn mark_start() {
    Lazy::force(&STARTED);
}

/// Time in this dock process only. It excludes Windows boot and time waiting
/// for Windows to launch Orbit, so it cannot measure total sign-in time.
pub fn record_interactive_dock() -> u64 {
    *DOCK_READY_MS.get_or_init(|| STARTED.elapsed().as_millis() as u64)
}

#[tauri::command]
pub fn dock_startup_ms() -> Option<u64> {
    DOCK_READY_MS.get().copied()
}

/// Keep an error or warning (backend, or a page via `report_client_error`) for the next report. The last 50 only.
pub fn note(source: &str, level: &str, message: &str) {
    let message: String = message.chars().take(600).collect();
    let mut ring = ERRORS.lock();
    if ring.back().is_some_and(|last| last["message"] == message.as_str() && last["source"] == source) {
        return;
    }
    if ring.len() == RING {
        ring.pop_front();
    }
    ring.push_back(json!({ "at": chrono::Local::now().format("%H:%M:%S").to_string(), "source": source, "level": level, "message": message }));
}

/// One of Orbit's own actions, for the report's « what happened before » trail (memory only, the last 50; a repeat of
/// the last one counts up). Only code names: never keystrokes, window titles or other apps' content.
/// `source`: a window label for clicks / menus, "settings", "winkey", "hotkey", or "system" for state changes.
pub fn action(source: &str, what: &str) {
    let what: String = what.chars().take(240).collect();
    let at = chrono::Local::now().format("%H:%M:%S").to_string();
    let mut ring = ACTIVITY.lock();
    if let Some(last) = ring.back_mut().filter(|last| last["what"] == what.as_str() && last["source"] == source) {
        last["times"] = json!(last["times"].as_u64().unwrap_or(1) + 1);
        last["at"] = json!(at);
        return;
    }
    if ring.len() == RING {
        ring.pop_front();
    }
    ring.push_back(json!({ "at": at, "source": source, "what": what, "times": 1 }));
}

/// « settings changed: theme "rose" -> "white", accounts »: whitelisted settings with their values, the rest by name. Pure.
pub fn settings_changes(before: &Value, after: &Value) -> Option<String> {
    let (Some(before), Some(after)) = (before.as_object(), after.as_object()) else { return None };
    // Sorted: the map's order depends on serde_json's `preserve_order` feature.
    let mut parts: Vec<String> = after
        .iter()
        .filter(|(key, value)| before.get(*key) != Some(*value))
        .map(|(key, value)| match before.get(key) {
            Some(old) if SETTINGS_KEYS.contains(&key.as_str()) => format!("{key} {old} -> {value}"),
            _ => key.clone(),
        })
        .collect();
    parts.sort();
    (!parts.is_empty()).then(|| format!("settings changed: {}", parts.join(", ")))
}

/// A saved settings document, into the trail.
pub fn settings_saved<T: serde::Serialize>(before: &T, after: &T) {
    if let (Ok(before), Ok(after)) = (serde_json::to_value(before), serde_json::to_value(after)) {
        if let Some(what) = settings_changes(&before, &after) {
            action("settings", &what);
        }
    }
}

/// Mask what must not leave the PC: the profile folder, the user name, keys and tokens. Pure.
pub fn sanitize(text: &str, profile: Option<&str>, user: Option<&str>) -> String {
    let mut out = text.to_string();
    if let Some(profile) = profile.filter(|p| p.len() > 3) {
        out = replace_ci(&out, profile, "%USERPROFILE%");
        out = replace_ci(&out, &profile.replace('\\', "/"), "%USERPROFILE%");
    }
    if let Some(user) = user.filter(|u| u.chars().count() >= 3) {
        out = replace_ci(&out, user, "<user>");
    }
    mask_secrets(&out)
}

fn replace_ci(text: &str, needle: &str, with: &str) -> String {
    let lower = text.to_lowercase();
    let needle = needle.to_lowercase();
    // to_lowercase can change byte lengths (non-ASCII): only replace when offsets line up.
    if needle.is_empty() || lower.len() != text.len() {
        return text.replace(&needle, with);
    }
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(i) = lower[at..].find(&needle) {
        out.push_str(&text[at..at + i]);
        out.push_str(with);
        at += i + needle.len();
    }
    out.push_str(&text[at..]);
    out
}

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '_' | '=' | '-' | '.' | '~')
}

/// `key=value` / `Bearer value` after a secret-sounding word, and long opaque runs (API keys, JWTs, base64 blobs).
fn mask_secrets(text: &str) -> String {
    const WORDS: [&str; 9] = ["api_key", "apikey", "api-key", "token", "secret", "password", "passwd", "authorization", "bearer"];
    let chars: Vec<char> = text.chars().collect();
    let lower: Vec<char> = text.to_lowercase().chars().collect();
    let words: Vec<Vec<char>> = WORDS.iter().map(|w| w.chars().collect()).collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let word = if lower.len() == chars.len() { words.iter().find(|w| lower[i..].starts_with(w)) } else { None };
        if let Some(word) = word {
            let end = i + word.len();
            let mut start = end;
            while start < chars.len() && matches!(chars[start], ' ' | ':' | '=' | '"' | '\'') {
                start += 1;
            }
            let mut k = start;
            while k < chars.len() && !chars[k].is_whitespace() && !matches!(chars[k], '"' | '\'' | ',' | ';' | '&' | '}') {
                k += 1;
            }
            let value: String = lower[start..k].iter().collect();
            // « Authorization: Bearer x »: the value is « Bearer », whose own value is the secret (next turn).
            if start > end && WORDS.contains(&value.as_str()) {
                out.extend(&chars[i..start]);
                i = start;
                continue;
            }
            if start > end && k - start >= 4 {
                out.extend(&chars[i..start]);
                out.push_str(MASK);
                i = k;
                continue;
            }
        }
        if token_char(chars[i]) {
            let start = i;
            while i < chars.len() && token_char(chars[i]) {
                i += 1;
            }
            let run = &chars[start..i];
            let letters = run.iter().any(|c| c.is_ascii_alphabetic());
            let digits = run.iter().any(|c| c.is_ascii_digit());
            if run.len() >= 32 && letters && digits {
                out.push_str(MASK);
            } else {
                out.extend(run);
            }
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn sanitize_value(value: &mut Value, profile: Option<&str>, user: Option<&str>) {
    match value {
        Value::String(s) => *s = sanitize(s, profile, user),
        Value::Array(items) => items.iter_mut().for_each(|v| sanitize_value(v, profile, user)),
        Value::Object(map) => map.values_mut().for_each(|v| sanitize_value(v, profile, user)),
        _ => {}
    }
}

/// Appearance and behaviour settings only: no location, accounts, providers, paths or custom CSS.
const SETTINGS_KEYS: [&str; 39] = [
    "theme", "size", "position", "monitorPinned", "taskbarMode", "hideOnFullscreen", "desktopOnly", "fullscreenDwellReveal", "autoHideDock",
    "dockAllMonitors", "glassAllMonitors", "macosWindowAnimation", "windowAnimationStyle", "windowAnimationSpeed", "glassTint",
    "simulation", "doNotDisturb", "launchAtLogin", "ecoMode", "language", "glassFrostLevel", "clearMode", "musicAmbiance",
    "glassBulge", "captureVisible", "disabledModules", "appsScope", "winKeySearch", "winKeyMenu", "searchHotkey", "windowOverlap",
    "dockOffset", "fullWidth", "barOutline", "startButtonWidth", "startButtonFit", "dockRadius", "glassRefraction", "schema",
];

fn monitors() -> Vec<Value> {
    use windows::Win32::Foundation::{LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplayMonitors, EnumDisplaySettingsW, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
    };
    use windows::core::{BOOL, PCWSTR};
    unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        let out = unsafe { &mut *(out.0 as *mut Vec<Value>) };
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(monitor, &mut info as *mut MONITORINFOEXW as *mut _) }.as_bool() {
            let mut mode = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
            let hz = unsafe { EnumDisplaySettingsW(PCWSTR(info.szDevice.as_ptr()), ENUM_CURRENT_SETTINGS, &mut mode) }.as_bool().then_some(mode.dmDisplayFrequency);
            let (m, w) = (info.monitorInfo.rcMonitor, info.monitorInfo.rcWork);
            out.push(json!({
                "device": crate::win32::from_wide(&info.szDevice),
                "primary": info.monitorInfo.dwFlags & 1 != 0,
                "rect": [m.left, m.top, m.right - m.left, m.bottom - m.top],
                "workArea": [w.left, w.top, w.right - w.left, w.bottom - w.top],
                "refreshHz": hz,
            }));
        }
        true.into()
    }
    let mut out: Vec<Value> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut out as *mut Vec<Value> as isize));
    }
    out
}

/// Last lines of `%APPDATA%\datcore-orbit\exit.log` (quits, panics, DXGI failures, watchdog notes).
fn exit_log_tail(lines: usize) -> Vec<String> {
    let Some(path) = std::env::var_os("APPDATA").map(|a| std::path::PathBuf::from(a).join("datcore-orbit").join("exit.log")) else { return Vec::new() };
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].iter().map(|l| l.to_string()).collect()
}

/// A fresh, sanitized snapshot. `trigger`: "hotkey", "menu" or "settings".
pub fn capture(app: &AppHandle, trigger: &str) -> Value {
    let state = app.state::<AppState>();
    let settings = serde_json::to_value(&*state.settings.read()).unwrap_or(Value::Null);
    let mut picked = serde_json::Map::new();
    for key in SETTINGS_KEYS {
        if let Some(v) = settings.get(key) {
            picked.insert(key.to_string(), v.clone());
        }
    }
    picked.insert("customCss".into(), json!(settings.get("customCss").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())));
    picked.insert("startButtonImage".into(), json!(settings.get("startButtonImagePath").and_then(Value::as_str).is_some_and(|s| !s.is_empty())));
    let layout: Vec<Value> = state
        .db
        .kv_get("layout")
        .and_then(|j| serde_json::from_str::<Vec<Value>>(&j).ok())
        .unwrap_or_default()
        .iter()
        .map(|i| json!({ "widget": i["widgetId"], "span": i["span"] }))
        .collect();
    let v = os::version();
    let (used, total, load) = telemetry::memory();
    let mut snapshot = json!({
        "capturedAt": chrono::Local::now().format("%Y-%m-%d %H:%M:%S %:z").to_string(),
        "trigger": trigger,
        "orbit": {
            "version": app.package_info().version.to_string(),
            "build": if cfg!(debug_assertions) { "debug" } else { "release" },
            "arch": std::env::consts::ARCH,
            "uptimeSeconds": STARTED.elapsed().as_secs(),
        },
        "system": {
            "windows": format!("{} {}.{} build {}", v.name(), v.major, v.minor, v.build),
            "webview2": tauri::webview_version().unwrap_or_else(|e| format!("unknown ({e})")),
            "logicalProcessors": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0),
            "memoryGiB": { "used": (used * 10.0).round() / 10.0, "total": (total * 10.0).round() / 10.0, "loadPercent": load },
            "gpu": telemetry::gpu_adapter().map(|g| g.0),
            "monitors": monitors(),
        },
        "state": window_manager::diagnostics(app),
        "hooks": { "winKey": win_key::diagnostics(), "titleBarMinimizeHook": genie::title_bar_hook_on(), "genieRunning": genie::busy() },
        "glass": crate::graphics::status(),
        "settings": picked,
        "dockWidgets": layout,
        "recentActivity": ACTIVITY.lock().iter().cloned().collect::<Vec<_>>(),
        "recentErrors": ERRORS.lock().iter().cloned().collect::<Vec<_>>(),
        "exitLog": exit_log_tail(20),
    });
    let profile = std::env::var("USERPROFILE").ok();
    let user = std::env::var("USERNAME").ok();
    sanitize_value(&mut snapshot, profile.as_deref(), user.as_deref());
    snapshot
}

/// Ctrl+Alt+Shift+B (`hotkey`) or the dock menu (`menu`): snapshot first (the glitch is still on screen), then
/// Settings › Signaler un bug.
pub fn open_report(app: &AppHandle, trigger: &str) {
    let snapshot = capture(app, trigger);
    *HOTKEY_SNAPSHOT.lock() = Some((Instant::now(), snapshot));
    if let Err(e) = window_manager::open_modal(app, "settings", Some("report")) {
        note("backend", "error", &format!("bug report: cannot open Settings: {e}"));
    }
}

/// What the report page shows: the hotkey's snapshot when it is recent (taken once), else a fresh one.
pub fn snapshot_for_page(app: &AppHandle, trigger: &str) -> Value {
    if let Some((at, snapshot)) = HOTKEY_SNAPSHOT.lock().take() {
        if at.elapsed() < HOTKEY_SNAPSHOT_FRESH {
            return snapshot;
        }
    }
    capture(app, trigger)
}

/// Writes the report (already sanitized, plus the user's own text) to Downloads and shows it in Explorer.
pub fn save(report: &str) -> Result<String, String> {
    let dir = dirs_downloads().ok_or("no Downloads folder")?;
    let path = dir.join(format!("orbit-bug-report-{}.md", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    let profile = std::env::var("USERPROFILE").ok();
    let user = std::env::var("USERNAME").ok();
    std::fs::write(&path, sanitize(report, profile.as_deref(), user.as_deref())).map_err(|e| e.to_string())?;
    let shown = path.to_string_lossy().to_string();
    let _ = std::process::Command::new("explorer.exe").arg(format!("/select,{shown}")).spawn();
    Ok(shown)
}

fn dirs_downloads() -> Option<std::path::PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Downloads, KF_FLAG_DEFAULT, SHGetKnownFolderPath};
    unsafe {
        let p = SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const core::ffi::c_void));
        s.map(std::path::PathBuf::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_paths_and_the_user_name_are_masked() {
        let profile = Some(r"C:\Users\Alex");
        let user = Some("Alex");
        assert_eq!(sanitize(r"open c:\users\alex\AppData\x.log failed", profile, user), r"open %USERPROFILE%\AppData\x.log failed");
        assert_eq!(sanitize("C:/Users/Alex/Desktop", profile, user), "%USERPROFILE%/Desktop");
        assert_eq!(sanitize("signed in as alex", profile, user), "signed in as <user>");
        // Too short to mask without wrecking ordinary words.
        assert_eq!(sanitize("a bc", None, Some("bc")), "a bc");
    }

    #[test]
    fn keys_and_tokens_are_redacted() {
        assert_eq!(sanitize("Authorization: Bearer abc123def456", None, None), "Authorization: Bearer ***REDACTED***");
        assert_eq!(sanitize("token=s3cr3tValue&x=1", None, None), "token=***REDACTED***&x=1");
        assert_eq!(sanitize(r#"{"apiKey": "sk-ant-api03-AbCdEfGh1234567890abcdefXYZ"}"#, None, None), r#"{"apiKey": "***REDACTED***"}"#);
        assert_eq!(sanitize("key sk-proj-0123456789abcdefABCDEF0123456789 end", None, None), "key ***REDACTED*** end");
        // Versions, build numbers, window classes and short ids stay readable.
        assert_eq!(sanitize("WebView2 158.0.4370.45 Chrome_WidgetWin_1 build 26200", None, None), "WebView2 158.0.4370.45 Chrome_WidgetWin_1 build 26200");
    }

    #[test]
    fn the_error_ring_keeps_the_last_fifty_and_skips_repeats() {
        for i in 0..60 {
            note("test", "error", &format!("e{i}"));
            note("test", "error", &format!("e{i}"));
        }
        let ring = ERRORS.lock();
        assert_eq!(ring.len(), RING);
        assert_eq!(ring.back().unwrap()["message"], "e59");
        assert_eq!(ring.front().unwrap()["message"], "e10");
    }

    #[test]
    fn settings_changes_show_whitelisted_values_and_only_names_otherwise() {
        let before = json!({ "theme": "rose", "barOutline": true, "weatherCity": "Paris", "size": "large" });
        let after = json!({ "theme": "white", "barOutline": false, "weatherCity": "Lyon", "size": "large" });
        assert_eq!(settings_changes(&before, &after).unwrap(), r#"settings changed: barOutline true -> false, theme "rose" -> "white", weatherCity"#);
        assert_eq!(settings_changes(&before, &before), None);
    }

    #[test]
    fn a_repeated_action_counts_up_instead_of_taking_a_slot() {
        action("test-repeat", "clicked widget clock");
        action("test-repeat", "clicked widget clock");
        let ring = ACTIVITY.lock();
        let last = ring.back().unwrap();
        assert_eq!((last["what"].as_str(), last["times"].as_u64()), (Some("clicked widget clock"), Some(2)));
    }
}
