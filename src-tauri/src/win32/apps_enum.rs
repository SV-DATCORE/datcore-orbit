//! Live top-level windows (EnumWindows) + taskbar pinned shortcuts + HICON -> PNG icons.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RPC_E_CHANGED_MODE, WPARAM};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS,
    DeleteDC, DeleteObject, GetDC, GetObjectW, HBITMAP, HGDIOBJ, ReleaseDC, SelectObject,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile,
    STGM_READ,
};
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    ILFree, IShellLinkW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_PIDL, SHGetFileInfoW, SHParseDisplayName,
    SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW, ShellLink,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ASFW_ANY, AllowSetForegroundWindow, DI_MASK, DI_NORMAL, DestroyIcon, DrawIconEx, EnumChildWindows, EnumWindows, GCLP_HICON, GW_OWNER,
    GWL_EXSTYLE, GetClassLongPtrW, GetForegroundWindow, GetIconInfo, GetWindow, GetWindowLongPtrW,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, HICON, ICON_BIG, ICONINFO, IsIconic,
    IsWindowVisible, SMTO_ABORTIFHUNG, SHOW_WINDOW_CMD, SW_RESTORE, SW_SHOWNORMAL, SendMessageTimeoutW,
    SetForegroundWindow, ShowWindow, SwitchToThisWindow, WM_GETICON, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, PCWSTR};

use super::{app_search::APPS_FOLDER_PREFIX, from_wide, sentinel, wide};
use crate::lru::LruCache;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    /// Saved pin id, or a case-insensitive app identity for an unpinned group.
    pub id: String,
    pub name: String,
    pub exe_path: Option<String>,
    pub icon_key: String,
    pub pinned_path: Option<String>,
    /// What Open / New window / Pin launch: the pin, the exe, or `shell:AppsFolder\<AUMID>` for a web app. None when
    /// nothing can start it again (a web app with no Start entry).
    pub launch_path: Option<String>,
    pub windows: Vec<AppWindow>,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppWindow {
    pub hwnd: i64,
    pub title: String,
    pub is_minimized: bool,
    pub is_active: bool,
}

pub(crate) struct RawWindow {
    pub hwnd: HWND,
    pub title: String,
    pub exe: String,
    /// AUMID of a packaged (Store / MSIX) process: its exe carries no usable icon, the AppsFolder entry does.
    pub aumid: Option<String>,
    /// The window's own AUMID when it is a web app inside a browser process (`own_app_id`): its own dock entry.
    pub app_id: Option<String>,
}

/// One Orbit pin, in dock order. Persisted as JSON in `kv.pinned_apps`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    /// Launch target (.lnk / .exe / `shell:AppsFolder\<AUMID>`); also the dock id.
    pub target: String,
    pub name: String,
    pub icon_key: String,
    /// Executable for classic windows. Packaged apps match their AppsFolder identity.
    pub exe: Option<String>,
}

impl Pin {
    /// Older versions pinned a running Store app's versioned .exe but saved its
    /// stable AppsFolder identity as the icon. Preserve the saved id for sorting.
    /// A shortcut can carry profile arguments, so never substitute its icon.
    pub fn launch_target(&self) -> &str {
        if Path::new(&self.target).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
            && self.exe.as_ref().is_some_and(|exe| exe.eq_ignore_ascii_case(&self.target))
            && self.icon_key.strip_prefix(APPS_FOLDER_PREFIX).is_some_and(|id| id.contains('!'))
        {
            &self.icon_key
        } else {
            &self.target
        }
    }

    pub fn matches_target(&self, target: &str) -> bool {
        self.launch_target().eq_ignore_ascii_case(target) || self.target.eq_ignore_ascii_case(target)
    }

    pub fn same_app(&self, other: &Self) -> bool {
        let a = self.launch_target();
        let b = other.launch_target();
        let packaged = |path: &str| path.strip_prefix(APPS_FOLDER_PREFIX).is_some_and(|id| id.contains('!') || id.contains("_crx_"));
        if packaged(a) || packaged(b) {
            return a.eq_ignore_ascii_case(b);
        }
        a.eq_ignore_ascii_case(b)
            || matches!((&self.exe, &other.exe), (Some(x), Some(y)) if !x.is_empty() && x.eq_ignore_ascii_case(y))
    }
}

/// None until loaded from SQLite or seeded once from the Windows taskbar pins.
static PINS: Lazy<Mutex<Option<Vec<Pin>>>> = Lazy::new(|| Mutex::new(None));
/// Unpinned app keys in the order they first appeared, so focus (EnumWindows z-order) never reorders the dock.
static LAUNCH_ORDER: Lazy<Mutex<Vec<String>>> = Lazy::new(|| Mutex::new(Vec::new()));

pub fn set_pins(pins: Vec<Pin>) {
    *PINS.lock() = Some(pins);
}

pub fn pins() -> Vec<Pin> {
    if let Some(p) = PINS.lock().as_ref() {
        return p.clone();
    }
    let seed: Vec<Pin> = pinned_shortcuts()
        .into_iter()
        .map(|s| Pin { target: s.path.clone(), name: s.name, icon_key: s.path, exe: s.target })
        .collect();
    PINS.lock().get_or_insert(seed).clone()
}

/// Executable behind a launch target, for matching its windows.
pub fn target_exe(target: &str) -> Option<String> {
    let target = target.to_string();
    with_com(move || {
        if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
            known_folder_exe(aumid)
        } else if is_shortcut(&target) {
            resolve_shortcut(Path::new(&target))
        } else if target.to_ascii_lowercase().ends_with(".exe") {
            Some(target)
        } else {
            None
        }
    })
    .flatten()
}

struct PinnedShortcut {
    path: String,
    name: String,
    target: Option<String>,
}

/// Successful icon extractions only; failures are retried on the next request. Bounded: a long
/// session sees many short-lived windows, and each PNG data URL is several KB.
pub const ICON_CACHE_CAPACITY: usize = 64;
static ICON_CACHE: Lazy<Mutex<LruCache<String>>> = Lazy::new(|| Mutex::new(LruCache::new(ICON_CACHE_CAPACITY)));
static PINNED_CACHE: Lazy<Mutex<Option<(Instant, Vec<(String, String, Option<String>)>)>>> =
    Lazy::new(|| Mutex::new(None));

type StaJob = Box<dyn FnOnce() + Send>;

/// Dedicated single-threaded-apartment worker. Shell APIs (SHGetFileInfoW, IShellLinkW) require
/// an STA; Tauri's blocking pool threads may already be MTA, where those calls fail.
static STA: Lazy<Mutex<std::sync::mpsc::Sender<StaJob>>> = Lazy::new(|| {
    let (tx, rx) = std::sync::mpsc::channel::<StaJob>();
    std::thread::Builder::new()
        .name("orbit-shell-sta".into())
        .spawn(move || {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                eprintln!("[orbit] shell STA init failed: {hr:?}");
            }
            for job in rx {
                job();
            }
            unsafe { CoUninitialize() };
        })
        .expect("spawn shell STA thread");
    Mutex::new(tx)
});

/// Run `f` on the shell STA thread and wait for its result.
pub(crate) fn with_com<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    let job: StaJob = Box::new(move || {
        let _ = tx.send(f());
    });
    STA.lock().send(job).ok()?;
    rx.recv_timeout(Duration::from_secs(10)).ok()
}

pub fn process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(handle);
        ok.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

pub fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

pub fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; len as usize + 1];
        let copied = GetWindowTextW(hwnd, &mut buf);
        String::from_utf16_lossy(&buf[..copied.max(0) as usize])
    }
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    unsafe {
        DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, std::mem::size_of::<u32>() as u32)
            .is_ok()
            && cloaked != 0
    }
}

/// Taskbar-eligible: visible, unowned (or WS_EX_APPWINDOW), not a tool window, not cloaked, titled.
fn is_taskbar_window(hwnd: HWND) -> bool {
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || is_cloaked(hwnd) {
            return false;
        }
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if ex_style & WS_EX_TOOLWINDOW.0 != 0 {
            return false;
        }
        let owner = GetWindow(hwnd, GW_OWNER).unwrap_or_default();
        if !owner.is_invalid() && ex_style & WS_EX_APPWINDOW.0 == 0 {
            return false;
        }
        if ex_style & WS_EX_NOACTIVATE.0 != 0 && ex_style & WS_EX_APPWINDOW.0 == 0 {
            return false;
        }
        GetWindowTextLengthW(hwnd) > 0
    }
}

unsafe extern "system" fn enum_child_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let children = unsafe { &mut *(lparam.0 as *mut Vec<(HWND, u32, bool)>) };
    let core = super::window_manager::class_name(hwnd) == "Windows.UI.Core.CoreWindow";
    children.push((hwnd, window_pid(hwnd), core));
    BOOL(1)
}

/// The hosted app among a UWP frame's descendants, as (window, pid, is a `Windows.UI.Core.CoreWindow`): the process of
/// its CoreWindow, else of the first window that is not the frame host's own (`host_pid`).
fn hosted_child<T>(host_pid: u32, children: impl IntoIterator<Item = (T, u32, bool)>) -> Option<(T, u32)> {
    let mut first = None;
    for (window, pid, core) in children {
        if pid == host_pid {
            continue;
        }
        if core {
            return Some((window, pid));
        }
        first = first.or(Some((window, pid)));
    }
    first
}

/// UWP apps are hosted by ApplicationFrameHost.exe; the real process owns a child CoreWindow (detached from the frame
/// while the app is suspended: None then).
fn hosted_window(hwnd: HWND, host_pid: u32) -> Option<(HWND, u32)> {
    let mut children: Vec<(HWND, u32, bool)> = Vec::new();
    unsafe {
        let _ = EnumChildWindows(Some(hwnd), Some(enum_child_proc), LPARAM(&mut children as *mut _ as isize));
    }
    hosted_child(host_pid, children)
}

fn is_frame_host(exe: &str) -> bool {
    exe.to_ascii_lowercase().ends_with("applicationframehost.exe")
}

/// The process to report for a window, `own` being (pid, image path) of the process that created it: for a UWP frame
/// (ApplicationFrameHost.exe) the app it hosts when `hosted` finds it, else the window's own process.
fn owner_of(own: (u32, String), hosted: impl FnOnce() -> Option<(u32, String)>) -> (u32, String) {
    if is_frame_host(&own.1) { hosted().unwrap_or(own) } else { own }
}

/// (pid, image path) of the app behind a window. A UWP window's frame belongs to ApplicationFrameHost.exe, shared by
/// every UWP window; the app is the process owning its child CoreWindow. A suspended app may have none yet: the frame
/// host is returned then, and callers that end processes must refuse it (`tasks::protected`).
pub(crate) fn window_process(hwnd: HWND) -> (u32, String) {
    let pid = window_pid(hwnd);
    let exe = process_image_path(pid).unwrap_or_default();
    owner_of((pid, exe), || {
        let (_, real_pid) = hosted_window(hwnd, pid)?;
        Some((real_pid, process_image_path(real_pid)?))
    })
}

/// The window whose thread answers for a listed window (`IsHungAppWindow`): a UWP frame's hosted CoreWindow, as the
/// frame's own thread is ApplicationFrameHost.exe's and keeps responding while the app hangs; else the window itself.
pub(crate) fn responding_window(hwnd: HWND) -> HWND {
    let pid = window_pid(hwnd);
    if !process_image_path(pid).is_some_and(|exe| is_frame_host(&exe)) {
        return hwnd;
    }
    hosted_window(hwnd, pid).map_or(hwnd, |(window, _)| window)
}

/// Application User Model ID of a packaged process (None for classic desktop apps). Windows 8+.
pub(super) fn process_aumid(pid: u32) -> Option<String> {
    use windows::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER;
    use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut len = 0u32;
        let first = GetApplicationUserModelId(handle, &mut len, None);
        let out = if first == ERROR_INSUFFICIENT_BUFFER && len > 0 {
            let mut buf = vec![0u16; len as usize];
            if GetApplicationUserModelId(handle, &mut len, Some(windows::core::PWSTR(buf.as_mut_ptr()))).is_ok() {
                Some(from_wide(&buf))
            } else {
                None
            }
        } else {
            None
        };
        let _ = CloseHandle(handle);
        out.filter(|s| !s.is_empty())
    }
}

/// PKEY_AppUserModel_ID, the AUMID a window may set for itself (Windows' taskbar groups by it first).
const PKEY_APP_USER_MODEL_ID: windows::Win32::Foundation::PROPERTYKEY =
    windows::Win32::Foundation::PROPERTYKEY { fmtid: windows::core::GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid: 5 };

/// The AUMID a window set for itself, e.g. `Chrome._crx_<id>` for a Chromium web app. Needs COM on this thread.
fn window_aumid(hwnd: HWND) -> Option<String> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd).ok()?;
        let value = store.GetValue(&PKEY_APP_USER_MODEL_ID).ok()?;
        let text = PropVariantToStringAlloc(&value).ok()?;
        let id = text.to_string().unwrap_or_default();
        CoTaskMemFree(Some(text.0 as *const core::ffi::c_void));
        Some(id).filter(|s| !s.is_empty())
    }
}

/// A window's own app identity when it is not its process's: a web app (PWA) drawn by a browser process, as
/// `<Browser>._crx_<id>` (installed from the browser) or the `Package!App` of one installed from the Store. Windows'
/// taskbar shows those as apps of their own; a browser's ordinary windows (`Chrome`, `MSEdge…`) carry neither marker.
pub(crate) fn own_app_id(window: Option<String>, process: Option<&str>) -> Option<String> {
    let id = window?;
    let app = id.contains("_crx_") || id.contains('!');
    (app && !process.is_some_and(|p| p.eq_ignore_ascii_case(&id))).then_some(id)
}

unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let out = unsafe { &mut *(lparam.0 as *mut Vec<RawWindow>) };
    if !is_taskbar_window(hwnd) {
        return BOOL(1);
    }
    if window_pid(hwnd) == unsafe { GetCurrentProcessId() } {
        return BOOL(1);
    }
    let (pid, exe) = window_process(hwnd);
    let aumid = process_aumid(pid);
    let app_id = own_app_id(window_aumid(hwnd), aumid.as_deref());
    out.push(RawWindow { hwnd, title: window_title(hwnd), exe, aumid, app_id });
    BOOL(1)
}

pub(crate) fn enumerate_windows() -> Vec<RawWindow> {
    use windows::Win32::System::Com::COINIT_MULTITHREADED;
    let mut out: Vec<RawWindow> = Vec::new();
    unsafe {
        // `window_aumid` needs COM; a thread that already has an apartment keeps it (RPC_E_CHANGED_MODE).
        let com = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = EnumWindows(Some(enum_windows_proc), LPARAM(&mut out as *mut _ as isize));
        if com.is_ok() {
            CoUninitialize();
        }
    }
    out
}

static START_NAMES: Lazy<Mutex<LruCache<String>>> = Lazy::new(|| Mutex::new(LruCache::new(32)));

/// Start's name for an AUMID (`Chrome._crx_<id>` -> "TikTok"), None when Start has no such app. Cached, misses too.
pub(super) fn start_name(aumid: &str) -> Option<String> {
    if let Some(hit) = START_NAMES.lock().get(aumid) {
        return Some(hit).filter(|n| !n.is_empty());
    }
    let path = format!("{}{aumid}", super::app_search::APPS_FOLDER_PREFIX);
    // None: the shell thread did not answer in time, so nothing is cached.
    let name = with_com(move || {
        use windows::Win32::UI::Shell::{IShellItem, SHCreateItemFromParsingName, SIGDN_NORMALDISPLAY};
        let wpath = wide(&path);
        let item: IShellItem = unsafe { SHCreateItemFromParsingName(PCWSTR(wpath.as_ptr()), None) }.ok()?;
        super::app_search::shell_display_name(&item, SIGDN_NORMALDISPLAY)
    })?;
    START_NAMES.lock().insert(aumid.to_string(), name.clone().unwrap_or_default());
    name
}

/// A web app id (`own_app_id`) that Start lists: launchable as `shell:AppsFolder\<id>` although the launcher index
/// lists its Start shortcut under the same name instead.
pub fn web_app_in_start(aumid: &str) -> bool {
    aumid.contains("_crx_") && start_name(aumid).is_some()
}

fn pinned_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| {
        PathBuf::from(a).join("Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar")
    })
}

pub(crate) fn resolve_shortcut(path: &Path) -> Option<String> {
    shortcut_target_and_args(path).map(|(target, _)| target)
}

/// Target and arguments of a `.lnk` (a browser shortcut may carry `--profile-directory="Profile 1"`).
fn shortcut_target_and_args(path: &Path) -> Option<(String, String)> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = windows::core::Interface::cast(&link).ok()?;
        let wpath = wide(&path.to_string_lossy());
        persist.Load(PCWSTR(wpath.as_ptr()), STGM_READ).ok()?;
        let mut buf = vec![0u16; 1024];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let target = from_wide(&buf);
        let mut args = vec![0u16; 2048];
        let _ = link.GetArguments(&mut args);
        if target.is_empty() { None } else { Some((target, from_wide(&args))) }
    }
}

fn pinned_shortcuts() -> Vec<PinnedShortcut> {
    {
        let cache = PINNED_CACHE.lock();
        if let Some((at, items)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return items
                    .iter()
                    .map(|(p, n, t)| PinnedShortcut { path: p.clone(), name: n.clone(), target: t.clone() })
                    .collect();
            }
        }
    }
    let mut items: Vec<(String, String, Option<String>)> = Vec::new();
    if let Some(dir) = pinned_dir() {
        if let Ok(entries) = std::fs::read_dir(dir) {
            let mut paths: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("lnk")).unwrap_or(false))
                .collect();
            paths.sort();
            let resolved = with_com(move || {
                paths
                    .into_iter()
                    .map(|path| {
                        let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                        let target = resolve_shortcut(&path);
                        (path.to_string_lossy().to_string(), name, target)
                    })
                    .collect::<Vec<_>>()
            });
            items = resolved.unwrap_or_default();
        }
    }
    *PINNED_CACHE.lock() = Some((Instant::now(), items.clone()));
    items.into_iter().map(|(path, name, target)| PinnedShortcut { path, name, target }).collect()
}

pub(crate) fn display_name(exe: &str, fallback_title: &str) -> String {
    Path::new(exe)
        .file_stem()
        .map(|s| {
            let mut name = s.to_string_lossy().to_string();
            if let Some(first) = name.get_mut(0..1) {
                first.make_ascii_uppercase();
            }
            name
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_title.to_string())
}

static FRIENDLY_CACHE: Lazy<Mutex<LruCache<String>>> = Lazy::new(|| Mutex::new(LruCache::new(ICON_CACHE_CAPACITY)));

/// The executable's own product name (version-info `FileDescription`, e.g. "Google Chrome"), falling
/// back to the capitalized file stem. Cached in a bounded LRU.
pub fn friendly_name(exe: &str) -> String {
    if let Some(hit) = FRIENDLY_CACHE.lock().get(exe) {
        return hit;
    }
    let name = version_description(exe).unwrap_or_else(|| display_name(exe, ""));
    FRIENDLY_CACHE.lock().insert(exe.to_string(), name.clone());
    name
}

fn version_description(exe: &str) -> Option<String> {
    use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    if exe.is_empty() {
        return None;
    }
    let wexe = wide(exe);
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(wexe.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(PCWSTR(wexe.as_ptr()), None, size, data.as_mut_ptr() as *mut _).ok()?;
        // First language/codepage pair, then that block's FileDescription.
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let translation = wide(r"\VarFileInfo\Translation");
        let mut pairs: Vec<(u16, u16)> = Vec::new();
        if VerQueryValueW(data.as_ptr() as *const _, PCWSTR(translation.as_ptr()), &mut ptr, &mut len).as_bool() && len >= 4 {
            let words = std::slice::from_raw_parts(ptr as *const u16, (len / 2) as usize);
            pairs.extend(words.chunks_exact(2).map(|w| (w[0], w[1])));
        }
        pairs.extend([(0x0409, 0x04B0), (0x0409, 0x04E4), (0x040C, 0x04B0)]);
        for (lang, cp) in pairs {
            let key = wide(&format!(r"\StringFileInfo\{lang:04x}{cp:04x}\FileDescription"));
            if VerQueryValueW(data.as_ptr() as *const _, PCWSTR(key.as_ptr()), &mut ptr, &mut len).as_bool() && len > 1 {
                let text = from_wide(std::slice::from_raw_parts(ptr as *const u16, len as usize)).trim().to_string();
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
    }
    None
}

/// Pinned shortcuts first (with any matching running windows), then unpinned running apps grouped by exe.
/// Sorts `groups` by first appearance: closed apps leave `order`, new ones join at the end.
fn stable_order<T>(order: &mut Vec<String>, groups: &mut [(String, T)]) {
    order.retain(|k| groups.iter().any(|(g, _)| g == k));
    for (k, _) in groups.iter() {
        if !order.contains(k) {
            order.push(k.clone());
        }
    }
    groups.sort_by_key(|(k, _)| order.iter().position(|o| o == k));
}

#[cfg(test)]
mod order_tests {
    use super::stable_order;

    fn keys(g: &[(String, ())]) -> Vec<&str> {
        g.iter().map(|(k, _)| k.as_str()).collect()
    }

    #[test]
    fn focus_never_reorders_and_new_apps_append() {
        let mut order = Vec::new();
        let mut g: Vec<(String, ())> = vec![("a".into(), ()), ("b".into(), ())];
        stable_order(&mut order, &mut g);
        assert_eq!(keys(&g), ["a", "b"]);
        // b focused -> first in z-order; c launched.
        let mut g: Vec<(String, ())> = vec![("c".into(), ()), ("b".into(), ()), ("a".into(), ())];
        stable_order(&mut order, &mut g);
        assert_eq!(keys(&g), ["a", "b", "c"]);
        // a closed and reopened -> goes to the end.
        let mut g: Vec<(String, ())> = vec![("b".into(), ()), ("c".into(), ())];
        stable_order(&mut order, &mut g);
        let mut g: Vec<(String, ())> = vec![("a".into(), ()), ("c".into(), ()), ("b".into(), ())];
        stable_order(&mut order, &mut g);
        assert_eq!(keys(&g), ["b", "c", "a"]);
    }
}

// Start and Search already live in Orbit's menu. Match Windows components by
// path or package identity, never by a localized window title or pin name.
fn is_shell_control(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    let id = lower.strip_prefix(r"shell:appsfolder\").unwrap_or(&lower);
    matches!(id,
        "microsoft.windows.startmenuexperiencehost_cw5n1h2txyewy!app"
        | "microsoft.windows.search_cw5n1h2txyewy!app"
        | "microsoftwindows.client.cbs_cw5n1h2txyewy!searchhost"
    ) || (lower.contains(r"\windows\systemapps\")
        && matches!(lower.rsplit('\\').next(), Some("startmenuexperiencehost.exe" | "searchhost.exe" | "searchapp.exe" | "searchui.exe")))
}

fn app_key(w: &RawWindow) -> String {
    if let Some(id) = w.app_id.as_ref().or(w.aumid.as_ref()) {
        format!("{APPS_FOLDER_PREFIX}{id}").to_ascii_lowercase()
    } else if w.exe.is_empty() {
        format!("hwnd:{}", w.hwnd.0 as i64)
    } else {
        w.exe.to_ascii_lowercase()
    }
}

type WindowGroup = (String, Vec<usize>);

/// Group before matching pins. An explicit identity takes precedence over a
/// generic executable shortcut, regardless of pin order or the focused window.
fn group_windows(raw: &[RawWindow], pins: Vec<Pin>) -> (Vec<(Pin, Vec<usize>)>, Vec<WindowGroup>) {
    let mut groups: Vec<WindowGroup> = Vec::new();
    for (i, w) in raw.iter().enumerate() {
        let key = app_key(w);
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, idx)) => idx.push(i),
            None => groups.push((key, vec![i])),
        }
    }

    let mut exact = std::collections::HashMap::new();
    let mut pinned = Vec::new();
    for pin in pins {
        let target = pin.launch_target();
        if is_shell_control(target) || pin.exe.as_deref().is_some_and(is_shell_control) {
            continue;
        }
        if let std::collections::hash_map::Entry::Vacant(slot) = exact.entry(target.to_ascii_lowercase()) {
            slot.insert(pinned.len());
            pinned.push((pin, Vec::new()));
        }
    }
    // Do not guess which Store app a plain .exe shortcut represents when
    // several identities share the host. Browser PWAs never belong to it.
    let mut exe_owner = std::collections::HashMap::new();
    for (index, (_, indices)) in groups.iter().enumerate() {
        for w in indices.iter().map(|&i| &raw[i]) {
            if w.app_id.is_some() || w.exe.is_empty() {
                continue;
            }
            let owner = exe_owner.entry(w.exe.to_ascii_lowercase()).or_insert(Some(index));
            if *owner != Some(index) {
                *owner = None;
            }
        }
    }
    let mut fallback = std::collections::HashMap::new();
    for (index, (pin, _)) in pinned.iter().enumerate() {
        let Some(exe) = &pin.exe else { continue };
        let Some(&Some(group)) = exe_owner.get(&exe.to_ascii_lowercase()) else { continue };
        let id = pin.launch_target().strip_prefix(APPS_FOLDER_PREFIX);
        if groups[group].1.iter().any(|&i| pin_claims(Some(exe), id, &raw[i])) {
            fallback.entry(group).or_insert(index);
        }
    }
    let mut unpinned = Vec::new();
    for (group, (key, indices)) in groups.into_iter().enumerate() {
        if let Some(&index) = exact.get(&key).or_else(|| fallback.get(&group)) {
            pinned[index].1.extend(indices);
        } else {
            unpinned.push((key, indices));
        }
    }
    (pinned, unpinned)
}

pub fn list_apps() -> Vec<AppEntry> {
    let mut raw = enumerate_windows();
    raw.retain(|w| !is_shell_control(&w.exe) && !w.aumid.as_deref().is_some_and(is_shell_control)
        && !w.app_id.as_deref().is_some_and(is_shell_control));
    let tracked = sentinel::last_external_foreground();
    let foreground = unsafe { GetForegroundWindow() };
    let fg_raw = if window_pid(foreground) == unsafe { GetCurrentProcessId() } { tracked } else { foreground.0 as isize };

    let to_window = |w: &RawWindow| AppWindow {
        hwnd: w.hwnd.0 as i64,
        title: w.title.clone(),
        is_minimized: unsafe { IsIconic(w.hwnd).as_bool() },
        is_active: w.hwnd.0 as isize == fg_raw,
    };

    let (pinned, mut groups) = group_windows(&raw, pins());
    let mut out = Vec::new();
    for (pin, indices) in pinned {
        let target = pin.launch_target().to_string();
        let exe_path = indices.iter().map(|&i| &raw[i]).find(|w| !w.exe.is_empty())
            .map(|w| w.exe.clone()).or(pin.exe);
        let windows: Vec<_> = indices.iter().map(|&i| to_window(&raw[i])).collect();
        let is_active = windows.iter().any(|w| w.is_active);
        out.push(AppEntry {
            id: pin.target,
            name: pin.name,
            exe_path,
            icon_key: pin.icon_key,
            launch_path: Some(target.clone()),
            pinned_path: Some(target),
            windows,
            is_active,
        });
    }

    stable_order(&mut LAUNCH_ORDER.lock(), &mut groups);
    for (key, indices) in groups {
        let first = indices.iter().map(|&i| &raw[i]).find(|w| !w.exe.is_empty()).unwrap_or(&raw[indices[0]]);
        let windows: Vec<AppWindow> = indices.iter().map(|&i| to_window(&raw[i])).collect();
        let is_active = windows.iter().any(|w| w.is_active);
        let exe_path = if first.exe.is_empty() { None } else { Some(first.exe.clone()) };
        let (name, icon_key, launch_path) = match &first.app_id {
            Some(id) => {
                let entry = format!("{}{id}", super::app_search::APPS_FOLDER_PREFIX);
                match start_name(id) {
                    Some(name) => (name, entry.clone(), Some(entry)),
                    // Not in Start: the window's own icon and title, and nothing to launch (its browser would open).
                    None => (first.title.clone(), format!("hwnd:{}", first.hwnd.0 as i64), None),
                }
            }
            None => {
                let target = first.aumid.as_ref().map(|id| format!("{APPS_FOLDER_PREFIX}{id}"))
                    .or_else(|| exe_path.clone());
                (running_app_name(first), target.clone().unwrap_or_else(|| key.clone()), target)
            }
        };
        out.push(AppEntry { id: key, name, exe_path, icon_key, pinned_path: None, launch_path, windows, is_active });
    }
    out
}

/// An unpinned app's name as Windows' taskbar gives it: Start's name for a packaged app (CalculatorApp.exe ->
/// "Calculator"), else the executable's product name (msedge.exe -> "Microsoft Edge"), else its window's title. Both
/// lookups are cached.
fn running_app_name(first: &RawWindow) -> String {
    pick_name(first.aumid.as_deref().and_then(start_name), || (!first.exe.is_empty()).then(|| friendly_name(&first.exe)), &first.title)
}

fn pick_name(start: Option<String>, product: impl FnOnce() -> Option<String>, title: &str) -> String {
    let named = |n: &String| !n.trim().is_empty();
    start.filter(named).or_else(|| product().filter(named)).unwrap_or_else(|| title.to_string())
}

/// A pin collects the windows of its executable, or of its AUMID for a `shell:AppsFolder` pin (Store apps, web apps).
/// A web app window belongs to its own pin only, never to its browser's.
fn pin_claims(pin_exe: Option<&str>, pin_aumid: Option<&str>, w: &RawWindow) -> bool {
    if let Some(id) = w.app_id.as_deref().or(w.aumid.as_deref()) {
        if let Some(pin) = pin_aumid {
            return pin.eq_ignore_ascii_case(id);
        }
        if w.app_id.is_some() {
            return false;
        }
    } else if pin_aumid.is_some_and(|id| id.contains('!') || id.contains("_crx_")) {
        return false;
    }
    pin_exe.is_some_and(|exe| !exe.is_empty() && exe.eq_ignore_ascii_case(&w.exe))
}

// ---------------------------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------------------------

struct DibCanvas {
    dc: windows::Win32::Graphics::Gdi::HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    size: i32,
}

impl DibCanvas {
    unsafe fn new(size: i32) -> Option<DibCanvas> {
        unsafe {
            let screen = GetDC(None);
            let dc = CreateCompatibleDC(Some(screen));
            ReleaseDC(None, screen);
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: size,
                    biHeight: -size,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let bitmap = match CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(b) => b,
                Err(_) => {
                    let _ = DeleteDC(dc);
                    return None;
                }
            };
            let old = SelectObject(dc, bitmap.into());
            std::ptr::write_bytes(bits as *mut u8, 0, (size * size * 4) as usize);
            Some(DibCanvas { dc, bitmap, old, bits: bits as *mut u8, size })
        }
    }

    fn pixels(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.bits, (self.size * self.size * 4) as usize) }
    }
}

impl Drop for DibCanvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

/// Native icon size from GetIconInfo (falls back to 32).
fn icon_size(icon: HICON) -> i32 {
    unsafe {
        let mut info = ICONINFO::default();
        if GetIconInfo(icon, &mut info).is_err() {
            return 32;
        }
        let source = if !info.hbmColor.is_invalid() { info.hbmColor } else { info.hbmMask };
        let mut bm = BITMAP::default();
        let got = GetObjectW(source.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        let mut size = if got > 0 { bm.bmWidth } else { 32 };
        if info.hbmColor.is_invalid() {
            // Monochrome icon: mask holds AND + XOR halves stacked vertically.
            size = bm.bmWidth;
        }
        if !info.hbmColor.is_invalid() {
            let _ = DeleteObject(info.hbmColor.into());
        }
        if !info.hbmMask.is_invalid() {
            let _ = DeleteObject(info.hbmMask.into());
        }
        size.clamp(16, 256)
    }
}

/// Render an HICON into straight-alpha RGBA and encode as PNG.
pub fn hicon_to_png(icon: HICON) -> Option<Vec<u8>> {
    let size = icon_size(icon).min(64).max(32);
    unsafe {
        let color = DibCanvas::new(size)?;
        DrawIconEx(color.dc, 0, 0, icon, size, size, 0, None, DI_NORMAL).ok()?;
        let mut rgba = Vec::with_capacity((size * size * 4) as usize);
        let px = color.pixels();
        let has_alpha = px.chunks_exact(4).any(|p| p[3] != 0);

        let mask_pixels = if has_alpha {
            None
        } else {
            let mask = DibCanvas::new(size)?;
            DrawIconEx(mask.dc, 0, 0, icon, size, size, 0, None, DI_MASK).ok()?;
            Some(mask.pixels().to_vec())
        };

        for (i, p) in px.chunks_exact(4).enumerate() {
            let (b, g, r) = (p[0], p[1], p[2]);
            let a = match &mask_pixels {
                None => p[3],
                // Mask: black = opaque, white = transparent.
                Some(m) => if m[i * 4] == 0 { 255 } else { 0 },
            };
            if has_alpha && a > 0 && a < 255 {
                // DIB from DrawIconEx is premultiplied; un-premultiply for PNG.
                let un = |c: u8| ((c as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8;
                rgba.extend_from_slice(&[un(r), un(g), un(b), a]);
            } else {
                rgba.extend_from_slice(&[r, g, b, a]);
            }
        }

        if !rgba.as_chunks::<4>().0.iter().any(|p| p[3] != 0) {
            return None;
        }
        let img = image::RgbaImage::from_raw(size as u32, size as u32, rgba)?;
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
        Some(png)
    }
}

fn file_icon(path: &str) -> Option<HICON> {
    let wpath = wide(path);
    let mut info = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(wpath.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok != 0 && !info.hIcon.is_invalid() { Some(info.hIcon) } else { None }
}

/// Icon of a shell namespace item that has no file path, e.g. `shell:AppsFolder\<AUMID>` for a
/// packaged (MSIX / Store) app. Must run on the STA thread.
fn shell_item_icon(parsing_name: &str) -> Option<HICON> {
    let wname = wide(parsing_name);
    unsafe {
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        SHParseDisplayName(PCWSTR(wname.as_ptr()), None, &mut pidl, 0, None).ok()?;
        if pidl.is_null() {
            return None;
        }
        let icon = pidl_icon(pidl);
        ILFree(Some(pidl as *const ITEMIDLIST));
        icon
    }
}

unsafe fn pidl_icon(pidl: *const ITEMIDLIST) -> Option<HICON> {
    let mut info = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(pidl as *const u16),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_PIDL | SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok != 0 && !info.hIcon.is_invalid() { Some(info.hIcon) } else { None }
}

/// The app's own icon for a `.lnk`, without Windows' shortcut-arrow overlay: the shortcut's custom
/// icon location if it has one, else the icon of the item it points to (an exe, File Explorer, a
/// packaged app's AppsFolder entry). Asking the shell for the `.lnk` itself is what adds the arrow.
/// Must run on the STA thread.
fn shortcut_target_icon(path: &str) -> Option<HICON> {
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows::Win32::UI::Shell::SHDefExtractIconW;
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = windows::core::Interface::cast(&link).ok()?;
        let wpath = wide(path);
        persist.Load(PCWSTR(wpath.as_ptr()), STGM_READ).ok()?;

        let mut raw = vec![0u16; 1024];
        let mut index = 0i32;
        if link.GetIconLocation(&mut raw, &mut index).is_ok() && raw[0] != 0 {
            let mut expanded = vec![0u16; 1024];
            let n = ExpandEnvironmentStringsW(PCWSTR(raw.as_ptr()), Some(&mut expanded));
            let file = if n > 0 && (n as usize) <= expanded.len() { expanded } else { raw };
            let mut icon = HICON::default();
            if SHDefExtractIconW(PCWSTR(file.as_ptr()), index, 0, Some(&mut icon), None, 64).is_ok() && !icon.is_invalid() {
                return Some(icon);
            }
        }

        let pidl = link.GetIDList().ok()?;
        if pidl.is_null() {
            return None;
        }
        let icon = pidl_icon(pidl);
        ILFree(Some(pidl as *const ITEMIDLIST));
        icon
    }
}

fn is_shortcut(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"))
}

fn window_icon(hwnd: HWND) -> Option<HICON> {
    unsafe {
        let mut result: usize = 0;
        SendMessageTimeoutW(hwnd, WM_GETICON, WPARAM(ICON_BIG as usize), LPARAM(0), SMTO_ABORTIFHUNG, 60, Some(&mut result));
        if result == 0 {
            result = GetClassLongPtrW(hwnd, GCLP_HICON);
        }
        if result == 0 { None } else { Some(HICON(result as *mut core::ffi::c_void)) }
    }
}

/// 64x64 PNG of a shell item (`shell:AppsFolder\<AUMID>`, an `.exe`) via IShellItemImageFactory:
/// packaged apps' real tile artwork instead of SHGetFileInfo's 32 px icon. Must run on the STA thread.
fn shell_image_png(parsing_name: &str) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::GetDIBits;
    use windows::Win32::System::Com::IBindCtx;
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};
    let wname = wide(parsing_name);
    unsafe {
        let factory: IShellItemImageFactory = SHCreateItemFromParsingName(PCWSTR(wname.as_ptr()), None::<&IBindCtx>).ok()?;
        let bmp = factory.GetImage(SIZE { cx: 64, cy: 64 }, SIIGBF_ICONONLY).ok()?;
        let mut bm = BITMAP::default();
        let got = GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
        let mut px = vec![0u8; (w.max(0) * h * 4) as usize];
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let dc = GetDC(None);
        let lines = if got > 0 && w > 0 && h > 0 {
            GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS)
        } else {
            0
        };
        ReleaseDC(None, dc);
        let _ = DeleteObject(bmp.into());
        if lines == 0 || !px.as_chunks::<4>().0.iter().any(|p| p[3] != 0) {
            return None;
        }
        // Premultiplied BGRA -> straight RGBA.
        for p in px.chunks_exact_mut(4) {
            let a = p[3] as u32;
            let un = |c: u8| if a == 0 { 0 } else { ((c as u32 * 255 + a / 2) / a).min(255) as u8 };
            let (b, g, r) = (un(p[0]), un(p[1]), un(p[2]));
            p[0] = r;
            p[1] = g;
            p[2] = b;
        }
        let img = image::RgbaImage::from_raw(w as u32, h as u32, px)?;
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).ok()?;
        Some(png)
    }
}

/// `%APPDATA%\datcore-orbit\icon_cache\<fnv64(key + mtime)>.png`: launcher icons survive restarts. A file
/// key includes its modification time, so a reinstalled app's new icon is picked up.
fn disk_icon_path(key: &str) -> Option<PathBuf> {
    let mtime = std::fs::metadata(key)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.to_ascii_lowercase().bytes().chain(mtime.to_le_bytes()) {
        hash = (hash ^ byte as u64).wrapping_mul(0x0100_0000_01b3);
    }
    let dir = crate::storage::db::data_dir().join("icon_cache");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("{hash:016x}.png")))
}

/// Ignore damaged or blank images in the launcher cache and notification registry.
pub(super) fn visible_png(bytes: &[u8]) -> bool {
    if bytes.len() < 24 || bytes.len() > 512 * 1024 || &bytes[12..16] != b"IHDR" {
        return false;
    }
    // Bound dimensions before asking the decoder to allocate the image.
    let dimension = |i: usize| u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap());
    if !(1..=256).contains(&dimension(16)) || !(1..=256).contains(&dimension(20)) {
        return false;
    }
    image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
        .is_ok_and(|img| img.into_rgba8().pixels().any(|p| p[3] > 0))
}

fn cached_icon(key: &str) -> Option<Vec<u8>> {
    let path = disk_icon_path(key)?;
    if std::fs::metadata(&path).ok()?.len() > 512 * 1024 {
        return None;
    }
    std::fs::read(path).ok().filter(|png| visible_png(png))
}

/// Data URL for an icon key (file path, or `hwnd:<n>`), served from the bounded LRU cache.
pub fn icon_data_url(key: &str) -> Option<String> {
    // Windows can reuse a closed window's handle for an unrelated app. Keep
    // these icons only for the lifetime of the UI element requesting them.
    if let Some(raw) = key.strip_prefix("hwnd:") {
        let hwnd = HWND(raw.parse::<isize>().ok()? as *mut core::ffi::c_void);
        // Window icons are owned by the window; never destroy them.
        let bytes = hicon_to_png(window_icon(hwnd)?)?;
        return Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)));
    }
    if let Some(hit) = ICON_CACHE.lock().get(key) {
        return Some(hit);
    }
    let png = if let Some(bytes) = cached_icon(key) {
        Some(bytes)
    } else {
        let path = key.to_string();
        let png = with_com(move || {
            let packaged = path.starts_with(super::app_search::APPS_FOLDER_PREFIX);
            if packaged || path.to_ascii_lowercase().ends_with(".exe") {
                if let Some(png) = shell_image_png(&path) {
                    return Some(png);
                }
            }
            let icon = if packaged {
                shell_item_icon(&path)
            } else if is_shortcut(&path) {
                shortcut_target_icon(&path).or_else(|| file_icon(&path))
            } else {
                file_icon(&path)
            };
            icon.and_then(|icon| {
                let png = hicon_to_png(icon);
                unsafe {
                    let _ = DestroyIcon(icon);
                }
                png
            })
        })
        .flatten();
        if let (Some(bytes), Some(file)) = (&png, disk_icon_path(key)) {
            let _ = std::fs::write(file, bytes);
        }
        png
    };
    let url = png.map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))?;
    ICON_CACHE.lock().insert(key.to_string(), url.clone());
    Some(url)
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

/// Pointer down on a dock icon: when the click will minimize (the window is the foreground one),
/// the genie snapshot starts now instead of on release.
pub fn genie_prepare(hwnd_raw: i64) {
    let hwnd = HWND(hwnd_raw as isize as *mut core::ffi::c_void);
    if sentinel::last_external_foreground() == hwnd.0 as isize && unsafe { !IsIconic(hwnd).as_bool() } {
        super::genie::prepare(hwnd);
    }
}

/// Taskbar semantics: focused -> minimize, minimized -> restore + focus, background -> focus.
/// With `icon` (the dock icon's screen rect), minimize / restore run the genie animation.
pub fn activate_window(hwnd_raw: i64, icon: Option<[i32; 4]>) -> Result<(), String> {
    use windows::Win32::Foundation::RECT;
    let hwnd = HWND(hwnd_raw as isize as *mut core::ffi::c_void);
    let icon = icon.map(|[left, top, right, bottom]| RECT { left, top, right, bottom }).filter(|r| r.right > r.left && r.bottom > r.top);
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return Err("window no longer exists".into());
        }
        let last_external = sentinel::last_external_foreground();
        if IsIconic(hwnd).as_bool() {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            match icon {
                Some(r) => super::genie::restore(hwnd, r, focus),
                None => {
                    super::genie::restore_window(hwnd);
                    focus(hwnd);
                }
            }
        } else if last_external == hwnd.0 as isize {
            match icon {
                Some(r) => super::genie::minimize(hwnd, r),
                None => super::genie::minimize_window(hwnd),
            }
        } else {
            focus(hwnd);
        }
    }
    Ok(())
}

pub fn focus(hwnd: HWND) {
    unsafe {
        if !SetForegroundWindow(hwnd).as_bool() {
            SwitchToThisWindow(hwnd, true);
        }
    }
}

/// Launcher / pinned-app click. Order: an existing window of the same executable is restored and
/// focused (single-instance apps: Task Manager, Discord, Steam…); a packaged app is activated by
/// AUMID; anything else goes through `ShellExecuteExW`, which runs `.lnk` targets and shows the UAC
/// prompt for elevated binaries (`taskmgr.exe`) instead of failing with ERROR_ELEVATION_REQUIRED.
/// `target` must already be validated by the caller (`commands::launch_app`).
pub fn launch(target: &str) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || launch_on_sta(&target))
}

/// The switch that makes a running browser open a new window instead of focusing its last one: `--new-window` for the
/// Chromium family, `-new-window` for the Firefox family. None for any other app.
pub fn new_window_flag(exe: &str) -> Option<&'static str> {
    let name = Path::new(exe).file_name()?.to_str()?.to_ascii_lowercase();
    match name.as_str() {
        "chrome.exe" | "msedge.exe" | "brave.exe" | "opera.exe" | "vivaldi.exe" | "arc.exe" | "chromium.exe" | "thorium.exe" | "yandex.exe" => Some("--new-window"),
        "firefox.exe" | "librewolf.exe" | "waterfox.exe" | "floorp.exe" | "zen.exe" => Some("-new-window"),
        _ => None,
    }
}

/// « Nouvelle fenêtre » on a running app: never surfaces the open window (`launch` does). A browser gets its new-window
/// switch, after the arguments of its pinned shortcut (the profile it opens); any other app is started again, and a
/// single-instance one shows its own window through its usual hand-off. `target` is validated by the caller.
pub fn launch_new_window(target: &str) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
            if let Some(exe) = known_folder_exe(aumid) {
                return shell_open(&exe, new_window_flag(&exe));
            }
            return activate_packaged(aumid).map(drop).or_else(|_| shell_open("explorer.exe", Some(&target)));
        }
        if is_shortcut(&target) {
            if let Some((exe, args)) = shortcut_target_and_args(Path::new(&target)) {
                if let Some(flag) = new_window_flag(&exe) {
                    return shell_open(&exe, Some(&with_flag(&args, flag)));
                }
            }
            return shell_open(&target, None);
        }
        shell_open(&target, new_window_flag(&target))
    })
}

/// A shortcut's own arguments, then the new-window switch (once).
fn with_flag(args: &str, flag: &str) -> String {
    let args = args.trim();
    if args.split_whitespace().any(|a| a == flag) {
        args.to_string()
    } else if args.is_empty() {
        flag.to_string()
    } else {
        format!("{args} {flag}")
    }
}

/// « Exécuter en tant qu'administrateur »: the `runas` verb (Windows shows its UAC prompt). `.exe` / `.lnk` targets,
/// and Start entries of desktop apps (run through their executable); Store apps and web apps cannot be elevated.
/// `target` is validated by the caller.
pub fn launch_elevated(target: &str) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        let file = if target.starts_with(super::app_search::APPS_FOLDER_PREFIX) {
            desktop_exe(&target).ok_or("Store apps cannot run as administrator")?
        } else {
            target
        };
        shell_exec("runas", &file, None, SW_SHOWNORMAL)
    })
}

/// Runs an app's uninstaller (`uninstall::uninstall`), elevated for a machine-wide install. Brought to the
/// front like any launch: the dock never activates, so its prompts would otherwise open behind the user's app.
pub fn run_uninstaller(file: String, args: String, elevate: bool) -> Result<(), String> {
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        shell_exec(if elevate { "runas" } else { "open" }, &file, (!args.is_empty()).then_some(args.as_str()), SW_SHOWNORMAL)
    })
}

/// PKEY_Link_TargetParsingPath: the file a Start entry runs.
const PKEY_LINK_TARGET_PARSING_PATH: windows::Win32::Foundation::PROPERTYKEY =
    windows::Win32::Foundation::PROPERTYKEY { fmtid: windows::core::GUID::from_u128(0xb9b4b3fc_2b51_4a42_b5d8_324146afcf25), pid: 2 };

/// The desktop executable behind a launch target: a `.lnk`'s target, an `.exe`, or the program a Start entry
/// (`shell:AppsFolder\Chrome`) runs. None for Store apps (WindowsApps) and web apps. Needs COM on this thread.
fn desktop_exe(target: &str) -> Option<String> {
    let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) else {
        return if is_shortcut(target) {
            resolve_shortcut(Path::new(target))
        } else {
            target.to_ascii_lowercase().ends_with(".exe").then(|| target.to_string())
        };
    };
    if aumid.contains("_crx_") || aumid.contains('!') {
        return None;
    }
    known_folder_exe(aumid).or_else(|| {
        use windows::Win32::System::Com::CoTaskMemFree;
        use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};
        let wpath = wide(target);
        let exe = unsafe {
            let item: IShellItem2 = SHCreateItemFromParsingName(PCWSTR(wpath.as_ptr()), None).ok()?;
            let text = item.GetString(&PKEY_LINK_TARGET_PARSING_PATH).ok()?;
            let s = text.to_string().ok();
            CoTaskMemFree(Some(text.0 as *const core::ffi::c_void));
            s?
        };
        let lower = exe.to_ascii_lowercase();
        (lower.ends_with(".exe") && !lower.contains(r"\windowsapps\") && Path::new(&exe).exists()).then_some(exe)
    })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BrowserProfile {
    /// Folder under the browser's « User Data » (`Default`, `Profile 1`…), passed as `--profile-directory`.
    pub dir: String,
    pub name: String,
}

/// « User Data » folder of a Chromium browser, which lists its profiles. None for any other app.
fn browser_user_data(exe: &str) -> Option<PathBuf> {
    let lower = exe.to_ascii_lowercase();
    let rel = match Path::new(&lower).file_name()?.to_str()? {
        "chrome.exe" if lower.contains("chrome sxs") => r"Google\Chrome SxS\User Data",
        "chrome.exe" if lower.contains("chrome beta") => r"Google\Chrome Beta\User Data",
        "chrome.exe" => r"Google\Chrome\User Data",
        "msedge.exe" => r"Microsoft\Edge\User Data",
        "brave.exe" => r"BraveSoftware\Brave-Browser\User Data",
        _ => return None,
    };
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(rel))
}

/// Profiles from the browser's `Local State` (`profile.info_cache`), sorted by name.
fn parse_profiles(local_state: &str) -> Vec<BrowserProfile> {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(local_state) else { return Vec::new() };
    let Some(cache) = json.pointer("/profile/info_cache").and_then(|c| c.as_object()) else { return Vec::new() };
    let mut out: Vec<BrowserProfile> = cache
        .iter()
        // The folder goes into a quoted command-line argument.
        .filter(|(dir, _)| !dir.is_empty() && !dir.contains('"'))
        .map(|(dir, info)| BrowserProfile {
            dir: dir.clone(),
            name: info.get("name").and_then(|n| n.as_str()).filter(|n| !n.trim().is_empty()).unwrap_or(dir).to_string(),
        })
        .collect();
    out.sort_by_key(|p| p.name.to_lowercase());
    out
}

/// A folder name no profile uses yet: the browser creates the profile on its first launch with it.
fn next_profile_dir(user_data: &Path) -> String {
    (1..).map(|n| format!("Profile {n}")).find(|d| !user_data.join(d).exists()).unwrap_or_default()
}

/// The profiles of the browser behind `target` (empty for any other app). `target` is validated by the caller.
pub fn browser_profiles(target: &str) -> Vec<BrowserProfile> {
    let target = target.to_string();
    let Some(Some(exe)) = with_com(move || desktop_exe(&target)) else { return Vec::new() };
    browser_user_data(&exe)
        .and_then(|d| std::fs::read_to_string(d.join("Local State")).ok())
        .map(|s| parse_profiles(&s))
        .unwrap_or_default()
}

/// Opens a window of the browser behind `target` in one of its profiles, or in a new profile when `profile` is None
/// (the browser then asks which account to sign in with). `target` is validated by the caller.
pub fn launch_browser_profile(target: &str, profile: Option<String>) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        let exe = desktop_exe(&target).ok_or("this app has no executable")?;
        let data = browser_user_data(&exe).ok_or("this app has no browser profiles")?;
        let dir = match profile {
            Some(dir) => {
                let local = std::fs::read_to_string(data.join("Local State")).unwrap_or_default();
                parse_profiles(&local).into_iter().find(|p| p.dir == dir).ok_or("this profile no longer exists")?.dir
            }
            None => next_profile_dir(&data),
        };
        shell_open(&exe, Some(&format!("--profile-directory=\"{dir}\" --new-window")))
    })
}

/// Files dropped on a dock icon: open them with that app (macOS dock semantics). `target` and
/// `files` must already be validated by the caller (`commands::open_files_with`). Never surfaces an
/// existing window instead: single-instance apps get the paths through their own relaunch hand-off.
pub fn open_files_with(target: &str, files: Vec<String>) -> Result<(), String> {
    let target = target.to_string();
    on_launch_thread(move || {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
            if let Some(exe) = known_folder_exe(aumid) {
                return shell_open(&exe, Some(&quote_args(&files)));
            }
            return files.iter().try_for_each(|f| activate_packaged_for_file(aumid, f).map(drop).map_err(|e| format!("ActivateForFile failed ({e})")));
        }
        let exe = if is_shortcut(&target) { resolve_shortcut(Path::new(&target)).ok_or("shortcut has no target")? } else { target.clone() };
        shell_open(&exe, Some(&quote_args(&files)))
    })
}

/// Paths are validated (existing, local) so they never contain `"`; quoting keeps spaces intact.
fn quote_args(files: &[String]) -> String {
    files.iter().map(|f| format!("\"{f}\"")).collect::<Vec<_>>().join(" ")
}

fn activate_packaged_for_file(aumid: &str, file: &str) -> windows::core::Result<u32> {
    use windows::Win32::System::Com::CLSCTX_LOCAL_SERVER;
    use windows::Win32::UI::Shell::{
        ApplicationActivationManager, IApplicationActivationManager, IShellItem, SHCreateItemFromParsingName,
        SHCreateShellItemArrayFromShellItem,
    };
    let id = wide(aumid);
    let path = wide(file);
    let verb = wide("open");
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
        let items: windows::Win32::UI::Shell::IShellItemArray = SHCreateShellItemArrayFromShellItem(&item)?;
        let manager: IApplicationActivationManager = CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        manager.ActivateForFile(PCWSTR(id.as_ptr()), &items, PCWSTR(verb.as_ptr()))
    }
}

fn on_launch_thread(job: impl FnOnce() -> Result<(), String> + Send + 'static) -> Result<(), String> {
    use std::sync::mpsc::{RecvTimeoutError, sync_channel};
    let (tx, rx) = sync_channel(1);
    // Own STA thread: ShellExecute wants an STA, and a UAC prompt can hold the call for as long as
    // the user takes (the shared shell STA would time out and block icon extraction meanwhile).
    std::thread::Builder::new()
        .name("orbit-launch".into())
        .spawn(move || {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            let out = job();
            if hr.is_ok() {
                unsafe { CoUninitialize() };
            }
            let _ = tx.send(out);
        })
        .map_err(|e| e.to_string())?;
    // A hung shell verb or a broken Store activation never holds the caller: after the timeout the
    // thread is left to finish (or wait on a UAC prompt) on its own and cleans up after itself.
    match rx.recv_timeout(LAUNCH_TIMEOUT) {
        Ok(out) => out,
        Err(RecvTimeoutError::Timeout) => Err("The app did not answer within 3 s (it may still open).".into()),
        Err(RecvTimeoutError::Disconnected) => Err("launch thread panicked".into()),
    }
}

const LAUNCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

fn launch_on_sta(target: &str) -> Result<(), String> {
    // The click on the dock was the last input, so this process may set the foreground: pass that
    // right on. The dock is never activated, and a consent prompt or window requested from the
    // background only flashes a button on the (hidden) taskbar: the "nothing happens" launch bug.
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }
    if let Some(aumid) = target.strip_prefix(super::app_search::APPS_FOLDER_PREFIX) {
        // Desktop apps listed by path (`{FOLDERID}\Taskmgr.exe`) are plain executables.
        if let Some(exe) = known_folder_exe(aumid) {
            return if surface_existing(&exe) { Ok(()) } else { shell_open(&exe, None) };
        }
        if activate_packaged(aumid).is_ok() {
            return Ok(());
        }
        return shell_open("explorer.exe", Some(target));
    }
    let exe = if is_shortcut(target) {
        resolve_shortcut(Path::new(target))
    } else if target.to_ascii_lowercase().ends_with(".exe") {
        Some(target.to_string())
    } else {
        None
    };
    if exe.as_deref().is_some_and(surface_existing) {
        return Ok(());
    }
    shell_open(target, None)
}

/// `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\Taskmgr.exe` -> `C:\Windows\System32\Taskmgr.exe`.
fn known_folder_exe(aumid: &str) -> Option<String> {
    use windows::Win32::UI::Shell::{KF_FLAG_DEFAULT, SHGetKnownFolderPath};
    let (guid, rest) = aumid.strip_prefix('{')?.split_once("}\\")?;
    let id = windows::core::GUID::try_from(guid).ok()?;
    let base = unsafe {
        let p = SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const core::ffi::c_void));
        s?
    };
    let exe = Path::new(&base).join(rest);
    let is_exe = exe.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe"));
    (is_exe && exe.exists()).then(|| exe.to_string_lossy().into_owned())
}

/// MSIX / Store app by AUMID (also brings a running instance to the front).
fn activate_packaged(aumid: &str) -> windows::core::Result<u32> {
    use windows::Win32::System::Com::CLSCTX_LOCAL_SERVER;
    use windows::Win32::UI::Shell::{AO_NONE, ApplicationActivationManager, IApplicationActivationManager};
    let id = wide(aumid);
    unsafe {
        let manager: IApplicationActivationManager = CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        manager.ActivateApplication(PCWSTR(id.as_ptr()), PCWSTR::null(), AO_NONE)
    }
}

/// Restore + focus a visible top-level window whose process is `exe`. False when there is none, or
/// when Windows refused to restore it (an elevated window): the caller then relaunches, and the
/// app's own single-instance logic surfaces it.
fn surface_existing(exe: &str) -> bool {
    // Every folder window is explorer.exe: "open File Explorer" must not just focus one of them.
    if Path::new(exe).file_name().is_some_and(|n| n.eq_ignore_ascii_case("explorer.exe")) {
        return false;
    }
    // A web app's window is not its browser's: opening the browser must not just focus the PWA.
    let Some(window) = enumerate_windows().into_iter().find(|w| w.app_id.is_none() && w.exe.eq_ignore_ascii_case(exe)) else {
        return false;
    };
    unsafe {
        if IsIconic(window.hwnd).as_bool() {
            let _ = ShowWindow(window.hwnd, SW_RESTORE);
            if IsIconic(window.hwnd).as_bool() {
                return false;
            }
        }
    }
    focus(window.hwnd);
    true
}

pub fn shell_open(target: &str, args: Option<&str>) -> Result<(), String> {
    shell_exec("open", target, args, SW_SHOWNORMAL)
}

/// Win+X style launch on its own STA thread (same reasons as `launch`): `verb` is "open" or
/// "runas" (UAC prompt), `show` is SW_HIDE for console tools such as shutdown.exe.
pub fn shell_exec_sta(verb: &'static str, target: &'static str, args: Option<&'static str>, show: SHOW_WINDOW_CMD) -> Result<(), String> {
    std::thread::Builder::new()
        .name("orbit-winx".into())
        .spawn(move || {
            unsafe {
                let _ = AllowSetForegroundWindow(ASFW_ANY);
            }
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            let out = shell_exec(verb, target, args, show);
            if hr.is_ok() {
                unsafe { CoUninitialize() };
            }
            out
        })
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|_| "launch thread panicked".to_string())?
}

/// Folder of an absolute `.exe` path (None for bare names such as `explorer.exe`, URLs, shortcuts).
pub fn working_dir(target: &str) -> Option<String> {
    let path = Path::new(target);
    let exe = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"));
    if !exe || !path.is_absolute() {
        return None;
    }
    path.parent().filter(|p| !p.as_os_str().is_empty()).map(|p| p.to_string_lossy().into_owned())
}

fn shell_exec(verb: &str, target: &str, args: Option<&str>, show: SHOW_WINDOW_CMD) -> Result<(), String> {
    let wverb = wide(verb);
    let wtarget = wide(target);
    let wargs = args.map(wide);
    // Start in the program's own folder, like Explorer does: apps such as G-Helper only open their window when
    // started from there (otherwise they assume an autostart and stay in the tray). `.lnk` keep their own folder.
    let wdir = working_dir(target).map(|d| wide(&d));
    // FLAG_NO_UI: a missing target returns an error instead of a modal "Windows cannot find…" box that
    // stays hidden behind the (hidden) taskbar and pins this thread. The UAC prompt still shows.
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(wverb.as_ptr()),
        lpFile: PCWSTR(wtarget.as_ptr()),
        lpParameters: wargs.as_ref().map(|a| PCWSTR(a.as_ptr())).unwrap_or(PCWSTR::null()),
        lpDirectory: wdir.as_ref().map(|d| PCWSTR(d.as_ptr())).unwrap_or(PCWSTR::null()),
        nShow: show.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| format!("ShellExecuteExW failed ({e})"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_windows_start_and_search_hosts_are_excluded_from_the_app_strip() {
        assert!(is_shell_control(r"C:\Windows\SystemApps\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\SearchHost.exe"));
        assert!(is_shell_control(r"D:\WINDOWS\SystemApps\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\StartMenuExperienceHost.exe"));
        assert!(is_shell_control(r"shell:AppsFolder\Microsoft.Windows.Search_cw5n1h2txyewy!App"));
        assert!(is_shell_control("MicrosoftWindows.Client.CBS_cw5n1h2txyewy!SearchHost"));
        assert!(!is_shell_control("MicrosoftWindows.Client.CBS_cw5n1h2txyewy!Other"));
        assert!(!is_shell_control(r"C:\Tools\SearchHost.exe"));
        assert!(!is_shell_control(r"C:\Windows\explorer.exe"));
        assert!(!is_shell_control("Search"));
    }

    #[test]
    fn programs_start_in_their_own_folder() {
        assert_eq!(working_dir(r"C:\Tools\GHelper\GHelper.exe").as_deref(), Some(r"C:\Tools\GHelper"));
        assert_eq!(working_dir(r"C:\Tools\App.EXE").as_deref(), Some(r"C:\Tools"));
        assert_eq!(working_dir("explorer.exe"), None);
        assert_eq!(working_dir(r"C:\Users\me\Desktop\Steam.lnk"), None);
        assert_eq!(working_dir("ms-settings:network-wifi"), None);
    }

    #[test]
    fn browsers_open_a_new_window_with_their_own_switch() {
        assert_eq!(new_window_flag(r"C:\Program Files\Google\Chrome\Application\chrome.exe"), Some("--new-window"));
        assert_eq!(new_window_flag(r"C:\Program Files (x86)\Microsoft\Edge\Application\MSEDGE.EXE"), Some("--new-window"));
        assert_eq!(new_window_flag(r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"), Some("--new-window"));
        assert_eq!(new_window_flag(r"C:\Program Files\Mozilla Firefox\firefox.exe"), Some("-new-window"));
        assert_eq!(new_window_flag(r"C:\Windows\notepad.exe"), None);
        assert_eq!(with_flag(r#"--profile-directory="Profile 1""#, "--new-window"), r#"--profile-directory="Profile 1" --new-window"#);
        assert_eq!(with_flag("  ", "--new-window"), "--new-window");
        assert_eq!(with_flag("--new-window", "--new-window"), "--new-window");
    }

    #[test]
    fn browser_profiles_come_from_local_state_and_a_new_one_takes_a_free_folder() {
        let state = r#"{"profile":{"info_cache":{
            "Profile 2":{"name":"Travail"},"Default":{"name":"Votre Chrome"},"Profile 3":{"name":"  "},"Bad\"dir":{"name":"x"}}}}"#;
        let dirs: Vec<(String, String)> = parse_profiles(state).into_iter().map(|p| (p.dir, p.name)).collect();
        assert_eq!(dirs, [("Profile 3".into(), "Profile 3".into()), ("Profile 2".into(), "Travail".into()), ("Default".into(), "Votre Chrome".into())]);
        assert!(parse_profiles("not json").is_empty());
        assert!(parse_profiles("{}").is_empty());

        let data = std::env::temp_dir().join(format!("orbit-profiles-{}", std::process::id()));
        std::fs::create_dir_all(data.join("Profile 1")).unwrap();
        assert_eq!(next_profile_dir(&data), "Profile 2");
        let _ = std::fs::remove_dir_all(&data);

        assert!(browser_user_data(r"C:\Program Files\Google\Chrome\Application\chrome.exe").unwrap().ends_with(r"Google\Chrome\User Data"));
        assert!(browser_user_data(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe").unwrap().ends_with(r"Microsoft\Edge\User Data"));
        assert!(browser_user_data(r"C:\Windows\notepad.exe").is_none());
    }

    #[test]
    fn path_style_aumids_resolve_to_their_exe() {
        // FOLDERID_System, as the AppsFolder lists Task Manager.
        let exe = known_folder_exe(r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\Taskmgr.exe").expect("taskmgr resolves");
        assert!(exe.to_ascii_lowercase().ends_with(r"\system32\taskmgr.exe"), "{exe}");
        assert_eq!(known_folder_exe("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"), None);
        assert_eq!(known_folder_exe(r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\drivers"), None);
    }
}

#[cfg(test)]
mod aumid_tests {
    use super::{APPS_FOLDER_PREFIX, Pin, RawWindow, app_key, group_windows, own_app_id, pin_claims};
    use windows::Win32::Foundation::HWND;

    fn packaged(id: &str, path: &str) -> RawWindow {
        RawWindow {
            hwnd: HWND::default(), title: "Same title".into(), exe: path.into(),
            aumid: Some(id.into()), app_id: None,
        }
    }

    fn pin(target: &str, exe: Option<&str>) -> Pin {
        Pin { target: target.into(), name: "Same name".into(), icon_key: target.into(), exe: exe.map(Into::into) }
    }

    #[test]
    fn store_groups_survive_updates_and_separate_apps_sharing_one_exe() {
        let raw = [
            packaged("Chat_123!App", r"C:\old\host.exe"),
            packaged("Chat_123!Editor", r"C:\new\host.exe"),
            packaged("chat_123!APP", r"C:\new\host.exe"),
            packaged("Chat_123!App", ""),
        ];
        let (_, groups) = group_windows(&raw, vec![]);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].1, [0, 2, 3]);
        assert_eq!(groups[1].1, [1]);
        let target = format!("{APPS_FOLDER_PREFIX}Chat_123!App");
        assert_eq!(groups[0].0, target.to_ascii_lowercase());
        let (pins, other) = group_windows(&raw, vec![pin(&target, None)]);
        assert_eq!(pins[0].1, [0, 2, 3]);
        assert_eq!(other[0].1, [1]);
    }

    #[test]
    fn an_older_store_pin_keeps_its_order_and_can_be_unpinned_from_search() {
        let app = r"shell:AppsFolder\Chat_123!App";
        let old = r"C:\WindowsApps\Chat_1\host.exe";
        let mut legacy = pin(old, Some(old));
        legacy.icon_key = app.into();
        let current = pin(app, None);
        assert!(legacy.same_app(&current));
        assert!(legacy.matches_target(&app.to_ascii_lowercase()));
        assert!(legacy.matches_target(old));
        let raw = [packaged("Chat_123!App", r"C:\WindowsApps\Chat_2\host.exe")];
        let (pins, other) = group_windows(&raw, vec![legacy, current]);
        assert!(other.is_empty());
        assert_eq!(pins.len(), 1);
        assert_eq!(pins[0].0.target, old);
        assert_eq!(pins[0].0.launch_target(), app);
        assert_eq!(pins[0].1, [0]);
        let mut profile = pin(r"C:\Browser Profile.lnk", Some(old));
        profile.icon_key = app.into();
        assert_eq!(profile.launch_target(), profile.target);
    }

    #[test]
    fn generic_shortcuts_never_steal_specific_pins_or_merge_distinct_packages() {
        let exe = r"C:\host.exe";
        let shortcut = pin(r"C:\Host.lnk", Some(exe));
        let specific = pin(r"shell:AppsFolder\Chat_123!App", None);
        let raw = [packaged("Chat_123!App", exe), packaged("Chat_123!Editor", exe)];
        let (pins, other) = group_windows(&raw[..1], vec![shortcut.clone(), specific.clone()]);
        assert!(pins[0].1.is_empty() && other.is_empty());
        assert_eq!(pins[1].1, [0]);
        let (pins, other) = group_windows(&raw, vec![shortcut, specific]);
        assert!(pins[0].1.is_empty());
        assert_eq!(pins[1].1, [0]);
        assert_eq!(other[0].1, [1]);
    }

    #[test]
    fn desktop_pins_keep_browser_windows_but_never_the_web_app() {
        let exe = r"C:\Browser.exe";
        let mut browser = packaged("unused", exe);
        browser.aumid = None;
        let mut web = packaged("Browser_123!Main", exe);
        web.app_id = Some("Chrome._crx_abcdef".into());
        let (pins, groups) = group_windows(&[web, browser], vec![pin(r"C:\Browser.lnk", Some(exe))]);
        assert_eq!(pins[0].1, [1]);
        assert_eq!(groups, [(r"shell:appsfolder\chrome._crx_abcdef".into(), vec![0])]);
        let mut unknown = packaged("unused", "");
        unknown.aumid = None;
        assert_eq!(app_key(&unknown), "hwnd:0");
    }

    #[test]
    fn web_apps_get_their_own_entry() {
        // A browser's own windows carry no marker: they stay with the browser.
        assert_eq!(own_app_id(Some("Chrome".into()), None), None);
        assert_eq!(own_app_id(Some("MSEdge.UserData.Profile1".into()), None), None);
        assert_eq!(own_app_id(None, None), None);
        // Web apps installed from the browser or from the Store.
        assert_eq!(own_app_id(Some("Chrome._crx_abcdef".into()), None).as_deref(), Some("Chrome._crx_abcdef"));
        let tiktok_id = "BytedancePte.Ltd.TikTok_6yccndn6064se!App";
        assert_eq!(own_app_id(Some(tiktok_id.into()), None).as_deref(), Some(tiktok_id));
        // A Store app's window carries its own process's AUMID: nothing to split off.
        let calc_id = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
        assert_eq!(own_app_id(Some(calc_id.into()), Some(&calc_id.to_ascii_lowercase())), None);

        let edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
        let window = |exe: &str, aumid: Option<&str>, app_id: Option<&str>| RawWindow {
            hwnd: HWND::default(),
            title: String::new(),
            exe: exe.into(),
            aumid: aumid.map(Into::into),
            app_id: app_id.map(Into::into),
        };
        let tiktok = window(edge, None, Some(tiktok_id));
        assert!(!pin_claims(Some(edge), None, &tiktok), "the Edge pin must not take the web app");
        assert!(pin_claims(None, Some(&tiktok_id.to_ascii_lowercase()), &tiktok));
        assert!(pin_claims(Some(&edge.to_ascii_uppercase()), None, &window(edge, None, None)));
        assert!(!pin_claims(None, Some(tiktok_id), &window(edge, None, None)));
        let calc = window(r"C:\Program Files\WindowsApps\Calc\CalculatorApp.exe", Some(calc_id), None);
        assert!(pin_claims(None, Some(calc_id), &calc), "a Store pin takes its app's windows");
        assert!(!pin_claims(Some(&calc.exe), Some(tiktok_id), &calc), "an explicit app id wins over a shared executable");
    }

    /// Hand check: open a browser and an installed web app first. `cargo test --lib live_window_aumids -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_window_aumids() {
        use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        for w in super::enumerate_windows() {
            let exe = w.exe.rsplit('\\').next().unwrap_or("");
            println!("{exe:<26} own={:<44} window={:?}", format!("{:?}", w.app_id), super::window_aumid(w.hwnd));
        }
    }

    /// Hand check: open Calculator / Photos first. `cargo test --lib live_packaged_aumid -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_packaged_aumid() {
        let wins = super::enumerate_windows();
        for w in &wins {
            println!("{:<40} {:?}", w.exe.rsplit('\\').next().unwrap_or(""), w.aumid);
        }
        assert!(wins.iter().any(|w| w.aumid.is_some()), "no packaged window open");
    }

    #[test]
    fn desktop_process_has_no_aumid() {
        assert_eq!(super::process_aumid(std::process::id()), None);
    }
}

#[cfg(test)]
mod owner_tests {
    use super::{hosted_child, owner_of};

    const FRAME: &str = r"C:\Windows\System32\ApplicationFrameHost.exe";
    const CALC: &str = r"C:\Program Files\WindowsApps\Microsoft.WindowsCalculator\CalculatorApp.exe";

    #[test]
    fn a_uwp_frame_belongs_to_the_app_it_hosts() {
        let owner = owner_of((10, FRAME.into()), || Some((20, CALC.into())));
        assert_eq!(owner, (20, CALC.to_string()));
        // Case-insensitive, as Windows paths are.
        let owner = owner_of((10, FRAME.to_ascii_uppercase()), || Some((20, CALC.into())));
        assert_eq!(owner.0, 20);
    }

    #[test]
    fn an_unresolved_frame_stays_the_frame_host() {
        // Suspended app, no CoreWindow yet: the caller sees the frame host (and must refuse to end it).
        assert_eq!(owner_of((10, FRAME.into()), || None), (10, FRAME.to_string()));
    }

    #[test]
    fn the_hosted_app_is_the_core_window_s_process() {
        // (window, pid, is a Windows.UI.Core.CoreWindow): the frame host is pid 10.
        let children = [("title bar", 10, false), ("ime", 30, false), ("core", 20, true)];
        assert_eq!(hosted_child(10, children), Some(("core", 20)), "the CoreWindow wins over another process' child");
        assert_eq!(hosted_child(10, [("own", 10, false), ("other", 30, false)]), Some(("other", 30)), "else the first foreign child");
        assert_eq!(hosted_child(10, [("own", 10, true), ("own2", 10, false)]), None, "only the frame host's own windows");
    }

    #[test]
    fn a_classic_window_is_its_own_process() {
        let notepad = r"C:\Windows\notepad.exe";
        let owner = owner_of((7, notepad.into()), || panic!("only frame hosts are resolved"));
        assert_eq!(owner, (7, notepad.to_string()));
    }
}

#[cfg(test)]
mod name_tests {
    use super::pick_name;

    #[test]
    fn a_packaged_app_takes_its_start_name() {
        let name = pick_name(Some("Calculator".into()), || panic!("Start's name wins"), "Calculatrice");
        assert_eq!(name, "Calculator");
    }

    #[test]
    fn a_desktop_app_takes_its_product_name() {
        assert_eq!(pick_name(None, || Some("Microsoft Edge".into()), "New tab - Edge"), "Microsoft Edge");
        // Start had no name for it: the product name still applies.
        assert_eq!(pick_name(Some(String::new()), || Some("Windows Terminal".into()), "pwsh"), "Windows Terminal");
    }

    #[test]
    fn the_window_title_is_the_last_resort() {
        assert_eq!(pick_name(None, || None, "Untitled - Paint"), "Untitled - Paint");
        assert_eq!(pick_name(None, || Some("  ".into()), "Some window"), "Some window");
    }

    /// Hand check of the dock's names for the apps open now. `cargo test --lib live_app_names -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_app_names() {
        for app in super::list_apps() {
            println!("{:<34} {}", app.name, app.exe_path.as_deref().and_then(|e| e.rsplit('\\').next()).unwrap_or(""));
        }
    }
}
