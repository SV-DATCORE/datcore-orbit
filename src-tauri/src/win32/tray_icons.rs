//! Notification-area apps behind the dock's « Afficher les icônes cachées » chevron.
//!
//! **Silent enumeration**: the Windows tray / overflow UI is never shown, focused or clicked:
//! 1. Windows 11 records every app that ever showed a tray icon under
//!    `HKCU\Control Panel\NotifyIconSettings\<id>` (`ExecutablePath`, possibly prefixed with a
//!    Known Folder GUID, `InitialTooltip`, `IsPromoted`, `IconSnapshot`). An entry is live when
//!    its executable is running. Orbit's own entry is listed too (`is_self`).
//! 2. UI Automation (`TreeScope_Descendants`) reads `NotifyItemIcon`s from `Shell_TrayWnd` and the
//!    overflow (`TopLevelWindowForOverflowXamlIsland`) **only when Windows already exposes them**
//!    (taskbar on screen, flyout opened by the user): live names, and with the overflow open,
//!    running apps without a live icon drop out for a while (`ABSENT_TTL`). Windows does not expose
//!    the tray XAML while the taskbar is hidden, and never builds the overflow tree until it opens.
//! 3. Windows 10 (and Windows 11 before `NotifyIconSettings`): the same history in Explorer's
//!    `TrayNotify\IconStreams` registry value (`parse_icon_streams`). Explorer writes it back when
//!    it exits, so an app seen for the very first time joins the list after the next sign-in.
//!    Orbit never reads another process's memory: registry, process list and UIA only.
//!
//! Prefer the registered notification artwork. Store executables and shared launchers
//! often have generic icons. An item is never dropped for lack of an icon.
//!
//! **Actions** act on the application, never on the shell:
//! * Open: restore + focus the app's main window; else a silent UIA Invoke when the item happens
//!   to be exposed (no cursor, no reveal); else the shell's own left click posted to the app's tray
//!   host window when its framework is known (WinForms, WPF, Qt, Electron: `tray_host`), counted only once
//!   a window of the app shows; else relaunch the executable from its own folder (single-instance tray apps surface their window); else show its
//!   hidden window.
//! * Menu asks the app to show its own commands: through a unique, recognized tray host, else through
//!   the icon registration the app announces to a stand-in shell (`announce`). It never opens or
//!   relaunches the executable as a fallback.
//! * Quit requests an orderly exit. Only a second, confirmed action may end
//!   the same background instances if the app ignored the request.
//!
//! Orbit's own entry is handled by the dock (Settings modal / restore-and-quit).
//!
//! UIA objects live only on a per-call worker thread that initializes COM itself (invariant 5).

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize};
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE, RRF_RT_REG_BINARY, RRF_RT_REG_DWORD, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW,
    RegGetValueW, RegOpenKeyExW,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern, IUIAutomationLegacyIAccessiblePattern,
    TreeScope_Descendants, UIA_InvokePatternId, UIA_LegacyIAccessiblePatternId,
};
use windows::Win32::UI::Shell::{KF_FLAG_DEFAULT, SHGetKnownFolderPath};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, EnumWindows, FindWindowW, GW_OWNER, GWL_EXSTYLE, GWL_STYLE, GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindow, GetWindowLongW,
    GetWindowRect, GetWindowTextLengthW, HWND_TOPMOST, IsIconic, IsWindowVisible, PostMessageW, SW_RESTORE, SW_SHOW, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SetWindowPos, ShowWindow, WM_APP, WM_CONTEXTMENU, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_RBUTTONDOWN,
    WM_RBUTTONUP, WM_USER, WS_CAPTION, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};
use windows::core::{BOOL, GUID, PCWSTR, PWSTR, w};

use super::{apps_enum, from_wide, wide};

mod announce;
mod artwork;
mod quit;

const SETTINGS_KEY: &str = r"Control Panel\NotifyIconSettings";
const STREAMS_KEY: &str = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\TrayNotify";
/// `IconStreams` layout (Windows 7 – 10): a 20-byte header, then fixed-size records that start with
/// the executable path (264 UTF-16 units, ROT13) followed by the visibility DWORD (2 = always shown).
const STREAM_HEADER: usize = 20;
const STREAM_RECORD: usize = 1640;
const STREAM_PATH: usize = 528;
/// A running app the live tray tree showed without an icon stays out of the list this long.
const ABSENT_TTL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrayIcon {
    /// NotifyIconSettings sub-key (stable across restarts), or `is:<exe>` from IconStreams (Windows 10).
    pub id: String,
    pub name: String,
    pub exe: String,
    /// PNG data URL; None = the dock draws its fallback glyph.
    pub icon_png: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub security_status: Option<artwork::SecurityStatus>,
    /// Lives in the "hidden icons" overflow rather than on the taskbar.
    pub is_hidden_overflow: bool,
    /// Orbit's own tray entry (the dock handles Open / Settings / Quit itself).
    pub is_self: bool,
    pub can_quit: bool,
    pub can_show_menu: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Open,
    Menu,
    /// The app's main window to the front (Orbit's own Settings are opened by the dock).
    Settings,
    Quit,
    ForceQuit,
}

impl Action {
    pub fn parse(s: &str) -> Option<Action> {
        match s {
            "open" => Some(Action::Open),
            "menu" => Some(Action::Menu),
            "settings" => Some(Action::Settings),
            "quit" => Some(Action::Quit),
            "forceQuit" => Some(Action::ForceQuit),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// A main window was restored / focused.
    Focused,
    /// The tray item itself was invoked (silent UIA Invoke).
    Invoked,
    /// The executable was started again (single-instance apps surface their window).
    Launched,
    /// The app's hidden main window was shown.
    Shown,
    /// Every process exited after WM_CLOSE.
    Closed,
    /// All confirmed background instances stopped.
    Terminated,
    /// Short-lived confirmation bound to the exact processes that survived.
    StillOpen(u32),
}

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/// `{GUID}\rest` -> (GUID, rest). Plain paths -> None.
pub fn split_known_folder(path: &str) -> Option<(GUID, &str)> {
    let end = path.find('}')?;
    Some((parse_guid(&path[..=end])?, path[end + 1..].trim_start_matches('\\')))
}

/// `{6CDEC4D3-9697-40DF-B6C2-96E9ED842C0C}` -> GUID.
pub fn parse_guid(text: &str) -> Option<GUID> {
    let inner = text.strip_prefix('{')?.strip_suffix('}')?;
    let hex: String = inner.chars().filter(|c| *c != '-').collect();
    if hex.len() != 32 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u128::from_str_radix(&hex, 16).ok().map(GUID::from_u128)
}

fn rot13(c: u16) -> u16 {
    match c {
        0x41..=0x5A => (c - 0x41 + 13) % 26 + 0x41,
        0x61..=0x7A => (c - 0x61 + 13) % 26 + 0x61,
        _ => c,
    }
}

/// `(executable path, always shown on the taskbar)` of every `IconStreams` record. A blob without
/// the known layout, or a record whose path is not a path, yields nothing rather than garbage.
pub fn parse_icon_streams(blob: &[u8]) -> Vec<(String, bool)> {
    if blob.len() < STREAM_HEADER || (blob.len() - STREAM_HEADER) % STREAM_RECORD != 0 {
        return Vec::new();
    }
    blob[STREAM_HEADER..]
        .chunks_exact(STREAM_RECORD)
        .filter_map(|record| {
            let units: Vec<u16> = record[..STREAM_PATH].chunks_exact(2).map(|c| rot13(u16::from_le_bytes([c[0], c[1]]))).collect();
            let path = from_wide(&units);
            let absolute = path.get(1..3) == Some(":\\") || split_known_folder(&path).is_some();
            let visibility = u32::from_le_bytes(record[STREAM_PATH..STREAM_PATH + 4].try_into().ok()?);
            absolute.then_some((path, visibility == 2))
        })
        .collect()
}

fn fold(s: &str) -> String {
    super::app_search::fold(s.trim())
}

/// How well a UIA tray item name ("Riot Client", " Discord", "AMD Software: Adrenalin Edition\n…")
/// matches one of an entry's names. 0 = no match.
pub fn match_score(candidates: &[String], uia_name: &str) -> u32 {
    let item = fold(uia_name.lines().next().unwrap_or(""));
    if item.is_empty() {
        return 0;
    }
    let mut best = 0;
    for c in candidates.iter().map(|c| fold(c)).filter(|c| c.len() >= 2) {
        let score = if c == item {
            100
        } else if item.starts_with(&c) || c.starts_with(&item) {
            80
        } else if item.contains(&c) || c.contains(&item) {
            60
        } else {
            let a: HashSet<&str> = item.split(|ch: char| !ch.is_alphanumeric()).filter(|w| w.len() >= 3).collect();
            let shared = c.split(|ch: char| !ch.is_alphanumeric()).filter(|w| w.len() >= 3 && a.contains(w)).count();
            if shared > 0 { 30 + 10 * shared as u32 } else { 0 }
        };
        best = best.max(score);
    }
    best
}

/// System-owned entries (Explorer, the Windows Update flyout host…) are not apps.
fn is_shell_owned(exe_lower: &str) -> bool {
    exe_lower.ends_with("\\explorer.exe") || exe_lower.ends_with("\\monotificationux.exe") || exe_lower.ends_with("\\rundll32.exe")
}

/// Drop bidi / zero-width marks shells put in tooltips (U+202A before "Microsoft 365…").
pub fn clean_name(s: &str) -> String {
    s.lines()
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| !matches!(*c as u32, 0x200B..=0x200F | 0x202A..=0x202E | 0x2066..=0x2069 | 0xFEFF))
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn has_area(r: RECT) -> bool {
    r.right - r.left >= 4 && r.bottom - r.top >= 4
}


/// Exes (lower-case) the live tray tree showed without an icon, with when that was seen.
#[derive(Debug, Default)]
pub struct Absent(Vec<(String, Instant)>);

impl Absent {
    pub fn mark(&mut self, exe: &str, at: Instant) {
        self.clear(exe);
        self.0.push((exe.to_string(), at));
        if self.0.len() > 64 {
            self.0.remove(0);
        }
    }
    pub fn clear(&mut self, exe: &str) {
        self.0.retain(|(e, _)| e != exe);
    }
    pub fn contains(&self, exe: &str, now: Instant, ttl: Duration) -> bool {
        self.0.iter().any(|(e, at)| e == exe && now.saturating_duration_since(*at) < ttl)
    }
}

static ABSENT: Lazy<Mutex<Absent>> = Lazy::new(|| Mutex::new(Absent::default()));

// ---------------------------------------------------------------------------------------------
// Registry + processes
// ---------------------------------------------------------------------------------------------

struct Entry {
    id: String,
    exe: String,
    tooltip: String,
    promoted: bool,
    snapshot: Option<Vec<u8>>,
    /// Which of the app's icons this entry records (`UID` or `IconGuid`).
    icon: announce::IconKey,
}

fn reg_value(key: HKEY, sub: &str, name: &str, flags: windows::Win32::System::Registry::REG_ROUTINE_FLAGS) -> Option<Vec<u8>> {
    let wsub = wide(sub);
    let wname = wide(name);
    unsafe {
        let mut size = 0u32;
        let mut kind = REG_VALUE_TYPE::default();
        RegGetValueW(key, PCWSTR(wsub.as_ptr()), PCWSTR(wname.as_ptr()), flags, Some(&mut kind), None, Some(&mut size)).ok().ok()?;
        if size > 512 * 1024 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        RegGetValueW(
            key,
            PCWSTR(wsub.as_ptr()),
            PCWSTR(wname.as_ptr()),
            flags,
            Some(&mut kind),
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut size),
        )
        .ok()
        .ok()?;
        buf.truncate(size as usize);
        Some(buf)
    }
}

fn reg_string(key: HKEY, sub: &str, name: &str) -> Option<String> {
    let bytes = reg_value(key, sub, name, RRF_RT_REG_SZ)?;
    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    Some(from_wide(&units))
}

fn expand_known_folder(path: &str) -> String {
    let Some((guid, rest)) = split_known_folder(path) else { return path.to_string() };
    unsafe {
        match SHGetKnownFolderPath(&guid, KF_FLAG_DEFAULT, None) {
            Ok(p) => {
                let base = p.to_string().unwrap_or_default();
                CoTaskMemFree(Some(p.0 as *const _));
                Path::new(&base).join(rest).to_string_lossy().into_owned()
            }
            Err(_) => path.to_string(),
        }
    }
}

/// Windows 11's `NotifyIconSettings` when it has entries, else Windows 10's `IconStreams`.
fn read_entries() -> Vec<Entry> {
    let entries = read_notify_settings();
    if !entries.is_empty() {
        return entries;
    }
    let blob = reg_value(HKEY_CURRENT_USER, STREAMS_KEY, "IconStreams", RRF_RT_REG_BINARY).unwrap_or_default();
    parse_icon_streams(&blob)
        .into_iter()
        .map(|(raw, promoted)| {
            let exe = expand_known_folder(&raw);
            Entry { id: format!("is:{}", exe.to_ascii_lowercase()), exe, tooltip: String::new(), promoted, snapshot: None, icon: announce::IconKey::default() }
        })
        .collect()
}

fn read_notify_settings() -> Vec<Entry> {
    let mut out = Vec::new();
    let wkey = wide(SETTINGS_KEY);
    let mut key = HKEY::default();
    if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(wkey.as_ptr()), None, KEY_READ, &mut key) }.is_err() {
        return out;
    }
    let mut index = 0u32;
    loop {
        let mut name = [0u16; 128];
        let mut len = name.len() as u32;
        if unsafe { RegEnumKeyExW(key, index, Some(PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) }.is_err() {
            break;
        }
        index += 1;
        let id = from_wide(&name[..len as usize]);
        let Some(raw_exe) = reg_string(key, &id, "ExecutablePath") else { continue };
        let promoted = reg_value(key, &id, "IsPromoted", RRF_RT_REG_DWORD)
            .map(|b| b.first().copied().unwrap_or(0) != 0)
            .unwrap_or(false);
        let snapshot = reg_value(key, &id, "IconSnapshot", RRF_RT_REG_BINARY).filter(|b| b.starts_with(&[0x89, b'P', b'N', b'G']));
        let tooltip = reg_string(key, &id, "InitialTooltip").unwrap_or_default();
        let icon = announce::IconKey {
            uid: reg_value(key, &id, "UID", RRF_RT_REG_DWORD).and_then(|b| b.get(..4).map(|d| u32::from_le_bytes([d[0], d[1], d[2], d[3]]))),
            guid: reg_string(key, &id, "IconGuid").and_then(|g| parse_guid(g.trim())),
        };
        out.push(Entry { id, exe: expand_known_folder(&raw_exe), tooltip, promoted, snapshot, icon });
    }
    unsafe {
        let _ = RegCloseKey(key);
    }
    out
}

#[derive(Clone)]
struct RunningApp {
    pid: u32,
    parent: u32,
    exe: String,
}

fn processes() -> Vec<RunningApp> {
    let mut out = Vec::new();
    unsafe {
        if let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
            let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut ok = Process32FirstW(snap, &mut entry).is_ok();
            while ok {
                if let Some(path) = apps_enum::process_image_path(entry.th32ProcessID) {
                    out.push(RunningApp {
                        pid: entry.th32ProcessID,
                        parent: entry.th32ParentProcessID,
                        exe: path.to_ascii_lowercase(),
                    });
                }
                ok = Process32NextW(snap, &mut entry).is_ok();
            }
            let _ = CloseHandle(snap);
        }
    }
    out
}

static RUNNING: Lazy<Mutex<Option<(Instant, Vec<RunningApp>)>>> = Lazy::new(|| Mutex::new(None));

/// `processes()` cached for 2 s (the popup refreshes while open).
fn running() -> Vec<RunningApp> {
    if let Some((at, list)) = RUNNING.lock().as_ref() {
        if at.elapsed() < Duration::from_secs(2) {
            return list.clone();
        }
    }
    let list = processes();
    *RUNNING.lock() = Some((Instant::now(), list.clone()));
    list
}

fn pids_of(exe_lower: &str) -> Vec<u32> {
    processes().into_iter().filter(|p| p.exe == exe_lower).map(|p| p.pid).collect()
}

fn own_exe() -> String {
    std::env::current_exe().map(|p| p.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

/// Names a tray item may carry for this app, best display name first: a short tooltip, the product
/// name, the file stem. (A tooltip that is a whole sentence is a status, not a name.)
fn candidates_for(exe: &str, tooltip: &str) -> Vec<String> {
    let mut names = Vec::new();
    let tooltip = clean_name(tooltip);
    let friendly = apps_enum::friendly_name(exe);
    if !tooltip.is_empty() && tooltip.chars().count() <= 32 {
        names.push(tooltip.clone());
    }
    names.push(friendly);
    if !tooltip.is_empty() && tooltip.chars().count() > 32 {
        names.push(tooltip);
    }
    if let Some(stem) = Path::new(exe).file_stem().and_then(|s| s.to_str()) {
        names.push(stem.to_string());
    }
    names
}

/// Names seen on real tray items (exe -> tray name), so the list shows them.
static SEEN_NAMES: Lazy<Mutex<Vec<(String, String)>>> = Lazy::new(|| Mutex::new(Vec::new()));

fn remember_name(exe: &str, name: &str) {
    let name = clean_name(name);
    if name.is_empty() {
        return;
    }
    let lower = exe.to_ascii_lowercase();
    let mut seen = SEEN_NAMES.lock();
    seen.retain(|(e, _)| *e != lower);
    seen.push((lower, name));
    if seen.len() > 64 {
        seen.remove(0);
    }
}

fn live_entries() -> Vec<Entry> {
    let running: HashSet<String> = running().into_iter().map(|p| p.exe).collect();
    let mut seen = HashSet::new();
    read_entries()
        .into_iter()
        .filter(|e| {
            let lower = e.exe.to_ascii_lowercase();
            running.contains(&lower) && !is_shell_owned(&lower) && seen.insert(lower)
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------------------------

/// A window icon of one of the app's processes (`hwnd:` keys go through the icon LRU).
fn window_icon_of(pids: &HashSet<u32>) -> Option<String> {
    windows_of(pids)
        .into_iter()
        .filter(|w| w.main_like)
        .find_map(|w| apps_enum::icon_data_url(&format!("hwnd:{}", w.hwnd.0 as isize)))
}

pub fn list() -> Vec<TrayIcon> {
    let entries = live_entries();
    // Only read the live tray when Windows already exposes it.
    let exposed = on_uia_thread(exposed_tray_names).ok().flatten();
    let procs = running();
    let own = own_exe();
    // One window enumeration for the whole list, only while the tray is requested.
    let paths: HashSet<_> = entries.iter().map(|e| e.exe.to_ascii_lowercase()).collect();
    let hosts = tray_hosts(&procs.iter().filter(|p| paths.contains(&p.exe)).map(|p| p.pid).collect());
    let now = Instant::now();
    let mut out = Vec::new();

    for e in entries {
        let lower = e.exe.to_ascii_lowercase();
        let pids: HashSet<u32> = procs.iter().filter(|p| p.exe == lower).map(|p| p.pid).collect();
        let security_status = artwork::security_status(&lower);
        let identity = match security_status {
            Some(_) => Some(artwork::security_identity()),
            None => artwork::identify(&lower, &pids, &procs),
        };
        if let Some((names, complete)) = &exposed {
            let mut candidates = candidates_for(&e.exe, &e.tooltip);
            if let Some(app) = &identity {
                candidates.push(app.name.clone());
            }
            reconcile(&lower, &candidates, names, *complete, now);
        }
        if ABSENT.lock().contains(&lower, now, ABSENT_TTL) {
            continue;
        }
        let name = SEEN_NAMES.lock()
            .iter()
            .find(|(exe, _)| *exe == lower)
            .map(|(_, n)| n.clone())
            .or_else(|| identity.as_ref().map(|app| app.name.clone()))
            .unwrap_or_else(|| candidates_for(&e.exe, &e.tooltip).into_iter().next().unwrap_or_default());
        let app_icon = || identity.as_ref().and_then(|app| apps_enum::icon_data_url(&app.path));
        let icon_png = if security_status.is_some() {
            app_icon()
        } else {
            artwork::icon(e.snapshot.as_deref(), || {
                app_icon().or_else(|| window_icon_of(&pids)).or_else(|| apps_enum::icon_data_url(&e.exe))
            })
        };
        let can_quit = lower != own && quit::supported(&lower);
        let can_show_menu = lower != own && (select_host(&hosts, &pids, true).is_some() || announce::may_show_menu(&pids, &e.icon));
        out.push(TrayIcon { id: e.id, name: clean_name(&name), is_self: lower == own, can_quit, can_show_menu, exe: e.exe, icon_png, security_status, is_hidden_overflow: !e.promoted });
    }
    // Taskbar-promoted icons first, then alphabetical (stable while apps come and go).
    out.sort_by(|a, b| a.is_hidden_overflow.cmp(&b.is_hidden_overflow).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

/// Live tray item names. `complete` = the overflow flyout was read too, so an entry missing from
/// `names` really has no icon (otherwise only matches count).
fn reconcile(lower: &str, candidates: &[String], names: &[String], complete: bool, now: Instant) {
    let best = names.iter().map(|n| (match_score(candidates, n), n)).max_by_key(|(s, _)| *s);
    match best {
        Some((score, name)) if score >= 60 => {
            ABSENT.lock().clear(lower);
            remember_name(lower, name);
        }
        _ if complete => ABSENT.lock().mark(lower, now),
        _ => {}
    }
}

// ---------------------------------------------------------------------------------------------
// UI Automation (read-only unless the item is already exposed)
// ---------------------------------------------------------------------------------------------

struct Item {
    element: IUIAutomationElement,
    name: String,
    rect: RECT,
}

fn bstr(r: windows::core::Result<windows::core::BSTR>) -> String {
    r.map(|b| b.to_string()).unwrap_or_default()
}

/// Notification icons under a shell window (Start, Search, Task View, Widgets, the clock and Quick
/// Settings are other automation ids and never match).
fn tray_items(uia: &IUIAutomation, hwnd: HWND) -> Vec<Item> {
    let mut items = Vec::new();
    unsafe {
        let Ok(root) = uia.ElementFromHandle(hwnd) else { return items };
        let Ok(cond) = uia.CreateTrueCondition() else { return items };
        let Ok(all) = root.FindAll(TreeScope_Descendants, &cond) else { return items };
        for i in 0..all.Length().unwrap_or(0) {
            let Ok(el) = all.GetElement(i) else { continue };
            if bstr(el.CurrentAutomationId()) == "NotifyItemIcon" {
                let rect = el.CurrentBoundingRectangle().unwrap_or_default();
                items.push(Item { name: bstr(el.CurrentName()), element: el, rect });
            }
        }
    }
    items
}

/// The hidden-icons flyout, when the user has it open.
fn overflow_window() -> Option<HWND> {
    let hwnd = unsafe { FindWindowW(w!("TopLevelWindowForOverflowXamlIsland"), None) }.ok()?;
    unsafe { IsWindowVisible(hwnd) }.as_bool().then_some(hwnd)
}

/// Tray items Windows currently exposes, plus whether the overflow was among them.
fn exposed_items(uia: &IUIAutomation) -> Option<(Vec<Item>, bool)> {
    let tray = super::taskbar::explorer_tray()?;
    let mut items: Vec<Item> = if unsafe { IsWindowVisible(tray) }.as_bool() { tray_items(uia, tray) } else { Vec::new() };
    let overflow = overflow_window();
    if let Some(o) = overflow {
        items.extend(tray_items(uia, o));
    }
    items.retain(|i| has_area(i.rect));
    (!items.is_empty()).then_some((items, overflow.is_some()))
}

fn exposed_tray_names() -> Result<Option<(Vec<String>, bool)>, String> {
    let uia: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(|e| e.to_string())?;
    Ok(exposed_items(&uia).map(|(items, complete)| (items.into_iter().map(|i| i.name).collect(), complete)))
}

/// Invoke the item if (and only if) Windows already exposes it: no cursor, no reveal.
fn silent_invoke(candidates: &[String]) -> Result<bool, String> {
    let uia: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(|e| e.to_string())?;
    let Some((items, _)) = exposed_items(&uia) else { return Ok(false) };
    let Some(item) = items.into_iter().map(|i| (match_score(candidates, &i.name), i)).filter(|(s, _)| *s >= 60).max_by_key(|(s, _)| *s).map(|(_, i)| i)
    else {
        return Ok(false);
    };
    unsafe {
        if let Ok(invoke) = item.element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
            if invoke.Invoke().is_ok() {
                return Ok(true);
            }
        }
        if let Ok(legacy) = item.element.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(UIA_LegacyIAccessiblePatternId) {
            if legacy.DoDefaultAction().is_ok() {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Run `f` on a fresh COM-MTA thread (UIA objects never leave it).
fn on_uia_thread<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    std::thread::Builder::new()
        .name("orbit-tray-uia".into())
        .spawn(move || {
            let init = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let out = f();
            if init.is_ok() {
                unsafe { CoUninitialize() };
            }
            out
        })
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|_| "the tray worker crashed".to_string())?
}

// ---------------------------------------------------------------------------------------------
// Application windows
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ProcWindow {
    hwnd: HWND,
    visible: bool,
    iconic: bool,
    /// Not owned by a visible window, not a tool window, titled: what a user calls "the app's
    /// window" (a hidden owner is the classic trick to keep a window off the taskbar).
    main_like: bool,
    area: i64,
}

/// Top-level windows (visible or not) of these processes. Never includes shell windows: the pids
/// come from the app's executable, and shell executables are never listed.
fn windows_of(pids: &HashSet<u32>) -> Vec<ProcWindow> {
    struct Ctx<'a> {
        pids: &'a HashSet<u32>,
        out: Vec<ProcWindow>,
    }
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
        let pid = apps_enum::window_pid(hwnd);
        if ctx.pids.contains(&pid) {
            unsafe {
                let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
                let owned = GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid() && IsWindowVisible(o).as_bool());
                let mut r = RECT::default();
                let _ = GetWindowRect(hwnd, &mut r);
                ctx.out.push(ProcWindow {
                    hwnd,
                    visible: IsWindowVisible(hwnd).as_bool(),
                    iconic: IsIconic(hwnd).as_bool(),
                    main_like: !owned && ex & WS_EX_TOOLWINDOW.0 == 0 && GetWindowTextLengthW(hwnd) > 0,
                    area: i64::from(r.right - r.left) * i64::from(r.bottom - r.top),
                });
            }
        }
        BOOL(1)
    }
    let mut ctx = Ctx { pids, out: Vec::new() };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.out
}

fn bring_to_front(w: &ProcWindow) {
    unsafe {
        if !w.visible {
            let _ = ShowWindow(w.hwnd, SW_SHOW);
        }
        if w.iconic || !w.visible {
            let _ = ShowWindow(w.hwnd, SW_RESTORE);
        }
    }
    apps_enum::focus(w.hwnd);
}

/// The largest main-like window, visible ones only or hidden ones only.
fn main_window(windows: &[ProcWindow], visible: bool) -> Option<ProcWindow> {
    windows
        .iter()
        .filter(|w| w.main_like && w.visible == visible)
        .filter(|w| visible || w.area >= 200 * 120)
        // A hidden window must look like a real frame (not a 0x0 message sink).
        .filter(|w| visible || unsafe { GetWindowLongW(w.hwnd, GWL_STYLE) as u32 } & WS_CAPTION.0 != 0)
        .max_by_key(|w| (!w.iconic, w.area))
        .cloned()
}

/// Tray frameworks whose hidden icon host window has a fixed, public callback message, so Orbit can post the
/// same left click the shell would, without the shell (its icon table lives in Explorer's memory, never read).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayHost {
    /// .NET `NotifyIcon` (G-Helper, many vendor utilities): legacy callback `WM_USER + 1024`, lParam = mouse message.
    WinForms,
    /// Hardcodet `TaskbarIcon` (WPF apps): `WM_USER`, lParam = mouse message (icon id 0 in the high word).
    Wpf,
    /// H.NotifyIcon sends button events through WM_USER with the cursor in wParam.
    NotifyIcon,
    /// Qt `QSystemTrayIcon`: `WM_APP + 101`, NOTIFYICON_VERSION_4 (lParam = NIN_SELECT | id << 16, wParam = x, y).
    Qt,
    /// Electron `Tray` (O+Connect and other Electron apps): `WM_APP + 1`, wParam = icon id, lParam = mouse message; the
    /// click fires on the button down.
    Electron,
}

/// The host a hidden, untitled top-level window stands for, from its class name.
pub fn tray_host(class: &str) -> Option<TrayHost> {
    // `.0.` = class style 0, the bare NativeWindow NotifyIcon uses; forms and controls register CS_DBLCLKS (`.8.`, `.b.`).
    if class.starts_with("WindowsForms10.Window.0.app.") {
        Some(TrayHost::WinForms)
    } else if class.starts_with("WPFTaskbarIcon_") {
        Some(TrayHost::Wpf)
    } else if class == "QTrayIconMessageWindowClass" || class.strip_prefix("Qt")
        .and_then(|s| s.strip_suffix("TrayIconMessageWindowClass"))
        .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit())) {
        Some(TrayHost::Qt)
    } else if class.strip_prefix("H.NotifyIcon_").is_some_and(|id| {
        id.len() == 36 && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_hexdigit() }
        })
    }) {
        Some(TrayHost::NotifyIcon)
    } else if matches!(class, "Electron_NotifyIconHostWindow" | "OwlElectron_NotifyIconHostWindow") {
        Some(TrayHost::Electron)
    } else {
        None
    }
}

/// Messages (msg, wParam, lParam) of one left click on that host's icon, cursor at `x`, `y`.
pub fn tray_click_messages(host: TrayHost, x: i32, y: i32) -> Vec<(u32, usize, isize)> {
    tray_messages(host, x, y, false)
}

fn tray_messages(host: TrayHost, x: i32, y: i32, menu: bool) -> Vec<(u32, usize, isize)> {
    const NIN_SELECT: u32 = WM_USER;
    let (down, up) = if menu { (WM_RBUTTONDOWN as isize, WM_RBUTTONUP as isize) }
        else { (WM_LBUTTONDOWN as isize, WM_LBUTTONUP as isize) };
    match host {
        TrayHost::WinForms => vec![(WM_USER + 1024, 0, down), (WM_USER + 1024, 0, up)],
        TrayHost::Wpf => vec![(WM_USER, 0, down), (WM_USER, 0, up)],
        TrayHost::NotifyIcon => {
            let point = ((y as u16 as usize) << 16) | x as u16 as usize;
            vec![(WM_USER, point, down), (WM_USER, point, up)]
        }
        // Version 4 reports a left click as NIN_SELECT only (Qt ignores the raw button messages there).
        TrayHost::Qt => {
            let point = ((y as u16 as usize) << 16) | x as u16 as usize;
            let event = if menu { WM_CONTEXTMENU } else { NIN_SELECT };
            vec![(WM_APP + 101, point, event as isize)]
        }
        // shortcut: 3 = the first Tray an Electron app creates (ids start at 2 + 1); an app that rebuilt its icon has a
        // later id, the click is then ignored and open_target falls through to relaunching the exe.
        TrayHost::Electron => vec![(WM_APP + 1, 3, down)],
    }
}

/// Which host to click when an app owns several: a precise framework window wins over the WinForms class, which
/// also names any bare NativeWindow (O+Connect, an Electron app, carries one from a .NET component).
fn host_rank(host: TrayHost) -> u8 {
    match host {
        TrayHost::WinForms => 0,
        TrayHost::Wpf | TrayHost::NotifyIcon | TrayHost::Qt | TrayHost::Electron => 1,
    }
}

type HostWindow = (HWND, u32, TrayHost);

fn tray_hosts(pids: &HashSet<u32>) -> Vec<HostWindow> {
    if pids.is_empty() { return Vec::new(); }
    struct Ctx<'a> {
        pids: &'a HashSet<u32>,
        found: Vec<HostWindow>,
    }
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
        let pid = apps_enum::window_pid(hwnd);
        if ctx.pids.contains(&pid) && unsafe { !IsWindowVisible(hwnd).as_bool() } {
            let mut buf = [0u16; 128];
            let len = unsafe { GetClassNameW(hwnd, &mut buf) }.max(0) as usize;
            // NotifyIcon's window has no title; other untitled-class WinForms windows (timers…) carry one.
            let host = tray_host(&from_wide(&buf[..len])).filter(|h| *h != TrayHost::WinForms || unsafe { GetWindowTextLengthW(hwnd) } == 0);
            if let Some(host) = host {
                ctx.found.push((hwnd, pid, host));
            }
        }
        BOOL(1)
    }
    let mut ctx = Ctx { pids, found: Vec::new() };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.found
}

fn select_host(hosts: &[HostWindow], pids: &HashSet<u32>, menu: bool) -> Option<HostWindow> {
    let mut best: Option<HostWindow> = None;
    for &(hwnd, pid, host) in hosts.iter().filter(|(_, pid, _)| pids.contains(pid)) {
        if let Some((_, _, kind)) = best {
            // A shared executable may run several unrelated tray apps.
            if menu { return None; }
            if host_rank(host) <= host_rank(kind) { continue; }
        }
        best = Some((hwnd, pid, host));
    }
    best
}

/// Re-enumerate on the action, never accept a window handle from the webview.
fn post_tray_click(pids: &HashSet<u32>, menu: bool) -> bool {
    let Some((hwnd, pid, host)) = select_host(&tray_hosts(pids), pids, menu) else { return false };
    deliver(hwnd, pid, pids, menu, |x, y| if menu { tray_messages(host, x, y, true) } else { tray_click_messages(host, x, y) })
}

/// The app's own menu: through its framework's tray window when it has one (never both ways, a slow
/// menu would open twice), else through the icon it announced.
fn post_menu(pids: &HashSet<u32>, icon: &announce::IconKey) -> bool {
    match select_host(&tray_hosts(pids), pids, true) {
        Some((hwnd, pid, host)) => deliver(hwnd, pid, pids, true, |x, y| tray_messages(host, x, y, true)),
        None => post_announced_menu(pids, icon),
    }
}

/// The right click Explorer would post for the icon the app announced (`announce`).
fn post_announced_menu(pids: &HashSet<u32>, icon: &announce::IconKey) -> bool {
    let Some(reg) = announce::pick(&announce::registrations(pids), icon) else { return false };
    let hwnd = HWND(reg.hwnd as *mut _);
    let pid = apps_enum::window_pid(hwnd);
    pids.contains(&pid) && deliver(hwnd, pid, pids, true, |x, y| announce::menu_messages(&reg, x, y))
}

/// App menus requested and not yet closed. The dock defers raising itself meanwhile: an app takes the foreground
/// to show its menu, and a dock raised on that change would cover the menu (window_manager/visibility.rs).
static MENUS_OPEN: AtomicUsize = AtomicUsize::new(0);

pub fn menu_open() -> bool {
    MENUS_OPEN.load(Ordering::SeqCst) > 0
}

/// Counts one app menu from the request until it closes, whichever way `deliver` returns.
struct MenuOpen;

impl MenuOpen {
    fn start() -> Self {
        MENUS_OPEN.fetch_add(1, Ordering::SeqCst);
        MenuOpen
    }
}

impl Drop for MenuOpen {
    fn drop(&mut self) {
        MENUS_OPEN.fetch_sub(1, Ordering::SeqCst);
    }
}

/// An app menu already on the topmost band goes back above the dock. Other windows keep their z-order: making a
/// window topmost would outlive the menu.
fn raise_menu(hwnd: HWND) {
    let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
    let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
    if style & WS_POPUP.0 != 0 && style & WS_CAPTION.0 != WS_CAPTION.0 && ex_style & WS_EX_TOPMOST.0 != 0 {
        unsafe {
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}

/// Posts one click (built for the cursor position) to the app's icon window, then waits for the app to answer.
fn deliver(hwnd: HWND, pid: u32, pids: &HashSet<u32>, menu: bool, build: impl FnOnce(i32, i32) -> Vec<(u32, usize, isize)>) -> bool {
    const CLICK_ANSWER: Duration = Duration::from_millis(900);
    let shown_before: HashSet<isize> = windows_of(pids).iter().filter(|w| w.visible).map(|w| w.hwnd.0 as isize).collect();
    let fg_before = unsafe { GetForegroundWindow() };
    let mut cursor = POINT::default();
    unsafe {
        if GetCursorPos(&mut cursor).is_err() || apps_enum::window_pid(hwnd) != pid { return false; }
        let _ = AllowSetForegroundWindow(pid);
    }
    let messages = build(cursor.x, cursor.y);
    let _menu_open = menu.then(MenuOpen::start);
    let posted = messages
        .into_iter()
        .all(|(msg, w, l)| unsafe { PostMessageW(Some(hwnd), msg, WPARAM(w), LPARAM(l)) }.is_ok());
    if !posted {
        return false;
    }
    // PostMessage succeeds whether or not the app reacts: wait for a window (panel, menu) of the app to appear.
    let start = Instant::now();
    while start.elapsed() < CLICK_ANSWER {
        std::thread::sleep(Duration::from_millis(50));
        let fg = unsafe { GetForegroundWindow() };
        let popup = windows_of(pids).into_iter().find(|w| w.visible && !shown_before.contains(&(w.hwnd.0 as isize)));
        if menu {
            if let Some(window) = popup {
                raise_menu(window.hwnd);
                // The dock ignores loss of focus while this menu owns it. Only
                // watch the new window, never a pre-existing main window.
                let owner = apps_enum::window_pid(window.hwnd);
                while pids.contains(&owner) && start.elapsed() < Duration::from_secs(120)
                    && unsafe { IsWindowVisible(window.hwnd).as_bool() }
                    && apps_enum::window_pid(window.hwnd) == owner
                    && apps_enum::window_pid(unsafe { GetForegroundWindow() }) == owner
                {
                    std::thread::sleep(Duration::from_millis(120));
                }
                return true;
            }
        } else if (fg != fg_before && pids.contains(&apps_enum::window_pid(fg))) || popup.is_some() {
            return true;
        }
    }
    false
}

/// What an action needs to know about its target app.
struct Target {
    exe: String,
    pids: HashSet<u32>,
    candidates: Vec<String>,
    icon: announce::IconKey,
}

/// Windows' own tray helpers: their icon stands for a page they open in another process (Windows Security,
/// Windows Update), so they never show a window of their own. A click opens that page; started again, they would only
/// run one more copy each time (three SecurityHealthSystray.exe after three clicks).
fn system_page(exe: &str) -> Option<&'static str> {
    let name = Path::new(exe).file_name()?.to_str()?.to_ascii_lowercase();
    match name.as_str() {
        "securityhealthsystray.exe" => Some("windowsdefender:"),
        "musnotifyicon.exe" => Some("ms-settings:windowsupdate"),
        _ => None,
    }
}

fn open_target(t: &Target) -> Result<Outcome, String> {
    if t.pids.is_empty() {
        return Err("this app is no longer running".into());
    }
    if let Some(page) = system_page(&t.exe) {
        return apps_enum::shell_open(page, None).map(|()| Outcome::Launched);
    }
    let windows = windows_of(&t.pids);
    if let Some(w) = main_window(&windows, true) {
        bring_to_front(&w);
        return Ok(Outcome::Focused);
    }
    let candidates = t.candidates.clone();
    if on_uia_thread(move || silent_invoke(&candidates)).unwrap_or(false) {
        return Ok(Outcome::Invoked);
    }
    // The click the user meant: the app's own tray handler opens whatever it opens (G-Helper's panel).
    if post_tray_click(&t.pids, false) {
        return Ok(Outcome::Invoked);
    }
    // Packaged apps (WindowsApps) cannot be started from their image path.
    let packaged = t.exe.to_ascii_lowercase().contains("\\windowsapps\\");
    if !packaged && Path::new(&t.exe).is_file() && apps_enum::shell_open(&t.exe, None).is_ok() {
        return Ok(Outcome::Launched);
    }
    if let Some(w) = main_window(&windows, false) {
        bring_to_front(&w);
        return Ok(Outcome::Shown);
    }
    Err("this app has no window to open".into())
}


fn target_by_id(id: &str) -> Result<Target, String> {
    let e = live_entries().into_iter().find(|e| e.id == id).ok_or_else(|| "this tray app is no longer running".to_string())?;
    let lower = e.exe.to_ascii_lowercase();
    Ok(Target { pids: pids_of(&lower).into_iter().collect(), candidates: candidates_for(&e.exe, &e.tooltip), exe: e.exe, icon: e.icon })
}

/// Open / Settings / Quit for a tray app. Orbit's own entry is refused (the dock opens its
/// Settings modal or runs the restore-and-quit path itself).
pub fn act(id: &str, action: Action, source: &str, expected_exe: Option<&str>, ticket: Option<u32>) -> Result<Outcome, String> {
    let stopping = matches!(action, Action::Quit | Action::ForceQuit);
    let target = target_by_id(id).map_err(|e| if stopping { "tray_changed".to_string() } else { e })?;
    if target.exe.to_ascii_lowercase() == own_exe() || target.pids.contains(&std::process::id()) {
        return Err("tray_denied".into());
    }
    match action {
        Action::Open | Action::Settings => open_target(&target),
        Action::Menu => {
            if !expected_exe.is_some_and(|exe| exe.eq_ignore_ascii_case(&target.exe)) || target.pids.is_empty() {
                return Err("tray_changed".into());
            }
            post_menu(&target.pids, &target.icon)
                .then_some(Outcome::Invoked)
                .ok_or_else(|| "tray_menu_unavailable".to_string())
        }
        Action::Quit | Action::ForceQuit => {
            if !quit::supported(&target.exe.to_ascii_lowercase()) {
                return Err("tray_denied".into());
            }
            if !expected_exe.is_some_and(|exe| exe.eq_ignore_ascii_case(&target.exe)) {
                return Err("tray_changed".into());
            }
            let out = if action == Action::Quit {
                quit::request(&target, source)
            } else {
                quit::confirm(&target, source, ticket.ok_or("tray_changed")?)
            };
            *RUNNING.lock() = None;
            if matches!(out, Ok(Outcome::Closed | Outcome::Terminated)) {
                // Apps with a dedicated launcher may immediately start another
                // instance. Report it without trying to stop the new process.
                std::thread::sleep(Duration::from_millis(250));
                if !pids_of(&target.exe.to_ascii_lowercase()).is_empty() {
                    return Err("tray_running".into());
                }
            }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_helpers_open_their_page_instead_of_a_copy() {
        assert_eq!(system_page(r"C:\Windows\System32\SecurityHealthSystray.exe"), Some("windowsdefender:"));
        assert_eq!(system_page(r"C:\WINDOWS\system32\securityhealthsystray.EXE"), Some("windowsdefender:"));
        assert_eq!(system_page(r"C:\Windows\System32\MusNotifyIcon.exe"), Some("ms-settings:windowsupdate"));
        assert_eq!(system_page(r"C:\Program Files\G-Helper\GHelper.exe"), None);
        assert_eq!(system_page(""), None);
    }
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    #[test]
    fn known_folder_prefixes_are_split() {
        let (guid, rest) = split_known_folder(r"{6D809377-6AF0-444B-8957-A3773F02200E}\AMD\CNext\RadeonSoftware.exe").unwrap();
        assert_eq!(guid, GUID::from_u128(0x6D809377_6AF0_444B_8957_A3773F02200E));
        assert_eq!(rest, r"AMD\CNext\RadeonSoftware.exe");
        assert!(split_known_folder(r"C:\Riot Games\Riot Client\RiotClientServices.exe").is_none());
        assert!(split_known_folder(r"{nope}\x.exe").is_none());
        let expanded = expand_known_folder(r"{6D809377-6AF0-444B-8957-A3773F02200E}\Riot Vanguard\vgtray.exe");
        assert!(expanded.to_ascii_lowercase().ends_with(r"program files\riot vanguard\vgtray.exe"), "{expanded}");
    }

    #[test]
    fn tray_clicks_match_each_framework_callback() {
        assert_eq!(tray_host("WindowsForms10.Window.0.app.0.141b42a_r6_ad1"), Some(TrayHost::WinForms));
        assert_eq!(tray_host("WindowsForms10.Window.8.app.0.141b42a_r6_ad1"), None, "a form, not the NotifyIcon window");
        assert_eq!(tray_host("WPFTaskbarIcon_6f2d0c1e-0000-0000-0000-000000000000"), Some(TrayHost::Wpf));
        assert_eq!(tray_host("QTrayIconMessageWindowClass"), Some(TrayHost::Qt));
        assert_eq!(tray_host("Qt6120TrayIconMessageWindowClass"), Some(TrayHost::Qt));
        assert_eq!(tray_host("QtOtherTrayIconMessageWindowClass"), None);
        assert_eq!(tray_host("Qt6120TrayIconMessageWindowClassOther"), None);
        assert_eq!(tray_host("Electron_NotifyIconHostWindow"), Some(TrayHost::Electron));
        assert_eq!(tray_host("OwlElectron_NotifyIconHostWindow"), Some(TrayHost::Electron));
        assert_eq!(tray_host("H.NotifyIcon_41927779-143c-4e41-8d2d-11cc00693821"), Some(TrayHost::NotifyIcon));
        assert_eq!(tray_host("H.NotifyIcon_not-a-guid"), None);
        assert!(host_rank(TrayHost::Electron) > host_rank(TrayHost::WinForms));
        assert_eq!(tray_host("Chrome_WidgetWin_1"), None);
        // WinForms: legacy callback, button down then up (MouseClick fires on the up).
        assert_eq!(tray_click_messages(TrayHost::WinForms, 10, 20), vec![(0x800, 0, 0x201), (0x800, 0, 0x202)]);
        assert_eq!(tray_click_messages(TrayHost::Wpf, 10, 20), vec![(0x400, 0, 0x201), (0x400, 0, 0x202)]);
        // Version 4: NIN_SELECT with icon id 0 in the high word, the cursor in wParam (negative x on a left screen).
        assert_eq!(tray_click_messages(TrayHost::Qt, -5, 20), vec![(0x8065, (20 << 16) | 0xFFFB, 0x400)]);
        assert_eq!(tray_click_messages(TrayHost::Electron, 10, 20), vec![(0x8001, 3, 0x201)]);
    }

    #[test]
    fn the_dock_waits_until_every_app_menu_has_closed() {
        assert!(!menu_open());
        let first = MenuOpen::start();
        {
            let _second = MenuOpen::start();
            assert!(menu_open());
        }
        assert!(menu_open(), "one menu is still open");
        drop(first);
        assert!(!menu_open());
    }

    #[test]
    fn menu_targets_only_one_live_host_and_never_sends_a_left_click() {
        assert_eq!(Action::parse("menu"), Some(Action::Menu));
        let qt = (HWND::default(), 17, TrayHost::Qt);
        let second = (HWND::default(), 39, TrayHost::Qt);
        let hosts = [qt, second];
        assert_eq!(select_host(&hosts, &[17].into(), true), Some(qt));
        assert_eq!(select_host(&hosts, &[17, 39].into(), true), None);
        assert_eq!(select_host(&[qt, qt], &[17].into(), true), None);
        assert_eq!(select_host(&hosts, &HashSet::new(), true), None);
        assert_eq!(tray_messages(TrayHost::Qt, -5, 20, true), vec![(0x8065, (20 << 16) | 0xFFFB, 0x7b)]);
        assert_eq!(tray_messages(TrayHost::Electron, 2, 3, true), vec![(0x8001, 3, 0x204)]);
        assert_eq!(tray_messages(TrayHost::NotifyIcon, -1, 0, true), vec![(0x400, 65535, 0x204), (0x400, 65535, 0x205)]);
        for (kind, msg) in [(TrayHost::WinForms, 0x800), (TrayHost::Wpf, 0x400)] {
            assert_eq!(tray_messages(kind, 2, 3, true), vec![(msg, 0, 0x204), (msg, 0, 0x205)]);
        }
    }

    #[test]
    #[ignore = "requires ORBIT_TEST_QT_PYTHON with PySide6, briefly displays an inert test menu"]
    fn qt_tray_menu_fixture() {
        use std::os::windows::process::CommandExt;
        use std::io::{BufRead, BufReader};
        let python = std::env::var_os("ORBIT_TEST_QT_PYTHON").unwrap();
        let mut child = std::process::Command::new(python)
            .args(["-I", "-B", "-c", r#"
import os
from PySide6.QtWidgets import QApplication, QMenu, QStyle, QSystemTrayIcon
from PySide6.QtCore import QTimer
app = QApplication([])
app.setQuitOnLastWindowClosed(False)
icon = QSystemTrayIcon(app.style().standardIcon(QStyle.SP_ComputerIcon))
icon.setToolTip("Orbit test")
menu = QMenu()
menu.addAction("Orbit test").setEnabled(False)
icon.setContextMenu(menu)
menu.aboutToShow.connect(lambda: QTimer.singleShot(300, lambda: app.exit(0)))
icon.show()
print(os.getpid(), flush=True)
QTimer.singleShot(5500, lambda: app.exit(2))
result = app.exec()
icon.hide()
raise SystemExit(result)
"#])
            .stdout(std::process::Stdio::piped())
            .creation_flags(0x08000000)
            .spawn().unwrap();
        // A virtual environment launcher may start a child interpreter.
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let pids = [line.trim().parse::<u32>().unwrap()].into();
        let displayed = post_tray_click(&pids, true);
        let result = child.wait().unwrap();
        assert!(result.success() && displayed, "Qt menu result {result}, visible {displayed}");
    }

    #[test]
    fn tray_item_names_match_registry_entries() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(match_score(&names(&["Riot Client"]), "Riot Client"), 100);
        assert_eq!(match_score(&names(&["Discord", "Discord"]), " Discord"), 100);
        assert!(match_score(&names(&["AMD Software", "RadeonSoftware"]), "AMD Software: Adrenalin Edition\nMise à jour disponible") >= 80);
        assert!(match_score(&names(&["Vanguard tray notification.", "vgtray"]), "Riot Vanguard") > 0);
        assert_eq!(match_score(&names(&["Discord"]), "Riot Client"), 0);
        assert_eq!(match_score(&names(&["Discord"]), ""), 0);
    }

    /// One `IconStreams` record: ROT13 path, then the visibility DWORD; the rest stays zero.
    fn stream_record(path: &str, visibility: u32) -> Vec<u8> {
        let mut record = vec![0u8; STREAM_RECORD];
        for (i, unit) in path.encode_utf16().map(rot13).enumerate() {
            record[i * 2..i * 2 + 2].copy_from_slice(&unit.to_le_bytes());
        }
        record[STREAM_PATH..STREAM_PATH + 4].copy_from_slice(&visibility.to_le_bytes());
        record
    }

    #[test]
    fn icon_streams_records_decode() {
        assert_eq!(rot13(u16::from(b'D')), u16::from(b'Q'));
        assert_eq!(rot13(rot13(u16::from(b'x'))), u16::from(b'x'));
        let mut blob = vec![0u8; STREAM_HEADER];
        blob.extend(stream_record(r"C:\Users\me\AppData\Local\Discord\app-1.0\Discord.exe", 2));
        blob.extend(stream_record(r"{6D809377-6AF0-444B-8957-A3773F02200E}\Riot Vanguard\vgtray.exe", 0));
        blob.extend(stream_record("not a path", 2));
        assert_eq!(
            parse_icon_streams(&blob),
            vec![
                (r"C:\Users\me\AppData\Local\Discord\app-1.0\Discord.exe".to_string(), true),
                (r"{6D809377-6AF0-444B-8957-A3773F02200E}\Riot Vanguard\vgtray.exe".to_string(), false),
            ]
        );
        // Another layout (a truncated or newer blob) is ignored, never misread.
        assert!(parse_icon_streams(&blob[..blob.len() - 1]).is_empty());
        assert!(parse_icon_streams(&[]).is_empty());
    }

    #[test]
    fn tooltip_names_are_cleaned() {
        assert_eq!(clean_name("\u{202a}Microsoft 365 \u{202c}\nline two"), "Microsoft 365");
        assert_eq!(clean_name(" Discord "), "Discord");
    }

    #[test]
    fn apps_without_a_live_icon_are_hidden_for_a_while() {
        let mut absent = Absent::default();
        let t0 = Instant::now();
        let ttl = Duration::from_secs(600);
        absent.mark(r"c:\epic\launcher.exe", t0);
        assert!(absent.contains(r"c:\epic\launcher.exe", t0 + Duration::from_secs(5), ttl));
        assert!(!absent.contains(r"c:\epic\launcher.exe", t0 + Duration::from_secs(601), ttl));
        absent.clear(r"c:\epic\launcher.exe");
        assert!(!absent.contains(r"c:\epic\launcher.exe", t0, ttl));
        for i in 0..100 {
            absent.mark(&format!("c:\\x{i}.exe"), t0);
        }
        assert_eq!(absent.0.len(), 64);
    }

    #[test]
    fn tray_actions_are_explicit() {
        assert_eq!(Action::parse("forceQuit"), Some(Action::ForceQuit));
        assert_eq!(Action::parse("quit"), Some(Action::Quit));
        assert_eq!(Action::parse("open"), Some(Action::Open));
        assert!(Action::parse("right").is_none());
    }

    #[test]
    fn shell_entries_are_not_apps() {
        assert!(is_shell_owned(r"c:\windows\explorer.exe"));
        assert!(!is_shell_owned(r"c:\users\me\appdata\local\discord\app-1.0\discord.exe"));
    }

    /// (Shell_TrayWnd visible, overflow flyout open, Win10 overflow visible, cursor).
    fn shell_state() -> (bool, bool, bool, (i32, i32)) {
        unsafe {
            let tray = FindWindowW(w!("Shell_TrayWnd"), None).is_ok_and(|h| IsWindowVisible(h).as_bool());
            let legacy = FindWindowW(w!("NotifyIconOverflowWindow"), None).is_ok_and(|h| IsWindowVisible(h).as_bool());
            let mut p = POINT::default();
            let _ = GetCursorPos(&mut p);
            (tray, overflow_window().is_some(), legacy, (p.x, p.y))
        }
    }

    /// Compare listing results with Windows notification images on the current desktop.
    #[test]
    #[ignore = "requires a populated local Windows Start menu and notification area"]
    fn verify_live_tray_artwork_with_start_index() {
        let _ = super::super::app_search::search("a");
        let entries = live_entries();
        let icons = list();
        let mut count = 0;
        for icon in icons {
            let snapshot = entries.iter().find(|e| e.id == icon.id).and_then(|e| e.snapshot.as_deref());
            if let Some(status) = icon.security_status {
                eprintln!("Windows Security: {:?}, logo={}", status, icon.icon_png.is_some());
                if let Some(bytes) = snapshot {
                    let old = format!("data:image/png;base64,{}", STANDARD.encode(bytes));
                    assert_ne!(icon.icon_png.as_deref(), Some(old.as_str()));
                }
                continue;
            }
            if let Some(bytes) = snapshot.filter(|b| apps_enum::visible_png(b)) {
                let expected = format!("data:image/png;base64,{}", STANDARD.encode(bytes));
                assert_eq!(icon.icon_png.as_deref(), Some(expected.as_str()));
                eprintln!("verified notification artwork: {}", icon.name);
                count += 1;
            }
        }
        assert!(count > 0, "no live notification snapshots");
    }

    /// Real enumeration on this machine: silent (the shell UI and cursor are untouched), every
    /// entry is a running non-shell app with a unique id, and a running Orbit is listed.
    #[test]
    fn real_tray_enumeration_is_silent_and_includes_orbit() {
        let before = shell_state();
        let icons = list();
        let after = shell_state();
        for t in &icons {
            eprintln!("tray: {} | overflow={} | self={} | icon={} | {}", t.name, t.is_hidden_overflow, t.is_self, t.icon_png.is_some(), t.exe);
        }
        // Listing must never reveal the tray or open an overflow. (The user may open the native
        // flyout or move the mouse meanwhile: only transitions listing could cause are checked.)
        assert_eq!(before.0, after.0, "Shell_TrayWnd visibility changed while listing");
        assert!(before.1 || !after.1, "listing opened the hidden-icons flyout");
        assert!(before.2 || !after.2, "listing opened the legacy overflow window");
        let procs: HashSet<String> = processes().into_iter().map(|p| p.exe).collect();
        let mut ids = HashSet::new();
        for t in &icons {
            assert!(ids.insert(t.id.clone()), "duplicate id {}", t.id);
            assert!(procs.contains(&t.exe.to_ascii_lowercase()), "{} is not running", t.exe);
            assert!(!is_shell_owned(&t.exe.to_ascii_lowercase()));
            assert!(!t.name.is_empty(), "{}", t.exe);
        }
        // The dev / release binary is orbit.exe, the bundled app Orbit.exe.
        let is_app = |p: &str| p.ends_with("\\orbit.exe");
        if procs.iter().any(|p| is_app(p)) {
            assert!(icons.iter().any(|t| is_app(&t.exe.to_ascii_lowercase())), "a running Orbit must list itself");
        }
        assert!(act("no-such-id", Action::Open, "dock", None, None).is_err());
    }

    /// Open + Quit on a real throw-away window (a PowerShell WinForms form): the window is focused
    /// and then closed by WM_CLOSE, and neither Shell_TrayWnd nor any overflow window is shown,
    /// nor the cursor moved. Takes focus briefly: `cargo test --lib tray_icons -- --ignored`.
    #[test]
    #[ignore]
    fn open_and_quit_act_on_the_app_never_on_the_shell() {
        let title = format!("orbit-tray-test-{}", std::process::id());
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = '{title}'; $f.ShowInTaskbar = $false; [System.Windows.Forms.Application]::Run($f)"
        );
        let child = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", &script])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn powershell");
        // Never leave the form behind, whatever fails below.
        struct Reap(std::process::Child);
        impl Drop for Reap {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let child = Reap(child);
        let pid = child.0.id();
        let pids: HashSet<u32> = [pid].into_iter().collect();
        let start = Instant::now();
        while main_window(&windows_of(&pids), true).is_none() && start.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(main_window(&windows_of(&pids), true).is_some(), "test window never appeared");
        let exe = apps_enum::process_image_path(pid).unwrap_or_default();
        let target = Target { exe, pids: pids.clone(), candidates: vec![title.clone()], icon: announce::IconKey::default() };

        let before = shell_state();
        assert_eq!(open_target(&target), Ok(Outcome::Focused));
        let quit = quit::request(&target, "test-form");
        let after = shell_state();
        assert_eq!(quit, Ok(Outcome::Closed));
        assert_eq!((before.0, before.1, before.2), (after.0, after.1, after.2), "the tray / overflow visibility changed");
        assert!(!after.1 && !after.2, "an overflow window is showing");
        assert_eq!(before.3, after.3, "the cursor moved");
        drop(child);
    }
}
