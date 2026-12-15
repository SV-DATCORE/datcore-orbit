// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if matches!(&args[1..], [flag] if flag == "--orbit-restore-classic-start" || flag == "--orbit-cancel-sign-in-trial") {
        std::process::exit(if orbit_lib::restore_classic_start() { 0 } else { 1 });
    }
    // A stale task cannot launch Orbit once the normal registration is back.
    if !orbit_lib::accept_sign_in_launch(&args[1..]) {
        return;
    }
    if let Some(pos) = args.iter().position(|a| a == orbit_lib::GUARDIAN_FLAG) {
        if let Some(pid) = args.get(pos + 1).and_then(|p| p.parse::<u32>().ok()) {
            orbit_lib::run_guardian(pid);
        }
        return;
    }
    if let Some(pos) = args.iter().position(|a| a == orbit_lib::WINKEY_FLAG) {
        orbit_lib::run_win_key_helper(&args[pos + 1..]);
        return;
    }
    if args.get(1).is_some_and(|arg| arg == orbit_lib::SESSION_DOCK_FLAG) {
        if let Some(id) = args.get(2).and_then(|arg| arg.parse::<u128>().ok()) {
            orbit_lib::run_session_dock(id);
        }
    } else if args.len() == 1 && orbit_lib::is_session_shell() {
        orbit_lib::run_session_shell();
    } else {
        orbit_lib::run();
    }
}
