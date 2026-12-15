//! Reversible, per-user sign-in entries. Only known optional apps with an exact
//! command qualify. Never pass launch strings or paths through the webview.

use std::path::PathBuf;
use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::UI::Shell::{FOLDERID_LocalAppData, FOLDERID_ProgramFilesX86, FOLDERID_RoamingAppData};
use windows_registry::{CURRENT_USER, Key, Transaction, Value};

use super::app_search::known_folder;

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const TRIAL: &str = r"Software\SV DATCORE\Orbit\SignInTrial";
const PRIORITY: &str = r"Software\SV DATCORE\Orbit\PriorityStartup";
const PAUSED: &str = r"Software\SV DATCORE\Orbit\PausedStartup";
const UNAVAILABLE: &str = "startup_unavailable";
const CHANGED: &str = "startup_changed";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct StartupApp {
    id: &'static str,
    name: &'static str,
    paused: bool,
}

struct Entry {
    id: &'static str,
    name: &'static str,
    exe: PathBuf,
    args: &'static [&'static str],
}

fn catalogue() -> impl Iterator<Item = Entry> {
    let defaults: [(_, _, _, _, &'static [&'static str]); 5] = [
        (
            "Steam",
            "Steam",
            FOLDERID_ProgramFilesX86,
            r"Steam\steam.exe",
            &[" -silent"],
        ),
        (
            "Discord",
            "Discord",
            FOLDERID_LocalAppData,
            r"Discord\Update.exe",
            &[r#" --processStart Discord.exe"#, r#" --processStart "Discord.exe""#],
        ),
        (
            "Spotify",
            "Spotify",
            FOLDERID_RoamingAppData,
            r"Spotify\Spotify.exe",
            &["", " --autostart", " /autostart"],
        ),
        (
            "com.squirrel.slack.slack",
            "Slack",
            FOLDERID_LocalAppData,
            r"slack\slack.exe",
            &[" --process-start-args --startup", " --startup"],
        ),
        (
            "EpicGamesLauncher",
            "Epic Games Launcher",
            FOLDERID_ProgramFilesX86,
            r"Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe",
            &[" -silent"],
        ),
    ];
    defaults.into_iter().filter_map(|(id, name, root, path, args)| {
        let exe = known_folder(&root)?.join(path);
        Some(Entry { id, name, exe, args })
    })
}

impl Entry {
    fn matches(&self, value: &Value) -> bool {
        let Some(exe) = self.exe.to_str() else { return false };
        let Ok(command) = String::try_from(value.clone()) else {
            return false;
        };
        // Also reject non-REG_SZ types, embedded NULs and trailing data.
        *value == Value::from(command.as_str())
            && self
                .args
                .iter()
                .any(|args| command.eq_ignore_ascii_case(&format!("\"{exe}\"{args}")))
    }
}

fn optional<T>(result: windows_registry::Result<T>) -> Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(err) if err.code().0 == ERROR_FILE_NOT_FOUND.to_hresult().0 => Ok(None),
        Err(_) => Err(UNAVAILABLE),
    }
}

fn read(key: Option<&Key>, entry: &Entry) -> Result<Option<Value>> {
    let Some(key) = key else { return Ok(None) };
    optional(key.get_value(entry.id))
}

fn inspect(entry: &Entry, active: Option<&Key>, saved: Option<&Key>) -> Result<Option<StartupApp>> {
    let active = read(active, entry)?;
    let saved = read(saved, entry)?;
    let Some(value) = active.as_ref().or(saved.as_ref()) else {
        return Ok(None);
    };
    // Windows may independently block a registered app. Only describe Orbit's own state.
    if !entry.matches(value) || (active.is_some() && saved.is_some() && active != saved) {
        return Ok(None);
    }
    Ok(Some(StartupApp {
        id: entry.id,
        name: entry.name,
        paused: active.is_none(),
    }))
}

pub fn list() -> Result<Vec<StartupApp>> {
    let active = optional(CURRENT_USER.open(RUN))?;
    let saved = optional(CURRENT_USER.open(PAUSED))?;
    let mut apps = Vec::new();
    for entry in catalogue() {
        if let Some(app) = inspect(&entry, active.as_ref(), saved.as_ref())? {
            apps.push(app);
        }
    }
    apps.sort_by_key(|app| app.name);
    Ok(apps)
}

pub fn set_paused(id: &str, paused: bool) -> Result<()> {
    let entry = catalogue().find(|e| e.id == id).ok_or(CHANGED)?;
    move_entry(&entry, paused, RUN, PAUSED)
}

// Orbit is deliberately separate from the user-editable catalogue. Only the
// current executable and its exact normal sign-in command can be moved.
fn orbit(exe: &std::path::Path) -> Entry {
    Entry { id: "DatcoreOrbit", name: "Orbit", exe: exe.into(), args: &[" --orbit-sign-in"] }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum Schedule {
    Trial,
    Priority,
}

impl Schedule {
    fn backup(self) -> &'static str {
        match self {
            Self::Trial => TRIAL,
            Self::Priority => PRIORITY,
        }
    }
}

pub(super) fn registered(exe: &std::path::Path, mode: Option<Schedule>) -> bool {
    let entry = orbit(exe);
    CURRENT_USER.open(mode.map_or(RUN, Schedule::backup))
        .and_then(|key| key.get_value(entry.id))
        .is_ok_and(|value| entry.matches(&value))
}

pub(super) fn switch_orbit(exe: &std::path::Path, mode: Schedule, enable: bool) -> Result<()> {
    move_entry(&orbit(exe), enable, RUN, mode.backup())
}

fn move_entry(entry: &Entry, paused: bool, run: &str, backup: &str) -> Result<()> {
    // Both operations commit together. A missing source, denied access, conflict,
    // unsupported transaction or failure to delete rolls back the entire move.
    let tx = Transaction::new().map_err(|_| UNAVAILABLE)?;
    let (from, to) = if paused { (run, backup) } else { (backup, run) };
    let source = optional(CURRENT_USER.options().read().write().transaction(&tx).open(from))?.ok_or(CHANGED)?;
    let value = read(Some(&source), entry)?.ok_or(CHANGED)?;
    if !entry.matches(&value) || (!paused && !entry.exe.is_file()) {
        return Err(CHANGED);
    }
    let dest = CURRENT_USER
        .options()
        .read()
        .write()
        .create()
        .transaction(&tx)
        .open(to)
        .map_err(|_| UNAVAILABLE)?;
    match read(Some(&dest), entry)? {
        // An app can re-register itself after an update. Never overwrite its new entry.
        Some(other) if (paused || matches!(backup, TRIAL | PRIORITY)) && other == value => {}
        Some(_) => return Err(CHANGED),
        None => dest.set_value(entry.id, &value).map_err(|_| UNAVAILABLE)?,
    }
    source.remove_value(entry.id).map_err(|_| UNAVAILABLE)?;
    tx.commit().map_err(|_| UNAVAILABLE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trial_accepts_only_the_installed_orbit_sign_in_command() {
        assert_ne!(Schedule::Trial.backup(), Schedule::Priority.backup());
        assert_ne!(Schedule::Priority.backup(), RUN);
        let entry = orbit(std::path::Path::new(r"C:\Program Files\Orbit\orbit.exe"));
        let normal = format!(r#""{}" {}"#, entry.exe.display(), super::super::startup_timing::SIGN_IN_FLAG);
        assert!(entry.matches(&Value::from(normal.as_str())));
        for other in [normal.replace("Program Files", "Other"), normal.replace("--orbit-sign-in", "--other"), format!("{normal} extra")] {
            assert!(!entry.matches(&Value::from(other.as_str())));
        }
    }

    fn fixture() -> Entry {
        Entry {
            id: "Fixture",
            name: "Fixture",
            exe: std::env::current_exe().unwrap(),
            args: &[" --test"],
        }
    }

    #[test]
    fn accepts_only_exact_commands_and_never_arbitrary_ids() {
        let entry = fixture();
        let exe = entry.exe.display();
        let command = format!("\"{exe}\" --test");
        assert!(entry.matches(&Value::from(command.as_str())));
        for invalid in [
            format!("\"{exe}\" --test --extra"),
            format!("{command}\0other"),
            format!("{exe} --test"),
            r#""C:\other.exe" --test"#.into(),
        ] {
            assert!(!entry.matches(&Value::from(invalid.as_str())));
        }
        assert!(!entry.matches(&Value::from(1u32)));
        for id in ["", "DatcoreOrbit", "Steam\0other", "Fixture", "OneDrive"] {
            assert_eq!(set_paused(id, true), Err(CHANGED));
        }
    }

    #[test]
    fn moves_only_the_selected_fixture_and_refuses_conflicts() {
        // Two private test keys. Nothing here is processed at sign-in.
        struct Sandbox(String);
        impl Drop for Sandbox {
            fn drop(&mut self) {
                let _ = CURRENT_USER.remove_tree(&self.0);
            }
        }
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sandbox = Sandbox(format!(r"Software\OrbitStartupTest-{}-{stamp}", std::process::id()));
        let from = format!(r"{}\A", sandbox.0);
        let to = format!(r"{}\B", sandbox.0);
        let entry = fixture();
        let active = CURRENT_USER.create(&from).unwrap();
        let command = format!("\"{}\" --test", entry.exe.display());
        active.set_string(entry.id, &command).unwrap();
        active.set_string("Unrelated", "untouched").unwrap();
        let change = |paused| move_entry(&entry, paused, &from, &to);
        assert!(!inspect(&entry, Some(&active), None).unwrap().unwrap().paused);
        change(true).unwrap();
        let saved = CURRENT_USER.options().read().write().open(&to).unwrap();
        assert_eq!(saved.get_string(entry.id).unwrap(), command);
        assert!(inspect(&entry, Some(&active), Some(&saved)).unwrap().unwrap().paused);
        assert_eq!(change(true), Err(CHANGED));
        active.set_string(entry.id, "new registration").unwrap();
        assert_eq!(change(false), Err(CHANGED));
        assert!(inspect(&entry, Some(&active), Some(&saved)).unwrap().is_none());
        assert_eq!(active.get_string(entry.id).unwrap(), "new registration");
        active.remove_value(entry.id).unwrap();
        change(false).unwrap();
        assert_eq!(active.get_string(entry.id).unwrap(), command);
        assert_eq!(active.get_string("Unrelated").unwrap(), "untouched");
        assert!(optional(saved.get_value(entry.id)).unwrap().is_none());
        change(true).unwrap();
        saved.set_string(entry.id, "modified after pause").unwrap();
        assert_eq!(change(false), Err(CHANGED));
        assert!(optional(active.get_value(entry.id)).unwrap().is_none());
    }

    #[test]
    #[ignore = "read-only check against the local account"]
    fn inventory_reports_only_a_count() {
        println!("Recognized sign-in entries: {}", list().unwrap().len());
    }
}
