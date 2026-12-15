mod commands;
mod diagnostics;
mod graphics;
mod i18n;
mod lru;
mod providers;
mod storage;
mod updater;
mod win32;

use parking_lot::RwLock;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};

use i18n::{Lang, Text, tr};
use storage::db::Db;
use storage::settings::Settings;
use win32::sentinel::{self, SentinelEvent};
use win32::taskbar;
use win32::window_manager;

pub use win32::guardian::GUARDIAN_FLAG;
pub use win32::session_shell::CHILD_FLAG as SESSION_DOCK_FLAG;
pub use win32::win_key::WINKEY_FLAG;

/// Called by the per-user uninstaller before deleting the executable.
pub fn restore_classic_start() -> bool {
    win32::scheduled_start::restore().is_ok()
}

/// Consume the trial before starting WebView2, so a failed paint or a
/// second-instance exit cannot silently repeat the test at every sign-in.
pub fn accept_sign_in_launch(args: &[String]) -> bool {
    use win32::scheduled_start::{self, Schedule};
    let Some(mode) = Schedule::from_args(args) else { return true };
    diagnostics::mark_start();
    if scheduled_start::active() != Some(mode) {
        return false;
    }
    win32::startup_timing::observe_taskbar();
    // No Task Scheduler COM connection on the permanent startup path.
    if mode == Schedule::Trial && scheduled_start::set(mode, false).is_err() {
        diagnostics::note("startup", "warn", "will retry sign-in cleanup when the dock is ready");
    }
    true
}

const TRAY_ID: &str = "orbit-tray";

/// Entry point of the out-of-process taskbar guardian (see win32/guardian.rs).
pub fn run_guardian(pid: u32) {
    win32::guardian::run(pid);
}

/// Entry point of the Windows key helper process (see win32/win_key.rs).
pub fn run_win_key_helper(args: &[String]) {
    win32::win_key::run_helper(args);
}

pub struct AppState {
    pub db: Db,
    pub settings: RwLock<Settings>,
    session_ready: Option<win32::session_shell::ReadySignal>,
}

impl AppState {
    pub fn is_session_shell(&self) -> bool {
        self.session_ready.is_some()
    }
}

pub fn is_session_shell() -> bool {
    win32::session_shell::configured_for_logon()
}

pub fn run_session_shell() {
    win32::session_shell::run();
}

pub fn run_session_dock(id: u128) {
    if !is_session_shell() {
        return;
    }
    if let Ok(ready) = win32::session_shell::ReadySignal::open(id) {
        run_dock(Some(ready));
    }
}

/// Restore the native taskbar and exit the process.
pub fn restore_and_quit(app: &AppHandle, reason: &str) {
    win32::exit_log(&format!("quit: {reason}"));
    win32::win_key::set_enabled(app, None);
    taskbar::restore_for_exit();
    win32::arm_exit_watchdog();
    app.exit(0);
}

/// Emergency hotkey: native taskbar back, persist "native" mode, dock re-centered on primary/bottom.
fn emergency_restore(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.is_session_shell() {
        restore_and_quit(app, "exclusive session: restore Explorer");
        return;
    }
    taskbar::restore();
    {
        let mut settings = state.settings.write();
        settings.taskbar_mode = "native".into();
        settings.position = "bottom".into();
        settings.monitor = None;
        settings.monitor_pinned = false;
        // `taskbar::restore` gave the whole work area back: keep it that way.
        settings.window_overlap = "float".into();
        let _ = settings.save(&state.db);
    }
    let settings = state.settings.read().clone();
    let lang = Lang::parse(&settings.language);
    let _ = app.emit("settings:changed", &settings);
    window_manager::relayout_and_broadcast(app);
    window_manager::push_toast(
        app,
        serde_json::json!({
            "id": "emergency-restore",
            "title": tr(lang, Text::ToastTaskbarRestored),
            "subtitle": tr(lang, Text::ToastTaskbarRestoredSub),
            "kind": "system",
        }),
    );
}

fn tray_menu(app: &AppHandle, lang: Lang) -> tauri::Result<Menu<tauri::Wry>> {
    let settings_item = MenuItem::with_id(app, "settings", tr(lang, Text::TraySettings), true, None::<&str>)?;
    let widgets_item = MenuItem::with_id(app, "picker", tr(lang, Text::TrayAddWidgets), true, None::<&str>)?;
    let restore_item = MenuItem::with_id(app, "restore", tr(lang, Text::TrayRestore), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", tr(lang, Text::TrayRestoreQuit), true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    Menu::with_items(app, &[&widgets_item, &settings_item, &separator, &restore_item, &quit_item])
}

fn build_tray(app: &AppHandle, lang: Lang) -> tauri::Result<()> {
    let menu = tray_menu(app, lang)?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID).tooltip("Orbit").menu(&menu);
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            // Menu events arrive on the main thread, where creating a window is safe.
            label @ ("settings" | "picker") => {
                if let Err(err) = window_manager::open_modal(app, label, None) {
                    eprintln!("[orbit] {err}");
                }
            }
            "restore" => emergency_restore(app),
            "quit" => restore_and_quit(app, "tray menu « Quitter »"),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

/// Re-label the tray menu after a language switch.
pub fn refresh_tray_language(app: &AppHandle, language: &str) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    match tray_menu(app, Lang::parse(language)) {
        Ok(menu) => {
            let _ = tray.set_menu(Some(menu));
        }
        Err(err) => eprintln!("[orbit] could not rebuild the tray menu: {err}"),
    }
}

pub fn run() {
    run_dock(None);
}

/// In both modes the first interactive frame takes priority over
/// scanning installed applications and contacting widget providers.
fn start_background_services(handle: &AppHandle) {
    let snapshot = handle
        .state::<AppState>()
        .db
        .kv_get("app_index")
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default();
    let index_handle = handle.clone();
    win32::app_search::start(snapshot, move |hits| {
        if let Ok(json) = serde_json::to_string(hits) {
            let _ = index_handle.state::<AppState>().db.kv_set("app_index", &json);
        }
        let _ = index_handle.emit("apps-index-updated", hits.len());
    });
    providers::api_poller::start(handle.clone());
}

fn run_dock(session_ready: Option<win32::session_shell::ReadySignal>) {
    diagnostics::mark_start();
    // A `tauri dev` build loads its pages from the Vite server. Relaunched without it (Windows
    // restoring apps at sign-in), every overlay would show a full-size "can't reach this page".
    #[cfg(not(feature = "custom-protocol"))]
    {
        // Vite binds `localhost`, which Node resolves to ::1 on Windows: probe IPv4 and IPv6.
        let vite_up = [std::net::SocketAddr::from(([127, 0, 0, 1], 1420)), std::net::SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, 1420))]
            .iter()
            .any(|addr| std::net::TcpStream::connect_timeout(addr, std::time::Duration::from_millis(500)).is_ok());
        if !vite_up {
            return;
        }
    }

    // Invariant 4: refuse to start (and touch nothing) when another instance is running.
    let Some(instance_guard) = win32::acquire_single_instance() else {
        return;
    };
    win32::install_crash_guards();
    win32::startup_timing::observe_taskbar();
    let session_shell = session_ready.is_some();
    if session_shell {
        // The session host already supervises this process and restores Explorer.
        taskbar::init_exclusive();
    } else {
        taskbar::init();
        win32::guardian::spawn();
    }

    // Orbit's async work is a handful of HTTPS polls and short blocking commands: two workers
    // are plenty, and far cheaper than Tokio's default of one thread (and stack) per logical core.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(8)
        .thread_name("orbit-async")
        .enable_all()
        .build()
        .expect("build the async runtime");
    tauri::async_runtime::set(runtime.handle().clone());

    let db = Db::open().expect(r"open %APPDATA%\datcore-orbit\orbit.db");
    let settings = Settings::load(&db);
    // Autostart follows the setting (on for a fresh install) and is re-pointed at this exe on every
    // start, so a moved or renamed copy keeps launching with Windows.
    // Builds run from cargo's `target\` (dev, e2e) never register implicitly; the Settings toggle still does.
    let build_output = std::env::current_exe().map(|p| p.components().any(|c| c.as_os_str().eq_ignore_ascii_case("target") || c.as_os_str().eq_ignore_ascii_case("debug"))).unwrap_or(true);
    if settings.launch_at_login && !build_output && !session_shell && win32::scheduled_start::active().is_none() {
        let _ = win32::set_launch_at_login(true);
    }

    let context = tauri::generate_context!();
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());
    if context.config().plugins.0.contains_key("updater") {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    let app = builder
        .manage(AppState { db, settings: RwLock::new(settings), session_ready })
        // Image-frame widget files (read-only, our own file names only).
        .register_asynchronous_uri_scheme_protocol("wgmedia", |_ctx, request, responder| {
            let path = request.uri().path().to_string();
            std::thread::spawn(move || responder.respond(storage::media::response(&path)));
        })
        .register_asynchronous_uri_scheme_protocol("glass", |_ctx, request, responder| {
            let query = request.uri().query().unwrap_or("");
            let panel = query.split('&').any(|p| p == "panel=1");
            let dock = query.split('&').find_map(|p| p.strip_prefix("dock="));
            responder.respond(graphics::capture_response(panel, dock));
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::is_session_shell,
            diagnostics::dock_startup_ms,
            win32::startup_timing::startup_report,
            commands::set_sign_in_trial,
            commands::set_priority_start,
            commands::list_startup_apps,
            commands::set_startup_app_paused,
            commands::update_settings,
            commands::get_dock_layout,
            commands::set_hit_regions,
            commands::overlay_ready,
            commands::snap_dock_to_cursor,
            commands::set_dock_position,
            commands::set_taskbar_mode,
            commands::restore_taskbar_and_quit,
            commands::open_window,
            commands::close_window,
            commands::push_toast,
            commands::toast_take_pending,
            commands::toast_idle,
            commands::set_telemetry_demand,
            commands::set_glass_rect,
            commands::get_glass_status,
            commands::user_display_name,
            commands::set_menu_backdrop,
            commands::list_apps,
            commands::pin_app,
            commands::unpin_app,
            commands::pin_paths,
            commands::pick_program,
            commands::shelf_drag,
            commands::get_app_icon,
            commands::activate_window,
            commands::genie_prepare,
            commands::preview_window_animation,
            commands::launch_app,
            commands::open_files_with,
            commands::set_dock_icon_rects,
            commands::open_target,
            commands::search_installed_apps,
            commands::audio_state,
            commands::audio_set_volume,
            commands::audio_step,
            commands::audio_set_mute,
            commands::audio_set_device,
            commands::get_audio_sessions,
            commands::set_app_volume,
            commands::set_app_mute,
            commands::get_tray_icons,
            commands::tray_icon_action,
            commands::complete_path,
            commands::open_path,
            commands::get_brightness,
            commands::set_brightness,
            commands::account_status,
            commands::account_login,
            commands::media_state,
            commands::media_command,
            commands::media_pause,
            commands::media_open_source,
            commands::get_screen_time,
            commands::set_radio,
            commands::set_hotspot,
            commands::power_action,
            commands::open_winx_item,
            commands::get_app_window_previews,
            commands::focus_app_window,
            commands::close_app_window,
            commands::set_win_key_search,
            commands::winkey_ack,
            commands::check_for_update,
            commands::keyboard_layouts,
            commands::set_keyboard_layout,
            commands::get_providers,
            commands::refresh_provider,
            commands::set_secret,
            commands::get_secret_names,
            commands::geocode_city,
            commands::search_mawaqit_mosques,
            commands::fetch_mawaqit_timings,
            commands::notify_native,
            commands::add_local_event,
            commands::delete_local_event,
            commands::get_layout,
            commands::save_layout,
            commands::get_note,
            commands::save_note,
            commands::list_todos,
            commands::add_todo,
            commands::set_todo_done,
            commands::delete_todo,
            commands::clear_done_todos,
            commands::clipboard_list,
            commands::clipboard_paste,
            commands::clipboard_pin,
            commands::clipboard_delete,
            commands::clipboard_clear,
            commands::media_seek,
            commands::system_details,
            commands::clear_ram,
            commands::mic_state,
            commands::mic_set_mute,
            commands::top_processes,
            commands::recent_files,
            commands::open_recent,
            commands::sun_times,
            commands::usb_drives,
            commands::usb_eject,
            commands::media_frame_save,
            commands::media_frame_delete,
            commands::wifi_networks,
            commands::wifi_connect,
            commands::wifi_disconnect,
            commands::bluetooth_devices,
            commands::bluetooth_pair,
            commands::bluetooth_nearby,
            commands::virtual_desktops,
            commands::switch_desktop,
            commands::app_window_command,
            commands::set_live_thumbnails,
            commands::hung_apps,
            commands::end_hung_app,
            commands::end_app_task,
            commands::bug_report_snapshot,
            commands::open_bug_report,
            commands::save_bug_report,
            commands::report_client_error,
            commands::report_action,
            commands::launch_app_admin,
            commands::uninstall_app,
            commands::app_recent_files,
            commands::browser_profiles,
            commands::launch_browser_profile,
            commands::shelf_list,
            commands::shelf_add,
            commands::shelf_remove,
            commands::shelf_open,
            commands::shelf_copy,
            commands::export_recipe,
            commands::search_hotkey_status,
            commands::launch_new_window,
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // Picker / settings are created on demand and simply close (their webview is
                // destroyed with them). Closing the dock or toast overlay (Alt+F4, `taskkill`)
                // quits, restoring the taskbar first.
                if window_manager::modal_spec(window.label(), Lang::Fr).is_none() {
                    api.prevent_close();
                    restore_and_quit(window.app_handle(), &format!("close requested on the {} window (Alt+F4 / WM_CLOSE / taskkill)", window.label()));
                }
            }
            // Settings refracts the desktop behind it: the capture follows the window.
            WindowEvent::Moved(_) | WindowEvent::Resized(_) if window.label() == "settings" => window_manager::track_panel(window),
            WindowEvent::Destroyed if window.label() == "toast" => window_manager::on_toast_destroyed(window.app_handle()),
            WindowEvent::Destroyed => {
                if window_manager::modal_spec(window.label(), Lang::Fr).is_some() {
                    window_manager::on_modal_destroyed(window.label());
                }
            }
            _ => {}
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let settings = handle.state::<AppState>().settings.read().clone();

            // Leave Explorer in place until the dock reports a usable layout.
            // An interrupted run may have left reserved bands behind.
            if !session_shell {
                win32::appbar::repair_from_persisted();
            }
            win32::sentinel::set_search_hotkey(settings.search_hotkey);

            window_manager::layout_windows(&handle);
            // The toast window is created by the first toast (`window_manager::push_toast`).
            if let Some(window) = handle.get_webview_window("dock") {
                // Shown by `overlay_ready` once the webview painted.
                window_manager::prepare_overlay(&window);
            }
            // Fallback: never leave the user without a dock if the frontend fails to report. The taskbar stays as it is then.
            if !session_shell {
                let ready_handle = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(30));
                    if !window_manager::dock_interactive() {
                        win32::exit_log("no interactive dock within 30 s: the taskbar is left as it is");
                    }
                    let h = ready_handle.clone();
                    let _ = ready_handle.run_on_main_thread(move || window_manager::mark_overlay_ready(&h, "dock"));
                });
            }

            let sentinel_handle = handle.clone();
            sentinel::start(Box::new(move |event| match event {
                SentinelEvent::EmergencyRestore => {
                    diagnostics::action("hotkey", "Ctrl+Alt+Shift+R: taskbar restored");
                    emergency_restore(&sentinel_handle)
                }
                SentinelEvent::SessionEnding => {
                    win32::exit_log("session ending (logoff / shutdown)");
                    taskbar::restore();
                }
                SentinelEvent::CloseRequested => restore_and_quit(&sentinel_handle, "WM_CLOSE on the sentinel (graceful taskkill)"),
                SentinelEvent::TaskbarRecreated => {
                    diagnostics::action("system", "Explorer restarted (taskbar recreated)");
                    if session_shell {
                        taskbar::enforce_exclusive();
                    } else {
                        taskbar::reapply();
                        win32::appbar::explorer_restarted();
                    }
                }
                SentinelEvent::BugReportHotkey => {
                    let h = sentinel_handle.clone();
                    std::thread::spawn(move || diagnostics::open_report(&h, "hotkey"));
                }
                SentinelEvent::SearchHotkey => {
                    diagnostics::action("hotkey", "search hotkey");
                    let h = sentinel_handle.clone();
                    std::thread::spawn(move || window_manager::summon_search(&h));
                }
                SentinelEvent::DevicesChanged => {
                    let _ = window_manager::emit_to_docks(&sentinel_handle, "usb:changed", ());
                }
                SentinelEvent::BrightnessChanged(percent) => {
                    let _ = sentinel_handle.emit("brightness:changed", percent);
                }
                SentinelEvent::ForegroundChanged(hwnd) => {
                    // Alt+Tab / Win key out of a fullscreen game: re-evaluate the dock right now.
                    window_manager::notify_foreground_changed();
                    let _ = window_manager::emit_to_docks(&sentinel_handle, "apps:foreground", hwnd as i64);
                }
            }));

            win32::genie::set_style(&settings.window_animation_style, &settings.window_animation_speed);
            win32::genie::set_title_bar_hook(settings.macos_window_animation);
            win32::os::set_eco_setting(settings.eco_mode);
            window_manager::start_hit_testing();
            window_manager::start_fullscreen_watch(handle.clone());
            graphics::start(handle.clone());
            graphics::configure(&handle, settings.uses_glass_capture(), settings.capture_visible, settings.glass_all_monitors);
            win32::memory::start(handle.clone());
            win32::media_smtc::start(handle.clone());
            win32::audio::start(handle.clone());
            if let Some(pins) = handle.state::<AppState>().db.kv_get("pinned_apps").and_then(|j| serde_json::from_str(&j).ok()) {
                win32::apps_enum::set_pins(pins);
            }
            let layout = handle.state::<AppState>().db.kv_get("layout").and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
            win32::screen_time::follow_layout(&layout);
            win32::screen_time::start(handle.clone());
            win32::telemetry::start(handle.clone());
            if !session_shell {
                build_tray(&handle, Lang::parse(&settings.language))?;
            }
            Ok(())
        })
        .build(context)
        .expect("build Orbit");

    app.run(|_app, event| {
        if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
            if matches!(event, RunEvent::Exit) {
                win32::exit_log("run loop exit");
                // Global hooks go before the process: each is removed on the thread that set it.
                win32::genie::set_title_bar_hook(false);
                win32::win_key::set_enabled(_app, None);
                sentinel::stop();
            }
            taskbar::restore_for_exit();
            win32::arm_exit_watchdog();
        }
    });

    taskbar::restore();
    runtime.shutdown_background();
    drop(instance_guard);
}
