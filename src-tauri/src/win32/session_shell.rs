//! Orbit as the user-scoped Windows shell. Explorer remains the recovery shell.

use std::ffi::OsString;
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::process::{Child, Command};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW};
use windows::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
use windows::Win32::System::Threading::{
    CreateEventW, CreateMutexW, EVENT_MODIFY_STATE, OpenEventW, SetEvent, WaitForMultipleObjects,
};
use windows::Win32::UI::WindowsAndMessaging::{GetShellWindow, GetSystemMetrics, SM_SHUTTINGDOWN};
use windows::core::{PCWSTR, w};

pub const CHILD_FLAG: &str = "--orbit-session-dock";
const STARTUP_TIMEOUT_MS: u32 = 30_000;

pub struct ReadySignal(OwnedHandle);

impl ReadySignal {
    pub fn open(id: u128) -> io::Result<Self> {
        let name = event_name(id);
        let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(name.as_ptr())) }?;
        Ok(Self(unsafe { OwnedHandle::from_raw_handle(event.0) }))
    }

    pub fn mark_ready(&self) -> io::Result<()> {
        unsafe { SetEvent(HANDLE(self.0.as_raw_handle())) }?;
        Ok(())
    }
}

fn event_name(id: u128) -> Vec<u16> {
    super::wide(&format!(r"Local\SV-DATCORE.Orbit.Ready.{id}"))
}

/// Enter shell mode only when Windows has no desktop shell and this executable is the
/// current user's configured Custom User Interface. Reading the policy does not change it.
pub fn configured_for_logon() -> bool {
    if !unsafe { GetShellWindow() }.is_invalid() || !super::taskbar::find_taskbars().is_empty() {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    let mut path = [0u16; 1024];
    let mut bytes = std::mem::size_of_val(&path) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System"),
            w!("Shell"),
            RRF_RT_REG_SZ,
            None,
            Some(path.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    status.is_ok() && matches_shell_path(&exe, &super::from_wide(&path))
}

fn matches_shell_path(exe: &Path, configured: &str) -> bool {
    exe.as_os_str().eq_ignore_ascii_case(configured.trim().trim_matches('"'))
}

pub fn run() {
    let mutex = unsafe { CreateMutexW(None, false, w!("Local\\SV-DATCORE.Orbit.Session")) };
    let already_running = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let Ok(mutex) = mutex else {
        recover_explorer();
        return;
    };
    let _guard = unsafe { OwnedHandle::from_raw_handle(mutex.0) };
    if already_running {
        return;
    }
    if let Err(err) = run_dock() {
        super::exit_log(&format!("exclusive session: {err}"));
    }
    recover_explorer();
}

fn run_dock() -> io::Result<()> {
    let started = Instant::now();
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let id = (time.as_nanos() << 32) | u128::from(std::process::id());
    let name = event_name(id);
    let event = unsafe { CreateEventW(None, true, false, PCWSTR(name.as_ptr())) }?;
    let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let event = unsafe { OwnedHandle::from_raw_handle(event.0) };
    if already_exists {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "readiness event already exists"));
    }
    let mut dock = Command::new(std::env::current_exe()?)
        .arg(CHILD_FLAG)
        .arg(id.to_string())
        .spawn()?;
    wait_for_dock(&event, &mut dock, STARTUP_TIMEOUT_MS)?;
    super::exit_log(&format!("exclusive session: interactive dock after {} ms", started.elapsed().as_millis()));
    dock.wait()?;
    Ok(())
}

fn wait_for_dock(event: &OwnedHandle, dock: &mut Child, timeout_ms: u32) -> io::Result<()> {
    let handles = [HANDLE(dock.as_raw_handle()), HANDLE(event.as_raw_handle())];
    let wait = unsafe { WaitForMultipleObjects(&handles, false, timeout_ms) };
    if wait.0 == WAIT_OBJECT_0.0 + 1 {
        return Ok(());
    }
    if wait == WAIT_OBJECT_0 {
        let status = dock.wait()?;
        return Err(io::Error::other(format!("dock exited before readiness ({status})")));
    }
    let error = if wait == WAIT_TIMEOUT {
        io::Error::new(io::ErrorKind::TimedOut, "dock did not become interactive")
    } else {
        io::Error::last_os_error()
    };
    if dock.try_wait()?.is_none() {
        dock.kill()?;
        let _ = dock.wait();
    }
    Err(error)
}

fn recover_explorer() {
    if unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) } != 0 {
        return;
    }
    if !super::taskbar::find_taskbars().is_empty() {
        // A late Explorer tray may still be hidden if the dock crashed.
        super::taskbar::show_all();
        return;
    }
    if !unsafe { GetShellWindow() }.is_invalid() {
        return;
    }
    let mut directory = [0u16; 260];
    let len = unsafe { GetSystemWindowsDirectoryW(Some(&mut directory)) } as usize;
    if len == 0 || len >= directory.len() {
        return;
    }
    let directory = OsString::from_wide(&directory[..len]);
    if let Err(err) = Command::new(Path::new(&directory).join("explorer.exe")).spawn() {
        super::exit_log(&format!("exclusive session: Explorer recovery failed: {err}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_the_installed_executable_as_the_shell() {
        let exe = Path::new(r"C:\Users\Demo\AppData\Local\Orbit\orbit.exe");
        assert!(matches_shell_path(exe, r#""c:\users\demo\appdata\local\orbit\ORBIT.EXE""#));
        assert!(!matches_shell_path(exe, r"C:\Windows\explorer.exe"));
        assert!(!matches_shell_path(exe, r"C:\Users\Demo\AppData\Local\Orbit\orbit.exe --arg"));
    }

    #[test]
    fn the_dock_can_signal_readiness_to_the_session_host() {
        use windows::Win32::Foundation::WAIT_TIMEOUT;
        use windows::Win32::System::Threading::WaitForSingleObject;

        let id = u128::from(std::process::id());
        let name = event_name(id);
        let handle = unsafe { CreateEventW(None, true, false, PCWSTR(name.as_ptr())) }.unwrap();
        let host_event = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        let dock_event = ReadySignal::open(id).unwrap();
        let handle = HANDLE(host_event.as_raw_handle());
        assert_eq!(unsafe { WaitForSingleObject(handle, 0) }, WAIT_TIMEOUT);
        dock_event.mark_ready().unwrap();
        assert_eq!(unsafe { WaitForSingleObject(handle, 0) }, WAIT_OBJECT_0);
    }

    // Exercise actual Win32 process handles without running Orbit or starting Explorer.
    #[test]
    fn session_test_child() {
        if std::env::var_os("ORBIT_TEST_IDLE_CHILD").is_some() {
            std::thread::sleep(std::time::Duration::from_secs(8));
        }
    }

    #[test]
    fn host_distinguishes_ready_exit_and_timeout() {
        let make_child = |idle| {
            let mut child = Command::new(std::env::current_exe().unwrap());
            child.args(["--exact", "win32::session_shell::tests::session_test_child"])
                .stdout(std::process::Stdio::null());
            if idle {
                child.env("ORBIT_TEST_IDLE_CHILD", "1");
            }
            child.spawn().unwrap()
        };
        let handle = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }.unwrap();
        let event = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        let mut exiting = make_child(false);
        let error = wait_for_dock(&event, &mut exiting, 5000).unwrap_err();
        assert!(error.to_string().contains("exited before readiness"));
        let mut hanging = make_child(true);
        assert_eq!(wait_for_dock(&event, &mut hanging, 50).unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(hanging.try_wait().unwrap().is_some());
        let mut ready = make_child(true);
        unsafe { SetEvent(handle) }.unwrap();
        wait_for_dock(&event, &mut ready, 1000).unwrap();
        assert!(ready.try_wait().unwrap().is_none());
        ready.kill().unwrap();
        ready.wait().unwrap();
    }
}
