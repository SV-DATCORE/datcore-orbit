//! Physical working-set trimming.
//!
//! Orbit runs 24/7 and is idle almost all of the time, so pages touched during startup or while
//! a modal was open are handed back to Windows: right after startup, whenever the picker / settings
//! window is destroyed, and every five minutes. Trimmed pages stay on the standby list and fault
//! back in cheaply if they are needed again.
//!
//! The host process is trimmed with `SetProcessWorkingSetSizeEx(-1, -1)`; its WebView2 child
//! processes (where most of the memory lives) with `EmptyWorkingSet`.
//!
//! A trim wears off as pages fault back in. Once every dock has been away for a while, the docks' WebView2 also
//! goes to its low memory level (`MemoryUsageTargetLevel` Low, scripts still running) and back to normal when a
//! dock returns. Measured with the bar hidden: about 38 MB of RAM instead of 69, the same committed memory (200 MB,
//! mostly the browser engine and the graphics driver).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use once_cell::sync::OnceCell;
use parking_lot::Mutex;
use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Memory::{SETPROCESSWORKINGSETSIZEEX_FLAGS, SetProcessWorkingSetSizeEx};
use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
use windows::Win32::System::Threading::{GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA};
use windows::core::Interface;

pub const PERIODIC_TRIM: Duration = Duration::from_secs(5 * 60);
pub const STARTUP_TRIM_DELAY: Duration = Duration::from_secs(10);
/// WebView2 needs a moment to tear a destroyed window's renderer down before trimming pays off.
pub const WINDOW_CLOSE_TRIM_DELAY: Duration = Duration::from_millis(1500);
/// A trim due while the dock is in use waits this long, at most `MAX_POSTPONE` times in a row
/// (5 min: a stuck hold must never stop trimming for good).
const BUSY_RETRY: Duration = Duration::from_secs(30);
const MAX_POSTPONE: u32 = 10;
/// Docks hidden this long before WebView2 goes to its low level: a bar glanced at every few seconds keeps the normal one.
const IDLE_AFTER: Duration = Duration::from_secs(20);

/// Image name of every process of a WebView2 tree (browser, GPU, renderer, utility, crash handler).
const WEBVIEW2_EXE: &str = "msedgewebview2.exe";

static REQUESTS: OnceCell<Mutex<Sender<Request>>> = OnceCell::new();
static DOCKS_HIDDEN: AtomicBool = AtomicBool::new(false);

enum Request {
    /// Trim this long from now.
    Trim(Duration),
    /// Every dock slid away, or one came back.
    DocksHidden(bool),
}

/// When WebView2 is on its low memory level.
#[derive(Default)]
struct IdleLevel {
    hidden_since: Option<Instant>,
    low: bool,
}

impl IdleLevel {
    /// The docks were hidden or shown. True when the normal level has to come back now.
    fn docks_hidden(&mut self, hidden: bool, now: Instant) -> bool {
        if hidden {
            self.hidden_since.get_or_insert(now);
            return false;
        }
        self.hidden_since = None;
        std::mem::take(&mut self.low)
    }

    /// When the low level is due; `None` while a dock shows or once it is set.
    fn due(&self) -> Option<Instant> {
        self.hidden_since.filter(|_| !self.low).map(|since| since + IDLE_AFTER)
    }

    /// True once, when the docks have been away long enough.
    fn step(&mut self, now: Instant) -> bool {
        let reached = self.due().is_some_and(|due| now >= due);
        self.low |= reached;
        reached
    }
}

/// Release this process's unused physical pages back to Windows.
pub fn trim_own_working_set() -> bool {
    // (SIZE_T)-1 for both limits asks the memory manager to empty the working set. The pseudo
    // handle from GetCurrentProcess already carries PROCESS_SET_QUOTA; no quota-limit flags apply.
    unsafe { SetProcessWorkingSetSizeEx(GetCurrentProcess(), usize::MAX, usize::MAX, SETPROCESSWORKINGSETSIZEEX_FLAGS(0)).is_ok() }
}

/// One running process, as the tree walk needs it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Process {
    pid: u32,
    parent: u32,
    /// File name of its executable (`msedgewebview2.exe`).
    exe: String,
}

/// Every running process.
fn process_table() -> Vec<Process> {
    let mut out = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                out.push(Process { pid: entry.th32ProcessID, parent: entry.th32ParentProcessID, exe: super::from_wide(&entry.szExeFile) });
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    out
}

/// Orbit's own processes under `root`: the WebView2 tree it hosts and its helper copies (guardian, Windows key).
/// An app opened from the dock is a child of Orbit too (`ShellExecuteExW`), and it is never Orbit's to trim: every
/// five minutes the browser or game started from the bar lost its working set and stuttered while it faulted back in.
/// The walk stops at such an app, so a WebView2 hosted by *it* is left alone as well.
fn own_descendants(table: &[Process], root: u32, own_exe: &str) -> Vec<u32> {
    let is_ours = |p: &Process| p.exe.eq_ignore_ascii_case(WEBVIEW2_EXE) || p.exe.eq_ignore_ascii_case(own_exe);
    let mut found: Vec<u32> = Vec::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for p in table {
            if p.parent == parent && p.pid != root && p.pid != 0 && is_ours(p) && !found.contains(&p.pid) {
                found.push(p.pid);
                frontier.push(p.pid);
            }
        }
    }
    found
}

/// Trim the WebView2 process tree hosted by this process and its helpers. Returns how many were trimmed.
fn trim_child_working_sets() -> usize {
    let own_exe = std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).unwrap_or_default();
    let children = own_descendants(&process_table(), unsafe { GetCurrentProcessId() }, &own_exe);
    let mut trimmed = 0;
    for pid in children {
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                if EmptyWorkingSet(handle).is_ok() {
                    trimmed += 1;
                }
                let _ = CloseHandle(handle);
            }
        }
    }
    trimmed
}

/// « Libérer la RAM »: trim every process this user may open, except the foreground app (a game
/// would stutter while its pages fault back). Pages go to the standby list, so nothing is lost.
/// Returns the physical memory freed in bytes.
pub fn trim_all_working_sets() -> u64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let avail = || {
        let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
        unsafe { GlobalMemoryStatusEx(&mut m) }.map(|_| m.ullAvailPhys).unwrap_or(0)
    };
    let before = avail();
    let mut foreground = 0u32;
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut foreground)) };
    for Process { pid, .. } in process_table() {
        if pid <= 4 || pid == foreground {
            continue;
        }
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                let _ = EmptyWorkingSet(handle);
                let _ = CloseHandle(handle);
            }
        }
    }
    trim_own_working_set();
    avail().saturating_sub(before)
}

pub fn trim_now() {
    trim_own_working_set();
    trim_child_working_sets();
}

/// Ask for a trim `delay` from now (coalesced with any trim already pending sooner).
pub fn request_trim(delay: Duration) {
    if let Some(sender) = REQUESTS.get() {
        let _ = sender.lock().send(Request::Trim(delay));
    }
}

/// Called on every visibility tick; only a change is passed on (and none is recorded before the trimmer can take it).
pub fn set_docks_hidden(hidden: bool) {
    if let Some(sender) = REQUESTS.get()
        && DOCKS_HIDDEN.swap(hidden, Ordering::SeqCst) != hidden
    {
        let _ = sender.lock().send(Request::DocksHidden(hidden));
    }
}

/// Set the memory level of every dock. Only docks: the settings can be open and in use while the bar is away.
/// Needs the WebView2 runtime 114 or later: older ones keep the normal level.
fn set_dock_level(app: &AppHandle, low: bool) {
    let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
    let docks = app.webview_windows().into_iter().filter(|(label, _)| super::window_manager::is_dock_label(label));
    for (_, window) in docks {
        let _ = window.with_webview(move |webview| unsafe {
            if let Ok(core) = webview.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_19>()) {
                let _ = core.SetMemoryUsageTargetLevel(level);
            }
        });
    }
}

/// Start the trimmer: once after startup settles, on request, and every five minutes.
pub fn start(app: AppHandle) {
    let (tx, rx) = mpsc::channel::<Request>();
    if REQUESTS.set(Mutex::new(tx)).is_err() {
        return;
    }
    std::thread::Builder::new()
        .name("orbit-memory".into())
        .spawn(move || {
            let mut due = Instant::now() + STARTUP_TRIM_DELAY;
            let mut postponed = 0;
            let mut idle = IdleLevel::default();
            loop {
                let next = idle.due().map_or(due, |at| at.min(due));
                let received = rx.recv_timeout(next.saturating_duration_since(Instant::now()));
                if idle.step(Instant::now()) {
                    set_dock_level(&app, true);
                }
                match received {
                    Ok(Request::Trim(delay)) => due = due.min(Instant::now() + delay),
                    Ok(Request::DocksHidden(hidden)) => {
                        if idle.docks_hidden(hidden, Instant::now()) {
                            set_dock_level(&app, false);
                        }
                    }
                    // Woken for the idle level only.
                    Err(RecvTimeoutError::Timeout) if Instant::now() < due => {}
                    // In use: the trimmed pages (GPU process included) would fault back in on the next
                    // frames, a visible hitch in the magnification / flyout / genie. Retry a bit later.
                    Err(RecvTimeoutError::Timeout)
                        if postponed < MAX_POSTPONE && (super::window_manager::dock_in_use() || super::genie::busy()) =>
                    {
                        postponed += 1;
                        due = Instant::now() + BUSY_RETRY;
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        postponed = 0;
                        trim_now();
                        due = Instant::now() + PERIODIC_TRIM;
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
        })
        .expect("spawn memory trimmer");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[(u32, u32, &str)]) -> Vec<Process> {
        rows.iter().map(|&(pid, parent, exe)| Process { pid, parent, exe: exe.into() }).collect()
    }

    fn own(rows: &[(u32, u32, &str)], root: u32) -> Vec<u32> {
        let mut found = own_descendants(&table(rows), root, "orbit.exe");
        found.sort_unstable();
        found
    }

    #[test]
    fn own_processes_follow_the_whole_webview_tree() {
        let rows = [
            (10, 1, "orbit.exe"),
            (11, 10, "msedgewebview2.exe"),
            (12, 10, "Orbit.exe"),
            (13, 11, "MSEdgeWebView2.exe"),
            (20, 2, "msedgewebview2.exe"),
            (21, 20, "msedgewebview2.exe"),
        ];
        assert_eq!(own(&rows, 10), vec![11, 12, 13]);
        assert!(own(&rows, 99).is_empty());
    }

    #[test]
    fn apps_opened_from_the_dock_are_not_ours() {
        // Edge, and a WebView2 app with its own browser processes, both started by a click on the bar.
        let rows = [
            (10, 1, "orbit.exe"),
            (11, 10, "msedgewebview2.exe"),
            (30, 10, "msedge.exe"),
            (31, 30, "msedge.exe"),
            (40, 10, "ms-teams.exe"),
            (41, 40, "msedgewebview2.exe"),
        ];
        assert_eq!(own(&rows, 10), vec![11]);
    }

    #[test]
    fn own_processes_survive_pid_cycles() {
        // Recycled pids can make a stale parent link point "forward"; must not loop forever.
        assert_eq!(own(&[(5, 6, "orbit.exe"), (6, 5, "msedgewebview2.exe")], 5), vec![6]);
    }

    #[test]
    fn the_low_level_waits_for_a_long_absence() {
        let t0 = Instant::now();
        let mut idle = IdleLevel::default();
        assert_eq!(idle.due(), None, "a dock is showing");
        assert!(!idle.step(t0 + IDLE_AFTER * 10));
        assert!(!idle.docks_hidden(true, t0));
        assert!(!idle.step(t0 + IDLE_AFTER - Duration::from_millis(1)));
        // Shown again before the delay: nothing was lowered, so nothing to restore, and the count restarts.
        assert!(!idle.docks_hidden(false, t0 + IDLE_AFTER / 2));
        assert!(!idle.docks_hidden(true, t0 + IDLE_AFTER));
        assert!(!idle.step(t0 + IDLE_AFTER + IDLE_AFTER / 2));
        assert!(idle.step(t0 + IDLE_AFTER * 2));
    }

    #[test]
    fn the_low_level_is_set_once_and_undone_on_return() {
        let t0 = Instant::now();
        let mut idle = IdleLevel::default();
        idle.docks_hidden(true, t0);
        assert!(idle.step(t0 + IDLE_AFTER));
        assert!(!idle.step(t0 + IDLE_AFTER * 2), "already low");
        assert_eq!(idle.due(), None);
        assert!(idle.docks_hidden(false, t0 + IDLE_AFTER * 3), "back to normal at once");
        assert!(!idle.docks_hidden(false, t0 + IDLE_AFTER * 4));
    }

    #[test]
    fn trimming_this_process_succeeds() {
        assert!(trim_own_working_set());
    }
}
