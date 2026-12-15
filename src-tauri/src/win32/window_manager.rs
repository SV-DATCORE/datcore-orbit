//! Dock geometry, top/bottom edge snapping, fullscreen auto-hide and cursor hit-testing for the
//! transparent overlay windows (dock + toast).
//!
//! The dock window spans 96% of the monitor work-area width and is taller than the visible pill so
//! popovers / context menus can render inside it. Every pixel that is not an interactive region is
//! click-through: a 30 Hz thread compares the cursor with the rectangles each webview reports and
//! toggles `set_ignore_cursor_events` only when the answer changes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, CreateRectRgn, DeleteObject, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, MONITORINFO, MONITORINFOEXW,
    MonitorFromPoint, MonitorFromWindow, SetWindowRgn,
};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Shell::{
    QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetClientRect, GetCursorPos, SetCursorPos, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, IsWindow,
    GWL_EXSTYLE, GWL_STYLE, GetWindowLongPtrW, HWND_TOPMOST, IsZoomed, LWA_ALPHA, SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos, ShowWindow, WS_CAPTION, WS_THICKFRAME, WS_EX_APPWINDOW, WS_EX_LAYERED,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, SWP_FRAMECHANGED, SWP_NOZORDER, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU,
    CallWindowProcW, DefWindowProcW, GWLP_WNDPROC, WM_NCACTIVATE, WM_NCDESTROY, WNDPROC,
};

use super::{appbar, from_wide, memory, taskbar};
use crate::AppState;

mod displays;
mod visibility;
pub(crate) use displays::request_display_refresh;
use crate::graphics;
use crate::i18n::{Lang, Text, tr};

/// Logical px reserved above (bottom dock) or below (top dock) the pill for popovers & menus.
pub const POPOVER_SPACE: f64 = 470.0;
pub const EDGE_MARGIN: f64 = 10.0;
pub const TOAST_GAP: f64 = 12.0;
pub const TOAST_WIDTH: f64 = 440.0;
pub const TOAST_HEIGHT: f64 = 380.0;
pub const MAX_WIDTH_RATIO: f64 = 0.96;
/// Widest vertical dock column (large size: as thick as the 70 px bar) plus room for the hover lift, logical px.
pub const VERTICAL_THICKNESS: f64 = 80.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DockEdge {
    Bottom,
    Top,
    Left,
    Right,
}

impl DockEdge {
    pub fn parse(s: &str) -> DockEdge {
        match s {
            "top" => DockEdge::Top,
            "left" => DockEdge::Left,
            "right" => DockEdge::Right,
            _ => DockEdge::Bottom,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            DockEdge::Bottom => "bottom",
            DockEdge::Top => "top",
            DockEdge::Left => "left",
            DockEdge::Right => "right",
        }
    }
    /// Left / right: the dock is a vertical column, like a taskbar docked to a side.
    pub fn vertical(self) -> bool {
        matches!(self, DockEdge::Left | DockEdge::Right)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockLayout {
    pub position: &'static str,
    pub dock_height: f64,
    pub popover_space: f64,
    pub edge_margin: f64,
    pub scale_factor: f64,
    pub monitor_name: Option<String>,
}

/// Physical-pixel rectangle (monitor bounds or a window placement).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Dock window placement: centered, 96% of the work-area width, flush with the chosen edge and
/// tall enough for the pill plus its popover space. `margin` is the pill's distance from the edge (logical px).
pub fn dock_geometry(monitor: MonitorRect, work_width: u32, scale: f64, dock_height: f64, margin: f64, edge: DockEdge) -> MonitorRect {
    if edge.vertical() {
        // A column 96 % of the monitor height, flush with its side; flyouts open toward the centre.
        let width = ((POPOVER_SPACE + VERTICAL_THICKNESS + margin) * scale).round();
        let height = (monitor.height as f64 * MAX_WIDTH_RATIO).round();
        let x = match edge {
            DockEdge::Left => monitor.x as f64,
            _ => monitor.x as f64 + monitor.width as f64 - width,
        };
        let y = monitor.y as f64 + (monitor.height as f64 - height) / 2.0;
        return MonitorRect { x: x.round() as i32, y: y.round() as i32, width: width as u32, height: height as u32 };
    }
    let width = (work_width as f64 * MAX_WIDTH_RATIO).round();
    let height = ((POPOVER_SPACE + dock_height + margin) * scale).round();
    let x = monitor.x as f64 + (monitor.width as f64 - width) / 2.0;
    let y = match edge {
        DockEdge::Top => monitor.y as f64,
        _ => monitor.y as f64 + monitor.height as f64 - height,
    };
    MonitorRect { x: x.round() as i32, y: y.round() as i32, width: width as u32, height: height as u32 }
}

/// « Pleine largeur »: a top / bottom dock window spans the whole monitor width so its bar reaches both sides.
pub fn full_span(g: MonitorRect, monitor: MonitorRect, full: bool) -> MonitorRect {
    if full { MonitorRect { x: monitor.x, width: monitor.width, ..g } } else { g }
}

/// Toast window placement:`TOAST_GAP` above a bottom dock (toasts stack upward) or below a top
/// dock (toasts stack downward). `margin` is the dock's distance from its edge.
pub fn toast_geometry(monitor: MonitorRect, scale: f64, dock_height: f64, margin: f64, edge: DockEdge) -> MonitorRect {
    let width = (TOAST_WIDTH * scale).round();
    let height = (TOAST_HEIGHT * scale).round();
    let pill_extent = (margin + dock_height + TOAST_GAP) * scale;
    if edge.vertical() {
        // Bottom corner beside the column (toasts stack upward).
        let beside = (margin + VERTICAL_THICKNESS + TOAST_GAP) * scale;
        let x = match edge {
            DockEdge::Left => monitor.x as f64 + beside,
            _ => monitor.x as f64 + monitor.width as f64 - beside - width,
        };
        let y = monitor.y as f64 + monitor.height as f64 - EDGE_MARGIN * scale - height;
        return MonitorRect { x: x.round() as i32, y: y.round() as i32, width: width as u32, height: height as u32 };
    }
    let x = monitor.x as f64 + (monitor.width as f64 - width) / 2.0;
    let y = match edge {
        DockEdge::Top => monitor.y as f64 + pill_extent,
        _ => monitor.y as f64 + monitor.height as f64 - pill_extent - height,
    };
    MonitorRect { x: x.round() as i32, y: y.round() as i32, width: width as u32, height: height as u32 }
}

/// Edge a vertical drag snaps to: the half of the monitor the cursor is released in.
pub fn edge_for_cursor(cursor_y: f64, monitor: MonitorRect) -> DockEdge {
    if cursor_y < monitor.y as f64 + monitor.height as f64 / 2.0 { DockEdge::Top } else { DockEdge::Bottom }
}

fn pick_monitor(app: &AppHandle, monitors: &[Monitor], preferred: Option<&str>) -> Option<Monitor> {
    if let Some(name) = preferred {
        if let Some(m) = monitors.iter().find(|m| m.name().map(|n| n == name).unwrap_or(false)) {
            return Some(m.clone());
        }
    }
    app.primary_monitor().ok().flatten().or_else(|| monitors.first().cloned())
}

/// Position dock + toast windows for the current settings. Returns the layout sent to webviews.
pub fn layout_windows(app: &AppHandle) -> Option<DockLayout> {
    let state = app.state::<AppState>();
    let settings = state.settings.read().clone();
    // Use one enumeration for the whole layout. A failed second read used to destroy every extra dock.
    let mut monitors = app.available_monitors().ok()?;
    if monitors.is_empty() || monitors.iter().any(|m| m.size().width == 0 || m.size().height == 0 || m.scale_factor() <= 0.0) {
        return None;
    }
    let monitor = pick_monitor(app, &monitors, settings.monitor.as_deref())?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let mon_pos = monitor.position();
    let mon_size = monitor.size();
    let edge = DockEdge::parse(&settings.position);
    let dock_h = settings.dock_height();
    let margin = settings.edge_offset();

    let monitor_rect = MonitorRect { x: mon_pos.x, y: mon_pos.y, width: mon_size.width, height: mon_size.height };

    if let Some(dock) = app.get_webview_window("dock") {
        place(&dock, full_span(dock_geometry(monitor_rect, work.size.width, scale, dock_h, margin, edge), monitor_rect, settings.full_bar()));
    }

    let mut bands = vec![appbar::Band::new(monitor_rect, edge, reserved_thickness(dock_h, margin, edge), scale)];
    monitors.retain(|m| settings.dock_all_monitors && m.position() != monitor.position());
    monitors.sort_by(|a, b| {
        (a.name(), a.position().x, a.position().y).cmp(&(b.name(), b.position().x, b.position().y))
    });
    bands.extend(sync_extra_docks(app, &settings, &monitors, edge, dock_h));
    if !app.state::<AppState>().is_session_shell() {
        appbar::set_bands(if settings.reserves_space() { bands } else { Vec::new() });
    }

    if let Some(toast) = app.get_webview_window("toast") {
        place(&toast, toast_geometry(monitor_rect, scale, dock_h, margin, edge));
    }

    Some(DockLayout {
        position: edge.as_str(),
        dock_height: dock_h,
        popover_space: POPOVER_SPACE,
        edge_margin: margin,
        scale_factor: scale,
        monitor_name: monitor.name().cloned(),
    })
}

/// The main dock is "dock"; « Dock sur tous les écrans » adds "dock-1", "dock-2"… one per other monitor.
pub fn is_dock_label(label: &str) -> bool {
    label == "dock" || label.starts_with("dock-")
}

/// The extra docks that exist right now.
pub fn extra_docks(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows().into_iter().filter(|(l, _)| l.starts_with("dock-")).map(|(_, w)| w).collect()
}

/// Send an event to every dock (main + extra).
pub fn emit_to_docks<S: serde::Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    for label in app.webview_windows().into_keys().filter(|l| is_dock_label(l)) {
        let _ = app.emit_to(label.as_str(), event, payload.clone());
    }
}

static EXTRA_BUILDING: Lazy<Mutex<Vec<String>>> = Lazy::new(|| Mutex::new(Vec::new()));

/// Extra docks have independent auto-hide and fullscreen state on their own monitor.
fn sync_extra_docks(app: &AppHandle, settings: &crate::storage::settings::Settings, others: &[Monitor], edge: DockEdge, dock_h: f64) -> Vec<appbar::Band> {
    for window in extra_docks(app) {
        let index: usize = window.label()[5..].parse().unwrap_or(usize::MAX);
        if index == 0 || index > others.len() {
            HIT_REGIONS.lock().remove(window.label());
            OVERLAY_READY.lock().retain(|l| l != window.label());
            let _ = window.destroy();
        }
    }
    let mut bands = Vec::new();
    for (i, monitor) in others.iter().enumerate() {
        let label = format!("dock-{}", i + 1);
        let rect = MonitorRect { x: monitor.position().x, y: monitor.position().y, width: monitor.size().width, height: monitor.size().height };
        let margin = settings.edge_offset();
        let g = full_span(dock_geometry(rect, monitor.work_area().size.width, monitor.scale_factor(), dock_h, margin, edge), rect, settings.full_bar());
        bands.push(appbar::Band::new(rect, edge, reserved_thickness(dock_h, margin, edge), monitor.scale_factor()));
        if let Some(window) = app.get_webview_window(&label) {
            place(&window, g);
            continue;
        }
        {
            let mut building = EXTRA_BUILDING.lock();
            if building.contains(&label) {
                continue;
            }
            building.push(label.clone());
        }
        // Built off the main thread: `build()` waits on the event loop, which may be the caller.
        let app = app.clone();
        std::thread::spawn(move || {
            let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html?window=dock&extra=1".into()))
                .title("Orbit")
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .shadow(false)
                .resizable(false)
                .maximizable(false)
                .focused(false)
                .visible(false);
            if let Some(args) = shared_browser_args(&app) {
                builder = builder.additional_browser_args(&args);
            }
            if let Ok(window) = builder.build() {
                place(&window, g);
                prepare_overlay(&window);
            }
            EXTRA_BUILDING.lock().retain(|l| *l != label);
        });
    }
    bands
}

/// Physical px within which an overlay keeps its place: a relayout (toast built, overlay ready, settings saved) often
/// asks for the rect the window already has, and tao re-sizes and invalidates the window on every call, a visible
/// blink of the transparent dock.
const LAYOUT_DEADBAND: i32 = 2;

/// Is `target` within `LAYOUT_DEADBAND` of where the window is (position and size)?
fn same_place(current: MonitorRect, target: MonitorRect) -> bool {
    let close = |a: i64, b: i64| (a - b).abs() < LAYOUT_DEADBAND as i64;
    close(current.x.into(), target.x.into())
        && close(current.y.into(), target.y.into())
        && close(current.width.into(), target.width.into())
        && close(current.height.into(), target.height.into())
}

/// Move / resize an overlay, unless it already sits there (`LAYOUT_DEADBAND`).
fn place(window: &WebviewWindow, g: MonitorRect) {
    if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
        if same_place(MonitorRect { x: pos.x, y: pos.y, width: size.width, height: size.height }, g) {
            return;
        }
    }
    // Move first: landing on a monitor with another scale makes tao rescale the window (WM_DPICHANGED), so a size
    // set before the move came out 1.25x / 0.8x on mixed-DPI setups. The second move corrects the suggested rect.
    let _ = window.set_position(PhysicalPosition::new(g.x, g.y));
    let _ = window.set_size(PhysicalSize::new(g.width, g.height));
    let _ = window.set_position(PhysicalPosition::new(g.x, g.y));
}

/// A left / right dock is this much thicker than the horizontal bar (`SIDE_SCALE` in DockContainer.tsx).
const SIDE_SCALE: f64 = 1.25;
/// Most a reserved band may take, logical px: the bar (large + 48 px offset fits), never the popover space.
const MAX_RESERVED: f64 = 120.0;

/// Logical px « Réserver l'espace » takes off the work area at the docked edge: the bar plus its offset.
pub fn reserved_thickness(dock_height: f64, margin: f64, edge: DockEdge) -> f64 {
    let bar = if edge.vertical() { dock_height * SIDE_SCALE } else { dock_height };
    (bar + margin).clamp(0.0, MAX_RESERVED)
}

/// Re-layout and broadcast `dock:position-changed` + `dock:layout`.
pub fn relayout_and_broadcast(app: &AppHandle) {
    if let Some(layout) = layout_windows(app) {
        let _ = app.emit("dock:position-changed", layout.position);
        let _ = app.emit("dock:layout", &layout);
    } else {
        // The monitor may disappear between detection and placement.
        request_display_refresh();
    }
}

/// Called when a vertical dock drag ends: pick the monitor under the cursor and the nearest edge.
pub fn snap_to_cursor(app: &AppHandle) -> Option<DockEdge> {
    let cursor = app.cursor_position().ok()?;
    let monitor = app.monitor_from_point(cursor.x, cursor.y).ok().flatten()?;
    let rect = MonitorRect { x: monitor.position().x, y: monitor.position().y, width: monitor.size().width, height: monitor.size().height };
    let edge = edge_for_cursor(cursor.y, rect);
    {
        let state = app.state::<AppState>();
        let mut settings = state.settings.write();
        settings.position = edge.as_str().to_string();
        settings.monitor = monitor.name().cloned();
        let _ = settings.save(&state.db);
    }
    relayout_and_broadcast(app);
    Some(edge)
}

// ---------------------------------------------------------------------------------------------
// Lazy modal windows (picker / settings)
// ---------------------------------------------------------------------------------------------

/// Logical size and localized title of a lazily created modal window.
pub fn modal_spec(label: &str, lang: Lang) -> Option<(f64, f64, &'static str)> {
    match label {
        "picker" => Some((920.0, 640.0, tr(lang, Text::PickerTitle))),
        "settings" => Some((1000.0, 680.0, tr(lang, Text::SettingsTitle))),
        // The Setup Wizard's copy is English by design (it previews the language picked on slide 1).
        "setup" => Some((760.0, 640.0, "Orbit Setup")),
        // Music tile detached from the dock (« Détacher »): dragged anywhere, position kept by the page.
        "mini-player" => Some((330.0, 60.0, "Orbit Music")),
        _ => None,
    }
}

/// App URL of a modal window; `tab` (settings only) is restricted to a plain identifier.
pub fn modal_url(label: &str, tab: Option<&str>) -> String {
    let mut url = format!("index.html?window={label}");
    if let Some(tab) = tab.filter(|t| !t.is_empty() && t.len() <= 32 && t.chars().all(|c| c.is_ascii_alphanumeric())) {
        url.push_str("&tab=");
        url.push_str(tab);
    }
    url
}

/// WebView2 refuses to create a webview whose browser arguments differ from the ones its
/// user-data folder was first opened with, so runtime-created windows reuse the dock's verbatim.
fn shared_browser_args(app: &AppHandle) -> Option<String> {
    app.config().app.windows.iter().find_map(|w| w.additional_browser_args.clone())
}

fn center_and_show(app: &AppHandle, window: &WebviewWindow) {
    let preferred = app.state::<AppState>().settings.read().monitor.clone();
    if let Some(monitor) = pick_monitor(app, &app.available_monitors().unwrap_or_default(), preferred.as_deref()) {
        if let Ok(size) = window.outer_size() {
            let work = monitor.work_area();
            let x = work.position.x as f64 + (work.size.width as f64 - size.width as f64) / 2.0;
            let y = work.position.y as f64 + (work.size.height as f64 - size.height as f64) / 2.0;
            let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
        }
    }
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Show the picker / settings window, creating it on demand. Neither window exists while closed:
/// each WebView2 instance costs tens of MB, so they are destroyed on close (`close_modal`) and
/// only `dock` + `toast` stay resident.
///
/// Must not be called from a synchronous command: creating a window from the IPC thread
/// deadlocks on Windows. Async commands and the main thread (tray menu) are fine.
pub fn open_modal(app: &AppHandle, label: &str, tab: Option<&str>) -> Result<(), String> {
    let lang = Lang::parse(&app.state::<AppState>().settings.read().language);
    let (width, height, title) = modal_spec(label, lang).ok_or_else(|| format!("window '{label}' cannot be opened"))?;
    if let Some(window) = app.get_webview_window(label) {
        if let Some(tab) = tab {
            let _ = app.emit_to(label, "settings:navigate", tab);
        }
        center_and_show(app, &window);
        return Ok(());
    }
    // Two calls racing here (a dock reload re-opening the mini player while a click opens it) both saw
    // no window and built one each: the second became an orphan stuck on screen. One build per label.
    static BUILDING: Lazy<Mutex<Vec<String>>> = Lazy::new(|| Mutex::new(Vec::new()));
    {
        let mut building = BUILDING.lock();
        if building.iter().any(|l| l == label) {
            return Ok(());
        }
        building.push(label.to_string());
    }
    let result = build_modal(app, label, tab, width, height, title);
    BUILDING.lock().retain(|l| l != label);
    result
}

fn build_modal(app: &AppHandle, label: &str, tab: Option<&str>, width: f64, height: f64, title: &str) -> Result<(), String> {
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(modal_url(label, tab).into()))
        .title(title)
        .inner_size(width, height)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .visible(false);
    if let Some(args) = shared_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    let window = builder.build().map_err(|e| format!("could not create the {label} window: {e}"))?;
    if label == "settings" {
        track_panel(&window.as_ref().window());
    }
    center_and_show(app, &window);
    Ok(())
}

/// Destroy a modal window (its webview and renderer go with it).
pub fn close_modal(app: &AppHandle, label: &str) -> Result<(), String> {
    if modal_spec(label, Lang::Fr).is_none() {
        return Err(format!("window '{label}' cannot be closed"));
    }
    match app.get_webview_window(label) {
        Some(window) => window.destroy().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// Toast overlay (lazy)
//
// The toast window costs a whole WebView2 renderer, and it is empty almost all the time. It is
// created by the first toast and destroyed by its page once the last card faded (`toast_idle`).
// Toasts pushed before its page listens wait in `pending`; the page takes them (`toast_take_pending`)
// right after its listener is registered, so none is lost to the cold start.
// ---------------------------------------------------------------------------------------------

struct ToastSlot {
    pending: Vec<serde_json::Value>,
    /// The page listens for `toast:push`: emit directly.
    live: bool,
}

static TOAST: Lazy<Mutex<ToastSlot>> = Lazy::new(|| Mutex::new(ToastSlot { pending: Vec::new(), live: false }));
/// Overlays are hidden behind a fullscreen app: a toast window created now stays hidden too.
static OVERLAYS_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Show a toast (any thread). Creates the toast window when there is none.
/// The dock is hidden behind a fullscreen app (not just slid away by auto-hide).
pub fn overlays_hidden() -> bool {
    OVERLAYS_HIDDEN.load(Ordering::SeqCst)
}

/// The pointer is on an Orbit window's interactive area, or one holds a flyout / menu / text field open.
pub fn dock_in_use() -> bool {
    HIT_REGIONS.lock().values().any(|e| e.hold || e.interactive == Some(true))
}

pub fn push_toast(app: &AppHandle, spec: serde_json::Value) {
    {
        let mut slot = TOAST.lock();
        if slot.live {
            let _ = app.emit("toast:push", spec);
            return;
        }
        slot.pending.push(spec);
    }
    let h = app.clone();
    // Creating a window from the IPC thread deadlocks on Windows: always from the main thread.
    let _ = app.run_on_main_thread(move || build_toast_window(&h));
}

fn build_toast_window(app: &AppHandle) {
    // Still there (closing): `on_toast_destroyed` rebuilds it for the pending toasts.
    if app.get_webview_window("toast").is_some() {
        return;
    }
    let mut builder = WebviewWindowBuilder::new(app, "toast", WebviewUrl::App("index.html?window=toast".into()))
        .title("Orbit notifications")
        .inner_size(440.0, 380.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focused(false)
        .visible(false);
    if let Some(args) = shared_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    match builder.build() {
        Ok(window) => {
            layout_windows(app);
            prepare_overlay(&window);
        }
        Err(err) => eprintln!("[orbit] could not create the toast window: {err}"),
    }
}

/// The toast page registered its `toast:push` listener: hand it what arrived meanwhile.
pub fn toast_take_pending() -> Vec<serde_json::Value> {
    let mut slot = TOAST.lock();
    slot.live = true;
    std::mem::take(&mut slot.pending)
}

/// The last toast faded: destroy the window, unless a toast is waiting for it.
pub fn toast_idle(app: &AppHandle) {
    {
        let mut slot = TOAST.lock();
        if !slot.pending.is_empty() {
            return;
        }
        slot.live = false;
    }
    if let Some(window) = app.get_webview_window("toast") {
        let _ = window.destroy();
    }
}

/// The toast window is gone: forget its state, return its memory, rebuild it for toasts pushed meanwhile.
pub fn on_toast_destroyed(app: &AppHandle) {
    OVERLAY_READY.lock().retain(|l| l != "toast");
    HIT_REGIONS.lock().remove("toast");
    memory::request_trim(memory::WINDOW_CLOSE_TRIM_DELAY);
    let again = {
        let mut slot = TOAST.lock();
        slot.live = false;
        !slot.pending.is_empty()
    };
    if again {
        build_toast_window(app);
    }
}

/// Settings is clear glass over the desktop: the region behind it (screen-space physical px) is captured for its
/// page (`glass://capture?panel=1`), live, or one still per placement with « Visible dans les captures » so the
/// window shows in screenshots.
pub fn track_panel(window: &tauri::Window) {
    let (Ok(pos), Ok(size), Ok(raw)) = (window.inner_position(), window.inner_size(), window.hwnd()) else { return };
    let rect = RECT { left: pos.x, top: pos.y, right: pos.x + size.width as i32, bottom: pos.y + size.height as i32 };
    graphics::set_panel(raw.0 as isize, Some(rect));
}

/// The dock's Start menu is glass too: while it is open, the desktop behind its card (`rect`, CSS px in a
/// page `css_width` wide) is captured as the panel region. Settings owns that region while it exists, so
/// the menu neither takes nor frees it then (it keeps its frosted fallback). `None` = the menu closed.
pub fn set_menu_backdrop(app: &AppHandle, rect: Option<[f64; 4]>, css_width: f64) {
    if app.get_webview_window("settings").is_some() {
        return;
    }
    let Some(r) = rect else {
        graphics::set_panel(0, None);
        return;
    };
    let Some(hwnd) = app.get_webview_window("dock").and_then(|d| d.hwnd().ok()).map(|h| h.0 as isize) else { return };
    let Some((origin, scale)) = client_mapping(hwnd, css_width) else { return };
    let screen = RECT {
        left: (origin.x as f64 + r[0] * scale).round() as i32,
        top: (origin.y as f64 + r[1] * scale).round() as i32,
        right: (origin.x as f64 + (r[0] + r[2]) * scale).round() as i32,
        bottom: (origin.y as f64 + (r[1] + r[3]) * scale).round() as i32,
    };
    if screen.right > screen.left && screen.bottom > screen.top {
        graphics::set_panel(hwnd, Some(screen));
    }
}

/// Bookkeeping once a modal window is gone: forget its hit regions and return its memory.
pub fn on_modal_destroyed(label: &str) {
    if label == "settings" {
        graphics::set_panel(0, None);
    }
    HIT_REGIONS.lock().remove(label);
    super::telemetry::set_demand(label, false, 0);
    memory::request_trim(memory::WINDOW_CLOSE_TRIM_DELAY);
}

// ---------------------------------------------------------------------------------------------
// Click-through hit testing
// ---------------------------------------------------------------------------------------------

/// Rect in CSS px relative to the webview's top-left: [x, y, w, h].
pub type HitRect = [f64; 4];

/// Physical px added around every interactive rect: no dead strip at an element's edge.
const HIT_PAD: f64 = 8.0;

struct HitEntry {
    /// Cached on registration (main thread). Calling `window.hwnd()` from the hit-test thread
    /// would round-trip through the event loop.
    hwnd: isize,
    rects: Vec<HitRect>,
    capture_all: bool,
    /// `window.innerWidth` when the rects were measured: CSS px -> physical px from the real client width.
    css_width: f64,
    /// A flyout / menu / preview is open or a text field has focus: auto-hide must wait.
    hold: bool,
    interactive: Option<bool>,
    /// Last moment the page held the dock or captured the whole window (`hold` / `capture_all`).
    held_at: Option<Instant>,
    /// The window region last applied (`dock_shape`): `Some(None)` = whole window, `None` = never set.
    shape: Option<Option<RECT>>,
}

static HIT_REGIONS: Lazy<Mutex<HashMap<String, HitEntry>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static HIT_THREAD_STARTED: AtomicBool = AtomicBool::new(false);

pub fn set_hit_regions(window: WebviewWindow, rects: Vec<HitRect>, capture_all: bool, hold: bool, css_width: f64) {
    let label = window.label().to_string();
    let hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    // A flyout / menu just opened: give it the whole window now, not on the next hit-test tick (up to 100 ms of
    // a clipped card).
    let mut unshape = 0;
    {
        let mut map = HIT_REGIONS.lock();
        match map.get_mut(&label) {
            Some(entry) => {
                entry.rects = rects;
                entry.capture_all = capture_all;
                entry.css_width = css_width;
                entry.hold = hold;
                if hwnd != 0 {
                    entry.hwnd = hwnd;
                }
                if hold || capture_all {
                    entry.held_at = Some(Instant::now());
                    if entry.shape.is_some_and(|s| s.is_some()) {
                        entry.shape = Some(None);
                        unshape = entry.hwnd;
                    }
                }
            }
            None => {
                let held_at = (hold || capture_all).then(Instant::now);
                map.insert(label, HitEntry { hwnd, rects, capture_all, css_width, hold, interactive: None, held_at, shape: None });
            }
        }
    }
    if unshape != 0 {
        set_window_shape(HWND(unshape as *mut core::ffi::c_void), None);
    }
}

fn hwnd_rect(hwnd: isize) -> Option<RECT> {
    if hwnd == 0 {
        return None;
    }
    let mut rect = RECT::default();
    unsafe { GetWindowRect(HWND(hwnd as *mut core::ffi::c_void), &mut rect).ok()? };
    Some(rect)
}

/// The dock's interactive rects in screen coordinates, and whether the dock asks to stay open
/// (open flyout, menu, drag, focused text field; whole-window capture counts as a hold).
fn dock_hit_state() -> (Vec<RECT>, bool) {
    hit_state_of("dock")
}

fn hit_state_of(label: &str) -> (Vec<RECT>, bool) {
    let map = HIT_REGIONS.lock();
    let Some(entry) = map.get(label) else { return (Vec::new(), false) };
    let hold = entry.hold || entry.capture_all;
    let Some((origin, scale)) = client_mapping(entry.hwnd, entry.css_width) else { return (Vec::new(), hold) };
    (entry.rects.iter().map(|r| screen_rect(r, origin, scale)).collect(), hold)
}

/// Screen position of the window's client area and physical px per CSS px, measured from the
/// client width rather than trusting the webview's devicePixelRatio.
pub(crate) fn client_mapping(hwnd: isize, css_width: f64) -> Option<(POINT, f64)> {
    if hwnd == 0 {
        return None;
    }
    let h = HWND(hwnd as *mut core::ffi::c_void);
    let mut client = RECT::default();
    let mut origin = POINT::default();
    unsafe {
        GetClientRect(h, &mut client).ok()?;
        if !ClientToScreen(h, &mut origin).as_bool() {
            return None;
        }
    }
    let scale = if css_width > 0.0 && client.right > 0 { client.right as f64 / css_width } else { 1.0 };
    Some((origin, scale))
}

/// A CSS-px rect on screen, padded by `HIT_PAD`.
fn screen_rect(r: &HitRect, origin: POINT, scale: f64) -> RECT {
    RECT {
        left: (origin.x as f64 + r[0] * scale - HIT_PAD).floor() as i32,
        top: (origin.y as f64 + r[1] * scale - HIT_PAD).floor() as i32,
        right: (origin.x as f64 + (r[0] + r[2]) * scale + HIT_PAD).ceil() as i32,
        bottom: (origin.y as f64 + (r[1] + r[3]) * scale + HIT_PAD).ceil() as i32,
    }
}

fn contains(r: &RECT, p: POINT) -> bool {
    p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom
}

/// Cursor farther than this (physical px) from every interactive rect: the pointer cannot reach one
/// before the next slow tick, so hit testing and auto-hide poll at their idle rate.
const POLL_NEAR_PX: i32 = 240;
const HIT_TEST_EVERY: Duration = Duration::from_millis(33);
const HIT_TEST_IDLE_EVERY: Duration = Duration::from_millis(100);

/// One hit-test pass. Returns whether the cursor is near an interactive rect (fast polling).
fn hit_test_tick() -> bool {
    let mut cursor = POINT::default();
    if unsafe { GetCursorPos(&mut cursor) }.is_err() {
        return false;
    }
    let mut near = false;
    let now = Instant::now();
    // Decide under the lock, act after releasing it: the Tauri call dispatches to the main
    // thread, which may itself be waiting for this lock inside `set_hit_regions`.
    // (hwnd, interactive, the cursor just crossed in or out, a new window shape to apply)
    let mut states: Vec<(isize, bool, bool, Option<Option<RECT>>)> = Vec::new();
    {
        let mut map = HIT_REGIONS.lock();
        for (label, entry) in map.iter_mut() {
            let mapping = client_mapping(entry.hwnd, entry.css_width);
            let rects: Vec<RECT> = mapping.map(|(origin, scale)| entry.rects.iter().map(|r| screen_rect(r, origin, scale)).collect()).unwrap_or_default();
            let interactive = if entry.capture_all {
                true
            } else {
                near |= near_any(cursor, &rects, POLL_NEAR_PX);
                rects.iter().any(|r| contains(r, cursor))
            };
            near |= interactive;
            let crossed = crossed_edge(entry.interactive, interactive);
            entry.interactive = Some(interactive);
            let mut reshape = None;
            if is_dock_label(label) {
                if entry.hold || entry.capture_all {
                    entry.held_at = Some(now);
                }
                let open = entry.held_at.is_some_and(|t| now.duration_since(t) < SHAPE_LINGER);
                let wanted = match (open, mapping, hwnd_rect(entry.hwnd)) {
                    (false, Some((_, scale)), Some(window)) => dock_shape(&rects, window, (SHAPE_MARGIN * scale).round() as i32),
                    _ => None,
                };
                if entry.shape != Some(wanted) {
                    entry.shape = Some(wanted);
                    reshape = Some(wanted);
                }
            }
            if entry.hwnd != 0 {
                states.push((entry.hwnd, interactive, crossed, reshape));
            }
        }
    }
    for (hwnd, interactive, crossed, reshape) in states {
        let hwnd = HWND(hwnd as *mut core::ffi::c_void);
        if !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
            continue;
        }
        if let Some(shape) = reshape {
            set_window_shape(hwnd, shape);
        }
        // Re-asserted on every tick, not only when the cached state flips: a click-through style lost to
        // anything else (a tao flag setter, WebView2) left the whole dock window, popover space included
        // (~half of a 1080p screen), swallowing clicks while the cache still said click-through.
        // Cheap: one GetWindowLongPtrW, and a write only when the bit is wrong.
        set_click_through(hwnd, !interactive);
        // Same for the caption tao may put back: a shaped window with one paints a title band.
        set_overlay_style(hwnd);
        // The move that crossed the edge went to the window on the other side: in, to the app below (we were
        // still click-through), so the hovered icon would only magnify on the next physical move; out, to the
        // dock, so the page below (a video player's controls) would not see the pointer come back.
        if crossed {
            repost_cursor();
        }
    }
    near
}

/// CSS px kept around a dock's interactive rects while nothing is open: the glass pad and shadow, magnified icons
/// and their name label, and the live island all draw inside it.
const SHAPE_MARGIN: f64 = 100.0;
/// The whole window stays shaped open this long after the last hold: a closing flyout plays its 120 ms exit.
const SHAPE_LINGER: Duration = Duration::from_millis(350);

/// Window-relative region a dock window is cut to while no flyout / menu / drag needs its popover space: the bounding
/// box of its interactive rects (screen px) grown by `margin` and clipped to the window. `None` = the whole window
/// (nothing registered yet). Outside it the window is neither drawn nor hit-tested, so whatever ends up painted in
/// the empty popover space (a stale compositor frame, a theming tool's blur behind the transparent window: reported
/// as a dark glass pane over half a secondary screen, eating its clicks) can never cover the desktop.
/// An auto-hidden bar has slid out of its window: the box is first pulled onto the window's edge, so the window keeps
/// a `margin` strip there (where the bar slides back in) instead of falling back to the whole window.
pub fn dock_shape(rects: &[RECT], window: RECT, margin: i32) -> Option<RECT> {
    let bounds = rects.iter().filter(|r| r.right > r.left && r.bottom > r.top).copied().reduce(|a, b| RECT {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    })?;
    let bounds = RECT {
        left: bounds.left.clamp(window.left, window.right),
        top: bounds.top.clamp(window.top, window.bottom),
        right: bounds.right.clamp(window.left, window.right),
        bottom: bounds.bottom.clamp(window.top, window.bottom),
    };
    let (w, h) = (window.right - window.left, window.bottom - window.top);
    let shape = RECT {
        left: (bounds.left - margin - window.left).clamp(0, w),
        top: (bounds.top - margin - window.top).clamp(0, h),
        right: (bounds.right + margin - window.left).clamp(0, w),
        bottom: (bounds.bottom + margin - window.top).clamp(0, h),
    };
    (shape.right > shape.left && shape.bottom > shape.top).then_some(shape)
}

/// Cut an overlay window to `shape` (window coordinates), or give it back its whole rect (`None`).
fn set_window_shape(hwnd: HWND, shape: Option<RECT>) {
    unsafe {
        match shape {
            None => {
                let _ = SetWindowRgn(hwnd, None, true);
            }
            Some(r) => {
                let region = CreateRectRgn(r.left, r.top, r.right, r.bottom);
                // On success the system owns the region.
                if SetWindowRgn(hwnd, Some(region), true) == 0 {
                    let _ = DeleteObject(region.into());
                }
            }
        }
    }
}

/// Did the cursor just enter (from unknown or outside) or leave an overlay's interactive rects?
fn crossed_edge(was: Option<bool>, now: bool) -> bool {
    was.map_or(now, |was| was != now)
}

/// Re-post the cursor where it is *now* so the window under it gets a mouse move. Not the point sampled at the
/// start of the tick: `set_click_through` waits on the dock's thread, and a move that landed meanwhile was undone,
/// snapping a remotely driven cursor (AnyDesk, RustDesk) back onto the dock (#17).
fn repost_cursor() {
    let mut now = POINT::default();
    unsafe {
        if GetCursorPos(&mut now).is_ok() {
            let _ = SetCursorPos(now.x, now.y);
        }
    }
}

pub fn start_hit_testing() {
    if HIT_THREAD_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::Builder::new()
        .name("orbit-hittest".into())
        .spawn(|| loop {
            let near = hit_test_tick();
            std::thread::sleep(if near { HIT_TEST_EVERY } else { HIT_TEST_IDLE_EVERY });
        })
        .expect("spawn hit-test thread");
}

// ---------------------------------------------------------------------------------------------
// Overlay window styles
//
// The dock and toast windows are created hidden and are shown, hidden and made click-through
// with raw Win32 calls only. Tauri (tao) keeps its own copy of each window's flags and rewrites
// GWL_STYLE / GWL_EXSTYLE from that copy whenever one of them changes: since it never saw the
// window being shown, toggling `set_ignore_cursor_events` after startup re-applied the styles
// without WS_VISIBLE and the dock vanished the moment the cursor entered the pill. So nothing
// here may go through a tao flag setter once the window is up.
// ---------------------------------------------------------------------------------------------

/// Extended style for an overlay window: always layered + topmost + tool window (kept out of
/// Alt+Tab / Task View like the real taskbar), click-through unless the cursor is over content.
fn overlay_ex_style(current: isize, click_through: bool) -> isize {
    let base = (current | (WS_EX_LAYERED.0 | WS_EX_TOOLWINDOW.0 | WS_EX_TOPMOST.0) as isize) & !(WS_EX_APPWINDOW.0 as isize);
    if click_through { base | WS_EX_TRANSPARENT.0 as isize } else { base & !(WS_EX_TRANSPARENT.0 as isize) }
}

/// Toggle mouse pass-through. Only the WS_EX_TRANSPARENT bit changes; visibility, z-order and
/// every other style are left exactly as they are.
fn set_click_through(hwnd: HWND, click_through: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let wanted = overlay_ex_style(ex, click_through);
        if wanted != ex {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, wanted);
        }
    }
}

/// Style for an overlay window: a bare popup. tao keeps WS_CAPTION | WS_SYSMENU (extra docks also
/// WS_MINIMIZEBOX) on a frameless window and only hides the frame through WM_NCCALCSIZE; a shaped dock then
/// drew a « Orbit × » caption once activated (see `overlay_proc`).
fn overlay_style(current: u32) -> u32 {
    let frame = WS_CAPTION.0 | WS_SYSMENU.0 | WS_THICKFRAME.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0;
    (current & !frame) | WS_POPUP.0
}

/// Writes `overlay_style` only when the window lacks it (one GetWindowLongPtrW otherwise).
fn set_overlay_style(hwnd: HWND) {
    unsafe {
        // Compared as the 32-bit style: GetWindowLongPtrW sign-extends a style with WS_POPUP set.
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        let wanted = overlay_style(style);
        if wanted != style {
            SetWindowLongPtrW(hwnd, GWL_STYLE, wanted as i32 as isize);
            let _ = SetWindowPos(hwnd, None, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }
}

/// Original window procedures of the overlays `overlay_proc` wraps, by HWND.
static OVERLAY_PROCS: Lazy<Mutex<Vec<(isize, isize)>>> = Lazy::new(|| Mutex::new(Vec::new()));

/// Activating a shaped overlay (a click on Start, its search field) made DefWindowProc paint a classic title bar
/// across the top of the window, even with no WS_CAPTION: the white / translucent band of #36 and #23. Reproduced
/// live: WM_NCACTIVATE with lParam 0 draws it, with lParam -1 (« do not repaint the non-client area ») it does not.
/// tao still gets the message for its focus state.
unsafe extern "system" fn overlay_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let key = hwnd.0 as isize;
    let original = OVERLAY_PROCS.lock().iter().find(|(h, _)| *h == key).map(|(_, p)| *p);
    let Some(original) = original else { return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) } };
    let lparam = if msg == WM_NCACTIVATE { LPARAM(-1) } else { lparam };
    let proc: WNDPROC = unsafe { std::mem::transmute::<isize, WNDPROC>(original) };
    let result = unsafe { CallWindowProcW(proc, hwnd, msg, wparam, lparam) };
    if msg == WM_NCDESTROY {
        // HWND values are reused: a later window with this one must get wrapped again.
        OVERLAY_PROCS.lock().retain(|(h, _)| *h != key);
    }
    result
}

/// Wraps an overlay's window procedure in `overlay_proc` once. GWLP_WNDPROC works from any thread of the process.
fn wrap_overlay_proc(hwnd: HWND) {
    let key = hwnd.0 as isize;
    let mut procs = OVERLAY_PROCS.lock();
    if procs.iter().any(|(h, _)| *h == key) {
        return;
    }
    let previous = unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, overlay_proc as *const () as isize) };
    if previous != 0 {
        procs.push((key, previous));
    }
}

/// One-time setup before an overlay window is first shown: start click-through.
pub fn prepare_overlay(window: &WebviewWindow) {
    // The only tao flag change, made while the window is still hidden: it also gives the layered
    // window its opaque alpha so it renders once shown.
    let _ = window.set_ignore_cursor_events(true);
    if let Ok(raw) = window.hwnd() {
        let hwnd = HWND(raw.0 as *mut core::ffi::c_void);
        unsafe {
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
        }
        wrap_overlay_proc(hwnd);
        set_overlay_style(hwnd);
        set_click_through(hwnd, true);
    }
}

/// Overlays whose webview has painted its first frame (see `mark_overlay_ready`).
static OVERLAY_READY: Lazy<Mutex<Vec<String>>> = Lazy::new(|| Mutex::new(Vec::new()));

/// Called once the webview painted: before that, a cold WebView2 (Windows boot) shows the huge
/// overlay windows as opaque rectangles over the lower screen, so they stay hidden until now.
pub fn mark_overlay_ready(app: &AppHandle, label: &str) {
    if !is_dock_label(label) && label != "toast" {
        return;
    }
    {
        let mut ready = OVERLAY_READY.lock();
        if ready.iter().any(|l| l == label) {
            return;
        }
        ready.push(label.to_string());
    }
    // Monitors may not have been enumerated yet when setup ran at boot.
    layout_windows(app);
    // A toast arriving behind a fullscreen app waits hidden; the watcher shows it on the way out.
    if label == "toast" && OVERLAYS_HIDDEN.load(Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window(label) {
        show_no_activate(&window);
    }
}

/// Show a window above everything else without activating it (never steal focus from the user's app).
/// No-op for an overlay whose webview has not painted yet.
pub fn show_no_activate(window: &WebviewWindow) {
    if !OVERLAY_READY.lock().iter().any(|l| l == window.label()) {
        return;
    }
    if let Ok(raw) = window.hwnd() {
        let hwnd = HWND(raw.0 as *mut core::ffi::c_void);
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}

/// Hide an overlay window (fullscreen app in front). The only code path that hides the dock.
fn hide_overlay(window: &WebviewWindow) {
    if let Ok(raw) = window.hwnd() {
        unsafe {
            let _ = ShowWindow(HWND(raw.0 as *mut core::ffi::c_void), SW_HIDE);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Fullscreen detection
// ---------------------------------------------------------------------------------------------

fn monitor_rect_of(hwnd: HWND) -> Option<RECT> {
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if GetMonitorInfoW(monitor, &mut info).as_bool() { Some(info.rcMonitor) } else { None }
    }
}

pub(crate) fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    from_wide(&buf[..len.max(0) as usize])
}

/// Shell surfaces that can be foreground (and may even span the monitor) but are never a
/// "fullscreen app": the desktop, the taskbar, Alt+Tab / Task View, Start / Search hosts.
pub const SHELL_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "XamlExplorerHostIslandWindow",
    "MultitaskingViewFrame",
    "TaskSwitcherWnd",
    "TaskSwitcherOverlayWnd",
    "ForegroundStaging",
    "Windows.UI.Core.CoreWindow",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
];

/// Everything the hide decision needs to know about the foreground window.
#[derive(Debug, Clone, PartialEq)]
pub struct ForegroundInfo {
    pub class: String,
    pub own_process: bool,
    pub zoomed: bool,
    pub has_caption: bool,
    /// WS_THICKFRAME: a resizable frame (normal maximized apps keep it, borderless games drop it).
    pub has_thick_frame: bool,
    pub rect: RECT,
    pub monitor: RECT,
}

/// Pure decision: hide the dock **only** while the *current* foreground window is a fullscreen
/// (exclusive or borderless) app on the dock's monitor. A game running in the background never
/// keeps the dock hidden: the moment Alt+Tab / Win / a click moves the foreground elsewhere this
/// returns false. `d3d_fullscreen` (SHQueryUserNotificationState) only vouches for a foreground
/// window that already covers the dock's monitor.
pub fn should_hide_for(fg: Option<&ForegroundInfo>, dock_monitor: RECT, d3d_fullscreen: bool) -> bool {
    let Some(fg) = fg else { return false };
    if fg.own_process || SHELL_CLASSES.contains(&fg.class.as_str()) || fg.monitor != dock_monitor {
        return false;
    }
    let covers = fg.rect.left <= fg.monitor.left
        && fg.rect.top <= fg.monitor.top
        && fg.rect.right >= fg.monitor.right
        && fg.rect.bottom >= fg.monitor.bottom;
    if !covers {
        return false;
    }
    // With a hidden taskbar a *maximized* app window also covers the whole monitor, even while a
    // game elsewhere keeps SHQueryUserNotificationState at D3D-fullscreen: it keeps its caption or
    // resize frame. A maximized window with neither is a borderless game (Unreal's windowed
    // fullscreen, as in Valorant, maximizes its WS_POPUP window): that one hides the dock.
    if fg.zoomed {
        return !fg.has_caption && !fg.has_thick_frame;
    }
    // Exclusive fullscreen may keep a caption style; then D3D state must vouch for it.
    !fg.has_caption || d3d_fullscreen
}

/// « Seulement sur le bureau »: the desktop, a shell surface (Start, Alt+Tab, the tray) or Orbit is in front.
pub fn desktop_in_front(fg: Option<&ForegroundInfo>) -> bool {
    fg.is_none_or(|fg| fg.own_process || SHELL_CLASSES.contains(&fg.class.as_str()))
}

/// Inspect a window for `should_hide_for`. `None` when it is gone or has no monitor.
pub fn foreground_info(hwnd: HWND) -> Option<ForegroundInfo> {
    if hwnd.is_invalid() {
        return None;
    }
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).ok()?;
        Some(ForegroundInfo {
            class: class_name(hwnd),
            own_process: pid == GetCurrentProcessId(),
            zoomed: IsZoomed(hwnd).as_bool(),
            has_caption: style & WS_CAPTION.0 == WS_CAPTION.0,
            has_thick_frame: style & WS_THICKFRAME.0 != 0,
            rect,
            monitor: monitor_rect_of(hwnd)?,
        })
    }
}

fn d3d_fullscreen() -> bool {
    match unsafe { SHQueryUserNotificationState() } {
        Ok(state) => state == QUNS_RUNNING_D3D_FULL_SCREEN || state == QUNS_PRESENTATION_MODE || state == QUNS_BUSY,
        Err(_) => false,
    }
}



/// Foreground-change wake-up for the watcher (fed by the sentinel's EVENT_SYSTEM_FOREGROUND hook).
static FG_WAKE: Lazy<(Mutex<bool>, Condvar)> = Lazy::new(|| (Mutex::new(false), Condvar::new()));

/// Called from the WinEvent hook: re-evaluate fullscreen immediately instead of on the next tick.
pub fn notify_foreground_changed() {
    let (lock, cvar) = &*FG_WAKE;
    *lock.lock() = true;
    cvar.notify_one();
}

/// Wait up to `timeout` for a foreground change. Returns true when one arrived.
fn wait_foreground_change(timeout: Duration) -> bool {
    let (lock, cvar) = &*FG_WAKE;
    let mut pending = lock.lock();
    if !*pending {
        let _ = cvar.wait_for(&mut pending, timeout);
    }
    std::mem::replace(&mut *pending, false)
}

/// Fallback poll when no foreground event arrives (exclusive-fullscreen transitions do not
/// always raise one).
const FULLSCREEN_POLL: Duration = Duration::from_millis(150);
/// Taskbar enforcement / affinity / display-change checks keep their 500 ms cadence.
const HOUSEKEEPING_EVERY: Duration = Duration::from_millis(500);
/// Slide-out animation length before the dock is truly hidden.
const SLIDE_OUT: Duration = Duration::from_millis(300);

// ---------------------------------------------------------------------------------------------
// Auto-hide (« Masquer automatiquement le dock »)
// ---------------------------------------------------------------------------------------------

/// Cursor poll cadence while auto-hide is on (reveal must feel instant at the edge).
pub const AUTO_HIDE_POLL: Duration = Duration::from_millis(35);
/// Auto-hide poll while the cursor is far from the dock and its edge (`POLL_NEAR_PX`).
const AUTO_HIDE_IDLE_POLL: Duration = Duration::from_millis(100);
/// Default away time, also used after a fullscreen peek if auto-hide is disabled.
pub const AUTO_HIDE_GRACE: Duration = Duration::from_millis(crate::storage::settings::DEFAULT_AUTO_HIDE_DELAY_MS);
/// Hysteresis around the dock's interactive rects, logical px.
pub const AUTO_HIDE_MARGIN: f64 = 24.0;
/// Reveal band: distance in px from the docked edge's last pixel row.
pub const EDGE_REVEAL_PX: i32 = 3;

/// A cursor on another monitor must not keep this dock polling at its fastest rate.
fn near_edge(cursor: POINT, monitor: RECT, edge: DockEdge, margin: i32) -> bool {
    if !contains(&monitor, cursor) {
        return false;
    }
    match edge {
        DockEdge::Bottom => cursor.y >= monitor.bottom - margin,
        DockEdge::Top => cursor.y < monitor.top + margin,
        DockEdge::Left => cursor.x < monitor.left + margin,
        DockEdge::Right => cursor.x >= monitor.right - margin,
    }
}

/// Is the cursor within `margin` px of any of the rects?
pub fn near_any(cursor: POINT, rects: &[RECT], margin: i32) -> bool {
    rects.iter().any(|r| {
        cursor.x >= r.left - margin && cursor.x < r.right + margin && cursor.y >= r.top - margin && cursor.y < r.bottom + margin
    })
}

/// Is the cursor between the dock's rects and its screen edge, within their span? With a large dock offset (up to
/// 48 px) that strip is wider than `AUTO_HIDE_MARGIN`: a cursor crossing it from the reveal edge is not away.
pub fn in_edge_gap(cursor: POINT, rects: &[RECT], monitor: RECT, edge: DockEdge) -> bool {
    let along = |r: &RECT| if edge.vertical() { (r.top, r.bottom) } else { (r.left, r.right) };
    let Some((lo, hi)) = rects.iter().map(along).reduce(|a, b| (a.0.min(b.0), a.1.max(b.1))) else { return false };
    let at = if edge.vertical() { cursor.y } else { cursor.x };
    if at < lo || at >= hi {
        return false;
    }
    match edge {
        DockEdge::Bottom => rects.iter().all(|r| cursor.y >= r.bottom) && cursor.y < monitor.bottom,
        DockEdge::Top => rects.iter().all(|r| cursor.y < r.top) && cursor.y >= monitor.top,
        DockEdge::Left => rects.iter().all(|r| cursor.x < r.left) && cursor.x >= monitor.left,
        DockEdge::Right => rects.iter().all(|r| cursor.x >= r.right) && cursor.x < monitor.right,
    }
}

/// Is the cursor touching the docked edge of `monitor` (<= `EDGE_REVEAL_PX`) within `span` (the
/// dock's x range, or its y range on a left / right dock)?
pub fn at_reveal_edge(cursor: POINT, monitor: RECT, span: (i32, i32), edge: DockEdge) -> bool {
    let inside = cursor.x >= monitor.left && cursor.x < monitor.right && cursor.y >= monitor.top && cursor.y < monitor.bottom;
    let along = if edge.vertical() { cursor.y } else { cursor.x };
    if !inside || along < span.0 || along >= span.1 {
        return false;
    }
    match edge {
        DockEdge::Bottom => monitor.bottom - 1 - cursor.y <= EDGE_REVEAL_PX,
        DockEdge::Top => cursor.y - monitor.top <= EDGE_REVEAL_PX,
        DockEdge::Left => cursor.x - monitor.left <= EDGE_REVEAL_PX,
        DockEdge::Right => monitor.right - 1 - cursor.x <= EDGE_REVEAL_PX,
    }
}

/// One cursor sample for the auto-hide state machine.
#[derive(Debug, Clone, Copy, Default)]
pub struct AutoHideSample {
    /// Cursor is more than the margin away from every interactive rect (false when none is known).
    pub away: bool,
    /// Cursor touches the docked screen edge within the dock's span.
    pub at_edge: bool,
    /// A flyout, menu, preview or focused field on this dock keeps it open.
    pub hold: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoHideEffect {
    /// Start the slide-out (webview animation, hit regions dropped, capture paused).
    StartHide,
    /// Slide finished. Pause capture and leave the transparent window ready to reveal.
    FinishHide,
    /// Show again (raw Win32) and slide in.
    Reveal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum AutoHidePhase {
    #[default]
    Shown,
    Leaving(Instant),
    Hidden,
}

/// How long the dock stays up after it first appears (sign-in, update) before auto-hide may slide it away: slid away
/// 0.4 s after it replaced the taskbar, it read as a flash, and the screen edge as empty.
pub const FIRST_SHOW_HOLD: Duration = Duration::from_millis(1500);

/// A separate state machine per dock. A missing delay disables auto-hide.
#[derive(Debug, Default)]
pub struct AutoHide {
    phase: AutoHidePhase,
    away_since: Option<Instant>,
    /// Until then a shown dock stays up, cursor away or not (`FIRST_SHOW_HOLD`).
    stay_until: Option<Instant>,
}

impl AutoHide {
    pub fn is_hidden(&self) -> bool {
        self.phase != AutoHidePhase::Shown
    }

    /// A fullscreen hide took over mid-slide: the window is hidden now, so a slide is finished.
    pub fn settle(&mut self) {
        if let AutoHidePhase::Leaving(_) = self.phase {
            self.phase = AutoHidePhase::Hidden;
        }
    }

    /// Keep a shown dock up until `until`; the grace period starts after it.
    pub fn stay_up_until(&mut self, until: Instant) {
        self.stay_until = Some(until);
    }

    pub fn step(&mut self, delay: Option<Duration>, s: AutoHideSample, now: Instant) -> Option<AutoHideEffect> {
        let Some(delay) = delay.filter(|_| !s.hold) else {
            self.away_since = None;
            if self.phase == AutoHidePhase::Shown {
                return None;
            }
            self.phase = AutoHidePhase::Shown;
            return Some(AutoHideEffect::Reveal);
        };
        match self.phase {
            AutoHidePhase::Shown => {
                // Resting on the edge counts as "near": no hide/reveal ping-pong there.
                if !s.away || s.at_edge || self.stay_until.is_some_and(|until| now < until) {
                    self.away_since = None;
                    return None;
                }
                let since = *self.away_since.get_or_insert(now);
                if now.duration_since(since) < delay {
                    return None;
                }
                self.away_since = None;
                self.phase = AutoHidePhase::Leaving(now);
                Some(AutoHideEffect::StartHide)
            }
            AutoHidePhase::Leaving(_) | AutoHidePhase::Hidden if s.at_edge => {
                self.phase = AutoHidePhase::Shown;
                Some(AutoHideEffect::Reveal)
            }
            AutoHidePhase::Leaving(since) if now.duration_since(since) >= SLIDE_OUT => {
                self.phase = AutoHidePhase::Hidden;
                Some(AutoHideEffect::FinishHide)
            }
            _ => None,
        }
    }
}

/// Optional long-dwell peek while a fullscreen app has the dock hidden (`fullscreen_dwell_reveal`).
pub const FULLSCREEN_DWELL: Duration = Duration::from_millis(650);
/// Cursor wobble (physical px) that still counts as resting.
const DWELL_JITTER_PX: i32 = 2;

/// Pure: the cursor must rest at the docked edge, still and with no mouse button down, for
/// `FULLSCREEN_DWELL`. A downward aim flick never qualifies: it moves, usually holds a button, and
/// games pin the cursor to their own window centre anyway.
#[derive(Debug, Default)]
pub struct EdgeDwell {
    since: Option<(POINT, Instant)>,
}

impl EdgeDwell {
    pub fn step(&mut self, at_edge: bool, button_down: bool, cursor: POINT, now: Instant) -> bool {
        if !at_edge || button_down {
            self.since = None;
            return false;
        }
        match self.since {
            Some((p, t)) if (p.x - cursor.x).abs() <= DWELL_JITTER_PX && (p.y - cursor.y).abs() <= DWELL_JITTER_PX => {
                now.duration_since(t) >= FULLSCREEN_DWELL
            }
            _ => {
                self.since = Some((cursor, now));
                false
            }
        }
    }
}

/// How long a dock's hold may outlive the pointer, the mouse buttons and focus before the watchdog releases it.
pub const STALE_HOLD: Duration = Duration::from_millis(2500);

/// Pure: true once `idle` has held continuously for `STALE_HOLD`, then the count starts over, so a hold that
/// survives its release is retried every period rather than on every tick.
#[derive(Debug, Default)]
pub struct StaleHold {
    since: Option<Instant>,
}

impl StaleHold {
    pub fn step(&mut self, idle: bool, now: Instant) -> bool {
        if !idle {
            self.since = None;
            return false;
        }
        let since = *self.since.get_or_insert(now);
        if now.duration_since(since) < STALE_HOLD {
            return false;
        }
        self.since = Some(now);
        true
    }
}

fn any_mouse_button_down() -> bool {
    [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2]
        .iter()
        .any(|vk| unsafe { GetAsyncKeyState(vk.0 as i32) } as u16 & 0x8000 != 0)
}

/// Watchdog input for one dock: it holds (flyout, menu, drag capture) while the cursor is away from all its
/// rects, no mouse button is down and none of our windows is in front (a focused text field holds legitimately).
fn hold_is_idle(label: &str, hwnd: HWND) -> bool {
    let (rects, held) = hit_state_of(label);
    if !held {
        return false;
    }
    let mut cursor = POINT::default();
    if unsafe { GetCursorPos(&mut cursor) }.is_err() {
        return false;
    }
    let scale = super::os::dpi_for_window(hwnd).max(96) as f64 / 96.0;
    let margin = (AUTO_HIDE_MARGIN * scale).round() as i32;
    // A whole-window capture (drag, menu) is never legitimate with the pointer away and no button down, focus or
    // not: a click in the dead zone it makes (~half a 1080p screen, #35) focuses the dock, which used to disarm this.
    let capture = HIT_REGIONS.lock().get(label).is_some_and(|e| e.capture_all);
    !near_any(cursor, &rects, margin)
        && !any_mouse_button_down()
        && (capture || !foreground_info(unsafe { GetForegroundWindow() }).is_some_and(|f| f.own_process))
}

/// Horizontal span the dock window would cover on `monitor` (centered, `MAX_WIDTH_RATIO`).
pub fn dock_span_on(monitor: RECT, edge: DockEdge) -> (i32, i32) {
    let (start, end) = if edge.vertical() { (monitor.top, monitor.bottom) } else { (monitor.left, monitor.right) };
    let inset = (((end - start) as f64 * (1.0 - MAX_WIDTH_RATIO)) / 2.0).round() as i32;
    (start + inset, end - inset)
}

/// Monitor under the cursor: bounds and device name (`\.\DISPLAY2`, as Tauri names monitors).
fn monitor_at(cursor: POINT) -> Option<(RECT, String)> {
    unsafe {
        let monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTONULL);
        if monitor.is_invalid() {
            return None;
        }
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool() {
            return None;
        }
        let len = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
        Some((info.monitorInfo.rcMonitor, from_wide(&info.szDevice[..len])))
    }
}

/// Only interactions on this dock hold it open. A separate settings or picker
/// window can stay open while the pointer leaves the dock.
fn cursor_sample(cursor: POINT, monitor: RECT, window: RECT, edge: DockEdge, rects: &[RECT], margin: i32, hold: bool) -> AutoHideSample {
    let span = if edge.vertical() { (window.top, window.bottom) } else { (window.left, window.right) };
    let at_edge = at_reveal_edge(cursor, monitor, span, edge);
    let away = !rects.is_empty() && !near_any(cursor, rects, margin) && !in_edge_gap(cursor, rects, monitor, edge);
    AutoHideSample { away, at_edge, hold }
}

/// Read the cursor, the dock's rects and holds for one auto-hide step. The second value names
/// another monitor whose docked edge the cursor touches: the dock moves there. The third says the
/// cursor is near the dock or its edge (fast polling) rather than far away on the screen.
fn sample_auto_hide(label: &str, dock_hwnd: HWND, edge: DockEdge, follows: bool) -> Option<(AutoHideSample, Option<String>, bool)> {
    let mut cursor = POINT::default();
    unsafe { GetCursorPos(&mut cursor) }.ok()?;
    let monitor = monitor_rect_of(dock_hwnd)?;
    let window = hwnd_rect(dock_hwnd.0 as isize)?;
    let (rects, held) = hit_state_of(label);
    let scale = super::os::dpi_for_window(dock_hwnd).max(96) as f64 / 96.0;
    let margin = (AUTO_HIDE_MARGIN * scale).round() as i32;
    let sample = cursor_sample(cursor, monitor, window, edge, &rects, margin, held);
    let mut move_to = None;
    if follows && !held && !sample.at_edge {
        if let Some((other, name)) = monitor_at(cursor).filter(|(r, _)| *r != monitor) {
            // Not a reveal yet: the move is queued on the main thread, and revealing now slid the dock in on the
            // screen it was leaving. A later tick reveals it once the window really sits on the cursor's monitor.
            if at_reveal_edge(cursor, other, dock_span_on(other, edge), edge) {
                move_to = Some(name);
            }
        }
    }
    let near = sample.at_edge || move_to.is_some() || near_any(cursor, &rects, POLL_NEAR_PX) || near_edge(cursor, monitor, edge, POLL_NEAR_PX);
    Some((sample, move_to, near))
}

/// Alt+Space (`searchHotkey`): the dock on the cursor's monitor takes the keyboard and opens search there, its Search
/// widget or the floating search above the bar (`search:summon` names the dock). Nothing over a fullscreen app.
/// Off the sentinel thread: reading a window handle waits on the main thread.
pub fn summon_search(app: &AppHandle) {
    let mut cursor = POINT::default();
    let _ = unsafe { GetCursorPos(&mut cursor) };
    let docks: Vec<(String, HWND)> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| is_dock_label(label))
        .filter_map(|(label, w)| Some((label, HWND(w.hwnd().ok()?.0))))
        .collect();
    let target = docks
        .iter()
        .find(|(_, hwnd)| monitor_rect_of(*hwnd).is_some_and(|m| contains(&m, cursor)))
        .or_else(|| docks.iter().find(|(label, _)| label == "dock"));
    let Some((label, hwnd)) = target else { return };
    use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    if (label == "dock" && MAIN_FULLSCREEN.load(Ordering::SeqCst)) || !unsafe { IsWindowVisible(*hwnd) }.as_bool() {
        return;
    }
    super::win_key::take_foreground(*hwnd);
    let _ = app.emit("search:summon", label.clone());
}

/// Put the dock on another monitor (same edge) and remember it, like a drag-snap does. A move already asked
/// for (the window has not landed yet) is not asked again on every tick.
fn move_dock_to(app: &AppHandle, monitor_name: String) {
    {
        let state = app.state::<AppState>();
        let mut settings = state.settings.write();
        if settings.monitor.as_deref() == Some(monitor_name.as_str()) {
            return;
        }
        settings.monitor = Some(monitor_name);
        let _ = settings.save(&state.db);
    }
    relayout_and_broadcast(app);
}

// A transparent WebView can be visible while React is still loading or failed to render.
// Check the unpadded hit area against both the window and its physical screen.
fn usable_hit(hit: &RECT, window: &RECT, monitor: &RECT) -> bool {
    let pad = HIT_PAD as i32;
    hit.left.saturating_add(pad).max(window.left).max(monitor.left)
        < hit.right.saturating_sub(pad).min(window.right).min(monitor.right)
        && hit.top.saturating_add(pad).max(window.top).max(monitor.top)
            < hit.bottom.saturating_sub(pad).min(window.bottom).min(monitor.bottom)
}

fn session_dock_ready(hwnd: HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindowVisible};
    if !unsafe { IsWindowVisible(hwnd).as_bool() } || unsafe { IsIconic(hwnd).as_bool() } {
        return false;
    }
    let Some(window) = hwnd_rect(hwnd.0 as isize) else { return false };
    let Some(monitor) = monitor_rect_of(hwnd) else { return false };
    dock_hit_state().0.iter().any(|hit| usable_hit(hit, &window, &monitor))
}

/// The first webview paint and a usable bar are separate startup milestones.
static DOCK_REPORTED: AtomicBool = AtomicBool::new(false);
static DOCK_INTERACTIVE: AtomicBool = AtomicBool::new(false);

/// True on the main dock page's first report only.
pub fn first_dock_report() -> bool {
    !DOCK_REPORTED.swap(true, Ordering::SeqCst)
}

pub fn dock_interactive() -> bool {
    DOCK_INTERACTIVE.load(Ordering::SeqCst)
}

fn ready_to_take_over(painted: bool, usable: bool, exclusive: bool, recovery_ready: bool) -> bool {
    painted && usable && (!exclusive || recovery_ready)
}

/// A fullscreen app has the main dock hidden (Alt+Space then leaves it alone).
static MAIN_FULLSCREEN: AtomicBool = AtomicBool::new(false);

/// Tell the webviews whether to slide away. Global events: the JS `listen()` used by DataHub does
/// not receive `emit_to` events. Only the dock applies `dock:autohide`; toasts keep showing.
fn emit_hidden(app: &AppHandle, fullscreen: bool, auto_hidden: bool) {
    if MAIN_FULLSCREEN.swap(fullscreen, Ordering::SeqCst) != fullscreen {
        crate::diagnostics::action("system", if fullscreen { "dock hidden behind a fullscreen app" } else { "dock shown again after fullscreen" });
    }
    if MAIN_AUTO_HIDDEN.swap(auto_hidden, Ordering::SeqCst) != auto_hidden {
        crate::diagnostics::action("system", if auto_hidden { "auto-hide: dock slid away" } else { "auto-hide: dock revealed" });
    }
    let _ = app.emit("dock:autohide", auto_hidden);
    let _ = app.emit("dock:fullscreen", fullscreen);
}

fn show_overlays(dock: &WebviewWindow, toast: Option<&WebviewWindow>) {
    show_no_activate(dock);
    if let Some(t) = toast {
        show_no_activate(t);
    }
}

/// Fullscreen watcher: event-driven foreground rule (+150 ms fallback poll), hidden-taskbar
/// enforcement and display-change relayout.
pub fn start_fullscreen_watch(app: AppHandle) {
    std::thread::Builder::new()
        .name("orbit-fullscreen".into())
        .spawn(move || {
            let mut displays = displays::DisplayWatch::default();
            let mut visibility = visibility::VisibilityWatch::default();
            let mut cached_hwnd: isize = 0;
            let mut last_housekeeping = Instant::now() - HOUSEKEEPING_EVERY;
            let mut last_broadcast = Instant::now();
            let mut last_fullscreen_check = Instant::now() - FULLSCREEN_POLL;
            let mut auto_poll = AUTO_HIDE_POLL;

            let mut dwm = super::compositor::RestartWatch::default();
            let startup = Instant::now();
            let session_shell = app.state::<AppState>().is_session_shell();
            let mut measured_startup = false;
            loop {
                let auto_on = app.state::<AppState>().settings.read().auto_hide_dock;
                let starting = !measured_startup && startup.elapsed() < Duration::from_secs(30);
                let interval = if starting { AUTO_HIDE_POLL } else if auto_on { auto_poll.min(FULLSCREEN_POLL) } else { FULLSCREEN_POLL };
                let mut foreground_changed = wait_foreground_change(interval);

                let Some(dock) = app.get_webview_window("dock") else { continue };
                if cached_hwnd == 0 {
                    match dock.hwnd() {
                        Ok(raw) => cached_hwnd = raw.0 as isize,
                        Err(_) => continue,
                    }
                }
                let dock_hwnd = HWND(cached_hwnd as *mut core::ffi::c_void);
                if last_housekeeping.elapsed() >= HOUSEKEEPING_EVERY {
                    last_housekeeping = Instant::now();
                    // A new dwm.exe forgot every window's transparency: the dock became a black band.
                    if dwm.step(super::compositor::compositor_window()) {
                        super::compositor::recover(&app);
                    }
                    if session_shell {
                        taskbar::enforce_exclusive();
                    } else {
                        taskbar::enforce_hidden();
                    }
                    graphics::dxgi_capture::verify_affinity();
                    if displays.changed(&app) {
                        relayout_and_broadcast(&app);
                        // Re-evaluate fullscreen on every display before restoring the z-order.
                        foreground_changed = true;
                    }
                }

                if !measured_startup {
                    if starting {
                        super::startup_timing::observe_taskbar();
                    }
                    let painted = DOCK_REPORTED.load(Ordering::SeqCst);
                    if !ready_to_take_over(painted, session_dock_ready(dock_hwnd), session_shell, super::sentinel::can_restore()) {
                        continue;
                    }
                    if let Some(ready) = &app.state::<AppState>().session_ready {
                        if ready.mark_ready().is_err() {
                            continue;
                        }
                    }
                    let elapsed = crate::diagnostics::record_interactive_dock();
                    DOCK_INTERACTIVE.store(true, Ordering::SeqCst);
                    measured_startup = true;
                    if session_shell {
                        taskbar::enforce_exclusive();
                    } else {
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            let mode = taskbar::TaskbarMode::parse(&handle.state::<AppState>().settings.read().taskbar_mode);
                            if mode != taskbar::TaskbarMode::Native {
                                taskbar::apply(mode);
                            }
                        });
                    }
                    super::startup_timing::record(&app, session_shell, elapsed);
                    let handle = app.clone();
                    tauri::async_runtime::spawn_blocking(move || crate::start_background_services(&handle));
                }
                let (enabled, desktop_only, policy) = {
                    let state = app.state::<AppState>();
                    let s = state.settings.read();
                    let policy = visibility::Policy {
                        edge: DockEdge::parse(&s.position),
                        delay: s.auto_hide_dock.then(|| Duration::from_millis(s.auto_hide_delay_ms)),
                        dwell: s.fullscreen_dwell_reveal,
                        pinned: s.dock_all_monitors || s.monitor_pinned,
                    };
                    (s.hide_on_fullscreen, !session_shell && s.desktop_only, policy)
                };
                if foreground_changed || last_fullscreen_check.elapsed() >= FULLSCREEN_POLL {
                    last_fullscreen_check = Instant::now();
                    visibility.foreground(enabled, desktop_only);
                }
                // Resync every window, including a secondary webview that was reloaded while hidden.
                let resync = last_broadcast.elapsed() >= Duration::from_secs(5);
                if resync {
                    last_broadcast = Instant::now();
                }
                auto_poll = visibility.tick(&app, &dock, dock_hwnd, policy, foreground_changed, resync);
            }
        })
        .expect("spawn fullscreen watcher");
}

/// The main dock is slid away by auto-hide (mirrors the last `emit_hidden`), for the bug report.
static MAIN_AUTO_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Bug report (`diagnostics.rs`): every Orbit window as Windows sees it (rect, visibility, cloak, styles, region),
/// the hit-test state the dock reported, the fullscreen / auto-hide state and the foreground window (class and rect,
/// never its title).
pub fn diagnostics(app: &AppHandle) -> serde_json::Value {
    use serde_json::json;
    use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
    use windows::Win32::Graphics::Gdi::GetWindowRgnBox;
    use windows::Win32::UI::WindowsAndMessaging::{IsWindowVisible, WS_EX_NOACTIVATE};
    let rect_json = |r: RECT| json!([r.left, r.top, r.right - r.left, r.bottom - r.top]);
    let hits = HIT_REGIONS.lock();
    let mut windows = Vec::new();
    for (label, window) in app.webview_windows() {
        let Ok(raw) = window.hwnd() else { continue };
        let hwnd = HWND(raw.0 as *mut core::ffi::c_void);
        let (style, ex) = unsafe { (GetWindowLongPtrW(hwnd, GWL_STYLE) as u32, GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32) };
        let mut cloaked = 0u32;
        let _ = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as _, 4) };
        let mut region = RECT::default();
        // NULLREGION 1, SIMPLEREGION 2, COMPLEXREGION 3; 0 = no region (the whole window).
        let region_kind = unsafe { GetWindowRgnBox(hwnd, &mut region) }.0;
        let hit = hits.get(&label).map(|e| {
            json!({ "rects": e.rects.len(), "captureAll": e.capture_all, "hold": e.hold, "interactive": e.interactive, "cssWidth": e.css_width })
        });
        windows.push(json!({
            "label": label,
            "rect": hwnd_rect(raw.0 as isize).map(rect_json),
            "visible": unsafe { IsWindowVisible(hwnd).as_bool() },
            "cloaked": cloaked,
            "style": format!("0x{style:08X}"),
            "exStyle": format!("0x{ex:08X}"),
            "clickThrough": ex & WS_EX_TRANSPARENT.0 != 0,
            "topmost": ex & WS_EX_TOPMOST.0 != 0,
            "layered": ex & WS_EX_LAYERED.0 != 0,
            "noActivate": ex & WS_EX_NOACTIVATE.0 != 0,
            "region": if region_kind == 0 { serde_json::Value::Null } else { rect_json(region) },
            "hitTest": hit,
        }));
    }
    drop(hits);
    let foreground = foreground_info(unsafe { GetForegroundWindow() }).map(|f| {
        json!({ "class": f.class, "rect": rect_json(f.rect), "monitor": rect_json(f.monitor), "orbit": f.own_process, "zoomed": f.zoomed, "caption": f.has_caption, "thickFrame": f.has_thick_frame })
    });
    json!({
        "windows": windows,
        "overlaysHiddenForFullscreen": overlays_hidden(),
        "mainAutoHidden": MAIN_AUTO_HIDDEN.load(Ordering::SeqCst),
        "foreground": foreground,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_readiness_requires_an_interactive_area_on_screen() {
        let screen = RECT { left: -1920, top: 0, right: 0, bottom: 1080 };
        let window = RECT { left: -1900, top: 540, right: -20, bottom: 1100 };
        let usable = |rect| usable_hit(&screen_rect(&rect, POINT { x: -1900, y: 540 }, 1.5), &window, &screen);
        assert!(usable([50.0, 310.0, 650.0, 40.0]));
        assert!(!usable([50.0, 310.0, 0.0, 40.0]));
        assert!(!usable([50.0, 360.0, 650.0, 40.0]));
        assert!(!usable([-40.0, 0.0, 40.0, 30.0]));
        assert!(usable([-40.0, 0.0, 60.0, 30.0]));
    }

    #[test]
    fn stale_hold_fires_after_a_full_idle_period_then_rearms() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut s = StaleHold::default();
        assert!(!s.step(true, t0));
        assert!(!s.step(true, t0 + STALE_HOLD - ms(1)));
        assert!(s.step(true, t0 + STALE_HOLD));
        // Re-armed: the next release is one full period later, not on the next 35 ms tick.
        assert!(!s.step(true, t0 + STALE_HOLD + ms(35)));
        assert!(s.step(true, t0 + STALE_HOLD * 2));
        // The pointer back, a button down or focus on our window starts the count over.
        assert!(!s.step(false, t0 + STALE_HOLD * 2 + ms(500)));
        assert!(!s.step(true, t0 + STALE_HOLD * 2 + ms(600)));
        assert!(!s.step(true, t0 + STALE_HOLD * 3 + ms(599)));
        assert!(s.step(true, t0 + STALE_HOLD * 3 + ms(600)));
    }

    #[test]
    fn hit_rects_scale_from_the_client_width_and_are_padded() {
        // 1000 CSS px shown in a 1500 px client (150 %), whatever devicePixelRatio claimed.
        let origin = POINT { x: 100, y: 900 };
        let r = screen_rect(&[900.0, 10.0, 100.0, 40.0], origin, 1500.0 / 1000.0);
        assert_eq!((r.left, r.top, r.right, r.bottom), (1442, 907, 1608, 983));
        // The rightmost CSS pixel of the strip is inside its rect: no dead right edge.
        assert!(contains(&r, POINT { x: 100 + 1499, y: 950 }));
        assert!(!contains(&r, POINT { x: 1612, y: 950 }));
    }

    #[test]
    fn click_through_toggle_only_changes_the_transparent_bit() {
        let visible_unrelated = 0x0000_0110isize; // WS_EX_WINDOWEDGE | WS_EX_ACCEPTFILES
        let through = overlay_ex_style(visible_unrelated, true);
        let solid = overlay_ex_style(through, false);
        assert_ne!(through & WS_EX_TRANSPARENT.0 as isize, 0);
        assert_eq!(solid & WS_EX_TRANSPARENT.0 as isize, 0);
        assert_eq!(through ^ solid, WS_EX_TRANSPARENT.0 as isize);
        for style in [through, solid] {
            assert_ne!(style & WS_EX_TOPMOST.0 as isize, 0);
            assert_ne!(style & WS_EX_LAYERED.0 as isize, 0);
            assert_ne!(style & WS_EX_TOOLWINDOW.0 as isize, 0);
            assert_eq!(style & WS_EX_APPWINDOW.0 as isize, 0);
            assert_eq!(style & visible_unrelated, visible_unrelated);
        }
        // Idempotent.
        assert_eq!(overlay_ex_style(solid, false), solid);
        assert_eq!(overlay_ex_style(through, true), through);
    }

    #[test]
    fn only_picker_and_settings_are_lazy_modals() {
        assert_eq!(modal_spec("picker", Lang::En).map(|s| (s.0, s.1)), Some((920.0, 640.0)));
        assert_eq!(modal_spec("settings", Lang::En).map(|s| (s.0, s.1)), Some((1000.0, 680.0)));
        assert!(modal_spec("dock", Lang::En).is_none());
        assert!(modal_spec("toast", Lang::Fr).is_none());
    }

    #[test]
    fn modal_titles_follow_the_language() {
        assert_eq!(modal_spec("picker", Lang::Fr).map(|s| s.2), Some("Ajouter des widgets"));
        assert_eq!(modal_spec("picker", Lang::En).map(|s| s.2), Some("Add Widgets"));
    }

    #[test]
    fn modal_url_carries_a_sanitized_tab() {
        assert_eq!(modal_url("settings", Some("automations")), "index.html?window=settings&tab=automations");
        assert_eq!(modal_url("settings", None), "index.html?window=settings");
        assert_eq!(modal_url("settings", Some("a&window=dock")), "index.html?window=settings");
        assert_eq!(modal_url("picker", Some("")), "index.html?window=picker");
    }

    const FHD: MonitorRect = MonitorRect { x: 0, y: 0, width: 1920, height: 1080 };

    #[test]
    fn size_presets_resize_the_dock_window() {
        // xs 30 / small 36 / medium 42 / large 52 logical px of pill + popover space + edge margin.
        for (dock_h, expected) in [(30.0, 510), (36.0, 516), (42.0, 522), (52.0, 532)] {
            let bottom = dock_geometry(FHD, 1920, 1.0, dock_h, EDGE_MARGIN, DockEdge::Bottom);
            assert_eq!(bottom.height, expected);
            assert_eq!(bottom.width, 1843);
            // Bottom edge of the window always sits on the bottom edge of the monitor.
            assert_eq!(bottom.y + bottom.height as i32, 1080);
            // Horizontally centered.
            assert!((bottom.x * 2 + bottom.width as i32 - 1920).abs() <= 1);
        }
    }

    #[test]
    fn the_dock_offset_moves_the_bar_and_its_toasts_off_the_edge() {
        // 0 .. 48 px instead of the fixed 10: the window grows by the offset, its bottom stays on the screen edge.
        let flush = dock_geometry(FHD, 1920, 1.0, 48.0, 0.0, DockEdge::Bottom);
        let raised = dock_geometry(FHD, 1920, 1.0, 48.0, 48.0, DockEdge::Bottom);
        assert_eq!((flush.height, raised.height), (518, 566));
        assert_eq!(raised.y + raised.height as i32, 1080);
        let hidpi = dock_geometry(FHD, 1920, 1.5, 48.0, 30.0, DockEdge::Top);
        assert_eq!((hidpi.y, hidpi.height), (0, 822));
        let side = dock_geometry(FHD, 1920, 1.0, 48.0, 30.0, DockEdge::Left);
        assert_eq!(side.width, 580);
        // Toasts keep their gap above the raised bar.
        let t = toast_geometry(FHD, 1.0, 48.0, 48.0, DockEdge::Bottom);
        assert_eq!(t.y + t.height as i32, 1080 - 48 - 48 - TOAST_GAP as i32);
    }

    #[test]
    fn an_overlay_loses_its_caption_and_frame_but_keeps_the_rest() {
        // The styles measured on the live dock (main and extra) before the fix.
        for live in [0x14C8_0000u32, 0x14CA_0000] {
            let style = overlay_style(live);
            assert_eq!(style & (WS_CAPTION.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0), 0);
            assert_eq!(style, 0x9400_0000, "WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS");
            assert_eq!(overlay_style(style), style, "stable: no write on the next tick");
        }
    }

    #[test]
    fn a_full_width_bar_spans_the_monitor_flush_with_its_edge() {
        let second = MonitorRect { x: -2560, y: 0, width: 2560, height: 1440 };
        let g = full_span(dock_geometry(second, 2560, 1.0, 48.0, 0.0, DockEdge::Bottom), second, true);
        assert_eq!((g.x, g.width, g.y + g.height as i32), (-2560, 2560, 1440));
        let floating = dock_geometry(second, 2560, 1.0, 48.0, 10.0, DockEdge::Bottom);
        assert_eq!(full_span(floating, second, false), floating);
        let mut s = crate::storage::settings::Settings { full_width: true, dock_offset: 24.0, ..Default::default() };
        assert_eq!(s.edge_offset(), 0.0, "flush with the edge");
        s.position = "left".into();
        assert!(!s.full_bar(), "side docks stay columns");
        assert_eq!(s.edge_offset(), 24.0);
    }

    #[test]
    fn a_relayout_to_the_same_rect_leaves_the_window_alone() {
        let at = MonitorRect { x: 38, y: 552, width: 1843, height: 528 };
        assert!(same_place(at, at));
        assert!(same_place(at, MonitorRect { x: 39, height: 527, ..at }), "1 px rounding is no move");
        assert!(!same_place(at, MonitorRect { y: 550, ..at }));
        assert!(!same_place(at, MonitorRect { width: 1900, ..at }));
    }

    #[test]
    fn the_reserved_band_is_the_bar_plus_its_offset_never_the_popover_space() {
        assert_eq!(reserved_thickness(48.0, 10.0, DockEdge::Bottom), 58.0);
        assert_eq!(reserved_thickness(58.0, 48.0, DockEdge::Top), 106.0);
        assert_eq!(reserved_thickness(48.0, 10.0, DockEdge::Left), 70.0, "side docks are 1.25x thicker");
        assert_eq!(reserved_thickness(58.0, 48.0, DockEdge::Right), MAX_RESERVED);
    }

    #[test]
    fn the_strip_between_the_bar_and_the_edge_is_not_away() {
        let monitor = RECT { left: 0, top: 0, right: 2560, bottom: 1440 };
        let pill = [RECT { left: 900, top: 1300, right: 1660, bottom: 1380 }];
        assert!(in_edge_gap(POINT { x: 1200, y: 1420 }, &pill, monitor, DockEdge::Bottom));
        assert!(!in_edge_gap(POINT { x: 600, y: 1420 }, &pill, monitor, DockEdge::Bottom), "beside the bar");
        assert!(!in_edge_gap(POINT { x: 1200, y: 1200 }, &pill, monitor, DockEdge::Bottom), "above the bar");
        assert!(!in_edge_gap(POINT { x: 1200, y: 1420 }, &[], monitor, DockEdge::Bottom));
        let side = [RECT { left: 2480, top: 400, right: 2540, bottom: 1000 }];
        assert!(in_edge_gap(POINT { x: 2550, y: 700 }, &side, monitor, DockEdge::Right));
        assert!(!in_edge_gap(POINT { x: 2550, y: 1100 }, &side, monitor, DockEdge::Right));
    }

    #[test]
    fn an_idle_dock_window_is_cut_to_its_bar_never_its_popover_space() {
        // Secondary 2560x1440 screen at x -2560, 2458x528 dock window, pill near its bottom edge.
        let window = RECT { left: -2509, top: 912, right: -51, bottom: 1440 };
        let pill = RECT { left: -1700, top: 1360, right: -860, bottom: 1430 };
        let headroom = RECT { left: -1690, top: 1330, right: -870, bottom: 1360 };
        let shape = dock_shape(&[pill, headroom], window, 100).unwrap();
        // Window coordinates: the bar's box + 100 px, clipped to the window (bottom edge reached).
        assert_eq!(shape, RECT { left: 709, top: 318, right: 1749, bottom: 528 });
        assert!(shape.bottom - shape.top < 528 / 2, "the 470 px popover space is not part of it");
        // A margin wider than the window never leaves it.
        assert_eq!(dock_shape(&[pill], window, 5000), Some(RECT { left: 0, top: 0, right: 2458, bottom: 528 }));
        // Nothing registered (page not loaded yet): the whole window, as before.
        assert_eq!(dock_shape(&[], window, 100), None);
        assert_eq!(dock_shape(&[RECT { left: 5, top: 5, right: 5, bottom: 9 }], window, 100), None, "empty rects are ignored");
        // Auto-hidden: the bar slid below the window. A strip along the bottom edge stays, never the whole window.
        let slid_out = RECT { left: -1700, top: 1450, right: -860, bottom: 1520 };
        assert_eq!(dock_shape(&[slid_out], window, 100), Some(RECT { left: 709, top: 428, right: 1749, bottom: 528 }));
        // A rect off a corner (stale page) is pulled onto it: never an inverted region.
        assert_eq!(dock_shape(&[RECT { left: 4000, top: 0, right: 4100, bottom: 50 }], window, 10), Some(RECT { left: 2448, top: 0, right: 2458, bottom: 10 }));
    }

    #[test]
    fn the_cursor_is_reposted_when_it_crosses_into_or_out_of_an_overlay() {
        assert!(crossed_edge(None, true), "first sample on a rect");
        assert!(!crossed_edge(None, false), "first sample off every rect: nothing to re-post");
        assert!(crossed_edge(Some(false), true), "entered");
        assert!(crossed_edge(Some(true), false), "left: the app below gets the pointer back at once");
        assert!(!crossed_edge(Some(true), true));
        assert!(!crossed_edge(Some(false), false));
    }

    #[test]
    fn dock_snaps_to_top_and_bottom_edges() {
        let top = dock_geometry(FHD, 1920, 1.0, 58.0, EDGE_MARGIN, DockEdge::Top);
        let bottom = dock_geometry(FHD, 1920, 1.0, 58.0, EDGE_MARGIN, DockEdge::Bottom);
        assert_eq!(top.y, 0);
        assert_eq!(bottom.y, 1080 - 538);
        // Secondary monitor to the left, 150% scaling.
        let second = MonitorRect { x: -2560, y: 200, width: 2560, height: 1440 };
        let g = dock_geometry(second, 2560, 1.5, 58.0, EDGE_MARGIN, DockEdge::Top);
        assert_eq!((g.y, g.height), (200, 807));
        assert!(g.x >= -2560 && g.x + g.width as i32 <= 0);
    }

    #[test]
    fn toasts_stack_upward_from_a_bottom_dock_and_downward_from_a_top_dock() {
        let pill_extent = (EDGE_MARGIN + 58.0 + TOAST_GAP) as i32; // 80
        let above = toast_geometry(FHD, 1.0, 58.0, EDGE_MARGIN, DockEdge::Bottom);
        // Window ends exactly TOAST_GAP above the pill.
        assert_eq!(above.y + above.height as i32, 1080 - pill_extent);
        let below = toast_geometry(FHD, 1.0, 58.0, EDGE_MARGIN, DockEdge::Top);
        // Window starts exactly TOAST_GAP below the pill.
        assert_eq!(below.y, pill_extent);
        assert_eq!((above.width, above.height), (440, 380));
        // The toast window never overlaps the pill for any size preset.
        for dock_h in [46.0, 58.0, 70.0] {
            let t = toast_geometry(FHD, 1.0, dock_h, EDGE_MARGIN, DockEdge::Bottom);
            assert!(t.y + t.height as i32 <= 1080 - (EDGE_MARGIN + dock_h) as i32);
        }
    }

    #[test]
    fn drag_release_picks_the_nearest_edge() {
        assert_eq!(edge_for_cursor(100.0, FHD), DockEdge::Top);
        assert_eq!(edge_for_cursor(539.0, FHD), DockEdge::Top);
        assert_eq!(edge_for_cursor(540.0, FHD), DockEdge::Bottom);
        assert_eq!(edge_for_cursor(1079.0, FHD), DockEdge::Bottom);
        let second = MonitorRect { x: 0, y: -1080, width: 1920, height: 1080 };
        assert_eq!(edge_for_cursor(-900.0, second), DockEdge::Top);
        assert_eq!(edge_for_cursor(-100.0, second), DockEdge::Bottom);
    }

    const MON: RECT = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };

    #[test]
    fn side_docks_are_full_height_columns_flush_with_their_edge() {
        let left = dock_geometry(FHD, 1920, 1.0, 58.0, EDGE_MARGIN, DockEdge::Left);
        assert_eq!((left.x, left.height), (0, 1037));
        assert_eq!(left.y, (1080 - 1037) / 2 + 1);
        assert!(left.width as f64 >= POPOVER_SPACE + VERTICAL_THICKNESS);
        let right = dock_geometry(FHD, 1920, 1.0, 58.0, EDGE_MARGIN, DockEdge::Right);
        assert_eq!(right.x + right.width as i32, 1920);
        // Toasts sit beside the column, at the bottom of the screen, never over it.
        let t = toast_geometry(FHD, 1.0, 58.0, EDGE_MARGIN, DockEdge::Right);
        assert!(t.x + t.width as i32 <= 1920 - VERTICAL_THICKNESS as i32);
        assert_eq!(t.y + t.height as i32, 1080 - EDGE_MARGIN as i32);
        for e in ["left", "right", "top", "bottom"] {
            assert_eq!(DockEdge::parse(e).as_str(), e);
        }
    }

    #[test]
    fn side_docks_reveal_at_their_own_edge_within_their_height() {
        let span = dock_span_on(MON, DockEdge::Left);
        assert_eq!(span, (22, 1058));
        assert!(at_reveal_edge(POINT { x: 0, y: 500 }, MON, span, DockEdge::Left));
        assert!(!at_reveal_edge(POINT { x: 1919, y: 500 }, MON, span, DockEdge::Left));
        assert!(at_reveal_edge(POINT { x: 1919, y: 500 }, MON, span, DockEdge::Right));
        assert!(!at_reveal_edge(POINT { x: 0, y: 5 }, MON, span, DockEdge::Left), "outside the column's height");
    }
    const MON2: RECT = RECT { left: 1920, top: 0, right: 4480, bottom: 1440 };

    fn fg(class: &str, rect: RECT) -> ForegroundInfo {
        ForegroundInfo { class: class.into(), own_process: false, zoomed: false, has_caption: false, has_thick_frame: false, rect, monitor: MON }
    }

    #[test]
    fn borderless_fullscreen_game_in_front_hides_the_dock() {
        let game = fg("UnrealWindow", MON);
        assert!(should_hide_for(Some(&game), MON, false));
        assert!(should_hide_for(Some(&game), MON, true));
        // Exclusive fullscreen that kept a caption style still counts when D3D says so.
        let captioned = ForegroundInfo { has_caption: true, ..fg("RiotWindowClass", MON) };
        assert!(should_hide_for(Some(&captioned), MON, true));
        assert!(!should_hide_for(Some(&captioned), MON, false));
    }

    #[test]
    fn alt_tab_out_of_a_game_wakes_the_dock_immediately() {
        // The game is still running (and D3D fullscreen may still be reported), but the foreground
        // is now the task switcher / desktop / a normal app: the dock must be shown.
        for class in SHELL_CLASSES {
            assert!(!should_hide_for(Some(&fg(class, MON)), MON, true), "{class} must not hide the dock");
        }
        let browser = ForegroundInfo { has_caption: true, ..fg("Chrome_WidgetWin_1", RECT { left: 100, top: 100, right: 1500, bottom: 900 }) };
        assert!(!should_hide_for(Some(&browser), MON, true));
        let discord = fg("Chrome_WidgetWin_1", RECT { left: 0, top: 0, right: 1200, bottom: 800 });
        assert!(!should_hide_for(Some(&discord), MON, true));
        assert!(!should_hide_for(None, MON, true));
        // Desktop-only mode: the wallpaper, shell surfaces and Orbit keep the dock; any app window hides it.
        assert!(desktop_in_front(None));
        assert!(desktop_in_front(Some(&fg("Progman", MON))));
        assert!(desktop_in_front(Some(&fg("WorkerW", MON))));
        assert!(desktop_in_front(Some(&ForegroundInfo { own_process: true, ..fg("Chrome_WidgetWin_1", MON) })));
        assert!(!desktop_in_front(Some(&browser)));
    }

    #[test]
    fn maximized_windows_orbit_and_other_monitors_never_hide_the_dock() {
        let maximized = ForegroundInfo { zoomed: true, has_caption: true, has_thick_frame: true, ..fg("ConsoleWindowClass", MON) };
        assert!(!should_hide_for(Some(&maximized), MON, false));
        // Regression: a game left running keeps QUNS at D3D-fullscreen; a maximized window in
        // front must still show the dock.
        assert!(!should_hide_for(Some(&maximized), MON, true));
        let own = ForegroundInfo { own_process: true, ..fg("Tauri Window", MON) };
        assert!(!should_hide_for(Some(&own), MON, true));
        let elsewhere = ForegroundInfo { monitor: MON2, ..fg("UnrealWindow", MON2) };
        assert!(!should_hide_for(Some(&elsewhere), MON, true));
    }

    /// Issue #3: a *maximized* browser whose video goes fullscreen stays zoomed but drops its caption
    /// and frame (values measured on Edge 2026-12-02). Before v1.0.2 every zoomed window kept the dock up.
    #[test]
    fn maximized_browser_entering_video_fullscreen_hides_the_dock() {
        let maximized = ForegroundInfo {
            zoomed: true,
            has_caption: true,
            has_thick_frame: true,
            ..fg("Chrome_WidgetWin_1", RECT { left: -8, top: -8, right: 1928, bottom: 1088 })
        };
        assert!(!should_hide_for(Some(&maximized), MON, false));
        let video = ForegroundInfo { zoomed: true, ..fg("Chrome_WidgetWin_1", MON) };
        assert!(should_hide_for(Some(&video), MON, true));
        assert!(should_hide_for(Some(&video), MON, false));
    }

    /// Real Win32 inspection path: a borderless popup covering the monitor is detected as
    /// fullscreen, a captioned window of the same size is not. The windows are never shown.
    #[test]
    fn win32_window_inspection_feeds_the_rule() {
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW, WS_POPUP,
        };
        use windows::core::w;
        unsafe {
            let (w_, h_) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
            let make = |style| {
                CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("orbit-test"), style, 0, 0, w_, h_, None, None, None, None)
                    .expect("create test window")
            };
            let popup = make(WS_POPUP);
            let framed = make(WS_OVERLAPPEDWINDOW);
            let p = foreground_info(popup).expect("popup info");
            let f = foreground_info(framed).expect("framed info");
            // Our own test process owns them: the own-process guard must reject both as-is…
            assert!(p.own_process && !should_hide_for(Some(&p), p.monitor, true));
            // …and with the guard lifted (as if another process) only the borderless one hides.
            let foreign_popup = ForegroundInfo { own_process: false, ..p.clone() };
            let foreign_framed = ForegroundInfo { own_process: false, ..f.clone() };
            assert!(should_hide_for(Some(&foreign_popup), p.monitor, false));
            assert!(!should_hide_for(Some(&foreign_framed), f.monitor, false));
            let _ = DestroyWindow(popup);
            let _ = DestroyWindow(framed);
        }
    }

    #[test]
    fn maximized_borderless_games_hide_the_dock() {
        // Unreal windowed fullscreen (Valorant): a zoomed WS_POPUP covering the monitor.
        let game = ForegroundInfo { zoomed: true, ..fg("UnrealWindow", MON) };
        assert!(should_hide_for(Some(&game), MON, false));
        // A maximized app that only dropped its caption still has its resize frame: dock stays.
        let framed = ForegroundInfo { zoomed: true, has_thick_frame: true, ..fg("Chrome_WidgetWin_1", MON) };
        assert!(!should_hide_for(Some(&framed), MON, true));
    }

    #[test]
    fn only_a_still_long_dwell_at_the_edge_peeks_over_fullscreen() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let p = POINT { x: 900, y: 1079 };
        let mut d = EdgeDwell::default();
        // Resting still with no button: fires only once 650 ms have passed.
        assert!(!d.step(true, false, p, at(0)));
        assert!(!d.step(true, false, POINT { x: 901, y: 1079 }, at(600)));
        assert!(d.step(true, false, p, at(660)));
        // A flick moves through the edge: every sample restarts the clock.
        let mut d = EdgeDwell::default();
        for (i, x) in (0..10).map(|i| (i, 300 + i as i32 * 80)) {
            assert!(!d.step(true, false, POINT { x, y: 1079 }, at(i * 100)));
        }
        // Holding a button (firing) or leaving the edge resets it.
        let mut d = EdgeDwell::default();
        assert!(!d.step(true, false, p, at(0)));
        assert!(!d.step(true, true, p, at(700)));
        assert!(!d.step(true, false, p, at(800)));
        assert!(!d.step(false, false, p, at(1500)));
        assert!(!d.step(true, false, p, at(1600)));
    }

    #[test]
    fn foreground_wake_is_consumed_once() {
        notify_foreground_changed();
        assert!(wait_foreground_change(Duration::from_millis(10)));
        assert!(!wait_foreground_change(Duration::from_millis(10)));
    }

    const PILL: RECT = RECT { left: 700, top: 1012, right: 1220, bottom: 1070 };
    const SPAN: (i32, i32) = (38, 1881);

    fn pt(x: i32, y: i32) -> POINT {
        POINT { x, y }
    }

    #[test]
    fn the_edge_of_another_display_does_not_trigger_fast_polling() {
        assert!(near_edge(pt(100, MON.bottom - 1), MON, DockEdge::Bottom, 240));
        assert!(!near_edge(pt(-10, MON.bottom - 1), MON, DockEdge::Bottom, 240));
        assert!(!near_edge(pt(MON.right, 200), MON, DockEdge::Right, 240));
        assert!(!near_edge(pt(100, MON.top - 1), MON, DockEdge::Top, 240));
    }

    #[test]
    fn other_monitors_reveal_within_their_own_centered_span() {
        // Second screen to the left of the main one, 1920 wide.
        let left = RECT { left: -1920, top: 120, right: 0, bottom: 1200 };
        let span = dock_span_on(left, DockEdge::Bottom);
        assert_eq!(span, (-1882, -38));
        assert!(at_reveal_edge(pt(-960, 1199), left, span, DockEdge::Bottom));
        assert!(at_reveal_edge(pt(-960, 120), left, span, DockEdge::Top));
        assert!(!at_reveal_edge(pt(-960, 1195), left, span, DockEdge::Bottom));
        assert!(!at_reveal_edge(pt(-1910, 1199), left, span, DockEdge::Bottom));
        assert_eq!(dock_span_on(MON, DockEdge::Bottom), (38, 1882));
    }

    #[test]
    fn auto_hide_hysteresis_is_24px_around_the_dock() {
        assert!(near_any(pt(800, 1040), &[PILL], 24));
        assert!(near_any(pt(700 - 24, 1040), &[PILL], 24));
        assert!(near_any(pt(900, 1012 - 24), &[PILL], 24));
        assert!(!near_any(pt(700 - 25, 1040), &[PILL], 24));
        assert!(!near_any(pt(900, 1012 - 25), &[PILL], 24));
        // An open flyout's rect extends the "near" area.
        let flyout = RECT { left: 760, top: 600, right: 1100, bottom: 1000 };
        assert!(near_any(pt(900, 620), &[PILL, flyout], 24));
        assert!(!near_any(pt(900, 620), &[PILL], 24));
    }

    #[test]
    fn reveal_only_within_3px_of_the_docked_edge() {
        // Bottom: last pixel row is 1079.
        for y in 1076..=1079 {
            assert!(at_reveal_edge(pt(900, y), MON, SPAN, DockEdge::Bottom), "y={y}");
        }
        assert!(!at_reveal_edge(pt(900, 1075), MON, SPAN, DockEdge::Bottom));
        assert!(!at_reveal_edge(pt(900, 1079), MON, SPAN, DockEdge::Top));
        // Top.
        for y in 0..=3 {
            assert!(at_reveal_edge(pt(900, y), MON, SPAN, DockEdge::Top), "y={y}");
        }
        assert!(!at_reveal_edge(pt(900, 4), MON, SPAN, DockEdge::Top));
        // Outside the dock's horizontal span or on another monitor below.
        assert!(!at_reveal_edge(pt(10, 1079), MON, SPAN, DockEdge::Bottom));
        assert!(!at_reveal_edge(pt(1900, 1079), MON, SPAN, DockEdge::Bottom));
        assert!(!at_reveal_edge(pt(900, 1080), MON, SPAN, DockEdge::Bottom));
    }

    fn away() -> AutoHideSample {
        AutoHideSample { away: true, ..Default::default() }
    }

    #[test]
    fn auto_hide_uses_the_live_delay_and_does_not_delay_edge_reveal() {
        let t = Instant::now();
        let ms = Duration::from_millis;
        let mut auto = AutoHide::default();
        assert_eq!(auto.step(Some(ms(1200)), away(), t), None);
        assert_eq!(auto.step(Some(ms(1200)), away(), t + ms(1199)), None);
        assert_eq!(auto.step(Some(ms(1200)), away(), t + ms(1200)), Some(AutoHideEffect::StartHide));
        let edge = AutoHideSample { at_edge: true, ..away() };
        assert_eq!(auto.step(Some(ms(1200)), edge, t + ms(1210)), Some(AutoHideEffect::Reveal));
        assert_eq!(auto.step(Some(ms(1200)), away(), t + ms(1300)), None);
        assert_eq!(auto.step(Some(ms(100)), away(), t + ms(1400)), Some(AutoHideEffect::StartHide));
        assert_eq!(auto.step(None, away(), t + ms(1410)), Some(AutoHideEffect::Reveal));
    }

    #[test]
    fn auto_hide_waits_for_the_grace_delay_then_slides_out() {
        let t0 = Instant::now();
        let mut a = AutoHide::default();
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0 + Duration::from_millis(399)), None);
        // Coming back resets the grace timer.
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), AutoHideSample::default(), t0 + Duration::from_millis(420)), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0 + Duration::from_millis(500)), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0 + Duration::from_millis(899)), None);
        let t1 = t0 + Duration::from_millis(900);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t1), Some(AutoHideEffect::StartHide));
        assert!(a.is_hidden());
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t1 + Duration::from_millis(100)), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t1 + SLIDE_OUT), Some(AutoHideEffect::FinishHide));
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t1 + SLIDE_OUT * 3), None);
    }

    #[test]
    fn a_dock_that_just_replaced_the_taskbar_stays_up_a_moment() {
        // Its first appearance (sign-in, update): slid away 0.4 s later it read as a flash, not as the new taskbar.
        let t0 = Instant::now();
        let mut a = AutoHide::default();
        a.stay_up_until(t0 + FIRST_SHOW_HOLD);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0 + FIRST_SHOW_HOLD - Duration::from_millis(1)), None);
        assert!(!a.is_hidden());
        // Then the usual grace runs from the end of the hold.
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0 + FIRST_SHOW_HOLD), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t0 + FIRST_SHOW_HOLD + AUTO_HIDE_GRACE), Some(AutoHideEffect::StartHide));
        // A hold already over changes nothing.
        let mut b = AutoHide::default();
        b.stay_up_until(t0);
        b.step(Some(AUTO_HIDE_GRACE), away(), t0);
        assert_eq!(b.step(Some(AUTO_HIDE_GRACE), away(), t0 + AUTO_HIDE_GRACE), Some(AutoHideEffect::StartHide));
        // The edge and an open flyout behave as usual during the hold: nothing to reveal, nothing hidden.
        let mut c = AutoHide::default();
        c.stay_up_until(t0 + FIRST_SHOW_HOLD);
        let edge = AutoHideSample { at_edge: true, away: true, hold: false };
        let held = AutoHideSample { away: true, hold: true, at_edge: false };
        assert_eq!(c.step(Some(AUTO_HIDE_GRACE), edge, t0), None);
        assert_eq!(c.step(Some(AUTO_HIDE_GRACE), held, t0 + Duration::from_secs(1)), None);
        assert!(!c.is_hidden());
        // Once slid away, the edge still reveals it (the hold only keeps a shown dock up).
        assert_eq!(b.step(Some(AUTO_HIDE_GRACE), edge, t0 + Duration::from_secs(1)), Some(AutoHideEffect::Reveal));
    }

    #[test]
    fn auto_hide_reveals_only_at_the_edge() {
        let t0 = Instant::now();
        let mut a = AutoHide::default();
        a.step(Some(AUTO_HIDE_GRACE), away(), t0);
        a.step(Some(AUTO_HIDE_GRACE), away(), t0 + AUTO_HIDE_GRACE);
        a.step(Some(AUTO_HIDE_GRACE), away(), t0 + AUTO_HIDE_GRACE + SLIDE_OUT);
        // Hovering where the pill used to be (no rects while hidden -> not "away") does nothing.
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), AutoHideSample::default(), t0 + Duration::from_secs(2)), None);
        assert!(a.is_hidden());
        let edge = AutoHideSample { at_edge: true, away: true, hold: false };
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), edge, t0 + Duration::from_secs(3)), Some(AutoHideEffect::Reveal));
        assert!(!a.is_hidden());
        // Resting on the edge away from the pill never re-hides (no ping-pong).
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), edge, t0 + Duration::from_secs(10)), None);
        // Touching the edge mid-slide also brings it back.
        let mut b = AutoHide::default();
        b.step(Some(AUTO_HIDE_GRACE), away(), t0);
        assert_eq!(b.step(Some(AUTO_HIDE_GRACE), away(), t0 + AUTO_HIDE_GRACE), Some(AutoHideEffect::StartHide));
        assert_eq!(b.step(Some(AUTO_HIDE_GRACE), edge, t0 + AUTO_HIDE_GRACE + Duration::from_millis(50)), Some(AutoHideEffect::Reveal));
    }

    #[test]
    fn handoff_needs_paint_and_hit_regions_in_both_modes_and_recovery_in_shell_mode() {
        for exclusive in [false, true] {
            assert!(!ready_to_take_over(false, true, exclusive, true));
            assert!(!ready_to_take_over(true, false, exclusive, true));
            assert!(ready_to_take_over(true, true, exclusive, true));
        }
        assert!(!ready_to_take_over(true, true, true, false));
        assert!(ready_to_take_over(true, true, false, false));
    }

    #[test]
    fn pointer_leaving_a_hover_preview_allows_repeated_hide_and_reveal() {
        let monitor = RECT { left: 0, top: 0, right: 1920, bottom: 1200 };
        let window = RECT { left: 39, top: 557, right: 1882, bottom: 1200 };
        let rects = [
            RECT { left: 410, top: 1110, right: 1510, bottom: 1190 },
            RECT { left: 680, top: 910, right: 980, bottom: 1100 },
        ];
        let sample = |x, y| cursor_sample(POINT { x, y }, monitor, window, DockEdge::Bottom, &rects, 8, false);
        let mut auto = AutoHide::default();
        let mut t = Instant::now();
        for _ in 0..3 {
            assert_eq!(auto.step(Some(AUTO_HIDE_GRACE), sample(800, 1000), t), None);
            t += AUTO_HIDE_GRACE;
            assert_eq!(auto.step(Some(AUTO_HIDE_GRACE), sample(800, 1000), t), None);
            assert_eq!(auto.step(Some(AUTO_HIDE_GRACE), sample(900, 500), t), None);
            t += AUTO_HIDE_GRACE;
            assert_eq!(auto.step(Some(AUTO_HIDE_GRACE), sample(900, 500), t), Some(AutoHideEffect::StartHide));
            t += SLIDE_OUT;
            assert_eq!(auto.step(Some(AUTO_HIDE_GRACE), sample(900, 500), t), Some(AutoHideEffect::FinishHide));
            assert_eq!(auto.step(Some(AUTO_HIDE_GRACE), sample(900, 1199), t), Some(AutoHideEffect::Reveal));
        }
    }

    #[test]
    fn open_flyouts_hold_the_dock_open() {
        let t0 = Instant::now();
        let held = AutoHideSample { away: true, hold: true, at_edge: false };
        let mut a = AutoHide::default();
        for ms in [0, 400, 5000] {
            assert_eq!(a.step(Some(AUTO_HIDE_GRACE), held, t0 + Duration::from_millis(ms)), None);
        }
        assert!(!a.is_hidden());
        // Releasing the hold starts a fresh grace period.
        let t1 = t0 + Duration::from_secs(6);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t1), None);
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), away(), t1 + AUTO_HIDE_GRACE), Some(AutoHideEffect::StartHide));
        // A menu summoned from the keyboard reveals a hidden dock.
        assert_eq!(a.step(Some(AUTO_HIDE_GRACE), held, t1 + Duration::from_secs(1)), Some(AutoHideEffect::Reveal));
    }

    #[test]
    fn turning_auto_hide_off_restores_the_dock_immediately() {
        let t0 = Instant::now();
        let mut a = AutoHide::default();
        a.step(Some(AUTO_HIDE_GRACE), away(), t0);
        a.step(Some(AUTO_HIDE_GRACE), away(), t0 + AUTO_HIDE_GRACE);
        assert_eq!(a.step(None, away(), t0 + Duration::from_secs(1)), Some(AutoHideEffect::Reveal));
        for s in 2..5 {
            assert_eq!(a.step(None, away(), t0 + Duration::from_secs(s)), None);
        }
        assert!(!a.is_hidden());
        // A fullscreen hide that interrupts the slide leaves it hidden, not half-way.
        let mut b = AutoHide::default();
        b.step(Some(AUTO_HIDE_GRACE), away(), t0);
        b.step(Some(AUTO_HIDE_GRACE), away(), t0 + AUTO_HIDE_GRACE);
        b.settle();
        assert_eq!(b.step(Some(AUTO_HIDE_GRACE), away(), t0 + Duration::from_secs(5)), None);
        assert!(b.is_hidden());
    }

    #[test]
    fn dock_edge_round_trips() {
        assert_eq!(DockEdge::parse("top"), DockEdge::Top);
        assert_eq!(DockEdge::parse("bottom"), DockEdge::Bottom);
        assert_eq!(DockEdge::parse("sideways"), DockEdge::Bottom);
        assert_eq!(DockEdge::Top.as_str(), "top");
    }
}

