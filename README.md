# Orbit by SV DATCORE

Orbit is a customizable Windows desktop bar with pinned and running apps, app search, media controls, system information and widgets. Animated wallpapers, screen savers and lock-screen themes are on the roadmap.

![The desktop bar](docs/orbit-dock.png)

## Run Orbit

Build the installer below or use the [Orbit releases page](https://github.com/SV-DATCORE/datcore-orbit/releases) when an installer is available. In a normal Windows session, Orbit can keep, auto-hide or hide the native taskbar after the Orbit bar is ready.

- **Ctrl + Alt + Shift + R** restores the Windows taskbar.
- **Settings → General → Startup apps** lets you pause and restore selected sign-in entries for your account. Use the Windows button for other apps.
- In **Hidden icons**, right-click an app for its own menu. Use **Shift + right-click → Quit** for Orbit’s controls, or open **Settings → General → Background apps**.
- Orbit keeps its local data in `%APPDATA%\datcore-orbit`.
- Builds use Orbit's own release repository. In-app updates require a signing key and a release feed for Orbit.
- The interface is available in 14 languages. The normal dock supports Windows 10 and 11 x64 with WebView2.

## Bar size and battery

The four bar sizes are 30, 36, 42 and 52 logical pixels tall. The battery tile shows its charge icon at rest. Hover over the tile to see the percentage without moving any other controls. The wide tile also shows recent battery history.

## Pinned apps and open windows

Right-click an app to pin or unpin it. Changes appear on other visible bars, in the open Start menu and in the app order settings. A hidden bar refreshes when it returns. The Start menu follows the bar's saved order for pinned apps.

An extra dot under an icon marks a group of windows. Hover to see the window count or click to choose a window. When the bar lists only windows on its own display, the previews follow the same rule. Pins stay available on every display.

Orbit groups Store apps by their Windows app identity. A pin created from a running Store app can survive a new installation path, including older pins whose saved icon identifies the package. Browser web apps with their own identity stay separate from the browser. If the main icon is unavailable, Orbit tries the open window's icon while retrying the main one.

## Bar visibility

When widgets no longer fit, two arrows appear at the ends of the widget row. Click to move through the bar, or use the wheel over an empty area. Apps with volume controls keep their own wheel shortcuts. Adding a widget from the picker brings it into view. Both arrows disappear when everything fits again.

Choose **Settings → General → Visibility → Auto-hide** to adjust the wait before the bar starts sliding away. The range is 100 to 2,000 ms and the default is 400 ms. Moving to the docked screen edge brings the bar back immediately. The setting survives switching to **Always visible** and back.

With a bar on every display, each one reacts to its own edge. A fullscreen video on one monitor leaves the other bars usable. The optional fullscreen peek requires resting the pointer at the edge for 650 ms. Orbit checks the display layout again after wake, display changes and Explorer restarts.

## Background apps

Right-clicking a supported icon asks the running app to display its own commands. The same menu is available through **App menu** in **Settings → General → Background apps**. Orbit recognizes Qt, Windows Forms, WPF TaskbarIcon and Electron notification windows. For other apps, Orbit asks only that app to announce its icon again, as it would after an Explorer restart, then sends the right-click Windows would send (Phone Link, AMD Software, Windows Security). Apps running with more rights than Orbit, such as NVIDIA's system containers, cannot be asked. Each app draws its own menu, so its contents and colors (light or dark) depend on the app. The hidden icons card closes with the menu unless you click back into it. If Orbit cannot identify a single target or the app does not respond, the chevron offers Orbit’s controls. **Shift + right-click** always opens those controls.

The hidden icons menu uses each app’s Windows notification icon. If that image is missing, damaged or transparent, Orbit tries the installed app, its windows and its executable. Apps without an image still appear with a placeholder.

For Windows Security, Orbit uses the app logo and checks the providers monitored by [Windows Security Center](https://learn.microsoft.com/en-us/windows/win32/api/wscapi/nf-wscapi-wscgetsecurityproviderhealth) when refreshing the menu. A shield with an exclamation mark means a provider needs attention. A question mark means the check was inconclusive. Click the icon to see all recommendations in Windows Security. Orbit leaves protection settings unchanged.

Orbit lists running apps known to the Windows notification area. **Quit** first asks the app's main windows to close. If it keeps running, **Force quit** offers to stop the remaining instances of that executable. Save work in all of its windows before confirming. The confirmation expires after a minute and does not follow a restarted app.

Orbit checks that the selected processes have exited and reports blocked requests or an immediate restart. System components, other sign-in sessions and apps that Windows will not let Orbit close are excluded from forced termination. Closing an app leaves its sign-in preference unchanged.

## Startup apps

Orbit recognizes specific desktop installations of Steam, Discord, Spotify, Slack and Epic Games Launcher. The list only includes supported commands under the current user's [Run key](https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys). Windows may already be blocking a listed entry. The app's own preferences, other startup mechanisms and Windows controls can also affect whether it launches.

Pausing moves that entry into `HKCU\Software\SV DATCORE\Orbit\PausedStartup` in a registry transaction. Restoring moves it back after checking the command, the executable and any new registration. Pausing a sign-in entry leaves running apps and services untouched. Restore any entries you want back before uninstalling Orbit. Paused entries remain available after reinstalling.

### Sign-in timings

**Settings → General → Startup apps** shows the current launch time and the two most recent automatic starts that reached an interactive bar. Restarting Orbit manually keeps those two measurements intact. The sign-in entry uses `--orbit-sign-in` to distinguish a normal automatic launch. The exclusive shell records its own launches without that argument.

| Column | What Orbit measures |
| --- | --- |
| Before Orbit | Time from the [Windows session logon timestamp](https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/ns-wtsapi32-wtsinfow) to [creation of the dock process](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes). Includes the supervisor launch in exclusive mode. |
| Bar loading | Time from the start of the dock code to the first visible, usable hit region. Both modes defer application indexing and widget provider polling until then. |
| Total | Approximate sum of the two intervals. Excludes boot and authentication. If Windows cannot supply a valid logon time, only bar loading is shown. |

The latest sign-in also reports whether Windows marked a taskbar window visible during startup checks. Sampling starts inside Orbit and ends at readiness or after 30 seconds. It cannot detect everything before Orbit starts or between samples. A video of a real sign-in is still needed to check for a flash. Orbit saves only durations, mode and a visibility flag in the local database.

### Start Orbit earlier at sign-in

Standard startup is the default. With the per-user EXE installation, enable **Launch at sign-in** and open **Settings → General → Startup apps**.

- **Try once** restores standard startup after the next scheduled launch. Use **Cancel test** to cancel early. Restarting Orbit manually leaves the test pending.
- **Enable at every sign-in** keeps priority startup enabled across sign-ins and updates. Select **Restore standard startup** here to switch back.

Both options replace Orbit’s Run entry with a visible [Task Scheduler logon trigger](https://learn.microsoft.com/en-us/windows/win32/taskschd/logon-trigger-example--scripting-) for the current account. The task runs the installed executable with normal privileges, including on battery power. It stores no password and leaves Explorer in place. Orbit keeps the original command in the `SignInTrial` or `PriorityStartup` subkey of `HKCU\Software\SV DATCORE\Orbit`.

Compare the total delay in the timing table over several sign-ins. Windows may still show its taskbar briefly. If Windows prevents the scheduled launch, open Orbit manually and restore standard startup. The per-user uninstaller checks for a scheduled start before removing Orbit. The MSI and portable builds do not offer these options.

## Experimental exclusive sign-in

[Guide de test en français](docs/session-exclusive.md)

Orbit can run as the Windows shell under the user-scoped [Custom User Interface policy](https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-admx-winlogon#customshell). In this mode Windows launches Orbit as the shell at sign-in. The session host waits for an on-screen hit region and a registered emergency shortcut. It attempts to restore Explorer if the dock exits or fails these checks within 30 seconds. The restore shortcut also returns the current session to Explorer.

1. Use a test Windows account or VM and a separate administrator account for recovery. Install Orbit with its NSIS setup executable and locate the installed `orbit.exe`.
2. In the test account, turn off Orbit's ordinary **Launch at sign-in** option. Apply **User Configuration → Administrative Templates → System → Custom User Interface** to that account only. Set the shell name to the full path of `orbit.exe`, with no arguments.
3. Sign out, sign back in and record the session from the moment the lock screen clears. Check that the Windows taskbar never appears and that Orbit opens and switches apps. Test **Ctrl + Alt + Shift + R**, exit or crash recovery, and a second sign-in.
4. To return permanently to Windows Explorer, set the policy to **Not configured** before uninstalling Orbit. The NSIS installer blocks uninstall when Orbit is still selected for the current account.

Explorer normally supplies desktop icons, the notification area and several shell shortcuts. Verify the wallpaper, desktop icons, File Explorer, Win-key shortcuts, display changes and sleep recovery before using exclusive mode on a daily account. Unexpected visible Windows taskbars detected after readiness are hidden and logged locally in `%APPDATA%\datcore-orbit\exit.log`. A clean log cannot rule out a brief flash. The mode has yet to be validated on a full Windows sign-in.

## Build from source

Use Windows x64, Node 22+, Rust stable with MSVC, and WebView2. Override `CARGO_TARGET_DIR` if the local Cargo cache directory is unavailable.

```powershell
npm ci
npm run build
cargo test --locked --lib --manifest-path src-tauri/Cargo.toml
npm run tauri build -- --bundles nsis
```

The setup executable is generated under `<target>/release/bundle/nsis/`. `npm run tauri dev` starts the development build.

Orbit uses Tauri, Rust, Win32, React, TypeScript, Tailwind CSS and WebGL2. Optional widgets connect to the services configured in Settings. See [credits](CREDITS.md) and the [MIT license](LICENSE).
