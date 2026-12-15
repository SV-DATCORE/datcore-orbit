//! Each dock owns its timers. A game can slide one dock out without pausing
//! the edge checks, menus or animations on the other monitors.
use super::*;

#[derive(Default)]
enum Coverage {
    #[default]
    None,
    Screen(RECT),
    All,
}

impl Coverage {
    fn current(enabled: bool, desktop_only: bool) -> Self {
        if !enabled && !desktop_only {
            return Self::None;
        }
        let fg = foreground_info(unsafe { GetForegroundWindow() });
        if desktop_only && !desktop_in_front(fg.as_ref()) {
            return Self::All;
        }
        if enabled
            && let Some(fg) = fg
            && should_hide_for(Some(&fg), fg.monitor, d3d_fullscreen())
        {
            return Self::Screen(fg.monitor);
        }
        Self::None
    }

    fn covers(&self, hwnd: HWND) -> bool {
        match self {
            Self::All => true,
            Self::None => false,
            Self::Screen(screen) => monitor_rect_of(hwnd) == Some(*screen),
        }
    }
}

#[derive(Default)]
struct Peek {
    dwell: EdgeDwell,
    shown: bool,
    away: Option<Instant>,
}

impl Peek {
    fn update(
        &mut self,
        label: &str,
        hwnd: HWND,
        edge: DockEdge,
        now: Instant,
        delay: Duration,
    ) -> bool {
        let mut cursor = POINT::default();
        let (Some(monitor), Some(window), Ok(())) =
            (monitor_rect_of(hwnd), hwnd_rect(hwnd.0 as isize), unsafe {
                GetCursorPos(&mut cursor)
            })
        else {
            *self = Self::default();
            return false;
        };
        let span = if edge.vertical() {
            (window.top, window.bottom)
        } else {
            (window.left, window.right)
        };
        let at_edge = at_reveal_edge(cursor, monitor, span, edge);
        if !self.shown {
            self.shown = self
                .dwell
                .step(at_edge, any_mouse_button_down(), cursor, now);
        } else {
            let (rects, held) = hit_state_of(label);
            let near = if rects.is_empty() {
                near_edge(cursor, monitor, edge, 120)
            } else {
                near_any(cursor, &rects, AUTO_HIDE_MARGIN as i32)
                    || in_edge_gap(cursor, &rects, monitor, edge)
            };
            if held || at_edge || near {
                self.away = None;
            } else if now.duration_since(*self.away.get_or_insert(now)) >= delay {
                *self = Self::default();
            }
        }
        self.shown
    }
}

#[derive(Default)]
struct Dock {
    hwnd: isize,
    auto: AutoHide,
    peek: Peek,
    stale: StaleHold,
    slide_started: Option<Instant>,
    concealed: bool,
}

#[derive(Debug, PartialEq)]
enum Transition {
    Start,
    Conceal,
    Restore,
}

impl Dock {
    fn new(hwnd: isize, now: Instant) -> Self {
        let mut dock = Self {
            hwnd,
            ..Self::default()
        };
        dock.auto.stay_up_until(now + FIRST_SHOW_HOLD);
        dock
    }

    fn hidden(&self) -> bool {
        self.slide_started.is_some() || self.auto.is_hidden()
    }

    // Keep evaluating the current foreground during the slide. No blocking
    // wait, so Alt+Tab can cancel it and another dock can reveal immediately.
    fn fullscreen(&mut self, covered: bool, now: Instant) -> Option<Transition> {
        if !covered {
            self.slide_started.take()?;
            self.concealed = false;
            self.auto.settle();
            return Some(Transition::Restore);
        }
        let Some(start) = self.slide_started else {
            self.slide_started = Some(now);
            self.auto.away_since = None;
            self.stale = StaleHold::default();
            return Some(Transition::Start);
        };
        if !self.concealed && now.duration_since(start) >= SLIDE_OUT {
            self.concealed = true;
            return Some(Transition::Conceal);
        }
        None
    }

    fn broadcast(&self, app: &AppHandle, label: &str) {
        if label == "dock" {
            emit_hidden(app, self.slide_started.is_some(), self.auto.is_hidden());
        } else {
            let _ = app.emit("dock:autohide-extra", (label, self.hidden()));
        }
    }

    fn pause_capture(&self, label: &str, paused: bool) {
        if label == "dock" {
            graphics::set_paused(paused);
        } else {
            graphics::dxgi_capture::set_extra_paused(label, paused);
        }
    }
}

pub(super) struct Policy {
    pub edge: DockEdge,
    pub delay: Option<Duration>,
    pub dwell: bool,
    pub pinned: bool,
}

#[derive(Default)]
pub(super) struct VisibilityWatch {
    docks: HashMap<String, Dock>,
    coverage: Coverage,
    /// A foreground change arrived while an app menu was open: raise once it closes.
    raise_after_menu: bool,
}

impl VisibilityWatch {
    pub(super) fn foreground(&mut self, enabled: bool, desktop_only: bool) {
        self.coverage = Coverage::current(enabled, desktop_only);
    }

    pub(super) fn tick(
        &mut self,
        app: &AppHandle,
        main: &WebviewWindow,
        main_hwnd: HWND,
        policy: Policy,
        foreground_changed: bool,
        resync: bool,
    ) -> Duration {
        // An app shows its menu by taking the foreground. Raising the dock then would cover that menu.
        let foreground_changed = if super::super::tray_icons::menu_open() {
            self.raise_after_menu |= foreground_changed;
            false
        } else {
            foreground_changed || std::mem::take(&mut self.raise_after_menu)
        };
        let extras = extra_docks(app);
        self.docks
            .retain(|label, _| label == "dock" || extras.iter().any(|w| w.label() == label));
        let now = Instant::now();
        let mut poll = AUTO_HIDE_IDLE_POLL;
        let genie = super::super::genie::busy();
        let mut all_hidden = true;
        let mut entered_fullscreen = false;
        for window in std::iter::once(main).chain(extras.iter()) {
            let label = window.label();
            let primary = label == "dock";
            // A late first paint must not show a window we already considered concealed.
            if !primary && !OVERLAY_READY.lock().iter().any(|ready| ready == label) {
                continue;
            }
            let hwnd = if primary {
                main_hwnd
            } else if let Ok(raw) = window.hwnd() {
                HWND(raw.0)
            } else {
                continue;
            };
            let handle = hwnd.0 as isize;
            let dock = self
                .docks
                .entry(label.to_owned())
                .or_insert_with(|| Dock::new(handle, now));
            if dock.hwnd != handle {
                // Windows may reuse dock-1 after reconnecting a different display.
                *dock = Dock::new(handle, now);
            }
            let mut covered = self.coverage.covers(hwnd);
            if covered && policy.dwell && (dock.concealed || dock.peek.shown) {
                let was_peeking = dock.peek.shown;
                if dock.peek.update(
                    label,
                    hwnd,
                    policy.edge,
                    now,
                    policy.delay.unwrap_or(AUTO_HIDE_GRACE),
                ) {
                    covered = false;
                    if !was_peeking {
                        dock.auto = AutoHide::default();
                    }
                }
            } else {
                dock.peek = Peek::default();
            }

            let mut broadcast = resync;
            let mut raise = foreground_changed;
            match dock.fullscreen(covered, now) {
                Some(Transition::Start) => broadcast = true,
                Some(Transition::Conceal) => {
                    dock.pause_capture(label, true);
                    hide_overlay(window);
                    entered_fullscreen = true;
                    if primary {
                        OVERLAYS_HIDDEN.store(true, Ordering::SeqCst);
                        if let Some(toast) = app.get_webview_window("toast") {
                            hide_overlay(&toast);
                        }
                    }
                }
                Some(Transition::Restore) => {
                    if primary {
                        OVERLAYS_HIDDEN.store(false, Ordering::SeqCst);
                    }
                    dock.pause_capture(label, dock.auto.is_hidden());
                    raise = true;
                    broadcast = true;
                }
                None if !covered => {
                    let sample = if policy.delay.is_some() {
                        sample_auto_hide(label, hwnd, policy.edge, primary && !policy.pinned)
                    } else {
                        Some((AutoHideSample::default(), None, false))
                    };
                    if let Some((mut sample, move_to, near)) = sample {
                        if let Some(name) = move_to {
                            move_dock_to(app, name);
                        }
                        sample.hold |= genie && !dock.auto.is_hidden();
                        match dock.auto.step(policy.delay, sample, now) {
                            Some(AutoHideEffect::StartHide) => broadcast = true,
                            Some(AutoHideEffect::FinishHide) => dock.pause_capture(label, true),
                            Some(AutoHideEffect::Reveal) => {
                                dock.pause_capture(label, false);
                                raise = true;
                                broadcast = true;
                            }
                            None => {}
                        }
                        if near || matches!(dock.auto.phase, AutoHidePhase::Leaving(_)) {
                            poll = AUTO_HIDE_POLL;
                        }
                    }
                    if dock.stale.step(hold_is_idle(label, hwnd), now) {
                        let _ = app.emit("dock:release-holds", label);
                    }
                }
                None => {}
            }
            if raise && !covered {
                if primary {
                    show_overlays(main, app.get_webview_window("toast").as_ref());
                } else {
                    show_no_activate(window);
                }
            }
            if broadcast {
                dock.broadcast(app, label);
            }
            if resync && !primary {
                // The user may have enabled live glass after this dock slid away.
                dock.pause_capture(
                    label,
                    dock.concealed || matches!(dock.auto.phase, AutoHidePhase::Hidden),
                );
            }
            all_hidden &= dock.hidden();
        }
        if entered_fullscreen && all_hidden {
            memory::request_trim(Duration::from_secs(3));
        }
        super::super::telemetry::set_dock_hidden(all_hidden);
        memory::set_docks_hidden(all_hidden);
        poll
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use AutoHideEffect::{Reveal, StartHide};
    use Transition::{Conceal, Restore, Start};

    #[test]
    fn secondary_dock_remains_usable_during_and_after_a_fullscreen_slide() {
        let mut main = Dock::default();
        let mut secondary = Dock::default();
        let t = Instant::now();
        let ms = Duration::from_millis;
        let delay = Some(ms(100));
        let away = AutoHideSample {
            away: true,
            ..Default::default()
        };
        let edge = AutoHideSample {
            at_edge: true,
            ..Default::default()
        };
        assert_eq!(main.fullscreen(true, t), Some(Start));
        assert_eq!(secondary.auto.step(delay, away, t), None);
        assert_eq!(
            secondary.auto.step(delay, away, t + ms(100)),
            Some(StartHide)
        );
        assert_eq!(secondary.auto.step(delay, edge, t + ms(120)), Some(Reveal));
        assert!(main.hidden() && !secondary.hidden());
        assert_eq!(main.fullscreen(true, t + SLIDE_OUT), Some(Conceal));
        assert_eq!(secondary.auto.step(delay, away, t + ms(350)), None);
        assert_eq!(
            secondary.auto.step(delay, away, t + ms(450)),
            Some(StartHide)
        );
        assert_eq!(main.fullscreen(false, t + ms(480)), Some(Restore));
        assert!(!main.hidden() && secondary.hidden());
        assert_eq!(secondary.auto.step(delay, edge, t + ms(500)), Some(Reveal));
    }

    #[test]
    fn alt_tab_cancels_a_pending_hide_and_never_reveals_an_auto_hidden_bar() {
        let mut dock = Dock::default();
        let t = Instant::now();
        assert_eq!(dock.fullscreen(true, t), Some(Start));
        assert_eq!(dock.fullscreen(false, t + SLIDE_OUT / 2), Some(Restore));
        assert_eq!(dock.fullscreen(false, t + SLIDE_OUT), None);
        assert!(!dock.hidden() && !dock.concealed);
        let away = AutoHideSample {
            away: true,
            ..Default::default()
        };
        dock.auto.step(Some(AUTO_HIDE_GRACE), away, t + SLIDE_OUT);
        let start = t + SLIDE_OUT + AUTO_HIDE_GRACE;
        assert_eq!(
            dock.auto.step(Some(AUTO_HIDE_GRACE), away, start),
            Some(StartHide)
        );
        assert_eq!(dock.fullscreen(true, start), Some(Start));
        assert_eq!(dock.fullscreen(true, start + SLIDE_OUT), Some(Conceal));
        assert_eq!(dock.fullscreen(true, start + SLIDE_OUT * 2), None);
        assert_eq!(dock.fullscreen(false, start + SLIDE_OUT * 3), Some(Restore));
        assert!(dock.hidden() && !dock.concealed);
    }
}
