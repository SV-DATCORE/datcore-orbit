//! « Récemment ouverts » widget: the files and folders Windows lists in the user's Recent folder
//! (`%APPDATA%\Microsoft\Windows\Recent\*.lnk`), newest first, shortcuts resolved, missing or
//! non-local targets dropped.
//!
//! Opening only accepts a path that is in that list right now. Folders open in Explorer; files open
//! with their default app, except programs and scripts, which are only shown selected in Explorer.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use super::apps_enum;

const SCAN: usize = 60;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    pub path: String,
    /// File or folder name.
    pub name: String,
    pub is_dir: bool,
    /// Last opened (shortcut write time), Unix ms.
    pub opened_at: i64,
}

/// Extensions never launched from the dock (they run code); they are revealed in Explorer instead.
pub(crate) fn runs_code(path: &str) -> bool {
    const RISKY: [&str; 18] = [
        "exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msi", "msp", "scr", "lnk", "url", "hta",
    ];
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| RISKY.iter().any(|r| e.eq_ignore_ascii_case(r)))
}

fn recent_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("Microsoft\\Windows\\Recent"))
}

/// Newest first; one entry per target.
pub fn list(limit: usize) -> Vec<RecentItem> {
    let Some(dir) = recent_dir() else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut links: Vec<(PathBuf, i64)> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")))
        .filter_map(|e| {
            let modified = e.metadata().ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64;
            Some((e.path(), modified))
        })
        .collect();
    links.sort_by(|a, b| b.1.cmp(&a.1));
    links.truncate(SCAN);

    // IShellLink needs COM: resolve the whole batch on the launcher's STA thread.
    let resolved = apps_enum::with_com(move || links.into_iter().filter_map(|(lnk, at)| apps_enum::resolve_shortcut(&lnk).map(|t| (t, at))).collect::<Vec<_>>())
        .unwrap_or_default();

    let mut out: Vec<RecentItem> = Vec::new();
    for (target, opened_at) in resolved {
        if out.len() >= limit {
            break;
        }
        if !super::app_search::is_local_path(&target) || out.iter().any(|i| i.path.eq_ignore_ascii_case(&target)) {
            continue;
        }
        let p = Path::new(&target);
        let Ok(meta) = std::fs::metadata(p) else { continue };
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or(&target).to_string();
        out.push(RecentItem { path: target.clone(), name, is_dir: meta.is_dir(), opened_at });
    }
    out
}

/// Open an item of the current list (see the module doc for what "open" means per kind).
pub fn open(path: &str) -> Result<(), String> {
    if !list(SCAN).iter().any(|i| i.path.eq_ignore_ascii_case(path)) {
        return Err("this item is no longer in Recent".into());
    }
    let p = Path::new(path);
    if p.is_dir() {
        apps_enum::shell_open("explorer.exe", Some(&format!("\"{path}\"")))
    } else if runs_code(path) {
        apps_enum::shell_open("explorer.exe", Some(&format!("/select,\"{path}\"")))
    } else {
        apps_enum::shell_open(path, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_and_scripts_are_never_launched() {
        for p in ["C:\\x\\setup.exe", "C:\\x\\run.BAT", "C:\\x\\a.ps1", "C:\\x\\b.vbs", "C:\\x\\c.lnk", "C:\\x\\i.msi"] {
            assert!(runs_code(p), "{p}");
        }
        for p in ["C:\\x\\report.pdf", "C:\\x\\notes.txt", "C:\\x\\photo.PNG", "C:\\x\\folder", "C:\\x\\deck.pptx"] {
            assert!(!runs_code(p), "{p}");
        }
    }
}
