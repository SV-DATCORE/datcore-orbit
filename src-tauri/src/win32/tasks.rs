//! Window and task actions for the dock's app icons, window previews and the command palette:
//! minimize / maximize a listed window, the apps that stopped responding (and ending one after the
//! user confirmed), « Exécuter en tant qu'administrateur », and an app's own recent files (the
//! Windows Recent list filtered to the file types that open with that app by default).
//! Every action only touches a window the dock currently lists (`window_previews::listed`).

use serde::Serialize;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
use windows::Win32::UI::Shell::{ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE, AssocQueryStringW};
use windows::Win32::UI::WindowsAndMessaging::{IsHungAppWindow, IsZoomed, PostMessageW, SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE, WM_SYSCOMMAND};
use windows::core::{PCWSTR, PWSTR};

use super::recent::RecentItem;
use super::{apps_enum, from_wide, recent, wide, window_previews};

fn hwnd_of(raw: i64) -> HWND {
    HWND(raw as isize as *mut core::ffi::c_void)
}

/// "minimize" | "maximize" (toggles back to restored when already maximized). WM_SYSCOMMAND passes UIPI,
/// so elevated windows (Task Manager) obey too.
pub fn window_command(hwnd: i64, action: &str) -> Result<(), String> {
    if !window_previews::listed(hwnd) {
        return Err("window is not an open app window".into());
    }
    let h = hwnd_of(hwnd);
    let command = match action {
        "minimize" => SC_MINIMIZE,
        "maximize" if unsafe { IsZoomed(h).as_bool() } => SC_RESTORE,
        "maximize" => SC_MAXIMIZE,
        _ => return Err(format!("unknown window action '{action}'")),
    };
    unsafe { PostMessageW(Some(h), WM_SYSCOMMAND, WPARAM(command as usize), LPARAM(0)) }.map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HungApp {
    pub pid: u32,
    pub name: String,
    pub title: String,
    pub icon_key: String,
}

/// Executables never ended from Orbit: the shell itself (ending it would take the desktop with it), and the UWP frame
/// host, shared by every UWP window (an app whose own process could not be found is refused, not all of them ended).
fn protected(exe: Option<&str>) -> bool {
    exe.and_then(|e| std::path::Path::new(e).file_name()?.to_str().map(str::to_ascii_lowercase)).is_some_and(|n| {
        matches!(n.as_str(), "explorer.exe" | "dwm.exe" | "winlogon.exe" | "csrss.exe" | "orbit.exe" | "applicationframehost.exe")
    })
}

/// Dock apps with a window Windows reports as not responding (IsHungAppWindow: no message pumped for 5 s).
pub fn hung_apps() -> Vec<HungApp> {
    let mut out: Vec<HungApp> = Vec::new();
    for app in apps_enum::list_apps() {
        if protected(app.exe_path.as_deref()) {
            continue;
        }
        for w in &app.windows {
            let h = hwnd_of(w.hwnd);
            if !unsafe { IsHungAppWindow(apps_enum::responding_window(h)).as_bool() } {
                continue;
            }
            let (pid, exe) = apps_enum::window_process(h);
            if pid != 0 && pid != std::process::id() && !protected(Some(&exe)) && !out.iter().any(|a| a.pid == pid) {
                out.push(HungApp { pid, name: app.name.clone(), title: w.title.clone(), icon_key: app.icon_key.clone() });
            }
        }
    }
    out
}

/// End a process the UI listed as not responding and the user confirmed. Re-checked here: it must still
/// own a hung dock window (a pid is never trusted on its own).
pub fn end_task(pid: u32) -> Result<(), String> {
    if !hung_apps().iter().any(|a| a.pid == pid) {
        return Err("this app is responding again".into());
    }
    terminate(pid)
}

/// « Fin de tâche » on a dock icon (#33, confirmed in the UI): ends the processes that own `hwnds`, like Windows 11's
/// taskbar. Every window must be one the dock lists; the shell and Orbit itself are refused.
pub fn end_app(hwnds: &[i64]) -> Result<(), String> {
    let mut pids = Vec::new();
    for &hwnd in hwnds {
        if !window_previews::listed(hwnd) {
            return Err("window is not an open app window".into());
        }
        // A UWP window's frame belongs to ApplicationFrameHost.exe: the app's own process is the one to end.
        let (pid, exe) = apps_enum::window_process(hwnd_of(hwnd));
        if pid == 0 || pid == std::process::id() || exe.is_empty() || protected(Some(&exe)) {
            return Err("this app cannot be ended from Orbit".into());
        }
        if !pids.contains(&pid) {
            pids.push(pid);
        }
    }
    pids.into_iter().try_for_each(terminate)
}

fn terminate(pid: u32) -> Result<(), String> {
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE, false, pid).map_err(|e| format!("cannot end this app: {e}"))?;
        let out = TerminateProcess(process, 1).map_err(|e| format!("cannot end this app: {e}"));
        let _ = CloseHandle(process);
        out
    }
}

/// Default handler executable of a file extension (".pdf" -> "C:\…\Acrobat.exe"), lowercased file name.
fn handler_of(ext: &str) -> Option<String> {
    let assoc = wide(ext);
    let mut buf = vec![0u16; 520];
    let mut len = buf.len() as u32;
    let hr = unsafe { AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE, PCWSTR(assoc.as_ptr()), PCWSTR::null(), Some(PWSTR(buf.as_mut_ptr())), &mut len) };
    if hr.is_err() {
        return None;
    }
    let path = from_wide(&buf);
    std::path::Path::new(&path).file_name()?.to_str().map(str::to_ascii_lowercase)
}

/// Recent files (newest first, at most `limit`) whose type opens with `exe` by default.
pub fn recent_for_app(exe: &str, limit: usize) -> Vec<RecentItem> {
    let Some(app) = std::path::Path::new(exe).file_name().and_then(|n| n.to_str()).map(str::to_ascii_lowercase) else { return Vec::new() };
    let mut handlers: std::collections::HashMap<String, Option<String>> = std::collections::HashMap::new();
    recent::list(60)
        .into_iter()
        .filter(|item| !item.is_dir)
        .filter(|item| {
            let Some(ext) = std::path::Path::new(&item.path).extension().and_then(|e| e.to_str()).map(|e| format!(".{}", e.to_ascii_lowercase())) else { return false };
            handlers.entry(ext.clone()).or_insert_with(|| handler_of(&ext)).as_deref() == Some(app.as_str())
        })
        .take(limit)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::protected;

    #[test]
    fn the_shell_is_never_ended() {
        assert!(protected(Some("C:\\Windows\\explorer.exe")));
        assert!(protected(Some("C:\\Windows\\System32\\DWM.EXE")));
        assert!(!protected(Some("C:\\Program Files\\App\\app.exe")));
        assert!(!protected(None));
    }

    #[test]
    fn the_uwp_frame_host_is_never_ended() {
        // It hosts every UWP window (Calculator, Settings, Photos…): ending it would close them all.
        assert!(protected(Some(r"C:\Windows\System32\ApplicationFrameHost.exe")));
    }
}
