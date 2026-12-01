mod pdf_content;
mod pdf_fonts;
mod pdf_vector_export;
mod pdfium_engine;
mod win_shell;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
#[cfg(desktop)]
use tauri::Emitter;
use tauri::{Manager, State};

#[derive(Default)]
struct OpenedFilesState {
    pending: Mutex<Vec<String>>,
    allowed: Mutex<HashSet<String>>,
}

#[derive(Default)]
struct PdfEngineState {
    docs: Mutex<HashMap<String, Vec<u8>>>,
}

fn normalize_path(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = resolved.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    s
}

fn is_pdf_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false)
}

fn collect_pdf_paths(args: &[String], cwd: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in args {
        let trimmed = raw.trim().trim_matches('"');
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        let mut p = PathBuf::from(trimmed);
        if p.is_relative() {
            if let Some(base) = cwd {
                p = PathBuf::from(base).join(p);
            }
        }
        if !is_pdf_file(&p) {
            continue;
        }
        let norm = normalize_path(&p);
        if seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    out
}

fn enqueue_opened_paths(app: &tauri::AppHandle, paths: Vec<String>, emit_event: bool) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<OpenedFilesState>();
    {
        let mut allowed = state.allowed.lock().unwrap();
        for p in &paths {
            allowed.insert(p.clone());
        }
    }
    {
        let mut pending = state.pending.lock().unwrap();
        for p in &paths {
            if !pending.contains(p) {
                pending.push(p.clone());
            }
        }
    }
    #[cfg(desktop)]
    if emit_event {
        let _ = app.emit("open-pdf-files", paths);
    }
}

#[tauri::command]
fn take_pending_open_files(state: State<'_, OpenedFilesState>) -> Vec<String> {
    let mut pending = state.pending.lock().unwrap();
    std::mem::take(&mut *pending)
}

#[tauri::command]
fn read_local_pdf(path: String, state: State<'_, OpenedFilesState>) -> Result<tauri::ipc::Response, String> {
    let candidate = PathBuf::from(&path);
    if !is_pdf_file(&candidate) {
        return Err("Invalid PDF file path".to_string());
    }
    let norm = normalize_path(&candidate);
    let is_allowed = {
        let allowed = state.allowed.lock().unwrap();
        allowed.contains(&norm) || allowed.contains(&path)
    };
    if !is_allowed {
        return Err("Access denied: file was not passed by OS open event".to_string());
    }
    let bytes = std::fs::read(&candidate).map_err(|e| format!("Failed to read PDF: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn get_windows_shell_status(app: tauri::AppHandle) -> win_shell::WindowsShellStatus {
    let res_dir = app.path().resource_dir().ok();
    win_shell::get_windows_shell_status(res_dir.as_deref())
}

#[tauri::command]
fn repair_windows_shell_integration(
    app: tauri::AppHandle,
    force_thumbnail_handler: bool,
) -> win_shell::WindowsShellStatus {
    let res_dir = app.path().resource_dir().ok();
    win_shell::ensure_windows_shell_integration(res_dir.as_deref(), force_thumbnail_handler)
}

#[tauri::command]
fn open_windows_default_apps() -> Result<(), String> {
    win_shell::open_windows_default_apps()
}

#[tauri::command]
fn list_native_fonts() -> Vec<pdf_fonts::NativeFontEntry> {
    pdf_fonts::NativeFontIndex::global().list_families_deduped()
}

#[tauri::command]
fn match_native_font(
    pdf_font_name: String,
    weight: u16,
    italic: bool,
    sample_text: String,
) -> Option<pdf_fonts::NativeFontMatch> {
    pdf_fonts::NativeFontIndex::global().match_pdf_font(&pdf_font_name, weight, italic, &sample_text)
}

#[tauri::command]
fn load_native_font_bytes(face_id: String) -> Result<tauri::ipc::Response, String> {
    let bytes = pdf_fonts::NativeFontIndex::global().load_face_standalone_sfnt(&face_id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn register_pdf_doc_bytes(
    request: tauri::ipc::Request<'_>,
    state: State<'_, PdfEngineState>,
) -> Result<(), String> {
    let doc_id = request
        .headers()
        .get("x-doc-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing x-doc-id header".to_string())?;

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(val) => {
            let arr = val
                .as_array()
                .ok_or_else(|| "Expected raw binary or byte array body".to_string())?;
            arr.iter()
                .filter_map(|v| v.as_u64().map(|n| n as u8))
                .collect::<Vec<u8>>()
        }
    };

    let mut docs = state.docs.lock().unwrap();
    docs.insert(doc_id, bytes);
    Ok(())
}

#[tauri::command]
fn release_pdf_doc_bytes(doc_id: String, state: State<'_, PdfEngineState>) {
    let mut docs = state.docs.lock().unwrap();
    docs.remove(&doc_id);
}

#[derive(serde::Serialize)]
struct PdfEngineInfo {
    backend: String,
    available: bool,
}

#[tauri::command]
fn get_pdf_engine_info() -> PdfEngineInfo {
    if pdfium_engine::is_pdfium_available() {
        PdfEngineInfo {
            backend: "pdfium".to_string(),
            available: true,
        }
    } else {
        PdfEngineInfo {
            backend: "lopdf".to_string(),
            available: true,
        }
    }
}

#[tauri::command]
fn extract_native_page_text(
    doc_id: String,
    page_index: usize,
    state: State<'_, PdfEngineState>,
) -> Result<Vec<pdf_content::NativeTextRun>, String> {
    let bytes = {
        let docs = state.docs.lock().unwrap();
        docs.get(&doc_id)
            .cloned()
            .ok_or_else(|| format!("Document {doc_id} is not registered in native engine"))?
    };
    if pdfium_engine::is_pdfium_available() {
        if let Ok(runs) = pdfium_engine::extract_page_text_objects(&bytes, page_index) {
            return Ok(runs);
        }
    }
    let doc = lopdf::Document::load_mem(&bytes).map_err(|e| format!("Failed to parse PDF: {e}"))?;
    pdf_content::extract_page_text_runs(&doc, page_index)
}

#[tauri::command]
fn render_native_page_preview(
    doc_id: String,
    page_index: usize,
    extra_rot: i32,
    target_width_px: u32,
    targets: Vec<pdf_content::TextRemovalTarget>,
    state: State<'_, PdfEngineState>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = {
        let docs = state.docs.lock().unwrap();
        docs.get(&doc_id)
            .cloned()
            .ok_or_else(|| format!("Document {doc_id} is not registered in native engine"))?
    };
    let (png, w, h, stripped_count) =
        pdfium_engine::render_page_preview_png(&bytes, page_index, extra_rot, target_width_px, &targets)?;
    let count_u32 = stripped_count.min(u32::MAX as usize) as u32;
    let mut framed = Vec::with_capacity(12 + png.len());
    framed.extend_from_slice(&count_u32.to_le_bytes());
    framed.extend_from_slice(&w.to_le_bytes());
    framed.extend_from_slice(&h.to_le_bytes());
    framed.extend_from_slice(&png);
    Ok(tauri::ipc::Response::new(framed))
}

#[tauri::command]
fn strip_page_text_for_preview(
    doc_id: String,
    page_index: usize,
    targets: Vec<pdf_content::TextRemovalTarget>,
    state: State<'_, PdfEngineState>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = {
        let docs = state.docs.lock().unwrap();
        docs.get(&doc_id)
            .cloned()
            .ok_or_else(|| format!("Document {doc_id} is not registered in native engine"))?
    };
    let (out, stripped_count) = pdf_content::build_stripped_preview_page_pdf(&bytes, page_index, &targets)?;
    let count_u32 = stripped_count.min(u32::MAX as usize) as u32;
    let mut framed = Vec::with_capacity(4 + out.len());
    framed.extend_from_slice(&count_u32.to_le_bytes());
    framed.extend_from_slice(&out);
    Ok(tauri::ipc::Response::new(framed))
}

#[tauri::command]
fn export_vector_edited_pdf(
    doc_id: String,
    page_edits: Vec<pdf_vector_export::VectorPageEdits>,
    state: State<'_, PdfEngineState>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = {
        let docs = state.docs.lock().unwrap();
        docs.get(&doc_id)
            .cloned()
            .ok_or_else(|| format!("Document {doc_id} is not registered in native engine"))?
    };

    if pdfium_engine::is_pdfium_available() {
        let mut page_targets = Vec::new();
        for pe in &page_edits {
            let mut targets = Vec::new();
            for item in &pe.items {
                if (item.modified || item.is_deleted) && (!item.op_refs.is_empty() || item.orig_rect.is_some()) {
                    targets.push(pdf_content::TextRemovalTarget {
                        op_refs: item.op_refs.clone(),
                        fallback_rect: item.orig_rect.clone(),
                    });
                }
            }
            if !targets.is_empty() {
                page_targets.push((pe.page_index, targets));
            }
        }

        if let Ok((stripped_bytes, counts)) = pdfium_engine::strip_pages_and_save_pdfium(&bytes, &page_targets) {
            let pre_stripped: HashSet<usize> = counts
                .into_iter()
                .filter(|(_, c)| *c > 0)
                .map(|(p, _)| p)
                .collect();
            if let Ok(out) = pdf_vector_export::export_vector_pdf_with_options(
                &stripped_bytes,
                &page_edits,
                &pre_stripped,
            ) {
                return Ok(tauri::ipc::Response::new(out));
            }
        }

        // Fallback to pure PDFium export if lopdf cannot parse an exotic PDF
        let out = pdfium_engine::export_with_pdfium_fallback(&bytes, &page_edits)?;
        return Ok(tauri::ipc::Response::new(out));
    }

    let out = pdf_vector_export::export_vector_pdf(&bytes, &page_edits)?;
    Ok(tauri::ipc::Response::new(out))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(OpenedFilesState::default())
        .manage(PdfEngineState::default());

    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            if args.len() > 1 {
                let paths = collect_pdf_paths(&args[1..], Some(&cwd));
                enqueue_opened_paths(app, paths, true);
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build());

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            take_pending_open_files,
            read_local_pdf,
            get_windows_shell_status,
            repair_windows_shell_integration,
            open_windows_default_apps,
            list_native_fonts,
            match_native_font,
            load_native_font_bytes,
            register_pdf_doc_bytes,
            release_pdf_doc_bytes,
            get_pdf_engine_info,
            extract_native_page_text,
            render_native_page_preview,
            strip_page_text_for_preview,
            export_vector_edited_pdf
        ])
        .setup(|app| {
            let cli_args: Vec<String> = std::env::args().skip(1).collect();
            let paths = collect_pdf_paths(&cli_args, None);
            enqueue_opened_paths(app.handle(), paths, false);

            let res_dir = app.path().resource_dir().ok();
            pdfium_engine::set_resource_dir(res_dir.clone());

            #[cfg(target_os = "windows")]
            {
                std::thread::spawn(move || {
                    win_shell::ensure_windows_shell_integration(res_dir.as_deref(), false);
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building ShibaPDF desktop application");

    app.run(|app_handle, event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = event {
            let paths = urls
                .into_iter()
                .filter_map(|u| u.to_file_path().ok())
                .filter(|p| is_pdf_file(p))
                .map(|p| normalize_path(&p))
                .collect::<Vec<_>>();
            enqueue_opened_paths(app_handle, paths, true);
        }
        #[cfg(not(any(target_os = "macos", target_os = "ios")))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::collect_pdf_paths;

    #[test]
    fn extracts_existing_pdf_paths_and_ignores_flags() {
        let dir = std::env::temp_dir().join(format!("shibapdf_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let pdf_path = dir.join("sample.PDF");
        let txt_path = dir.join("ignore.txt");
        std::fs::write(&pdf_path, b"%PDF-1.4\n").unwrap();
        std::fs::write(&txt_path, b"text").unwrap();

        let args = vec![
            "--minimized".to_string(),
            "-x".to_string(),
            "sample.PDF".to_string(),
            txt_path.to_string_lossy().to_string(),
            dir.join("missing.pdf").to_string_lossy().to_string(),
            format!("\"{}\"", pdf_path.to_string_lossy()),
        ];

        let res = collect_pdf_paths(&args, Some(&dir.to_string_lossy()));
        assert_eq!(res.len(), 1);
        assert!(res[0].to_ascii_lowercase().ends_with("sample.pdf"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
