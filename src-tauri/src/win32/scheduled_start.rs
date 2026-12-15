//! Current-account startup through Task Scheduler. Only a one-time trial
//! consumes its registration on launch. Priority startup stays until cancelled.
use std::path::{Path, PathBuf};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, RPC_E_CHANGED_MODE, VARIANT_FALSE, VARIANT_TRUE};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
    CoUninitialize,
};
use windows::Win32::System::TaskScheduler::*;
use windows::Win32::System::Variant::VARIANT;
use windows::core::{BSTR, Interface};
use windows_registry::CURRENT_USER;

use super::startup_apps;
pub use super::startup_apps::Schedule;

const UNAVAILABLE: &str = "trial_unavailable";
const CHANGED: &str = "startup_changed";
static SWITCH: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
type Result<T> = std::result::Result<T, &'static str>;

impl Schedule {
    pub fn flag(self) -> &'static str {
        match self {
            Self::Trial => "--orbit-sign-in-trial",
            Self::Priority => "--orbit-priority-sign-in",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Trial => "Sign-in test",
            Self::Priority => "Priority sign-in",
        }
    }

    fn description(self) -> &'static str {
        match self {
            Self::Trial => "SV DATCORE - Orbit - one sign-in test",
            Self::Priority => "SV DATCORE - Orbit - priority sign-in",
        }
    }

    pub fn from_args<T: AsRef<std::ffi::OsStr>>(args: &[T]) -> Option<Self> {
        let [flag] = args else { return None };
        [Self::Trial, Self::Priority].into_iter().find(|s| flag.as_ref() == s.flag())
    }
}

// MSI and portable installs do not have the per-user NSIS cleanup hook.
fn installed(exe: &Path) -> bool {
    let Ok(dir) = CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Orbit")
        .and_then(|k| k.get_string("InstallLocation"))
    else {
        return false;
    };
    PathBuf::from(dir.trim_matches('"')).join("orbit.exe") == exe
}

fn active_for(exe: &Path) -> Option<Schedule> {
    [Schedule::Priority, Schedule::Trial].into_iter()
        .find(|mode| startup_apps::registered(exe, Some(*mode)))
}

pub fn active() -> Option<Schedule> {
    std::env::current_exe().ok().and_then(|exe| active_for(&exe))
}

pub fn available() -> bool {
    std::env::current_exe()
        .is_ok_and(|exe| installed(&exe) && startup_apps::registered(&exe, None) && active_for(&exe).is_none())
}

struct Apartment;
impl Apartment {
    fn enter() -> windows::core::Result<Self> {
        // Blocking workers can already be in the MTA. Take a matching reference
        // so Drop releases only this connection's initialization.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == RPC_E_CHANGED_MODE {
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok()?;
        } else {
            hr.ok()?;
        }
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

struct Scheduler {
    mode: Schedule,
    service: ITaskService,
    folder: ITaskFolder,
    user: BSTR,
    name: BSTR,
    _com: Apartment,
}

impl Scheduler {
    fn connect(mode: Schedule) -> windows::core::Result<Self> {
        unsafe {
            let com = Apartment::enter()?;
            let service: ITaskService =
                CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
            let empty = VARIANT::default();
            service.Connect(&empty, &empty, &empty, &empty)?;
            let folder = service.GetFolder(&BSTR::from("\\"))?;
            let domain = service.ConnectedDomain()?;
            let account = service.ConnectedUser()?;
            let user = BSTR::from(format!(r"{domain}\{account}"));
            let name = BSTR::from(format!("Orbit - {} - {domain} - {account}", mode.label()));
            Ok(Self {
                mode,
                service,
                folder,
                user,
                name,
                _com: com,
            })
        }
    }

    fn create(&self, exe: &str, enabled: bool) -> windows::core::Result<IRegisteredTask> {
        unsafe {
            let definition = self.service.NewTask(0)?;
            let info = definition.RegistrationInfo()?;
            info.SetDescription(&BSTR::from(self.mode.description()))?;
            info.SetAuthor(&BSTR::from("SV DATCORE"))?;
            let principal = definition.Principal()?;
            principal.SetUserId(&self.user)?;
            principal.SetLogonType(TASK_LOGON_INTERACTIVE_TOKEN)?;
            principal.SetRunLevel(TASK_RUNLEVEL_LUA)?;
            let settings = definition.Settings()?;
            settings.SetAllowDemandStart(VARIANT_FALSE)?;
            settings.SetDisallowStartIfOnBatteries(VARIANT_FALSE)?;
            settings.SetStopIfGoingOnBatteries(VARIANT_FALSE)?;
            settings.SetExecutionTimeLimit(&BSTR::from("PT0S"))?;
            settings.SetMultipleInstances(TASK_INSTANCES_IGNORE_NEW)?;
            settings.SetHidden(VARIANT_FALSE)?;
            settings.SetEnabled(if enabled { VARIANT_TRUE } else { VARIANT_FALSE })?;
            let trigger: ILogonTrigger =
                definition.Triggers()?.Create(TASK_TRIGGER_LOGON)?.cast()?;
            trigger.SetUserId(&self.user)?;
            let action: IExecAction = definition.Actions()?.Create(TASK_ACTION_EXEC)?.cast()?;
            action.SetPath(&BSTR::from(exe))?;
            action.SetArguments(&BSTR::from(self.mode.flag()))?;
            let flags = TASK_CREATE.0 | if enabled { 0 } else { TASK_DISABLE.0 };
            self.folder.RegisterTaskDefinition(
                &self.name,
                &definition,
                flags,
                &VARIANT::from(self.user.clone()),
                &VARIANT::default(),
                TASK_LOGON_INTERACTIVE_TOKEN,
                &VARIANT::default(),
            )
        }
    }

    // Never update or remove an unrelated task, even on a name collision.
    fn owned(&self, exe: &str) -> Result<Option<IRegisteredTask>> {
        unsafe {
            let task = match self.folder.GetTask(&self.name) {
                Ok(t) => t,
                Err(e) if e.code() == ERROR_FILE_NOT_FOUND.to_hresult() => return Ok(None),
                Err(_) => return Err(UNAVAILABLE),
            };
            let def = task.Definition().map_err(|_| UNAVAILABLE)?;
            let mut description = BSTR::new();
            def.RegistrationInfo()
                .and_then(|info| info.Description(&mut description))
                .map_err(|_| CHANGED)?;
            let actions = def.Actions().map_err(|_| CHANGED)?;
            let mut count = 0;
            actions.Count(&mut count).map_err(|_| CHANGED)?;
            let action: IExecAction = actions
                .get_Item(1)
                .and_then(|a| a.cast())
                .map_err(|_| CHANGED)?;
            let mut path = BSTR::new();
            let mut args = BSTR::new();
            action.Path(&mut path).map_err(|_| CHANGED)?;
            action.Arguments(&mut args).map_err(|_| CHANGED)?;
            if count != 1 || description != self.mode.description() || path != exe || args != self.mode.flag() {
                return Err(CHANGED);
            }
            Ok(Some(task))
        }
    }

    fn remove(&self, exe: &str) -> Result<()> {
        if self.owned(exe)?.is_some() {
            unsafe { self.folder.DeleteTask(&self.name, 0) }.map_err(|_| UNAVAILABLE)?;
        }
        Ok(())
    }
}

// No COM calls or scheduler service startup on the normal dock startup path.
pub fn set(mode: Schedule, enable: bool) -> Result<()> {
    let _lock = SWITCH.lock();
    let exe = std::env::current_exe().map_err(|_| UNAVAILABLE)?;
    let path = exe.to_str().ok_or(UNAVAILABLE)?;
    let current = active_for(&exe);
    if !enable && current != Some(mode) {
        return Ok(());
    }
    if enable && (current.is_some() || !installed(&exe) || !startup_apps::registered(&exe, None)) {
        return Err(CHANGED);
    }
    let scheduler = Scheduler::connect(mode).map_err(|_| UNAVAILABLE)?;
    if enable {
        let registered = scheduler.create(path, true).map_err(|_| UNAVAILABLE)?;
        if !unsafe { registered.Enabled() }.is_ok_and(|enabled| enabled.as_bool()) {
            scheduler.remove(path)?;
            return Err(UNAVAILABLE);
        }
        if let Err(e) = startup_apps::switch_orbit(&exe, mode, true) {
            scheduler.remove(path)?;
            return Err(e);
        }
    } else {
        let task = scheduler.owned(path)?;
        let was_enabled = task
            .as_ref()
            .is_some_and(|t| unsafe { t.Enabled() }.is_ok_and(|v| v.as_bool()));
        if let Some(task) = &task {
            unsafe { task.SetEnabled(VARIANT_FALSE) }.map_err(|_| UNAVAILABLE)?;
        }
        if let Err(error) = startup_apps::switch_orbit(&exe, mode, false) {
            if let Some(task) = task.filter(|_| was_enabled) {
                let _ = unsafe { task.SetEnabled(VARIANT_TRUE) };
            }
            return Err(error);
        }
        scheduler.remove(path)?;
    }
    Ok(())
}

pub fn restore() -> Result<()> {
    if let Some(mode) = active() {
        set(mode, false)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_binaries_cannot_change_startup() {
        assert!(!available());
        assert_eq!(set(Schedule::Trial, true), Err(CHANGED));
        assert_eq!(set(Schedule::Priority, true), Err(CHANGED));
    }

    #[test]
    fn priority_is_distinct_from_the_one_time_trial() {
        assert_ne!(Schedule::Trial.label(), Schedule::Priority.label());
        assert_ne!(Schedule::Trial.description(), Schedule::Priority.description());
        for mode in [Schedule::Trial, Schedule::Priority] {
            assert_eq!(Schedule::from_args(&[mode.flag()]), Some(mode));
            assert_eq!(Schedule::from_args(&[mode.flag(), "extra"]), None);
        }
        assert_eq!(Schedule::from_args(&["--orbit-sign-in"]), None);
    }

    #[test]
    fn reusing_a_worker_preserves_its_com_apartment() {
        for model in [COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED] {
            assert_eq!(unsafe { CoInitializeEx(None, model) }, windows::Win32::Foundation::S_OK);
            let _worker = Apartment;
            drop(Apartment::enter().unwrap());
            assert_eq!(unsafe { CoInitializeEx(None, model) }, windows::Win32::Foundation::S_FALSE);
            let _check = Apartment;
        }
    }

    #[test]
    #[ignore = "creates and removes a disabled Task Scheduler fixture, never a sign-in entry"]
    fn disabled_scheduler_fixture() {
        for mode in [Schedule::Trial, Schedule::Priority] {
            check_disabled_task(mode);
        }
        // A reused worker can already be in the multithreaded apartment.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok().unwrap();
        let _worker = Apartment;
        check_disabled_task(Schedule::Priority);
    }

    fn check_disabled_task(mode: Schedule) {
        let mut scheduler = Scheduler::connect(mode).unwrap();
        scheduler.name = BSTR::from(format!("Orbit - disabled test - {}", std::process::id()));
        let path = std::env::current_exe().unwrap();
        let path = path.to_str().unwrap();
        let registered = scheduler.create(path, false).unwrap();
        let enabled = unsafe { registered.Enabled() };
        let ours = scheduler.owned(path);
        let foreign = scheduler.remove("C:\\Other\\orbit.exe");
        let deleted = unsafe { scheduler.folder.DeleteTask(&scheduler.name, 0) };
        deleted.unwrap();
        assert!(!enabled.unwrap().as_bool());
        assert!(ours.unwrap().is_some());
        assert_eq!(foreign, Err(CHANGED));
        assert!(scheduler.owned(path).unwrap().is_none());
    }
}
