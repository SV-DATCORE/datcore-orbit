fn main() {
    // tauri-build's default manifest (Common Controls v6) plus the supported Windows versions and
    // asInvoker: a plain per-user app, without compatibility shims or elevation.
    let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows-app-manifest.xml"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("run tauri-build");
}
