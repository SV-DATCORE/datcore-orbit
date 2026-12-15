//! The real Windows version and what it allows (Windows 8.1, 10 and 11).
//!
//! `GetVersionExW` is shimmed (it reports what the manifest declares), so the version comes from
//! `RtlGetVersion`, which ntdll never shims. APIs newer than Windows 8.1 are looked up at run time
//! (`GetProcAddress`): a static import of a missing function would stop the exe from loading at all.

use once_cell::sync::Lazy;
use serde::Serialize;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{HMONITOR, MONITOR_DEFAULTTONEAREST, MonitorFromWindow};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows::core::{HRESULT, s, w};

#[link(name = "ntdll")]
unsafe extern "system" {
    fn RtlGetVersion(info: *mut OSVERSIONINFOW) -> i32;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsVersion {
    pub major: u32,
    pub minor: u32,
    pub build: u32,
}

impl OsVersion {
    /// `WDA_EXCLUDEFROMCAPTURE` exists from Windows 10 2004 (build 19041). Earlier builds apply it as
    /// `WDA_MONITOR`: the window turns *black* in captures, so the live glass would refract a black pill.
    pub fn capture_exclusion(&self) -> bool {
        self.major > 10 || (self.major == 10 && self.build >= 19041)
    }

    pub fn name(&self) -> &'static str {
        match (self.major, self.minor) {
            (10, _) if self.build >= 22000 => "Windows 11",
            (10, _) => "Windows 10",
            (6, 3) => "Windows 8.1",
            (6, 2) => "Windows 8",
            _ => "Windows",
        }
    }
}

static VERSION: Lazy<OsVersion> = Lazy::new(|| {
    let mut info = OSVERSIONINFOW { dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32, ..Default::default() };
    // STATUS_SUCCESS = 0. On failure every version-gated feature stays off (0.0.0).
    if unsafe { RtlGetVersion(&mut info) } == 0 {
        OsVersion { major: info.dwMajorVersion, minor: info.dwMinorVersion, build: info.dwBuildNumber }
    } else {
        OsVersion { major: 0, minor: 0, build: 0 }
    }
});

pub fn version() -> OsVersion {
    *VERSION
}

type GetDpiForWindowFn = unsafe extern "system" fn(HWND) -> u32;
type GetDpiForMonitorFn = unsafe extern "system" fn(HMONITOR, i32, *mut u32, *mut u32) -> HRESULT;
/// `MDT_EFFECTIVE_DPI`.
const EFFECTIVE_DPI: i32 = 0;

/// `GetDpiForWindow` is Windows 10 1607+. Elsewhere the window's monitor DPI stands in
/// (`GetDpiForMonitor`, Windows 8.1+, per-monitor aware like the process). Both are resolved at run
/// time: even the API set `GetDpiForMonitor` is linked through must not become a load-time import.
pub fn dpi_for_window(hwnd: HWND) -> u32 {
    static GET_DPI_FOR_WINDOW: Lazy<Option<GetDpiForWindowFn>> = Lazy::new(|| unsafe {
        let user32 = GetModuleHandleW(w!("user32.dll")).ok()?;
        let f = GetProcAddress(user32, s!("GetDpiForWindow"))?;
        Some(std::mem::transmute::<unsafe extern "system" fn() -> isize, GetDpiForWindowFn>(f))
    });
    static GET_DPI_FOR_MONITOR: Lazy<Option<GetDpiForMonitorFn>> = Lazy::new(|| unsafe {
        // System32 only: never a shcore.dll planted next to the exe.
        let shcore = GetModuleHandleW(w!("shcore.dll")).or_else(|_| LoadLibraryExW(w!("shcore.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)).ok()?;
        let f = GetProcAddress(shcore, s!("GetDpiForMonitor"))?;
        Some(std::mem::transmute::<unsafe extern "system" fn() -> isize, GetDpiForMonitorFn>(f))
    });
    if let Some(f) = *GET_DPI_FOR_WINDOW {
        let dpi = unsafe { f(hwnd) };
        if dpi != 0 {
            return dpi;
        }
    }
    if let Some(f) = *GET_DPI_FOR_MONITOR {
        let (mut x, mut y) = (0u32, 0u32);
        let ok = unsafe { f(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), EFFECTIVE_DPI, &mut x, &mut y) }.is_ok();
        if ok && x != 0 {
            return x;
        }
    }
    96
}

// ---------------------------------------------------------------------------------------------
// Eco mode (« Mode économie »)
// ---------------------------------------------------------------------------------------------

/// The « Mode économie » setting, mirrored here so worker threads read it without the settings lock.
static ECO_SETTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn set_eco_setting(on: bool) {
    ECO_SETTING.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// Eco paths on: the setting, a laptop running on battery, or Windows' battery saver (re-read on every call, a cheap
/// syscall).
pub fn eco() -> bool {
    eco_from(ECO_SETTING.load(std::sync::atomic::Ordering::Relaxed), power_status())
}

/// (ACLineStatus, SystemStatusFlag) of `GetSystemPowerStatus`.
fn power_status() -> Option<(u8, u8)> {
    let mut status = windows::Win32::System::Power::SYSTEM_POWER_STATUS::default();
    unsafe { windows::Win32::System::Power::GetSystemPowerStatus(&mut status) }.is_ok().then_some((status.ACLineStatus, status.SystemStatusFlag))
}

/// Line 0 = unplugged (a desktop PC reports 1, or 255 when unknown); flag 1 = battery saver.
fn eco_from(setting: bool, power: Option<(u8, u8)>) -> bool {
    setting || power.is_some_and(|(line, saver)| line == 0 || saver == 1)
}

/// A PC that gets « Mode économie » on by default: 8 GB of RAM or less, or 4 logical processors or fewer.
pub fn low_end_pc() -> bool {
    let mut memory = windows::Win32::System::SystemInformation::MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<windows::Win32::System::SystemInformation::MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    let ram = unsafe { windows::Win32::System::SystemInformation::GlobalMemoryStatusEx(&mut memory) }.map(|_| memory.ullTotalPhys).unwrap_or(u64::MAX);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(usize::MAX);
    is_low_end(ram, threads)
}

/// Firmware and the iGPU reserve part of the RAM: an "8 GB" PC reports about 7.3..7.9 GiB.
fn is_low_end(total_ram: u64, logical_processors: usize) -> bool {
    total_ram < (8 << 30) + (512 << 20) || logical_processors <= 4
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eco_turns_on_by_itself_on_battery() {
        // (ACLineStatus, SystemStatusFlag): line 0 = unplugged, 1 = plugged in, 255 = unknown; flag 1 = battery saver.
        assert!(eco_from(true, None), "the setting");
        assert!(eco_from(false, Some((0, 0))), "an unplugged laptop");
        assert!(eco_from(false, Some((1, 1))), "battery saver while charging");
        assert!(!eco_from(false, Some((1, 0))), "plugged in");
        assert!(!eco_from(false, Some((255, 0))), "no battery, unknown line");
        assert!(!eco_from(false, None), "no power status");
    }

    #[test]
    fn low_end_is_eight_gigabytes_or_four_threads() {
        const GIB: u64 = 1 << 30;
        assert!(is_low_end(4 * GIB, 8));
        assert!(is_low_end(7 * GIB + GIB / 2, 8), "an 8 GB PC minus hardware reserve");
        assert!(is_low_end(16 * GIB, 4), "dual core with Hyper-Threading");
        assert!(!is_low_end(16 * GIB, 8));
        assert!(!is_low_end(12 * GIB, 6));
    }

    #[test]
    fn capture_exclusion_needs_windows_10_2004() {
        let v = |major, minor, build| OsVersion { major, minor, build };
        assert!(!v(6, 3, 9600).capture_exclusion(), "8.1");
        assert!(!v(10, 0, 18363).capture_exclusion(), "10 1909");
        assert!(v(10, 0, 19041).capture_exclusion(), "10 2004");
        assert!(v(10, 0, 26200).capture_exclusion(), "11 25H2");
        assert!(!v(0, 0, 0).capture_exclusion(), "unknown");
        assert_eq!(v(6, 3, 9600).name(), "Windows 8.1");
        assert_eq!(v(10, 0, 19045).name(), "Windows 10");
        assert_eq!(v(10, 0, 22631).name(), "Windows 11");
    }

    #[test]
    fn window_dpi_is_resolved_at_run_time() {
        let desktop = unsafe { windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow() };
        let dpi = dpi_for_window(desktop);
        assert!((96..=96 * 5).contains(&dpi), "{dpi}");
    }

    #[test]
    fn this_pc_reports_its_real_version() {
        let v = version();
        // The test exe has no compatibility manifest: GetVersionExW would say 6.2 here.
        assert!(v.major >= 10 || (v.major == 6 && v.minor == 3), "{v:?}");
        assert!(v.build > 0);
    }
}
