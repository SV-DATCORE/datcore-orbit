//! Recovery after a DWM restart (dwm.exe crash, display driver update or reset).
//!
//! tao makes a transparent window see-through with a single `DwmEnableBlurBehindWindow` call when
//! the window is created, and that state lives inside dwm.exe. A new dwm.exe forgets it: the dock's
//! whole window (`POPOVER_SPACE` included) turned into an opaque black band at the bottom of every
//! screen after dwm.exe crashed in udwm.dll on 2026-12-04, and stayed black until Orbit restarted.
//! Only the owning process may set it again (from another process DWM answers E_INVALIDARG).
//! dwm.exe owns the "Dwm" class window (DWM Notification Window) and a new dwm.exe creates a new one,
//! so the fullscreen watcher looks it up every 500 ms and re-applies the transparency of every Orbit
//! window when it changes. DWM's timing counters are counted per caller and never showed the restart.

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DWM_BB_BLURREGION, DWM_BB_ENABLE, DWM_BLURBEHIND, DwmEnableBlurBehindWindow};
use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, RDW_ALLCHILDREN, RDW_FRAME, RDW_INVALIDATE, RedrawWindow};
use windows::Win32::UI::WindowsAndMessaging::FindWindowW;
use windows::core::w;

/// Housekeeping ticks (500 ms) after a new compositor shows up at which the transparency is re-applied.
/// Right after the restart DWM can still answer DWM_E_COMPOSITIONDISABLED (seen live: +0 s failed,
/// +0.5 s worked); the late ones cover a slow restart after a freeze.
const REAPPLY_AT: [u8; 7] = [0, 1, 2, 3, 6, 12, 20];

/// dwm.exe's own window, `None` while no compositor runs.
pub fn compositor_window() -> Option<isize> {
    unsafe { FindWindowW(w!("Dwm"), None) }.ok().map(|h| h.0 as isize)
}

/// Tells a new dwm.exe from the running one, from successive `compositor_window` samples.
#[derive(Default)]
pub struct RestartWatch {
    window: Option<isize>,
    /// Ticks since a new compositor showed up, while re-applies are still due.
    since: Option<u8>,
}

impl RestartWatch {
    /// True on the ticks the transparency must be re-applied.
    pub fn step(&mut self, window: Option<isize>) -> bool {
        if let Some(now) = window {
            if self.window.is_some_and(|old| old != now) {
                self.since = Some(0);
            }
            self.window = Some(now);
        }
        let Some(tick) = self.since else { return false };
        self.since = (tick < REAPPLY_AT[REAPPLY_AT.len() - 1]).then_some(tick + 1);
        REAPPLY_AT.contains(&tick)
    }
}

/// Makes a tao transparent window see-through again, with the same call tao makes at creation.
fn restore_transparency(hwnd: HWND) -> bool {
    unsafe {
        let region = CreateRectRgn(0, 0, -1, -1);
        let bb = DWM_BLURBEHIND { dwFlags: DWM_BB_ENABLE | DWM_BB_BLURREGION, fEnable: true.into(), hRgnBlur: region, fTransitionOnMaximized: false.into() };
        let ok = DwmEnableBlurBehindWindow(hwnd, &bb).is_ok();
        let _ = DeleteObject(region.into());
        let _ = RedrawWindow(Some(hwnd), None, None, RDW_INVALIDATE | RDW_FRAME | RDW_ALLCHILDREN);
        ok
    }
}

/// Re-applies the transparency of every Orbit window (all of them are created transparent).
pub fn recover(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let windows = handle.webview_windows();
        let fixed = windows.values().filter_map(|w| w.hwnd().ok()).filter(|raw| restore_transparency(HWND(raw.0))).count();
        eprintln!("[orbit] DWM restarted: transparency re-applied on {fixed} of {} windows", windows.len());
        super::exit_log(&format!("dwm restarted: transparency re-applied on {fixed} of {} windows", windows.len()));
    });
}

#[cfg(test)]
mod tests {
    use super::{REAPPLY_AT, RestartWatch};

    /// Indexes of the samples, all `window`, that asked for a re-apply.
    fn reapplies(w: &mut RestartWatch, window: Option<isize>, samples: usize) -> Vec<usize> {
        (0..samples).filter(|_| w.step(window)).collect()
    }

    #[test]
    fn the_same_compositor_is_never_a_restart() {
        let mut w = RestartWatch::default();
        assert!(reapplies(&mut w, Some(7), 50).is_empty());
    }

    #[test]
    fn a_new_compositor_re_applies_on_the_schedule() {
        let mut w = RestartWatch::default();
        w.step(Some(7));
        let expected: Vec<usize> = REAPPLY_AT.iter().map(|&t| t as usize).collect();
        assert_eq!(reapplies(&mut w, Some(9), 40), expected);
    }

    #[test]
    fn no_compositor_in_between_is_still_one_restart() {
        let mut w = RestartWatch::default();
        w.step(Some(7));
        assert!(reapplies(&mut w, None, 4).is_empty());
        assert_eq!(reapplies(&mut w, Some(9), 40).len(), REAPPLY_AT.len());
    }

    #[test]
    fn the_first_compositor_seen_is_not_a_restart() {
        let mut w = RestartWatch::default();
        assert!(!w.step(None));
        assert!(reapplies(&mut w, Some(3), 30).is_empty());
    }

    #[test]
    fn a_second_restart_starts_the_schedule_again() {
        let mut w = RestartWatch::default();
        w.step(Some(1));
        reapplies(&mut w, Some(2), 5);
        assert_eq!(reapplies(&mut w, Some(3), 40).len(), REAPPLY_AT.len());
    }
}
