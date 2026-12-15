//! « Désinstaller » in the launcher (Start menu search and the Search widget). A desktop app runs its own
//! uninstaller from the Uninstall registry keys (HKLM 64 / 32-bit, HKCU), elevated for a machine-wide install; a
//! packaged (Store / MSIX) app is removed for the current user through `PackageManager`. With no match, Windows'
//! « Applications installées » page opens. The UI asks for confirmation first.

use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_DWORD, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW,
    RegGetValueW, RegOpenKeyExW,
};
use windows::core::{HSTRING, PCWSTR, PWSTR};

use super::app_search::{APPS_FOLDER_PREFIX, clean_app_path, fold};
use super::{apps_enum, from_wide, wide};

const UNINSTALL_KEYS: [(bool, &str); 3] = [
    (true, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    (true, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    (false, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
];

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub name: String,
    pub command: String,
    pub location: String,
    pub icon: String,
    /// HKLM: installed for every user, its uninstaller needs elevation.
    pub machine: bool,
}

/// What happened, for the UI's message.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// The app's own uninstaller is running (it asks its own questions).
    Started,
    /// The packaged app was removed.
    Removed,
    /// No uninstaller found: Windows' installed-apps page is open.
    Settings,
}

fn reg_value(key: HKEY, sub: &str, name: &str) -> Option<String> {
    let (wsub, wname) = (wide(sub), wide(name));
    let mut buf = vec![0u16; 2048];
    let mut size = (buf.len() * 2) as u32;
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
    let err = unsafe { RegGetValueW(key, PCWSTR(wsub.as_ptr()), PCWSTR(wname.as_ptr()), flags, None, Some(buf.as_mut_ptr() as _), Some(&mut size)) };
    err.is_ok().then(|| from_wide(&buf)).filter(|s| !s.trim().is_empty())
}

fn reg_dword(key: HKEY, sub: &str, name: &str) -> Option<u32> {
    let (wsub, wname) = (wide(sub), wide(name));
    let mut value = 0u32;
    let mut size = 4u32;
    let err = unsafe { RegGetValueW(key, PCWSTR(wsub.as_ptr()), PCWSTR(wname.as_ptr()), RRF_RT_REG_DWORD, None, Some(&mut value as *mut u32 as _), Some(&mut size)) };
    err.is_ok().then_some(value)
}

/// Every visible uninstall entry: Windows components (`SystemComponent`) and updates (`ParentKeyName`) skipped.
fn entries() -> Vec<Entry> {
    let mut out = Vec::new();
    for (machine, path) in UNINSTALL_KEYS {
        let hive = if machine { HKEY_LOCAL_MACHINE } else { HKEY_CURRENT_USER };
        let wpath = wide(path);
        let mut key = HKEY::default();
        if unsafe { RegOpenKeyExW(hive, PCWSTR(wpath.as_ptr()), None, KEY_READ, &mut key) }.is_err() {
            continue;
        }
        let mut index = 0u32;
        loop {
            let mut name = [0u16; 260];
            let mut len = name.len() as u32;
            if unsafe { RegEnumKeyExW(key, index, Some(PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) }.is_err() {
                break;
            }
            index += 1;
            let sub = from_wide(&name[..len as usize]);
            if reg_dword(key, &sub, "SystemComponent") == Some(1) || reg_value(key, &sub, "ParentKeyName").is_some() {
                continue;
            }
            let (Some(display), Some(command)) = (reg_value(key, &sub, "DisplayName"), reg_value(key, &sub, "UninstallString")) else { continue };
            out.push(Entry {
                name: display,
                command,
                location: reg_value(key, &sub, "InstallLocation").unwrap_or_default(),
                icon: reg_value(key, &sub, "DisplayIcon").unwrap_or_default(),
                machine,
            });
        }
        unsafe {
            let _ = RegCloseKey(key);
        }
    }
    out
}

fn norm(path: &str) -> String {
    clean_app_path(path).replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// How surely `entry` uninstalls the app `name` whose program is `exe` (0 = not it). Pure.
pub fn score(entry: &Entry, exe: Option<&str>, name: &str) -> u32 {
    if let Some(exe) = exe.map(norm).filter(|e| !e.is_empty()) {
        // DisplayIcon is often the program itself, as `"C:\…\app.exe",0`.
        let icon = entry.icon.rsplit_once(',').filter(|(_, n)| n.trim().parse::<i32>().is_ok()).map_or(entry.icon.as_str(), |(p, _)| p);
        if !icon.is_empty() && norm(icon) == exe {
            return 100;
        }
        let location = norm(&entry.location);
        if location.len() > 3 && exe.starts_with(&format!("{location}\\")) {
            return 80;
        }
    }
    // Same name only: a prefix would run « Discord »'s uninstaller for « Discord Canary ».
    let name = fold(name);
    if !name.is_empty() && fold(&entry.name) == name { 60 } else { 0 }
}

/// `UninstallString` -> (program, arguments). MSI entries often say `/I{…}` (repair / change): `/X{…}` removes. Pure.
pub fn split_command(command: &str) -> Option<(String, String)> {
    let command = command.trim();
    let (file, args) = if let Some(rest) = command.strip_prefix('"') {
        let end = rest.find('"')?;
        (rest[..end].to_string(), rest[end + 1..].trim().to_string())
    } else if let Some(at) = command.to_ascii_lowercase().find(".exe") {
        (command[..at + 4].to_string(), command[at + 4..].trim().to_string())
    } else {
        (command.to_string(), String::new())
    };
    if file.is_empty() {
        return None;
    }
    let program = file.rsplit(['\\', '/']).next().unwrap_or(&file).to_ascii_lowercase();
    let args = if program == "msiexec.exe" || program == "msiexec" {
        args.split_whitespace()
            .map(|a| match a.get(..2) {
                Some(p) if p.eq_ignore_ascii_case("/i") => format!("/X{}", &a[2..]),
                _ => a.to_string(),
            })
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        args
    };
    Some((clean_app_path(&file), args))
}

/// Removes a packaged app (every package of its family) for the current user.
fn remove_package(aumid: &str) -> Result<(), String> {
    use windows::ApplicationModel::PackageSignatureKind;
    use windows::Management::Deployment::PackageManager;
    let family = aumid.split('!').next().unwrap_or(aumid);
    let init = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    let out = (|| -> windows::core::Result<Result<(), String>> {
        let manager = PackageManager::new()?;
        let mut removed = false;
        for package in manager.FindPackagesByUserSecurityIdPackageFamilyName(&HSTRING::new(), &HSTRING::from(family))? {
            if package.SignatureKind()? == PackageSignatureKind::System {
                return Ok(Err("this is a part of Windows and cannot be uninstalled".into()));
            }
            let result = manager.RemovePackageAsync(&package.Id()?.FullName()?)?.join()?;
            let code = result.ExtendedErrorCode()?;
            if code.is_err() {
                let text = result.ErrorText()?.to_string();
                return Ok(Err(if text.is_empty() { code.message() } else { text }));
            }
            removed = true;
        }
        Ok(if removed { Ok(()) } else { Err("package not found".into()) })
    })();
    if init {
        unsafe { CoUninitialize() };
    }
    out.map_err(|e| e.message())?
}

/// Uninstall the launcher entry `target` (an indexed `.lnk`, `.exe` or `shell:AppsFolder\<AUMID>`) named `name`.
pub fn uninstall(target: &str, name: &str) -> Result<Outcome, String> {
    if let Some(aumid) = target.strip_prefix(APPS_FOLDER_PREFIX).filter(|a| a.contains('!')) {
        return remove_package(aumid).map(|()| Outcome::Removed);
    }
    let exe = apps_enum::target_exe(target);
    let best = entries().into_iter().map(|e| (score(&e, exe.as_deref(), name), e)).filter(|(s, _)| *s > 0).max_by_key(|(s, _)| *s);
    match best.and_then(|(_, e)| split_command(&e.command).map(|cmd| (cmd, e.machine))) {
        Some(((file, args), machine)) => apps_enum::run_uninstaller(file, args, machine).map(|()| Outcome::Started),
        None => apps_enum::shell_exec_sta("open", "ms-settings:appsfeatures", None, windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL)
            .map(|()| Outcome::Settings),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, location: &str, icon: &str) -> Entry {
        Entry { name: name.into(), command: String::new(), location: location.into(), icon: icon.into(), machine: true }
    }

    #[test]
    fn the_program_itself_beats_its_folder_and_its_name() {
        let exe = Some(r"C:\Program Files\Mozilla Firefox\firefox.exe");
        assert_eq!(score(&entry("Mozilla Firefox (x64 fr)", "", r"C:\Program Files\Mozilla Firefox\firefox.exe,0"), exe, "Firefox"), 100);
        assert_eq!(score(&entry("Whatever", r"C:\Program Files\Mozilla Firefox\", ""), exe, "Firefox"), 80);
        assert_eq!(score(&entry("Firefox", "", ""), None, "Firefox"), 60);
        assert_eq!(score(&entry("Discord", "", ""), None, "Discord Canary"), 0, "too different");
        assert_eq!(score(&entry("Steam", r"C:\Program Files (x86)\Steam", ""), exe, "Firefox"), 0);
        // A sibling folder sharing a prefix is not the install folder.
        assert_eq!(score(&entry("X", r"C:\Program Files\Mozilla", ""), Some(r"C:\Program Files\Mozilla Firefox\firefox.exe"), "Y"), 0);
    }

    /// Hand check, read-only: `cargo test --lib live_uninstall_matches -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_uninstall_matches() {
        let all = entries();
        println!("{} uninstall entries", all.len());
        for name in ["Discord", "Google Chrome", "Steam", "Visual Studio Code", "Notepad++", "7-Zip"] {
            let best = all.iter().map(|e| (score(e, None, name), e)).filter(|(s, _)| *s > 0).max_by_key(|(s, _)| *s);
            println!("{name:>20} -> {:?}", best.map(|(s, e)| (s, &e.name, split_command(&e.command), e.machine)));
        }
    }

    #[test]
    fn uninstall_strings_split_into_program_and_arguments() {
        assert_eq!(split_command(r#""C:\Program Files\App\unins000.exe" /SILENT"#), Some((r"C:\Program Files\App\unins000.exe".into(), "/SILENT".into())));
        assert_eq!(split_command(r"C:\Apps\Tool\uninstall.exe --remove now"), Some((r"C:\Apps\Tool\uninstall.exe".into(), "--remove now".into())));
        assert_eq!(split_command("MsiExec.exe /I{0A1B2C3D-0000-1111-2222-333344445555}"), Some(("MsiExec.exe".into(), "/X{0A1B2C3D-0000-1111-2222-333344445555}".into())));
        assert_eq!(split_command(r"C:\Tools\remove.bat"), Some((r"C:\Tools\remove.bat".into(), String::new())));
        assert_eq!(split_command(r#""unterminated"#), None);
        assert_eq!(split_command("  "), None);
    }
}
