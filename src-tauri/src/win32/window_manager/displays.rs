//! Screen changes are sampled by the existing watcher. Windows broadcasts can
//! arrive in bursts, or while a display is still coming back from sleep.
use super::*;
use std::sync::atomic::AtomicBool;

static REFRESH: AtomicBool = AtomicBool::new(false);

pub(crate) fn request_display_refresh() {
    REFRESH.store(true, Ordering::Release);
}

// Ignore the work area: reserving our own bar changes it, creating a feedback
// loop. Screen identity, resolution, position and DPI determine the layout.
#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
struct Screen {
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: u64,
}

impl From<&Monitor> for Screen {
    fn from(m: &Monitor) -> Self {
        Self {
            name: m.name().cloned(),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale: (m.scale_factor() * 1000.0).round() as u64,
        }
    }
}

#[derive(Default)]
pub(super) struct DisplayWatch {
    screens: Vec<Screen>,
    refresh: bool,
}

impl DisplayWatch {
    pub(super) fn changed(&mut self, app: &AppHandle) -> bool {
        let requested = REFRESH.swap(false, Ordering::AcqRel);
        let monitors = app.available_monitors().unwrap_or_default();
        self.observe(monitors.iter().map(Screen::from).collect(), requested)
    }

    fn observe(&mut self, mut screens: Vec<Screen>, requested: bool) -> bool {
        self.refresh |= requested;
        if screens.is_empty()
            || screens
                .iter()
                .any(|m| m.width == 0 || m.height == 0 || m.scale == 0)
        {
            // Do not tear down any existing dock on an incomplete snapshot.
            self.refresh = true;
            return false;
        }
        screens.sort_unstable();
        let changed = self.refresh || (!self.screens.is_empty() && self.screens != screens);
        self.refresh = false;
        self.screens = screens;
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(x: i32) -> Screen {
        Screen {
            name: Some(format!("monitor_{x}")),
            x,
            y: 0,
            width: 1920,
            height: 1080,
            scale: 1000,
        }
    }

    #[test]
    fn secondary_screen_changes_are_detected_even_at_the_same_count() {
        let mut watch = DisplayWatch::default();
        let a = screen(0);
        let mut b = screen(-1920);
        assert!(!watch.observe(vec![a.clone(), b.clone()], false));
        assert!(!watch.observe(vec![b.clone(), a.clone()], false));
        b.scale = 1500;
        assert!(watch.observe(vec![a.clone(), b.clone()], false));
        b.width = 1600;
        assert!(watch.observe(vec![a.clone(), b.clone()], false));
        b.y = -100;
        assert!(watch.observe(vec![a.clone(), b.clone()], false));
        b.name = Some("replacement".into());
        assert!(watch.observe(vec![a.clone(), b.clone()], false));
        assert!(watch.observe(vec![a.clone()], false));
        assert!(watch.observe(vec![a, b], false));
    }

    #[test]
    fn wake_waits_for_usable_displays_and_refreshes_the_same_layout_once() {
        let mut watch = DisplayWatch::default();
        let snapshot = || vec![screen(0)];
        assert!(!watch.observe(snapshot(), false));
        assert!(!watch.observe(Vec::new(), true));
        assert!(!watch.observe(
            vec![Screen {
                height: 0,
                ..screen(0)
            }],
            false
        ));
        assert!(watch.observe(snapshot(), false));
        assert!(!watch.observe(snapshot(), false));
        assert!(watch.observe(snapshot(), true));
        assert!(!watch.observe(snapshot(), false));
    }
}
