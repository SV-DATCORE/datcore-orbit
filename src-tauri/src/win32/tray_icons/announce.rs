//! An app's own notification-icon registration, learned the way a restarted shell learns it.
//!
//! Explorer keeps each icon's window, id, callback message and version in its own memory, which Orbit
//! never reads. When Explorer restarts it sends `TaskbarCreated` and every app announces its icons
//! again through `Shell_NotifyIcon`, which hands them to the first `Shell_TrayWnd` window as
//! `WM_COPYDATA`. On demand, for one app only, Orbit puts a hidden stand-in `Shell_TrayWnd` in front of
//! Explorer's for at most `WINDOW` and sends `TaskbarCreated` to that app's own windows:
//! * the app's announcement is read and answered the way a freshly started shell answers it. Explorer
//!   still shows the icon, so an add reaches it as a modify (as an add if the icon is new to it); a
//!   delete is held back and passed on at the end only if the app did not announce that icon again; a
//!   modify is passed on but reported as unknown, so the app sends its complete registration;
//! * every other call (other apps' icons, `SHAppBarMessage`, commands) goes on to Explorer unchanged.
//!   Messages that carry pointers the system cannot marshal (accessibility queries) are not relayed:
//!   for that moment the stand-in is an empty window.
//!
//! Apps that run with more rights than Orbit (NVIDIA's SYSTEM containers) cannot receive the message:
//! nothing is learned and the dock keeps its own menu for them.

use std::cell::RefCell;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

use super::*;
use windows::Win32::Foundation::{ERROR_CLASS_ALREADY_EXISTS, GetLastError, HANDLE, HINSTANCE, LRESULT};
use windows::Win32::Security::{GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TokenIntegrityLevel};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::WindowsAndMessaging::{
    ChangeWindowMessageFilterEx, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, HWND_TOPMOST, InSendMessage, IsWindow,
    MSG, MSGFLT_ALLOW, MWMO_INPUTAVAILABLE, MsgWaitForMultipleObjectsEx, PM_REMOVE, PeekMessageW, QS_ALLINPUT, RegisterClassW,
    RegisterWindowMessageW, SMTO_ABORTIFHUNG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SendMessageTimeoutW,
    SendNotifyMessageW, SetWindowPos, TranslateMessage, WM_COMMAND, WM_COPYDATA, WNDCLASSW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

/// `Shell_NotifyIcon` data in `WM_COPYDATA` (`dwData` = 1): this signature, the `NIM_*` message, then a
/// `NOTIFYICONDATAW` whose handles are 32-bit so 32- and 64-bit callers share one layout.
const SIGNATURE: u32 = 0x3475_3423;
const NIM_ADD: u32 = 0;
const NIM_MODIFY: u32 = 1;
const NIM_DELETE: u32 = 2;
const NIM_SETVERSION: u32 = 4;
const NIF_MESSAGE: u32 = 0x01;
const NIF_GUID: u32 = 0x20;
/// Offsets in the blob (8 header bytes + the structure): fields up to `hIcon` exist in every version.
const MIN_LEN: usize = 32;
const MESSAGE_AT: usize = 4;
/// `uVersion` follows `szTip[128]`, the state pair and `szInfo[256]`; `guidItem` follows `szInfoTitle[64]`.
const VERSION_AT: usize = 808;
const GUID_AT: usize = 944;
/// The stand-in exists at most this long; it leaves earlier once the app went quiet.
const WINDOW: Duration = Duration::from_millis(1500);
const QUIET: Duration = Duration::from_millis(250);
/// An app that answered with nothing is asked again after this long (or as a new process).
const RETRY_SILENT: Duration = Duration::from_secs(2 * 60);
const FORWARD_TIMEOUT_MS: u32 = 3000;

/// What the shell needs to talk to an icon: where, which one, with which message, in which dialect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Registration {
    pub hwnd: isize,
    pub uid: u32,
    pub guid: Option<GUID>,
    pub callback: u32,
    pub version: u32,
}

/// How a `NotifyIconSettings` entry names its icon: a GUID, or the app's own id.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct IconKey {
    pub uid: Option<u32>,
    pub guid: Option<GUID>,
}

/// One `Shell_NotifyIcon` call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Announcement {
    pub message: u32,
    pub hwnd: u32,
    pub uid: u32,
    pub flags: u32,
    pub callback: u32,
    pub version: u32,
    pub guid: Option<GUID>,
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    data.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

pub fn parse(data: &[u8]) -> Option<Announcement> {
    if data.len() < MIN_LEN || u32_at(data, 0)? != SIGNATURE {
        return None;
    }
    let flags = u32_at(data, 20)?;
    let guid = (flags & NIF_GUID != 0)
        .then(|| data.get(GUID_AT..GUID_AT + 16))
        .flatten()
        .map(|b| GUID::from_u128(u128::from_be_bytes(guid_be(b))));
    Some(Announcement {
        message: u32_at(data, MESSAGE_AT)?,
        hwnd: u32_at(data, 12)?,
        uid: u32_at(data, 16)?,
        flags,
        callback: u32_at(data, 24)?,
        version: u32_at(data, VERSION_AT).unwrap_or(0),
        guid,
    })
}

/// The same call with another `NIM_*` message.
fn as_message(data: &[u8], message: u32) -> Vec<u8> {
    let mut copy = data.to_vec();
    copy[MESSAGE_AT..MESSAGE_AT + 4].copy_from_slice(&message.to_le_bytes());
    copy
}

/// A GUID's little-endian storage (`Data1`, `Data2`, `Data3` swapped) in reading order.
fn guid_be(b: &[u8]) -> [u8; 16] {
    [b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]]
}

/// How the stand-in shell answers one of the app's calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    /// An add: Explorer gets it as a modify (as an add if the icon is new to it); the app hears success.
    Mirror,
    /// A delete: the app hears success; Explorer gets it at the end unless the icon was announced again.
    Hold,
    /// Passed on to Explorer, whose answer the app gets.
    Forward,
    /// Passed on to Explorer, but the app hears "unknown icon" and announces it in full.
    ForwardAsUnknown,
}

#[derive(Debug)]
struct Icon {
    registration: Registration,
    /// Its version came from `NIM_SETVERSION`.
    versioned: bool,
    /// Its last call was a delete.
    withdrawn: bool,
}

/// Everything the app announced during one stand-in session.
#[derive(Debug, Default)]
pub struct Ledger {
    icons: Vec<Icon>,
}

impl Ledger {
    fn position(&self, a: &Announcement) -> Option<usize> {
        let hwnd = a.hwnd as i32 as isize;
        self.icons.iter().position(|i| match (a.guid, i.registration.guid) {
            (Some(g), Some(known)) => g == known,
            _ => i.registration.hwnd == hwnd && i.registration.uid == a.uid,
        })
    }

    pub fn record(&mut self, a: &Announcement) -> Reply {
        let hwnd = a.hwnd as i32 as isize;
        let index = self.position(a).unwrap_or_else(|| {
            let registration = Registration { hwnd, uid: a.uid, guid: a.guid, callback: 0, version: 0 };
            self.icons.push(Icon { registration, versioned: false, withdrawn: false });
            self.icons.len() - 1
        });
        let icon = &mut self.icons[index];
        icon.registration.hwnd = hwnd;
        icon.registration.uid = a.uid;
        if a.flags & NIF_MESSAGE != 0 && matches!(a.message, NIM_ADD | NIM_MODIFY) {
            icon.registration.callback = a.callback;
        }
        match a.message {
            NIM_ADD => {
                icon.withdrawn = false;
                // Without NIM_SETVERSION the shell keeps an icon in the version the app filled in, if any.
                if !icon.versioned {
                    icon.registration.version = if matches!(a.version, 3 | 4) { a.version } else { 0 };
                }
                Reply::Mirror
            }
            NIM_MODIFY => Reply::ForwardAsUnknown,
            NIM_DELETE => {
                // A deleted icon is forgotten: its callback and version, until it is added again.
                *icon = Icon { registration: Registration { callback: 0, version: 0, ..icon.registration }, versioned: false, withdrawn: true };
                Reply::Hold
            }
            NIM_SETVERSION => {
                icon.registration.version = a.version;
                icon.versioned = true;
                Reply::Forward
            }
            _ => Reply::Forward,
        }
    }

    /// Whether the icon this call names was deleted and not announced again.
    pub fn withdrawn(&self, a: &Announcement) -> bool {
        self.position(a).is_some_and(|i| self.icons[i].withdrawn)
    }

    pub fn registrations(&self) -> Vec<Registration> {
        self.icons.iter().filter(|i| !i.withdrawn && i.registration.callback != 0).map(|i| i.registration).collect()
    }
}

/// The icon a tray entry stands for: its GUID, else its id, else the app's only icon.
pub fn pick(registrations: &[Registration], key: &IconKey) -> Option<Registration> {
    if let Some(guid) = key.guid {
        if let Some(r) = registrations.iter().find(|r| r.guid == Some(guid)) {
            return Some(*r);
        }
    }
    if let Some(uid) = key.uid {
        if let Some(r) = registrations.iter().find(|r| r.guid.is_none() && r.uid == uid) {
            return Some(*r);
        }
    }
    (registrations.len() == 1).then(|| registrations[0])
}

/// The messages Explorer posts for a right click on that icon, cursor at `x`, `y`.
pub fn menu_messages(r: &Registration, x: i32, y: i32) -> Vec<(u32, usize, isize)> {
    const WM_RBUTTONDOWN: isize = 0x0204;
    const WM_RBUTTONUP: isize = 0x0205;
    const WM_CONTEXTMENU: isize = 0x007B;
    if r.version >= 4 {
        // Version 4: event in the low word, icon id in the high word, anchor point in wParam.
        let point = ((y as u16 as usize) << 16) | x as u16 as usize;
        let id = (r.uid as u16 as isize) << 16;
        [WM_RBUTTONDOWN, WM_RBUTTONUP, WM_CONTEXTMENU].iter().map(|e| (r.callback, point, id | e)).collect()
    } else {
        [WM_RBUTTONDOWN, WM_RBUTTONUP].iter().map(|e| (r.callback, r.uid as usize, *e)).collect()
    }
}

// ---------------------------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------------------------

struct Learned {
    pids: HashSet<u32>,
    registrations: Vec<Registration>,
    at: Instant,
}

static LEARNED: Lazy<Mutex<Vec<Learned>>> = Lazy::new(|| Mutex::new(Vec::new()));
/// One stand-in at a time.
static SESSION: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

fn still_valid(r: &Registration, pids: &HashSet<u32>) -> bool {
    let hwnd = HWND(r.hwnd as *mut _);
    unsafe { IsWindow(Some(hwnd)) }.as_bool() && pids.contains(&apps_enum::window_pid(hwnd))
}

/// A previous answer of the same app (helper processes come and go): `Some(empty)` = it recently
/// answered with nothing.
fn cached(pids: &HashSet<u32>) -> Option<Vec<Registration>> {
    let mut learned = LEARNED.lock();
    learned.retain(|l| !l.registrations.is_empty() || l.at.elapsed() < RETRY_SILENT);
    let entry = learned.iter().find(|l| !l.pids.is_disjoint(pids))?;
    entry.registrations.iter().all(|r| still_valid(r, pids)).then(|| entry.registrations.clone())
}

fn remember(pids: &HashSet<u32>, registrations: Vec<Registration>) {
    let mut learned = LEARNED.lock();
    learned.retain(|l| l.pids.is_disjoint(pids));
    learned.push(Learned { pids: pids.clone(), registrations, at: Instant::now() });
    if learned.len() > 64 {
        learned.remove(0);
    }
}

/// Whether a right click may reach the app's own menu: already learned, or worth asking.
pub fn may_show_menu(pids: &HashSet<u32>, key: &IconKey) -> bool {
    if pids.is_empty() {
        return false;
    }
    match cached(pids) {
        Some(registrations) => pick(&registrations, key).is_some(),
        None => pids.iter().any(|pid| reachable(*pid)),
    }
}

/// The app's registrations, learned once per app. A session that could not run is not remembered.
pub fn registrations(pids: &HashSet<u32>) -> Vec<Registration> {
    if let Some(known) = cached(pids) {
        return known;
    }
    let _session = SESSION.lock();
    if let Some(known) = cached(pids) {
        return known;
    }
    let targets: HashSet<u32> = pids.iter().copied().filter(|pid| reachable(*pid)).collect();
    let learned = if targets.is_empty() {
        Some(Vec::new())
    } else {
        std::thread::Builder::new()
            .name("orbit-tray-announce".into())
            .spawn(move || capture(&targets))
            .ok()
            .and_then(|worker| worker.join().ok())
            .flatten()
    };
    match learned {
        Some(found) => {
            remember(pids, found.clone());
            found
        }
        None => Vec::new(),
    }
}

// ---------------------------------------------------------------------------------------------
// Rights: Windows drops window messages sent to a process with a higher integrity level.
// ---------------------------------------------------------------------------------------------

fn integrity_of(process: HANDLE) -> Option<u32> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
        // u64 storage: TOKEN_MANDATORY_LABEL holds a pointer and needs its alignment.
        let mut buf = [0u64; 16];
        let mut len = 0u32;
        let read = GetTokenInformation(token, TokenIntegrityLevel, Some(buf.as_mut_ptr() as *mut _), std::mem::size_of_val(&buf) as u32, &mut len);
        let _ = CloseHandle(token);
        read.ok()?;
        let label = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
        let count = *GetSidSubAuthorityCount(label.Label.Sid);
        Some(*GetSidSubAuthority(label.Label.Sid, u32::from(count.checked_sub(1)?)))
    }
}

fn own_integrity() -> Option<u32> {
    static OWN: OnceLock<Option<u32>> = OnceLock::new();
    *OWN.get_or_init(|| integrity_of(unsafe { GetCurrentProcess() }))
}

fn reachable(pid: u32) -> bool {
    let Some(own) = own_integrity() else { return false };
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else { return false };
    let theirs = integrity_of(process);
    unsafe {
        let _ = CloseHandle(process);
    }
    theirs.is_some_and(|theirs| theirs <= own)
}

// ---------------------------------------------------------------------------------------------
// The stand-in shell
// ---------------------------------------------------------------------------------------------

struct Capture {
    targets: HashSet<u32>,
    explorer: HWND,
    ledger: Ledger,
    /// The app's deletes, with the `wParam` they came with, passed on at the end if still meant.
    held: Vec<(usize, Vec<u8>)>,
    last: Option<Instant>,
}

thread_local! {
    static CAPTURE: RefCell<Option<Capture>> = const { RefCell::new(None) };
}

static CLASS_READY: AtomicBool = AtomicBool::new(false);

/// Explorer's window, found again if Explorer restarted meanwhile. The state is never held across a
/// cross-process call, which may re-enter.
fn explorer() -> Option<HWND> {
    let known = CAPTURE.with(|c| c.try_borrow().ok().and_then(|c| c.as_ref().map(|c| c.explorer)))?;
    if unsafe { IsWindow(Some(known)) }.as_bool() {
        return Some(known);
    }
    let found = super::super::taskbar::explorer_tray()?;
    CAPTURE.with(|c| {
        if let Ok(mut state) = c.try_borrow_mut() {
            if let Some(state) = state.as_mut() {
                state.explorer = found;
            }
        }
    });
    Some(found)
}

/// Explorer's answer to a sent message, `None` if it could not answer in time.
fn send(explorer: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> Option<usize> {
    let mut result = 0usize;
    let sent = unsafe { SendMessageTimeoutW(explorer, msg, wparam, lparam, SMTO_ABORTIFHUNG, FORWARD_TIMEOUT_MS, Some(&mut result)) };
    (sent.0 != 0).then_some(result)
}

/// `Shell_NotifyIcon` data of Orbit's making, sent to Explorer; true if Explorer accepted it.
fn send_notify_data(explorer: HWND, wparam: usize, data: &[u8]) -> bool {
    let cds = COPYDATASTRUCT { dwData: 1, cbData: data.len() as u32, lpData: data.as_ptr() as *mut _ };
    send(explorer, WM_COPYDATA, WPARAM(wparam), LPARAM(&cds as *const COPYDATASTRUCT as isize)).is_some_and(|r| r != 0)
}

fn forward(msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let Some(explorer) = explorer() else { return LRESULT(0) };
    if msg != WM_COPYDATA && unsafe { !InSendMessage().as_bool() } {
        let _ = unsafe { PostMessageW(Some(explorer), msg, wparam, lparam) };
        return LRESULT(0);
    }
    LRESULT(send(explorer, msg, wparam, lparam).unwrap_or(0) as isize)
}

/// The reply for a call of a target app, `None` for anyone else's.
fn reply_for(wparam: WPARAM, data: &[u8]) -> Option<Reply> {
    let announcement = parse(data)?;
    let owner = apps_enum::window_pid(HWND(announcement.hwnd as i32 as isize as *mut _));
    CAPTURE.with(|c| {
        let mut state = c.try_borrow_mut().ok()?;
        let state = state.as_mut()?;
        if !state.targets.contains(&owner) {
            return None;
        }
        state.last = Some(Instant::now());
        let reply = state.ledger.record(&announcement);
        if reply == Reply::Hold {
            state.held.push((wparam.0, data.to_vec()));
        }
        Some(reply)
    })
}

/// The `Shell_NotifyIcon` data a `WM_COPYDATA` carries, if that is what it carries.
///
/// # Safety
/// `lparam` must be the `COPYDATASTRUCT` of a `WM_COPYDATA` being handled.
unsafe fn notify_data<'a>(lparam: LPARAM) -> Option<&'a [u8]> {
    let cds = unsafe { (lparam.0 as *const COPYDATASTRUCT).as_ref()? };
    (cds.dwData == 1 && !cds.lpData.is_null() && cds.cbData > 0)
        .then(|| unsafe { std::slice::from_raw_parts(cds.lpData as *const u8, cds.cbData as usize) })
}

fn copy_data(wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if lparam.0 == 0 {
        return LRESULT(0);
    }
    let Some(data) = (unsafe { notify_data(lparam) }) else { return forward(WM_COPYDATA, wparam, lparam) };
    match reply_for(wparam, data) {
        Some(Reply::Mirror) => {
            let modified = explorer().is_some_and(|explorer| send_notify_data(explorer, wparam.0, &as_message(data, NIM_MODIFY)));
            if modified { LRESULT(1) } else { forward(WM_COPYDATA, wparam, lparam) }
        }
        Some(Reply::Hold) => LRESULT(1),
        Some(Reply::ForwardAsUnknown) => {
            forward(WM_COPYDATA, wparam, lparam);
            LRESULT(0)
        }
        Some(Reply::Forward) | None => forward(WM_COPYDATA, wparam, lparam),
    }
}

unsafe extern "system" fn proxy_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    // A panic must never unwind into the system's dispatcher.
    catch_unwind(AssertUnwindSafe(|| match msg {
        WM_COPYDATA => copy_data(wparam, lparam),
        // Commands and the shell's private messages carry no pointers the system would marshal.
        m if m == WM_COMMAND || m >= WM_USER => forward(msg, wparam, lparam),
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }))
    .unwrap_or(LRESULT(0))
}

/// Destroys the stand-in and clears the session state, whatever happens in between.
struct Proxy(Option<HWND>);

impl Drop for Proxy {
    fn drop(&mut self) {
        if let Some(hwnd) = self.0 {
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
        }
        CAPTURE.with(|c| {
            if let Ok(mut state) = c.try_borrow_mut() {
                *state = None;
            }
        });
    }
}

fn register_class(instance: HINSTANCE, class: PCWSTR) -> bool {
    if CLASS_READY.load(Ordering::SeqCst) {
        return true;
    }
    let atom = unsafe { RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(proxy_proc), hInstance: instance, lpszClassName: class, ..Default::default() }) };
    let ready = atom != 0 || unsafe { GetLastError() } == ERROR_CLASS_ALREADY_EXISTS;
    CLASS_READY.store(ready, Ordering::SeqCst);
    ready
}

fn create_proxy(explorer: HWND) -> Option<HWND> {
    unsafe {
        let instance: HINSTANCE = GetModuleHandleW(None).ok()?.into();
        let class = w!("Shell_TrayWnd");
        if !register_class(instance, class) {
            return None;
        }
        // Explorer's rect, for the rare app that measures the first taskbar it finds meanwhile.
        let mut r = RECT::default();
        let _ = GetWindowRect(explorer, &mut r);
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            class,
            PCWSTR::null(),
            WS_POPUP,
            r.left,
            r.top,
            r.right - r.left,
            r.bottom - r.top,
            None,
            None,
            Some(instance),
            None,
        )
        .ok()?;
        // An elevated Orbit still hears the apps of a standard user, as Explorer does.
        let _ = ChangeWindowMessageFilterEx(hwnd, WM_COPYDATA, MSGFLT_ALLOW, None);
        Some(hwnd)
    }
}

fn pump_until(done: impl Fn() -> bool) {
    let start = Instant::now();
    let mut msg = MSG::default();
    while start.elapsed() < WINDOW && !done() {
        unsafe {
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            // Wakes for a sent or posted message, else checks again shortly.
            let _ = MsgWaitForMultipleObjectsEx(None, 10, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        }
    }
}

/// One stand-in session for these processes, on the calling (fresh) thread. `None` if the session
/// could not run (no Explorer, no stand-in, the app not asked); `Some(empty)` if the app said nothing.
fn capture(targets: &HashSet<u32>) -> Option<Vec<Registration>> {
    let explorer = super::super::taskbar::explorer_tray()?;
    let windows: Vec<HWND> = windows_of(targets).into_iter().map(|w| w.hwnd).collect();
    if windows.is_empty() {
        return Some(Vec::new());
    }
    // The state exists before the stand-in can receive anything; the guard clears both.
    CAPTURE.with(|c| *c.borrow_mut() = Some(Capture { targets: targets.clone(), explorer, ledger: Ledger::default(), held: Vec::new(), last: None }));
    let mut proxy = Proxy(None);
    let hwnd = create_proxy(explorer)?;
    proxy.0 = Some(hwnd);
    unsafe {
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        // Shell_NotifyIcon picks the first Shell_TrayWnd in z-order: proceed only if that is the stand-in.
        if FindWindowW(w!("Shell_TrayWnd"), None).ok() != Some(hwnd) {
            return None;
        }
    }
    let created = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
    let delivered = windows
        .iter()
        .filter(|hwnd| unsafe { SendNotifyMessageW(**hwnd, created, WPARAM(0), LPARAM(0)) }.is_ok())
        .count();
    if delivered == 0 {
        return None;
    }
    pump_until(|| {
        CAPTURE.with(|c| {
            c.try_borrow().ok().and_then(|c| {
                c.as_ref().map(|c| !c.ledger.registrations().is_empty() && c.last.is_some_and(|at| at.elapsed() >= QUIET))
            })
        })
        .unwrap_or(false)
    });
    let state = CAPTURE.with(|c| c.try_borrow_mut().ok().and_then(|mut c| c.take()));
    drop(proxy);
    let state = state?;
    // Deletes the app did not take back reach Explorer now, once per icon.
    let explorer = if unsafe { IsWindow(Some(state.explorer)) }.as_bool() { Some(state.explorer) } else { super::super::taskbar::explorer_tray() };
    if let Some(explorer) = explorer {
        let mut done = HashSet::new();
        for (wparam, data) in state.held.iter().rev() {
            if let Some(a) = parse(data).filter(|a| state.ledger.withdrawn(a)) {
                if done.insert(state.ledger.position(&a)) {
                    send_notify_data(explorer, *wparam, data);
                }
            }
        }
    }
    Some(state.ledger.registrations())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PHONE: u128 = 0x6cdec4d3_9697_40df_b6c2_96e9ed842c0c;

    fn blob(message: u32, hwnd: u32, uid: u32, flags: u32, callback: u32, version: u32, guid: Option<u128>) -> Vec<u8> {
        let mut b = vec![0u8; 1484];
        let mut put = |at: usize, v: u32| b[at..at + 4].copy_from_slice(&v.to_le_bytes());
        put(0, SIGNATURE);
        put(MESSAGE_AT, message);
        put(8, 956);
        put(12, hwnd);
        put(16, uid);
        put(20, flags);
        put(24, callback);
        put(VERSION_AT, version);
        if let Some(g) = guid {
            b[GUID_AT..GUID_AT + 16].copy_from_slice(&guid_be(&g.to_be_bytes()));
        }
        b
    }

    fn call(message: u32, hwnd: u32, uid: u32, flags: u32, callback: u32, version: u32, guid: Option<u128>) -> Announcement {
        parse(&blob(message, hwnd, uid, flags, callback, version, guid)).unwrap()
    }

    #[test]
    fn announcements_decode_the_shared_layout() {
        let a = call(NIM_ADD, 197612, 0, 0xa7, 0x800, 0, Some(PHONE));
        assert_eq!((a.message, a.hwnd, a.uid, a.callback), (NIM_ADD, 197612, 0, 0x800));
        assert_eq!(a.guid, Some(GUID::from_u128(PHONE)));
        let plain = call(NIM_ADD, 5, 7, NIF_MESSAGE, 0x401, 0, None);
        assert_eq!(plain.guid, None);
        let mut wrong = blob(NIM_ADD, 5, 7, NIF_MESSAGE, 0x401, 0, None);
        wrong[0] = 0;
        assert_eq!(parse(&wrong), None);
        assert_eq!(parse(&[0u8; 16]), None);
        // An add passed on as a modify keeps every other byte.
        let add = blob(NIM_ADD, 197612, 0, 0xa7, 0x800, 0, Some(PHONE));
        let modify = as_message(&add, NIM_MODIFY);
        assert_eq!(parse(&modify).unwrap(), Announcement { message: NIM_MODIFY, ..parse(&add).unwrap() });
        assert_eq!(modify[MESSAGE_AT + 4..], add[MESSAGE_AT + 4..]);
    }

    #[test]
    fn the_stand_in_answers_like_a_fresh_shell() {
        // Phone Link: delete, delete, add, set version.
        let mut ledger = Ledger::default();
        assert_eq!(ledger.record(&call(NIM_DELETE, 197612, 0, 0xa7, 0, 0, Some(PHONE))), Reply::Hold);
        assert_eq!(ledger.record(&call(NIM_DELETE, 197612, 0, 0xa7, 0, 0, Some(PHONE))), Reply::Hold);
        assert_eq!(ledger.record(&call(NIM_ADD, 197612, 0, 0xa7, 0x800, 0, Some(PHONE))), Reply::Mirror);
        assert_eq!(ledger.record(&call(NIM_SETVERSION, 197612, 0, 0xa7, 0x800, 4, Some(PHONE))), Reply::Forward);
        assert_eq!(ledger.registrations(), vec![Registration { hwnd: 197612, uid: 0, guid: Some(GUID::from_u128(PHONE)), callback: 0x800, version: 4 }]);
        assert!(!ledger.withdrawn(&call(NIM_DELETE, 197612, 0, 0xa7, 0, 0, Some(PHONE))));

        // Windows Security first only modifies (no callback): it must hear "unknown" and add in full.
        let mut ledger = Ledger::default();
        assert_eq!(ledger.record(&call(NIM_MODIFY, 132056, 100, 0xae, 0, 4, None)), Reply::ForwardAsUnknown);
        assert!(ledger.registrations().is_empty());
        ledger.record(&call(NIM_ADD, 132056, 100, 0xaf, 0x460, 0, None));
        ledger.record(&call(NIM_SETVERSION, 132056, 100, 0xaf, 0x460, 4, None));
        assert_eq!(ledger.registrations()[0].callback, 0x460);
        assert_eq!(ledger.registrations()[0].version, 4);

        // AMD adds once and never sets a version, but fills uVersion = 4 in.
        let mut ledger = Ledger::default();
        ledger.record(&call(NIM_ADD, 197622, 0, 0x27, 0x4c8, 4, None));
        assert_eq!(ledger.registrations()[0].version, 4);
        let mut ledger = Ledger::default();
        ledger.record(&call(NIM_ADD, 9, 1, NIF_MESSAGE, 0x401, 99, None));
        assert_eq!(ledger.registrations()[0].version, 0);
    }

    #[test]
    fn a_deleted_icon_is_forgotten_until_added_again() {
        let mut ledger = Ledger::default();
        ledger.record(&call(NIM_ADD, 9, 1, NIF_MESSAGE, 0x401, 0, None));
        ledger.record(&call(NIM_SETVERSION, 9, 1, 0, 0, 4, None));
        // The app moves its icon to another id: the old one is withdrawn, the new one stands alone.
        assert_eq!(ledger.record(&call(NIM_DELETE, 9, 1, 0, 0, 0, None)), Reply::Hold);
        ledger.record(&call(NIM_ADD, 9, 2, NIF_MESSAGE, 0x402, 0, None));
        assert!(ledger.withdrawn(&call(NIM_DELETE, 9, 1, 0, 0, 0, None)));
        assert_eq!(ledger.registrations(), vec![Registration { hwnd: 9, uid: 2, guid: None, callback: 0x402, version: 0 }]);
        // Added again, the first icon is back in the version its new add carries.
        ledger.record(&call(NIM_ADD, 9, 1, NIF_MESSAGE, 0x401, 0, None));
        assert!(!ledger.withdrawn(&call(NIM_DELETE, 9, 1, 0, 0, 0, None)));
        assert_eq!(ledger.registrations().len(), 2);
        assert_eq!(ledger.registrations()[0].version, 0);
    }

    #[test]
    fn an_entry_picks_its_own_icon_or_none() {
        let a = Registration { hwnd: 1, uid: 1051, guid: None, callback: 0x401, version: 0 };
        let b = Registration { hwnd: 2, uid: 0, guid: Some(GUID::from_u128(PHONE)), callback: 0x800, version: 4 };
        assert_eq!(pick(&[a, b], &IconKey { uid: None, guid: Some(GUID::from_u128(PHONE)) }), Some(b));
        assert_eq!(pick(&[a, b], &IconKey { uid: Some(1051), guid: None }), Some(a));
        assert_eq!(pick(&[a, b], &IconKey::default()), None);
        assert_eq!(pick(&[b], &IconKey { uid: Some(3), guid: None }), Some(b));
        assert_eq!(pick(&[], &IconKey::default()), None);
    }

    #[test]
    fn an_app_is_recognised_while_its_helpers_come_and_go() {
        let own: HashSet<u32> = [std::process::id()].into();
        let with_helper: HashSet<u32> = [std::process::id(), u32::MAX - 7].into();
        remember(&with_helper, Vec::new());
        assert_eq!(cached(&own), Some(Vec::new()));
        // A registration whose window is gone is not served from the cache.
        remember(&own, vec![Registration { hwnd: 0, uid: 0, guid: None, callback: 0x401, version: 0 }]);
        assert_eq!(cached(&with_helper), None);
        LEARNED.lock().retain(|l| l.pids.is_disjoint(&own));
    }

    #[test]
    fn orbit_can_reach_itself() {
        assert!(own_integrity().is_some());
        assert!(reachable(std::process::id()));
    }

    #[test]
    #[ignore = "requires ORBIT_TEST_ANNOUNCE_EXE, a running tray app at Orbit's integrity level (no menu is shown)"]
    fn live_app_announces_its_icon_and_explorer_keeps_it() {
        let exe = std::env::var("ORBIT_TEST_ANNOUNCE_EXE").expect("ORBIT_TEST_ANNOUNCE_EXE").to_ascii_lowercase();
        let pids: HashSet<u32> = processes().into_iter().filter(|p| p.exe.ends_with(&format!("\\{exe}"))).map(|p| p.pid).collect();
        assert!(!pids.is_empty(), "{exe} is not running");
        let explorer = super::super::super::taskbar::explorer_tray().expect("Explorer's taskbar");
        let started = Instant::now();
        let learned = registrations(&pids);
        let took = started.elapsed();
        assert!(!learned.is_empty(), "{exe} announced nothing");
        assert!(learned.iter().all(|r| r.callback != 0 && still_valid(r, &pids)), "{learned:?}");
        assert!(took < WINDOW + Duration::from_millis(500), "the stand-in stayed {took:?}");
        // The stand-in is gone and Explorer's taskbar is the first again.
        assert_eq!(unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.ok(), Some(explorer));
        // A second request is served from the cache, without a stand-in.
        let again = Instant::now();
        assert_eq!(registrations(&pids), learned);
        assert!(again.elapsed() < Duration::from_millis(100));
        eprintln!("{exe}: {learned:x?} in {took:?}");
    }

    #[test]
    fn right_clicks_follow_the_icon_version() {
        let v4 = Registration { hwnd: 1, uid: 100, guid: None, callback: 0x460, version: 4 };
        assert_eq!(
            menu_messages(&v4, -5, 20),
            vec![(0x460, (20 << 16) | 0xFFFB, (100 << 16) | 0x204), (0x460, (20 << 16) | 0xFFFB, (100 << 16) | 0x205), (0x460, (20 << 16) | 0xFFFB, (100 << 16) | 0x7B)]
        );
        let legacy = Registration { version: 0, uid: 7, ..v4 };
        assert_eq!(menu_messages(&legacy, 3, 4), vec![(0x460, 7, 0x204), (0x460, 7, 0x205)]);
    }
}
