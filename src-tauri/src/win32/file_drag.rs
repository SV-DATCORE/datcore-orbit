//! Drag files out of Orbit (Shelf items) into Explorer, the desktop or any app, as a real Windows file drag.
//!
//! The shell builds the data object (`IShellItemArray` -> `BHID_DataObject`: CF_HDROP plus the shell formats, so
//! Explorer copies / moves and chat apps attach), and OLE runs the drag loop (`DoDragDrop`) on its own STA thread.
//! The page calls it while the left button is still down, once the pointer moved past a small threshold.

use windows::Win32::Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, S_OK};
use windows::Win32::System::Com::IDataObject;
use windows::Win32::System::Ole::{DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE, DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{BHID_DataObject, ILCreateFromPathW, ILFree, IShellItemArray, SHCreateShellItemArrayFromIDLists};
use windows::core::{BOOL, HRESULT, HSTRING, implement};

#[implement(IDropSource)]
struct DropSource;

impl IDropSource_Impl for DropSource_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
        if escape.as_bool() {
            DRAGDROP_S_CANCEL
        } else if keys.0 & MK_LBUTTON.0 == 0 {
            DRAGDROP_S_DROP
        } else {
            S_OK
        }
    }

    fn GiveFeedback(&self, _effect: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// Starts the drag and returns at once; the drag ends when the button is released (or Esc).
pub fn start(paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Err("nothing to drag".into());
    }
    std::thread::Builder::new()
        .name("orbit-file-drag".into())
        .spawn(move || {
            if let Err(err) = run(&paths) {
                super::exit_log(&format!("file drag failed: {err}"));
            }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Windows' open dialog limited to programs and shortcuts (its own STA thread). `None` when cancelled.
pub fn pick_program() -> Result<Option<String>, String> {
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize};
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NODEREFERENCELINKS, FileOpenDialog, IFileOpenDialog, SIGDN_FILESYSPATH};
    use windows::core::w;
    std::thread::spawn(|| unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).map_err(|e| e.to_string())?;
            let filter = [COMDLG_FILTERSPEC { pszName: w!("Programs"), pszSpec: w!("*.exe;*.lnk") }];
            dialog.SetFileTypes(&filter).map_err(|e| e.to_string())?;
            // Keep a picked .lnk as the shortcut (its icon and arguments), not its target.
            let options = dialog.GetOptions().map_err(|e| e.to_string())?;
            dialog.SetOptions(options | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM | FOS_NODEREFERENCELINKS).map_err(|e| e.to_string())?;
            if dialog.Show(None).is_err() {
                return Ok(None); // cancelled
            }
            let item = dialog.GetResult().map_err(|e| e.to_string())?;
            let raw = item.GetDisplayName(SIGDN_FILESYSPATH).map_err(|e| e.to_string())?;
            let path = raw.to_string().map_err(|e| e.to_string());
            CoTaskMemFree(Some(raw.0 as _));
            path.map(Some)
        })();
        CoUninitialize();
        result
    })
    .join()
    .map_err(|_| "the file dialog crashed".to_string())?
}

fn run(paths: &[String]) -> Result<(), String> {
    unsafe {
        OleInitialize(None).map_err(|e| e.to_string())?;
        let result = (|| {
            let pidls: Vec<*const ITEMIDLIST> = paths.iter().map(|p| ILCreateFromPathW(&HSTRING::from(p.as_str())) as *const ITEMIDLIST).filter(|p| !p.is_null()).collect();
            if pidls.is_empty() {
                return Err("file not found".to_string());
            }
            let array: Result<IShellItemArray, String> = SHCreateShellItemArrayFromIDLists(&pidls).map_err(|e| e.to_string());
            for pidl in &pidls {
                ILFree(Some(*pidl));
            }
            let data: IDataObject = array?.BindToHandler(None, &BHID_DataObject).map_err(|e| e.to_string())?;
            let source: IDropSource = DropSource.into();
            let mut effect = DROPEFFECT::default();
            let _ = DoDragDrop(&data, &source, DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK, &mut effect);
            Ok(())
        })();
        OleUninitialize();
        result
    }
}
