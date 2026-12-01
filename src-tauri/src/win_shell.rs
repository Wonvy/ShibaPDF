use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsShellStatus {
    pub supported: bool,
    pub open_with_registered: bool,
    pub is_default_pdf_app: bool,
    pub default_prog_id: String,
    pub thumb_dll_present: bool,
    pub thumb_com_registered: bool,
    pub active_thumb_handler: String,
    pub active_thumb_handler_name: String,
    pub needs_repair: bool,
}

#[cfg(target_os = "windows")]
mod imp {
    use super::WindowsShellStatus;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW,
        RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER,
        HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
    };
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, ShellExecuteW, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

    const THUMB_CLSID: &str = "{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}";
    const THUMB_SHELLEX_GUID: &str = "{E357FCCD-A995-4576-B01F-234630154E96}";
    const PROGID_SHIBAPDF: &str = "ShibaPDF.PDF";

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn read_reg_sz(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(root, subkey_w.as_ptr(), 0, KEY_READ, &mut hkey) };
        if rc != ERROR_SUCCESS {
            return None;
        }

        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());
        let mut val_type: REG_VALUE_TYPE = 0;
        let mut byte_len: u32 = 0;

        let rc_size = unsafe {
            RegQueryValueExW(
                hkey,
                val_ptr,
                std::ptr::null_mut(),
                &mut val_type,
                std::ptr::null_mut(),
                &mut byte_len,
            )
        };
        if rc_size != ERROR_SUCCESS || byte_len == 0 {
            unsafe { RegCloseKey(hkey) };
            return if rc_size == ERROR_SUCCESS && byte_len == 0 {
                Some(String::new())
            } else {
                None
            };
        }

        let mut buf: Vec<u16> = vec![0; (byte_len as usize).div_ceil(2) + 1];
        let mut actual_bytes = (buf.len() * 2) as u32;
        let rc_data = unsafe {
            RegQueryValueExW(
                hkey,
                val_ptr,
                std::ptr::null_mut(),
                &mut val_type,
                buf.as_mut_ptr() as *mut u8,
                &mut actual_bytes,
            )
        };
        unsafe { RegCloseKey(hkey) };
        if rc_data != ERROR_SUCCESS {
            return None;
        }
        let u16_len = (actual_bytes as usize) / 2;
        let trimmed = buf[..u16_len.min(buf.len())]
            .iter()
            .take_while(|&&c| c != 0)
            .copied()
            .collect::<Vec<u16>>();
        Some(String::from_utf16_lossy(&trimmed))
    }

    fn write_reg_sz(root: HKEY, subkey: &str, value_name: Option<&str>, data: &str) -> bool {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = std::ptr::null_mut();
        let rc = unsafe {
            RegCreateKeyExW(
                root,
                subkey_w.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        };
        if rc != ERROR_SUCCESS {
            return false;
        }
        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());
        let data_w = to_wide(data);
        let rc_set = unsafe {
            RegSetValueExW(
                hkey,
                val_ptr,
                0,
                REG_SZ,
                data_w.as_ptr() as *const u8,
                (data_w.len() * 2) as u32,
            )
        };
        unsafe { RegCloseKey(hkey) };
        rc_set == ERROR_SUCCESS
    }

    fn delete_reg_value(root: HKEY, subkey: &str, value_name: Option<&str>) -> bool {
        let subkey_w = to_wide(subkey);
        let mut hkey: HKEY = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(root, subkey_w.as_ptr(), 0, KEY_WRITE, &mut hkey) };
        if rc != ERROR_SUCCESS {
            return false;
        }
        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());
        let rc_del = unsafe { RegDeleteValueW(hkey, val_ptr) };
        unsafe { RegCloseKey(hkey) };
        rc_del == ERROR_SUCCESS
    }

    fn delete_reg_tree(root: HKEY, subkey: &str) -> bool {
        let subkey_w = to_wide(subkey);
        let rc = unsafe { RegDeleteTreeW(root, subkey_w.as_ptr()) };
        rc == ERROR_SUCCESS
    }

    fn ensure_reg_sz(root: HKEY, subkey: &str, value_name: Option<&str>, data: &str) -> bool {
        if read_reg_sz(root, subkey, value_name).as_deref() == Some(data) {
            return false;
        }
        write_reg_sz(root, subkey, value_name, data)
    }

    pub fn locate_thumb_dll(resource_dir: Option<&Path>) -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("shibapdf_thumb.dll"));
            }
        }
        if let Some(res_dir) = resource_dir {
            candidates.push(res_dir.join("shibapdf_thumb.dll"));
        }
        let dev_dll = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("shibapdf_thumb.dll");
        candidates.push(dev_dll);

        candidates.into_iter().find(|p| p.is_file())
    }

    fn valid_thumb_handler_info(root: HKEY) -> Option<(String, String)> {
        let key = format!("Software\\Classes\\.pdf\\ShellEx\\{THUMB_SHELLEX_GUID}");
        let clsid = read_reg_sz(root, &key, None)?.trim().to_string();
        if clsid.is_empty() {
            return None;
        }
        let inproc = format!("CLSID\\{clsid}\\InprocServer32");
        let dll_path = read_reg_sz(HKEY_CLASSES_ROOT, &inproc, None)?;
        let clean = dll_path.trim().trim_matches('"');
        if clean.is_empty() || !Path::new(clean).exists() {
            return None;
        }
        let clsid_root = format!("CLSID\\{clsid}");
        let name = read_reg_sz(HKEY_CLASSES_ROOT, &clsid_root, None)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| read_reg_sz(HKEY_CLASSES_ROOT, &clsid_root, Some("DisplayName")))
            .unwrap_or_else(|| clsid.clone());
        Some((clsid, name))
    }

    fn existing_thumb_handler_valid(root: HKEY) -> bool {
        valid_thumb_handler_info(root).is_some()
    }

    pub fn ensure_windows_shell_integration(
        resource_dir: Option<&Path>,
        force_pdf_ext_thumb: bool,
    ) -> WindowsShellStatus {
        let mut changed = false;

        // 1. Clean up legacy ShibaPDF <=2.5.0 fileAssociations hijack ("PDF Document" ProgID)
        if read_reg_sz(HKEY_CURRENT_USER, "Software\\Classes\\.pdf", None).as_deref()
            == Some("PDF Document")
        {
            if let Some(backup) =
                read_reg_sz(HKEY_CURRENT_USER, "Software\\Classes\\.pdf", Some("PDF Document_backup"))
            {
                if !backup.is_empty() && backup != "PDF Document" {
                    changed |= write_reg_sz(HKEY_CURRENT_USER, "Software\\Classes\\.pdf", None, &backup);
                } else {
                    changed |= delete_reg_value(HKEY_CURRENT_USER, "Software\\Classes\\.pdf", None);
                }
            } else {
                changed |= delete_reg_value(HKEY_CURRENT_USER, "Software\\Classes\\.pdf", None);
            }
        }
        if read_reg_sz(
            HKEY_CURRENT_USER,
            "Software\\Classes\\.pdf",
            Some("PDF Document_backup"),
        )
        .is_some()
        {
            changed |= delete_reg_value(
                HKEY_CURRENT_USER,
                "Software\\Classes\\.pdf",
                Some("PDF Document_backup"),
            );
        }
        if let Some(cmd) = read_reg_sz(
            HKEY_CURRENT_USER,
            "Software\\Classes\\PDF Document\\shell\\open\\command",
            None,
        ) {
            if cmd.to_ascii_lowercase().contains("shibapdf.exe") {
                changed |= delete_reg_tree(HKEY_CURRENT_USER, "Software\\Classes\\PDF Document");
            }
        }
        let _ = delete_reg_value(
            HKEY_CURRENT_USER,
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.pdf\\OpenWithProgids",
            Some("PDF Document"),
        );

        // 2. Register non-hijacking ShibaPDF.PDF ProgID & optional "Open With" entries
        if let Ok(exe_path) = std::env::current_exe() {
            let exe_str = exe_path.to_string_lossy().to_string();
            let exe_name = exe_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("shibapdf.exe");
            let icon_val = format!("\"{exe_str}\",0");
            let open_cmd = format!("\"{exe_str}\" \"%1\"");

            let progid_base = format!("Software\\Classes\\{PROGID_SHIBAPDF}");
            changed |= ensure_reg_sz(HKEY_CURRENT_USER, &progid_base, None, "PDF Document");
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &progid_base,
                Some("FriendlyTypeName"),
                "PDF Document",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{progid_base}\\DefaultIcon"),
                None,
                &icon_val,
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{progid_base}\\shell"),
                None,
                "open",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{progid_base}\\shell\\open"),
                None,
                "Open with ShibaPDF",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{progid_base}\\shell\\open\\command"),
                None,
                &open_cmd,
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{progid_base}\\ShellEx\\{THUMB_SHELLEX_GUID}"),
                None,
                THUMB_CLSID,
            );

            let app_key = format!("Software\\Classes\\Applications\\{exe_name}");
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &app_key,
                Some("FriendlyAppName"),
                "ShibaPDF",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{app_key}\\DefaultIcon"),
                None,
                &icon_val,
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{app_key}\\SupportedTypes"),
                Some(".pdf"),
                "",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &format!("{app_key}\\shell\\open\\command"),
                None,
                &open_cmd,
            );

            // Optional OpenWithProgids (never touches .pdf (Default))
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                "Software\\Classes\\.pdf\\OpenWithProgids",
                Some(PROGID_SHIBAPDF),
                "",
            );

            // Default Apps registration
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                "Software\\ShibaPDF\\Capabilities",
                Some("ApplicationName"),
                "ShibaPDF",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                "Software\\ShibaPDF\\Capabilities",
                Some("ApplicationDescription"),
                "ShibaPDF — PDF Reader & Prepress Studio",
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                "Software\\ShibaPDF\\Capabilities\\FileAssociations",
                Some(".pdf"),
                PROGID_SHIBAPDF,
            );
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                "Software\\RegisteredApplications",
                Some("ShibaPDF"),
                "Software\\ShibaPDF\\Capabilities",
            );
        }

        // 3. Register native COM PDF thumbnail provider DLL
        if let Some(dll_path) = locate_thumb_dll(resource_dir) {
            let dll_str = dll_path.to_string_lossy().to_string();
            let clsid_key = format!("Software\\Classes\\CLSID\\{THUMB_CLSID}");
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &clsid_key,
                None,
                "ShibaPDF PDF Thumbnail Provider",
            );
            let inproc_key = format!("{clsid_key}\\InprocServer32");
            changed |= ensure_reg_sz(HKEY_CURRENT_USER, &inproc_key, None, &dll_str);
            changed |= ensure_reg_sz(
                HKEY_CURRENT_USER,
                &inproc_key,
                Some("ThreadingModel"),
                "Both",
            );

            let has_hkcu = existing_thumb_handler_valid(HKEY_CURRENT_USER);
            let has_hklm = existing_thumb_handler_valid(HKEY_LOCAL_MACHINE);
            if force_pdf_ext_thumb || (!has_hkcu && !has_hklm) {
                changed |= ensure_reg_sz(
                    HKEY_CURRENT_USER,
                    &format!("Software\\Classes\\.pdf\\ShellEx\\{THUMB_SHELLEX_GUID}"),
                    None,
                    THUMB_CLSID,
                );
            }
        }

        if changed || force_pdf_ext_thumb {
            unsafe {
                SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null());
            }
        }

        get_windows_shell_status(resource_dir)
    }

    pub fn get_windows_shell_status(resource_dir: Option<&Path>) -> WindowsShellStatus {
        let thumb_dll_present = locate_thumb_dll(resource_dir).is_some();
        let open_with_registered = read_reg_sz(
            HKEY_CURRENT_USER,
            "Software\\Classes\\.pdf\\OpenWithProgids",
            Some(PROGID_SHIBAPDF),
        )
        .is_some()
            && read_reg_sz(
                HKEY_CURRENT_USER,
                &format!("Software\\Classes\\{PROGID_SHIBAPDF}\\shell\\open\\command"),
                None,
            )
            .is_some();

        let thumb_com_registered = read_reg_sz(
            HKEY_CURRENT_USER,
            &format!("Software\\Classes\\CLSID\\{THUMB_CLSID}\\InprocServer32"),
            None,
        )
        .map(|p| !p.trim().is_empty() && Path::new(p.trim().trim_matches('"')).exists())
        .unwrap_or(false);

        let (active_thumb_handler, active_thumb_handler_name) =
            valid_thumb_handler_info(HKEY_CURRENT_USER)
                .or_else(|| valid_thumb_handler_info(HKEY_LOCAL_MACHINE))
                .unwrap_or_default();

        let default_prog_id = read_reg_sz(
            HKEY_CURRENT_USER,
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.pdf\\UserChoice",
            Some("ProgId"),
        )
        .filter(|s| !s.trim().is_empty())
        .or_else(|| read_reg_sz(HKEY_CLASSES_ROOT, ".pdf", None))
        .unwrap_or_default();

        let is_default_pdf_app = default_prog_id == PROGID_SHIBAPDF;
        let needs_repair =
            !open_with_registered || !thumb_com_registered || active_thumb_handler.is_empty();

        WindowsShellStatus {
            supported: true,
            open_with_registered,
            is_default_pdf_app,
            default_prog_id,
            thumb_dll_present,
            thumb_com_registered,
            active_thumb_handler,
            active_thumb_handler_name,
            needs_repair,
        }
    }

    pub fn open_windows_default_apps() -> Result<(), String> {
        let op = to_wide("open");
        let target = to_wide("ms-settings:defaultapps");
        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if (res as isize) <= 32 {
            Err("Failed to open Windows Default Apps settings".to_string())
        } else {
            Ok(())
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::WindowsShellStatus;
    use std::path::Path;

    pub fn ensure_windows_shell_integration(
        _resource_dir: Option<&Path>,
        _force_pdf_ext_thumb: bool,
    ) -> WindowsShellStatus {
        get_windows_shell_status(_resource_dir)
    }

    pub fn get_windows_shell_status(_resource_dir: Option<&Path>) -> WindowsShellStatus {
        WindowsShellStatus {
            supported: false,
            open_with_registered: false,
            is_default_pdf_app: false,
            default_prog_id: String::new(),
            thumb_dll_present: false,
            thumb_com_registered: false,
            active_thumb_handler: String::new(),
            active_thumb_handler_name: String::new(),
            needs_repair: false,
        }
    }

    pub fn open_windows_default_apps() -> Result<(), String> {
        Err("Only supported on Windows".to_string())
    }
}

pub use imp::{
    ensure_windows_shell_integration, get_windows_shell_status, open_windows_default_apps,
};
