//! « Éjecter USB »: removable and external USB drives, and the shell's "Safely Remove Hardware".
//!
//! Documented APIs only, the recipe Windows' own sample uses: drive letter -> `\\.\E:` ->
//! `IOCTL_STORAGE_GET_DEVICE_NUMBER` (+ `IOCTL_STORAGE_QUERY_PROPERTY` for the bus type) -> the
//! matching `GUID_DEVINTERFACE_DISK` device (SetupAPI) -> its parent device node -> `CM_Request_Device_EjectW`.
//! Opening a volume with no access rights needs no elevation. Arrival / removal comes from the
//! sentinel window's `WM_DEVICECHANGE` (volumes are broadcast to every top-level window): no polling.

use serde::Serialize;
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_Device_IDW, CM_Get_Parent, CM_Request_Device_EjectW, CR_SUCCESS, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT, HDEVINFO,
    PNP_VETO_TYPE, PNP_VetoTypeUnknown, SP_DEVICE_INTERFACE_DATA, SP_DEVICE_INTERFACE_DETAIL_DATA_W, SP_DEVINFO_DATA, SPDRP_FRIENDLYNAME,
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW, SetupDiGetDeviceInterfaceDetailW,
    SetupDiGetDeviceRegistryPropertyW,
};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Storage::FileSystem::{
    BusTypeUsb, CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives,
    GetVolumeInformationW, OPEN_EXISTING,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::System::Ioctl::{
    GUID_DEVINTERFACE_DISK, IOCTL_STORAGE_GET_DEVICE_NUMBER, IOCTL_STORAGE_QUERY_PROPERTY, PropertyStandardQuery, STORAGE_DEVICE_DESCRIPTOR,
    STORAGE_DEVICE_NUMBER, STORAGE_PROPERTY_QUERY, StorageDeviceProperty,
};
use windows::core::PCWSTR;

use super::{from_wide, wide};

const DRIVE_REMOVABLE: u32 = 2;
const DRIVE_FIXED: u32 = 3;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsbDrive {
    /// Device instance id of the node to eject (the disk's parent: the USB device).
    pub id: String,
    /// "E:"
    pub letter: String,
    /// Volume label, else the disk's friendly name ("Kingston DataTraveler 3.0 USB Device").
    pub label: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
}

/// A drive the widget lists: removable media, or a fixed disk on the USB bus (external SSD / HDD),
/// never the Windows drive.
pub fn is_listed(drive_type: u32, usb_bus: bool, is_system: bool) -> bool {
    !is_system && (drive_type == DRIVE_REMOVABLE || (drive_type == DRIVE_FIXED && usb_bus))
}

struct Volume(HANDLE);
impl Drop for Volume {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// `\\.\E:` with no access rights: enough for the storage IOCTLs, never locks the volume.
fn open_volume(letter: char) -> Option<Volume> {
    let path = wide(&format!(r"\\.\{letter}:"));
    unsafe {
        CreateFileW(PCWSTR(path.as_ptr()), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None)
            .ok()
            .map(Volume)
    }
}

/// (device type, device number) of whatever `handle` is (a volume or a disk interface).
fn device_number(handle: HANDLE) -> Option<(u32, u32)> {
    let mut number = STORAGE_DEVICE_NUMBER::default();
    let mut returned = 0u32;
    unsafe {
        DeviceIoControl(
            handle,
            IOCTL_STORAGE_GET_DEVICE_NUMBER,
            None,
            0,
            Some(&mut number as *mut _ as *mut _),
            size_of::<STORAGE_DEVICE_NUMBER>() as u32,
            Some(&mut returned),
            None,
        )
        .ok()?;
    }
    Some((number.DeviceType, number.DeviceNumber))
}

fn on_usb_bus(handle: HANDLE) -> bool {
    let query = STORAGE_PROPERTY_QUERY { PropertyId: StorageDeviceProperty, QueryType: PropertyStandardQuery, ..Default::default() };
    // The descriptor's fixed part is all we read (BusType); strings that follow are not needed.
    let mut buf = [0u8; 1024];
    let mut returned = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_STORAGE_QUERY_PROPERTY,
            Some(&query as *const _ as *const _),
            size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            Some(buf.as_mut_ptr() as *mut _),
            buf.len() as u32,
            Some(&mut returned),
            None,
        )
        .is_ok()
    };
    if !ok || (returned as usize) < size_of::<STORAGE_DEVICE_DESCRIPTOR>() {
        return false;
    }
    let desc = unsafe { std::ptr::read_unaligned(buf.as_ptr() as *const STORAGE_DEVICE_DESCRIPTOR) };
    desc.BusType == BusTypeUsb
}

struct DevInfo(HDEVINFO);
impl Drop for DevInfo {
    fn drop(&mut self) {
        unsafe {
            let _ = SetupDiDestroyDeviceInfoList(self.0);
        }
    }
}

/// Disk device node and friendly name for a disk number (`GUID_DEVINTERFACE_DISK`, present only).
fn disk_node(disk_number: u32) -> Option<(u32, String)> {
    unsafe {
        let set = DevInfo(SetupDiGetClassDevsW(Some(&GUID_DEVINTERFACE_DISK), PCWSTR::null(), None, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE).ok()?);
        for index in 0..256u32 {
            let mut iface = SP_DEVICE_INTERFACE_DATA { cbSize: size_of::<SP_DEVICE_INTERFACE_DATA>() as u32, ..Default::default() };
            if SetupDiEnumDeviceInterfaces(set.0, None, &GUID_DEVINTERFACE_DISK, index, &mut iface).is_err() {
                break;
            }
            // Detail data: a cbSize header then the NUL-terminated device path (u32-aligned buffer).
            let mut required = 0u32;
            let _ = SetupDiGetDeviceInterfaceDetailW(set.0, &iface, None, 0, Some(&mut required), None);
            if required == 0 {
                continue;
            }
            let mut storage = vec![0u32; (required as usize).div_ceil(4)];
            let detail = storage.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
            (*detail).cbSize = size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;
            let mut info = SP_DEVINFO_DATA { cbSize: size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
            if SetupDiGetDeviceInterfaceDetailW(set.0, &iface, Some(detail), required, None, Some(&mut info)).is_err() {
                continue;
            }
            let path = PCWSTR(std::ptr::addr_of!((*detail).DevicePath) as *const u16);
            let Ok(handle) = CreateFileW(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None) else {
                continue;
            };
            let disk = Volume(handle);
            if device_number(disk.0).map(|(_, n)| n) != Some(disk_number) {
                continue;
            }
            let mut name = [0u8; 512];
            let friendly = if SetupDiGetDeviceRegistryPropertyW(set.0, &info, SPDRP_FRIENDLYNAME, None, Some(&mut name), None).is_ok() {
                let units: Vec<u16> = name.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                from_wide(&units)
            } else {
                String::new()
            };
            return Some((info.DevInst, friendly));
        }
    }
    None
}

fn device_id(devinst: u32) -> Option<String> {
    let mut buf = [0u16; 512];
    (unsafe { CM_Get_Device_IDW(devinst, &mut buf, 0) } == CR_SUCCESS).then(|| from_wide(&buf))
}

/// (drive, device node to eject) for every listed drive.
fn scan() -> Vec<(UsbDrive, u32)> {
    let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).to_ascii_uppercase();
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = char::from(b'A' + i as u8);
        let root = wide(&format!(r"{letter}:\"));
        let drive_type = unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) };
        if drive_type != DRIVE_REMOVABLE && drive_type != DRIVE_FIXED {
            continue;
        }
        let Some(volume) = open_volume(letter) else { continue };
        let usb = on_usb_bus(volume.0);
        if !is_listed(drive_type, usb, system == format!("{letter}:")) {
            continue;
        }
        let Some((_, disk_number)) = device_number(volume.0) else { continue };
        drop(volume);
        let Some((disk, friendly)) = disk_node(disk_number) else { continue };
        let mut parent = 0u32;
        if unsafe { CM_Get_Parent(&mut parent, disk, 0) } != CR_SUCCESS {
            continue;
        }
        let Some(id) = device_id(parent) else { continue };
        let mut label = [0u16; 261];
        let label = if unsafe { GetVolumeInformationW(PCWSTR(root.as_ptr()), Some(&mut label), None, None, None, None) }.is_ok() {
            from_wide(&label)
        } else {
            String::new()
        };
        let (mut free, mut total) = (0u64, 0u64);
        unsafe {
            let _ = GetDiskFreeSpaceExW(PCWSTR(root.as_ptr()), None, Some(&mut total), Some(&mut free));
        }
        let label = if label.trim().is_empty() { friendly } else { label };
        out.push((UsbDrive { id, letter: format!("{letter}:"), label, free_bytes: free, total_bytes: total }, parent));
    }
    out
}

pub fn list() -> Vec<UsbDrive> {
    scan().into_iter().map(|(d, _)| d).collect()
}

/// Ask Windows to prepare the device for removal. `id` must be one of the drives listed right now
/// (it comes from the webview). A veto (a file open on the drive) is reported, never forced.
pub fn eject(id: &str) -> Result<(), String> {
    let Some((_, devinst)) = scan().into_iter().find(|(d, _)| d.id == id) else {
        return Err("this drive is no longer connected".into());
    };
    let mut veto = PNP_VETO_TYPE::default();
    let mut veto_name = [0u16; 260];
    let result = unsafe { CM_Request_Device_EjectW(devinst, Some(&mut veto), Some(&mut veto_name), 0) };
    if result == CR_SUCCESS && veto == PNP_VetoTypeUnknown {
        Ok(())
    } else {
        Err("Device is currently in use".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_removable_and_usb_disks_but_never_the_windows_drive() {
        assert!(is_listed(DRIVE_REMOVABLE, false, false), "flash drive");
        assert!(is_listed(DRIVE_FIXED, true, false), "external USB SSD");
        assert!(!is_listed(DRIVE_FIXED, false, false), "internal disk");
        assert!(!is_listed(DRIVE_FIXED, true, true), "Windows To Go system drive");
        assert!(!is_listed(5, true, false), "CD-ROM");
    }

    /// Real scan on this PC: never lists the system drive, ids are device instance ids.
    #[test]
    fn real_scan_is_safe() {
        let system = std::env::var("SystemDrive").unwrap_or_default().to_ascii_uppercase();
        for d in list() {
            eprintln!("usb: {} {} {} / {}", d.letter, d.label, d.free_bytes, d.total_bytes);
            assert_ne!(d.letter, system);
            assert!(d.id.contains('\\'), "{}", d.id);
        }
        assert!(eject("USB\\NOT-A-DRIVE").is_err());
    }
}
