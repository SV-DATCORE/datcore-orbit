//! Windows stores the app's notification artwork separately from its program icon.
//! A missing, malformed or transparent snapshot must not mask a working fallback.
use super::*;
use crate::win32::app_search::{self, AppHit};

use windows::Win32::System::SecurityCenter::{
    WSC_SECURITY_PROVIDER_ALL, WSC_SECURITY_PROVIDER_HEALTH, WSC_SECURITY_PROVIDER_HEALTH_GOOD,
    WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED, WSC_SECURITY_PROVIDER_HEALTH_POOR,
    WSC_SECURITY_PROVIDER_HEALTH_SNOOZE, WscGetSecurityProviderHealth,
};

const SECURITY_APP: &str = "Microsoft.SecHealthUI_8wekyb3d8bbwe!SecHealthUI";

/// The notification registry can retain an old Windows Security warning across
/// sessions. Use a neutral app logo and only flag problems reported by WSC now.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SecurityStatus {
    Monitored,
    Attention,
    Unknown,
}

fn from_health(health: Option<WSC_SECURITY_PROVIDER_HEALTH>) -> SecurityStatus {
    match health {
        Some(WSC_SECURITY_PROVIDER_HEALTH_GOOD) => SecurityStatus::Monitored,
        Some(WSC_SECURITY_PROVIDER_HEALTH_POOR | WSC_SECURITY_PROVIDER_HEALTH_SNOOZE) => {
            SecurityStatus::Attention
        }
        _ => SecurityStatus::Unknown,
    }
}

pub(super) fn security_status(exe: &str) -> Option<SecurityStatus> {
    if system_page(exe) != Some("windowsdefender:") {
        return None;
    }
    let trusted = std::path::PathBuf::from(std::env::var_os("SystemRoot")?)
        .join("System32")
        .join("SecurityHealthSystray.exe");
    if !exe.eq_ignore_ascii_case(trusted.to_str()?) {
        return None;
    }
    let mut health = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
    let result =
        unsafe { WscGetSecurityProviderHealth(WSC_SECURITY_PROVIDER_ALL.0 as u32, &mut health) };
    Some(from_health(result.ok().map(|()| health)))
}

pub(super) fn security_identity() -> Identity {
    Identity {
        name: apps_enum::start_name(SECURITY_APP).unwrap_or_else(|| "Windows Security".into()),
        path: format!("{}{SECURITY_APP}", app_search::APPS_FOLDER_PREFIX),
    }
}

pub(super) fn icon(
    snapshot: Option<&[u8]>,
    fallback: impl FnOnce() -> Option<String>,
) -> Option<String> {
    snapshot
        .filter(|png| apps_enum::visible_png(png))
        .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(png)))
        .or_else(fallback)
}

pub(super) struct Identity {
    pub name: String,
    pub path: String,
}

type Shortcuts = Vec<(String, AppHit)>;
static HOST_LINKS: Lazy<Mutex<Option<(Instant, Shortcuts)>>> = Lazy::new(|| Mutex::new(None));

fn interpreter(path: &str) -> bool {
    matches!(
        path.rsplit('\\').next(),
        Some("pythonw.exe" | "python.exe" | "javaw.exe")
    )
}

// A virtual environment's launcher may start the shared runtime as its child.
// Only use a display name when all its instances point to one dedicated launcher.
fn launcher<'a>(exe: &str, apps: &'a [RunningApp]) -> Option<&'a str> {
    let mut path = None;
    for child in apps.iter().filter(|p| p.exe == exe) {
        let parent = apps.iter().find(|p| p.pid == child.parent)?;
        if parent.exe == exe || !interpreter(&parent.exe) || path.is_some_and(|p| p != parent.exe) {
            return None;
        }
        path = Some(parent.exe.as_str());
    }
    path
}

fn unique_link(links: &Shortcuts, target: &str) -> Option<Identity> {
    let mut matches = links
        .iter()
        .filter(|(exe, _)| exe.eq_ignore_ascii_case(target));
    let (_, app) = matches.next()?;
    matches.next().is_none().then(|| Identity {
        name: app.name.clone(),
        path: app.path.clone(),
    })
}

fn shortcut(target: &str) -> Option<Identity> {
    if let Some((at, links)) = HOST_LINKS.lock().as_ref()
        && at.elapsed() < Duration::from_secs(300)
    {
        return unique_link(links, target);
    }
    let shortcuts = app_search::cached_shortcuts();
    if shortcuts.is_empty() {
        return None;
    }
    // Resolve existing local shell links once, off the UI thread. Neither commands
    // nor arguments are used to label apps or to select a process for an action.
    let links = apps_enum::with_com(move || {
        shortcuts
            .into_iter()
            .filter(|hit| app_search::is_local_path(&hit.path))
            .filter_map(|hit| {
                let exe = apps_enum::resolve_shortcut(Path::new(&hit.path))?.to_ascii_lowercase();
                interpreter(&exe).then_some((exe, hit))
            })
            .collect::<Shortcuts>()
    })?;
    let found = unique_link(&links, target);
    *HOST_LINKS.lock() = Some((Instant::now(), links));
    found
}

pub(super) fn identify(exe: &str, pids: &HashSet<u32>, apps: &[RunningApp]) -> Option<Identity> {
    if interpreter(exe) {
        return shortcut(launcher(exe, apps)?);
    }
    if !exe.contains(r"\windowsapps\") {
        return None;
    }
    let id = pids.iter().find_map(|&pid| apps_enum::process_aumid(pid))?;
    let name = apps_enum::start_name(&id)?;
    Some(Identity {
        name,
        path: format!("{}{id}", app_search::APPS_FOLDER_PREFIX),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(alpha: u8) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(24, 24, image::Rgba([23, 128, 255, alpha]));
        let mut bytes = Vec::new();
        img.write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Png,
        )
        .unwrap();
        bytes
    }

    #[test]
    fn security_warnings_need_current_health_and_a_trusted_executable() {
        assert_eq!(
            from_health(Some(WSC_SECURITY_PROVIDER_HEALTH_GOOD)),
            SecurityStatus::Monitored
        );
        for state in [
            WSC_SECURITY_PROVIDER_HEALTH_POOR,
            WSC_SECURITY_PROVIDER_HEALTH_SNOOZE,
        ] {
            assert_eq!(from_health(Some(state)), SecurityStatus::Attention);
        }
        assert_eq!(from_health(None), SecurityStatus::Unknown);
        assert_eq!(
            from_health(Some(WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED)),
            SecurityStatus::Unknown
        );
        assert_eq!(security_status(r"c:\other\SecurityHealthSystray.exe"), None);
    }

    #[test]
    fn the_notification_icon_wins_over_the_generic_host_icon() {
        let snapshot = png(255);
        let got = icon(Some(&snapshot), || panic!("unnecessary fallback"));
        assert_eq!(
            got,
            Some(format!(
                "data:image/png;base64,{}",
                STANDARD.encode(&snapshot)
            ))
        );
    }

    #[test]
    fn missing_blank_broken_and_oversized_images_use_the_fallback() {
        let mut huge = png(255);
        huge[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        for bad in [
            None,
            Some(png(0)),
            Some(png(255)[..26].to_vec()),
            Some(huge),
            Some(vec![0; 12]),
        ] {
            assert_eq!(
                icon(bad.as_deref(), || Some("fallback".into())).as_deref(),
                Some("fallback")
            );
        }
    }

    #[test]
    fn ambiguous_shortcuts_do_not_rename_the_host() {
        let exe = r"c:\app\venv\scripts\pythonw.exe";
        let link = |name: &str| {
            (
                exe.to_owned(),
                AppHit {
                    name: name.to_owned(),
                    path: format!(r"c:\apps\{name}.lnk"),
                    kind: app_search::AppKind::Shortcut,
                    folder: None,
                },
            )
        };
        let mut links = vec![link("First")];
        assert_eq!(unique_link(&links, exe).unwrap().name, "First");
        links.push(link("Second"));
        assert!(unique_link(&links, exe).is_none());
    }

    #[test]
    fn unrelated_interpreters_never_borrow_another_apps_name() {
        let host = r"c:\runtime\pythonw.exe";
        let venv = r"c:\app\venv\scripts\pythonw.exe";
        let mut apps = vec![
            RunningApp {
                pid: 10,
                parent: 1,
                exe: venv.into(),
            },
            RunningApp {
                pid: 12,
                parent: 10,
                exe: host.into(),
            },
        ];
        assert_eq!(launcher(host, &apps), Some(venv));
        apps.push(RunningApp {
            pid: 13,
            parent: 42,
            exe: host.into(),
        });
        assert_eq!(launcher(host, &apps), None);
        apps.push(RunningApp {
            pid: 42,
            parent: 1,
            exe: r"c:\other\pythonw.exe".into(),
        });
        assert_eq!(launcher(host, &apps), None);
    }
}
