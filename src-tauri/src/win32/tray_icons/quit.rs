//! Closing a tray app is a two-step operation. A confirmation is valid only
//! for the original executable and surviving process instances in this logon.
use std::collections::HashMap;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicU32, Ordering};

use super::*;
use windows::Win32::Foundation::{FILETIME, HANDLE, LUID, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Security::{
    GetTokenInformation, TOKEN_QUERY, TOKEN_STATISTICS, TokenStatistics,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, IsProcessCritical, OpenProcess, OpenProcessToken,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
};
use windows::Win32::UI::WindowsAndMessaging::WM_CLOSE;

const DENIED: &str = "tray_denied";
const CHANGED: &str = "tray_changed";
const STILL_RUNNING: &str = "tray_running";
const VALID_FOR: Duration = Duration::from_secs(60);

pub(super) fn supported(lower: &str) -> bool {
    let path = Path::new(lower);
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let system = std::env::var("SystemRoot")
        .unwrap_or_else(|_| r"C:\Windows".into())
        .to_ascii_lowercase();
    path.is_absolute()
        && name.ends_with(".exe")
        && !path.starts_with(system)
        && !is_shell_owned(lower)
        && system_page(lower).is_none()
        && !matches!(
            name,
            "orbit.exe"
                | "applicationframehost.exe"
                | "runtimebroker.exe"
                | "dllhost.exe"
                | "svchost.exe"
                | "msedgewebview2.exe"
                | "dwm.exe"
                | "winlogon.exe"
                | "csrss.exe"
        )
}

fn logon(process: HANDLE) -> windows::core::Result<LUID> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token)?;
        let _owner = OwnedHandle::from_raw_handle(token.0);
        let mut stats = TOKEN_STATISTICS::default();
        let mut bytes = 0;
        GetTokenInformation(
            token,
            TokenStatistics,
            Some(std::ptr::addr_of_mut!(stats).cast()),
            size_of::<TOKEN_STATISTICS>() as u32,
            &mut bytes,
        )?;
        Ok(stats.AuthenticationId)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Instance {
    pid: u32,
    created: u64,
}

struct Process {
    identity: Instance,
    handle: OwnedHandle,
}

impl Process {
    fn raw(&self) -> HANDLE {
        HANDLE(self.handle.as_raw_handle())
    }

    fn running(&self) -> Result<bool, String> {
        match unsafe { WaitForSingleObject(self.raw(), 0) } {
            WAIT_OBJECT_0 => Ok(false),
            WAIT_TIMEOUT => Ok(true),
            _ => Err(DENIED.into()),
        }
    }

    // Query identity on the same handle used for waiting and, only after
    // confirmation, stopping the process. Never reopen by PID after validation.
    fn checked(pid: u32, exe: &str, user: LUID, force: bool) -> Result<Self, String> {
        if pid == 0 || pid == std::process::id() {
            return Err(DENIED.into());
        }
        let mut access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
        if force {
            access |= PROCESS_TERMINATE;
        }
        unsafe {
            let h = OpenProcess(access, false, pid).map_err(|_| DENIED)?;
            let handle = OwnedHandle::from_raw_handle(h.0);
            let mut path = [0u16; 1024];
            let mut len = path.len() as u32;
            QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len)
                .map_err(|_| DENIED)?;
            if !String::from_utf16_lossy(&path[..len as usize]).eq_ignore_ascii_case(exe) {
                return Err(CHANGED.into());
            }
            let mut critical = BOOL::default();
            IsProcessCritical(h, &mut critical).map_err(|_| DENIED)?;
            if critical.as_bool() || logon(h).map_err(|_| DENIED)? != user {
                return Err(DENIED.into());
            }
            let mut start = FILETIME::default();
            let mut end = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut cpu = FILETIME::default();
            GetProcessTimes(h, &mut start, &mut end, &mut kernel, &mut cpu).map_err(|_| CHANGED)?;
            let created = (u64::from(start.dwHighDateTime) << 32) | u64::from(start.dwLowDateTime);
            Ok(Self {
                identity: Instance { pid, created },
                handle,
            })
        }
    }
}

fn checked_processes(t: &Target, force: bool) -> Result<Vec<Process>, String> {
    if t.pids.is_empty() {
        return Err(CHANGED.into());
    }
    let user = logon(unsafe { GetCurrentProcess() }).map_err(|_| DENIED)?;
    t.pids
        .iter()
        .map(|&pid| Process::checked(pid, &t.exe, user, force))
        .collect()
}

fn remaining(processes: &[Process], timeout: Duration) -> Result<HashSet<Instance>, String> {
    let start = Instant::now();
    loop {
        let mut alive = HashSet::new();
        for p in processes {
            if p.running()? {
                alive.insert(p.identity);
            }
        }
        if alive.is_empty() || start.elapsed() >= timeout {
            return Ok(alive);
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

struct Pending {
    ticket: u32,
    issued: Instant,
    exe: String,
    survivors: HashSet<Instance>,
}

impl Pending {
    fn accepts(&self, ticket: u32, exe: &str, instances: &[Process]) -> bool {
        self.ticket == ticket
            && self.issued.elapsed() <= VALID_FOR
            && self.exe.eq_ignore_ascii_case(exe)
            && !instances.is_empty()
            && instances
                .iter()
                .all(|p| self.survivors.contains(&p.identity))
    }
}

// One short-lived request per Orbit window. No PID or handle comes from JS.
static PENDING: Lazy<Mutex<HashMap<String, Pending>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static NEXT: AtomicU32 = AtomicU32::new(1);

pub(super) fn request(t: &Target, source: &str) -> Result<Outcome, String> {
    PENDING.lock().remove(source);
    let processes = checked_processes(t, false)?;
    let mut posted = false;
    for window in windows_of(&t.pids).into_iter().filter(|w| w.main_like) {
        let owner = apps_enum::window_pid(window.hwnd);
        if let Some(p) = processes.iter().find(|p| p.identity.pid == owner)
            && p.running()?
        {
            posted |=
                unsafe { PostMessageW(Some(window.hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) }.is_ok();
        }
    }
    let survivors = remaining(
        &processes,
        if posted {
            Duration::from_secs(3)
        } else {
            Duration::ZERO
        },
    )?;
    if survivors.is_empty() {
        return Ok(Outcome::Closed);
    }
    let ticket = NEXT.fetch_add(1, Ordering::Relaxed);
    PENDING.lock().insert(
        source.to_owned(),
        Pending {
            ticket,
            issued: Instant::now(),
            exe: t.exe.clone(),
            survivors,
        },
    );
    Ok(Outcome::StillOpen(ticket))
}

pub(super) fn confirm(t: &Target, source: &str, ticket: u32) -> Result<Outcome, String> {
    let pending = PENDING.lock().remove(source).ok_or(CHANGED)?;
    let processes = checked_processes(t, true)?;
    if !pending.accepts(ticket, &t.exe, &processes) {
        return Err(CHANGED.into());
    }
    for p in &processes {
        if p.running()? && unsafe { TerminateProcess(p.raw(), 1) }.is_err() && p.running()? {
            return Err(DENIED.into());
        }
    }
    if !remaining(&processes, Duration::from_secs(2))?.is_empty() {
        return Err(STILL_RUNNING.into());
    }
    Ok(Outcome::Terminated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmation_matches_the_frontend_contract() {
        assert_eq!(Action::parse("forceQuit"), Some(Action::ForceQuit));
        assert_eq!(
            serde_json::to_value(Outcome::StillOpen(17)).unwrap(),
            serde_json::json!({ "stillOpen": 17 })
        );
        assert_eq!(
            serde_json::to_value(Outcome::Terminated).unwrap(),
            "terminated"
        );
    }

    #[test]
    fn only_desktop_tray_apps_are_eligible() {
        assert!(supported(r"c:\tools\player.exe"));
        for name in [
            r"c:\tools\orbit.exe",
            r"c:\tools\explorer.exe",
            r"c:\tools\securityhealthsystray.exe",
            r"c:\tools\musnotifyicon.exe",
            r"c:\tools\msedgewebview2.exe",
            "not-a-path.exe",
            "",
        ] {
            assert!(!supported(name), "{name}");
        }
        let root = std::env::var("SystemRoot").unwrap();
        assert!(!supported(
            &format!(r"{root}\System32\helper.exe").to_ascii_lowercase()
        ));
    }

    #[test]
    fn background_stop_needs_confirmation_and_never_follows_a_replacement() {
        struct Child(std::process::Child);
        impl Drop for Child {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let launch = || {
            Child(
                std::process::Command::new("node.exe")
                    .args(["-e", "setTimeout(()=>{},30000)"])
                    .spawn()
                    .unwrap(),
            )
        };
        let mut one = launch();
        let mut replacement = launch();
        let pid = one.0.id();
        let exe = apps_enum::process_image_path(pid).unwrap();
        let mut target = Target {
            exe,
            pids: [pid].into(),
            candidates: vec![],
            icon: announce::IconKey::default(),
        };
        let source = "test-no-windows";
        assert!(confirm(&target, source, 0).is_err());
        let Outcome::StillOpen(ticket) = request(&target, source).unwrap() else {
            panic!("no confirmation")
        };
        assert!(one.0.try_wait().unwrap().is_none());
        PENDING.lock().get_mut(source).unwrap().issued -= VALID_FOR;
        assert_eq!(confirm(&target, source, ticket), Err(CHANGED.into()));
        assert!(one.0.try_wait().unwrap().is_none());
        let Outcome::StillOpen(ticket) = request(&target, source).unwrap() else {
            panic!("no confirmation")
        };
        target.pids.insert(replacement.0.id());
        assert_eq!(confirm(&target, source, ticket), Err(CHANGED.into()));
        assert!(one.0.try_wait().unwrap().is_none());
        target.pids.remove(&replacement.0.id());
        let Outcome::StillOpen(ticket) = request(&target, source).unwrap() else {
            panic!("no confirmation")
        };
        assert!(confirm(&target, "other-window", ticket).is_err());
        assert_eq!(confirm(&target, source, ticket), Ok(Outcome::Terminated));
        assert!(one.0.try_wait().unwrap().is_some());
        assert!(replacement.0.try_wait().unwrap().is_none());
        assert!(confirm(&target, source, ticket).is_err());
    }
}
