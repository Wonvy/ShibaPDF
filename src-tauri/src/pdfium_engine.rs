use crate::pdf_content::{
    extract_page_text_runs, pdf_point_to_visual_norm, visual_norm_to_pdf_point, NativeTextRun,
    NormRect, PageBoxInfo, PdfColor, TextRemovalTarget,
};
use crate::pdf_fonts::{strip_subset_prefix, NativeFontIndex};
use crate::pdf_vector_export::{VectorPageEdits, VectorTextItem};
use image::codecs::png::PngEncoder;
use image::{ExtendedColorType, ImageEncoder};
use pdfium_render::prelude::{
    PdfColor as PdfiumColor, PdfFontWeight, PdfMatrix, PdfPage, PdfPageObject, PdfPageObjectCommon,
    PdfPageObjectsCommon, PdfPageRenderRotation, PdfPageTextObject, PdfPageTextRenderMode,
    PdfPoints, PdfRenderConfig, Pdfium, PdfiumError,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

static RESOURCE_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static PDFIUM_LOCK: Mutex<()> = Mutex::new(());
static PDFIUM_INITIALIZED: AtomicBool = AtomicBool::new(false);

pub fn set_resource_dir(dir: Option<PathBuf>) {
    if let Ok(mut guard) = RESOURCE_DIR.lock() {
        *guard = dir;
    }
}

fn candidate_library_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(guard) = RESOURCE_DIR.lock() {
        if let Some(d) = guard.as_ref() {
            dirs.push(d.clone());
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("resources"));
        }
    }
    let manifest_res = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
    dirs.push(manifest_res);
    dirs.push(PathBuf::from("src-tauri/resources"));
    dirs.push(PathBuf::from("resources"));
    dirs
}

fn bind_pdfium() -> Result<Pdfium, String> {
    if PDFIUM_INITIALIZED.load(Ordering::Acquire) {
        return Ok(Pdfium::default());
    }
    for dir in candidate_library_dirs() {
        let lib_path = Pdfium::pdfium_platform_library_name_at_path(&dir);
        if lib_path.exists() {
            match Pdfium::bind_to_library(&lib_path) {
                Ok(bindings) => {
                    let pdfium = Pdfium::new(bindings);
                    PDFIUM_INITIALIZED.store(true, Ordering::Release);
                    return Ok(pdfium);
                }
                Err(PdfiumError::PdfiumLibraryBindingsAlreadyInitialized) => {
                    PDFIUM_INITIALIZED.store(true, Ordering::Release);
                    return Ok(Pdfium::default());
                }
                Err(_) => continue,
            }
        }
    }
    match Pdfium::bind_to_system_library() {
        Ok(bindings) => {
            let pdfium = Pdfium::new(bindings);
            PDFIUM_INITIALIZED.store(true, Ordering::Release);
            Ok(pdfium)
        }
        Err(PdfiumError::PdfiumLibraryBindingsAlreadyInitialized) => {
            PDFIUM_INITIALIZED.store(true, Ordering::Release);
            Ok(Pdfium::default())
        }
        Err(e) => Err(format!("Failed to bind Google PDFium library: {e}")),
    }
}

pub fn is_pdfium_available() -> bool {
    let _guard = PDFIUM_LOCK.lock().unwrap();
    bind_pdfium().is_ok()
}

fn page_box_info_from_pdfium(page: &PdfPage<'_>) -> PageBoxInfo {
    let visual_w = (page.width().value as f64).max(1.0);
    let visual_h = (page.height().value as f64).max(1.0);

    let rot = match page.rotation() {
        Ok(PdfPageRenderRotation::Degrees90) => 90,
        Ok(PdfPageRenderRotation::Degrees180) => 180,
        Ok(PdfPageRenderRotation::Degrees270) => 270,
        _ => 0,
    };

    let media_rect = page
        .boundaries()
        .media()
        .ok()
        .map(|b| b.bounds)
        .map(|r| {
            let lx = (r.left().value as f64).min(r.right().value as f64);
            let rx = (r.left().value as f64).max(r.right().value as f64);
            let ly = (r.bottom().value as f64).min(r.top().value as f64);
            let ry = (r.bottom().value as f64).max(r.top().value as f64);
            [lx, ly, (rx - lx).max(1.0), (ry - ly).max(1.0)]
        })
        .unwrap_or_else(|| {
            let (cw, ch) = if rot == 90 || rot == 270 {
                (visual_h, visual_w)
            } else {
                (visual_w, visual_h)
            };
            [0.0, 0.0, cw, ch]
        });

    let crop_rect = page
        .boundaries()
        .crop()
        .ok()
        .map(|b| b.bounds)
        .map(|r| {
            let lx = (r.left().value as f64).min(r.right().value as f64);
            let rx = (r.left().value as f64).max(r.right().value as f64);
            let ly = (r.bottom().value as f64).min(r.top().value as f64);
            let ry = (r.bottom().value as f64).max(r.top().value as f64);
            [lx, ly, (rx - lx).max(1.0), (ry - ly).max(1.0)]
        })
        .unwrap_or(media_rect);

    let x1 = crop_rect[0].max(media_rect[0]);
    let y1 = crop_rect[1].max(media_rect[1]);
    let x2 = (crop_rect[0] + crop_rect[2]).min(media_rect[0] + media_rect[2]);
    let y2 = (crop_rect[1] + crop_rect[3]).min(media_rect[1] + media_rect[3]);
    let (crop_x, crop_y, crop_w, crop_h) = if x2 > x1 + 1.0 && y2 > y1 + 1.0 {
        (x1, y1, x2 - x1, y2 - y1)
    } else {
        (media_rect[0], media_rect[1], media_rect[2], media_rect[3])
    };

    PageBoxInfo {
        crop_x,
        crop_y,
        crop_w,
        crop_h,
        rotate: rot,
        visual_w,
        visual_h,
    }
}

fn font_weight_to_u16(w: Result<PdfFontWeight, pdfium_render::prelude::PdfiumError>) -> u16 {
    match w {
        Ok(PdfFontWeight::Weight100) => 100,
        Ok(PdfFontWeight::Weight200) => 200,
        Ok(PdfFontWeight::Weight300) => 300,
        Ok(PdfFontWeight::Weight400Normal) => 400,
        Ok(PdfFontWeight::Weight500) => 500,
        Ok(PdfFontWeight::Weight600) => 600,
        Ok(PdfFontWeight::Weight700Bold) => 700,
        Ok(PdfFontWeight::Weight800) => 800,
        Ok(PdfFontWeight::Weight900) => 900,
        Ok(PdfFontWeight::Custom(v)) => v.clamp(100, 900) as u16,
        Err(_) => 400,
    }
}

fn compute_text_obj_visual_bounds(
    text_obj: &PdfPageTextObject<'_>,
    parent_matrix: PdfMatrix,
    page_info: &PageBoxInfo,
) -> Option<(f64, f64, f64, f64, f64, f64, f64)> {
    let bounds = text_obj.bounds().ok()?;
    let pts = [
        (bounds.left(), bounds.bottom()),
        (bounds.right(), bounds.bottom()),
        (bounds.left(), bounds.top()),
        (bounds.right(), bounds.top()),
    ];

    let mut min_u = f64::INFINITY;
    let mut min_v = f64::INFINITY;
    let mut max_u = f64::NEG_INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for (px, py) in pts {
        let (tx, ty) = parent_matrix.apply_to_points(px, py);
        let (u, v) = pdf_point_to_visual_norm(tx.value as f64, ty.value as f64, page_info);
        min_u = min_u.min(u);
        min_v = min_v.min(v);
        max_u = max_u.max(u);
        max_v = max_v.max(v);
    }

    let ox = text_obj.get_horizontal_translation();
    let oy = text_obj.get_vertical_translation();
    let (bx, by) = parent_matrix.apply_to_points(ox, oy);
    let (_bu, bv) = pdf_point_to_visual_norm(bx.value as f64, by.value as f64, page_info);

    let obj_mat = text_obj.matrix().unwrap_or(PdfMatrix::IDENTITY);
    let combined = parent_matrix.multiply(obj_mat);
    let sy = (combined.c() as f64).hypot(combined.d() as f64).max(0.01);
    let rot_deg = (combined.b() as f64).atan2(combined.a() as f64).to_degrees();
    let font_pt = ((text_obj.unscaled_font_size().value as f64).abs() * sy).max(1.0);

    let u = min_u.clamp(0.0, 0.99);
    let v = min_v.clamp(0.0, 0.99);
    let uw = (max_u - min_u).clamp(0.004, 1.0 - u);
    let vh = (max_v - min_v).clamp(0.006, 1.0 - v);
    Some((u, v, uw, vh, bv.clamp(0.0, 1.0), font_pt, rot_deg))
}

fn collect_pdfium_text_runs_recursive<'a>(
    objects: impl Iterator<Item = PdfPageObject<'a>>,
    stream_key: &str,
    form_path: &[usize],
    parent_matrix: PdfMatrix,
    page_info: &PageBoxInfo,
    out: &mut Vec<NativeTextRun>,
) {
    for (idx, obj) in objects.enumerate() {
        match obj {
            PdfPageObject::Text(text_obj) => {
                if !text_obj.is_visible() {
                    continue;
                }
                let text = text_obj.text();
                if text.trim().is_empty() {
                    continue;
                }
                let Some((u, v, uw, vh, baseline_v, font_pt, rotation_deg)) =
                    compute_text_obj_visual_bounds(&text_obj, parent_matrix, page_info)
                else {
                    continue;
                };

                let font = text_obj.font();
                let raw_name = font.name();
                let clean_name = strip_subset_prefix(&raw_name).to_string();
                let mut weight = font_weight_to_u16(font.weight());
                let low = clean_name.to_ascii_lowercase();
                let bold = weight >= 650
                    || low.contains("bold")
                    || low.contains("heavy")
                    || low.contains("black")
                    || low.contains("-b")
                    || low.contains("_b");
                if bold && weight < 700 {
                    weight = 700;
                }
                let italic = font.is_italic() || low.contains("italic") || low.contains("oblique");

                let mode = text_obj.render_mode();
                let col = if matches!(
                    mode,
                    PdfPageTextRenderMode::StrokedUnfilled | PdfPageTextRenderMode::StrokedUnfilledClipping
                ) {
                    text_obj.stroke_color().unwrap_or(PdfiumColor::BLACK)
                } else {
                    text_obj.fill_color().unwrap_or(PdfiumColor::BLACK)
                };
                let fill_color = PdfColor::Rgb {
                    r: col.red() as f64 / 255.0,
                    g: col.green() as f64 / 255.0,
                    b: col.blue() as f64 / 255.0,
                };
                let color_hex = fill_color.to_hex();
                let opacity = (col.alpha() as f64 / 255.0).clamp(0.05, 1.0);

                out.push(NativeTextRun {
                    stream_key: stream_key.to_string(),
                    op_index: idx,
                    text,
                    u,
                    v,
                    uw,
                    vh,
                    baseline_v,
                    font_pt: (font_pt * 100.0).round() / 100.0,
                    orig_font_name: clean_name,
                    font_weight: weight,
                    bold,
                    italic,
                    color_hex,
                    fill_color,
                    opacity,
                    char_space: 0.0,
                    horiz_scale: 100.0,
                    rotation_deg: (rotation_deg * 100.0).round() / 100.0,
                    render_mode: match mode {
                        PdfPageTextRenderMode::StrokedUnfilled => 1,
                        PdfPageTextRenderMode::FilledThenStroked => 2,
                        _ => 0,
                    },
                });
            }
            PdfPageObject::XObjectForm(form_obj) => {
                let mut next_path = form_path.to_vec();
                next_path.push(idx);
                let child_key = format!(
                    "pdfium_form:{}",
                    next_path
                        .iter()
                        .map(|n| n.to_string())
                        .collect::<Vec<_>>()
                        .join("_")
                );
                let form_mat = form_obj.matrix().unwrap_or(PdfMatrix::IDENTITY);
                let next_mat = parent_matrix.multiply(form_mat);
                collect_pdfium_text_runs_recursive(
                    form_obj.iter(),
                    &child_key,
                    &next_path,
                    next_mat,
                    page_info,
                    out,
                );
            }
            _ => {}
        }
    }
}

fn enrich_cmyk_colors_best_effort(pdf_bytes: &[u8], page_index: usize, runs: &mut [NativeTextRun]) {
    let Ok(doc) = lopdf::Document::load_mem(pdf_bytes) else {
        return;
    };
    let Ok(lopdf_runs) = extract_page_text_runs(&doc, page_index) else {
        return;
    };
    let cmyk_runs: Vec<&NativeTextRun> = lopdf_runs
        .iter()
        .filter(|r| matches!(r.fill_color, PdfColor::Cmyk { .. }))
        .collect();
    if cmyk_runs.is_empty() {
        return;
    }

    for run in runs.iter_mut() {
        let cx = run.u + run.uw * 0.5;
        let cy = run.v + run.vh * 0.5;
        for cr in &cmyk_runs {
            if cx >= cr.u - 0.005
                && cx <= cr.u + cr.uw + 0.005
                && cy >= cr.v - 0.005
                && cy <= cr.v + cr.vh + 0.005
            {
                run.fill_color = cr.fill_color.clone();
                run.color_hex = cr.color_hex.clone();
                break;
            }
        }
    }
}

pub fn extract_page_text_objects(pdf_bytes: &[u8], page_index: usize) -> Result<Vec<NativeTextRun>, String> {
    let _guard = PDFIUM_LOCK.lock().unwrap();
    let pdfium = bind_pdfium()?;
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| format!("PDFium failed to load PDF: {e}"))?;
    let page = doc
        .pages()
        .get(page_index as i32)
        .map_err(|e| format!("PDFium page {page_index} out of range: {e}"))?;
    let page_info = page_box_info_from_pdfium(&page);

    let mut runs = Vec::new();
    collect_pdfium_text_runs_recursive(
        page.objects().iter(),
        "pdfium",
        &[],
        PdfMatrix::IDENTITY,
        &page_info,
        &mut runs,
    );
    drop(page);
    drop(doc);

    enrich_cmyk_colors_best_effort(pdf_bytes, page_index, &mut runs);
    Ok(runs)
}

fn parse_pdfium_form_path(stream_key: &str) -> Option<Vec<usize>> {
    let rest = stream_key.strip_prefix("pdfium_form:")?;
    let mut out = Vec::new();
    for part in rest.split('_') {
        out.push(part.parse::<usize>().ok()?);
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn remove_nested_form_indices<'a, C: PdfPageObjectsCommon<'a>>(
    container: &mut C,
    path: &[usize],
    indices_desc: &[usize],
) -> usize {
    if path.is_empty() {
        let mut removed = 0usize;
        for &idx in indices_desc {
            if idx < container.len() && container.remove_object_at_index(idx).is_ok() {
                removed += 1;
            }
        }
        return removed;
    }
    let head = path[0];
    if head >= container.len() {
        return 0;
    }
    let Ok(mut child) = container.get(head) else {
        return 0;
    };
    let Some(form) = child.as_x_object_form_object_mut() else {
        return 0;
    };
    remove_nested_form_indices(form, &path[1..], indices_desc)
}

fn collect_rect_matched_paths_recursive<'a>(
    objects: impl Iterator<Item = PdfPageObject<'a>>,
    stream_key: &str,
    form_path: &[usize],
    parent_matrix: PdfMatrix,
    page_info: &PageBoxInfo,
    rects: &[NormRect],
    top_indices: &mut BTreeSet<usize>,
    form_indices: &mut BTreeMap<Vec<usize>, BTreeSet<usize>>,
) {
    for (idx, obj) in objects.enumerate() {
        match obj {
            PdfPageObject::Text(text_obj) => {
                if !text_obj.is_visible() {
                    continue;
                }
                let Some((u, v, uw, vh, _, _, _)) =
                    compute_text_obj_visual_bounds(&text_obj, parent_matrix, page_info)
                else {
                    continue;
                };
                let cx = u + uw * 0.5;
                let cy = v + vh * 0.5;
                let matched = rects.iter().any(|r| {
                    let v_pad = if r.vh > 0.008 { r.vh * 0.1 } else { 0.0 };
                    cx >= r.u - 0.004
                        && cx <= r.u + r.uw + 0.004
                        && cy >= r.v + v_pad
                        && cy <= r.v + r.vh - v_pad
                });
                if matched {
                    if stream_key == "pdfium" {
                        top_indices.insert(idx);
                    } else {
                        form_indices.entry(form_path.to_vec()).or_default().insert(idx);
                    }
                }
            }
            PdfPageObject::XObjectForm(form_obj) => {
                let mut next_path = form_path.to_vec();
                next_path.push(idx);
                let child_key = format!(
                    "pdfium_form:{}",
                    next_path
                        .iter()
                        .map(|n| n.to_string())
                        .collect::<Vec<_>>()
                        .join("_")
                );
                let form_mat = form_obj.matrix().unwrap_or(PdfMatrix::IDENTITY);
                let next_mat = parent_matrix.multiply(form_mat);
                collect_rect_matched_paths_recursive(
                    form_obj.iter(),
                    &child_key,
                    &next_path,
                    next_mat,
                    page_info,
                    rects,
                    top_indices,
                    form_indices,
                );
            }
            _ => {}
        }
    }
}

fn remove_targets_from_pdfium_page(
    page: &mut PdfPage<'_>,
    page_info: &PageBoxInfo,
    targets: &[TextRemovalTarget],
) -> Result<usize, String> {
    if targets.is_empty() {
        return Ok(0);
    }

    let mut top_indices: BTreeSet<usize> = BTreeSet::new();
    let mut form_indices: BTreeMap<Vec<usize>, BTreeSet<usize>> = BTreeMap::new();
    let mut fallback_rects: Vec<NormRect> = Vec::new();
    let mut secondary_rects: Vec<NormRect> = Vec::new();

    for tgt in targets {
        let mut had_pdfium_ref = false;
        for r in &tgt.op_refs {
            if r.stream_key == "pdfium" {
                top_indices.insert(r.op_index);
                had_pdfium_ref = true;
            } else if let Some(path) = parse_pdfium_form_path(&r.stream_key) {
                form_indices.entry(path).or_default().insert(r.op_index);
                had_pdfium_ref = true;
            }
        }
        if let Some(rect) = &tgt.fallback_rect {
            if had_pdfium_ref {
                secondary_rects.push(rect.clone());
            } else {
                fallback_rects.push(rect.clone());
            }
        }
    }

    if !fallback_rects.is_empty() {
        collect_rect_matched_paths_recursive(
            page.objects().iter(),
            "pdfium",
            &[],
            PdfMatrix::IDENTITY,
            page_info,
            &fallback_rects,
            &mut top_indices,
            &mut form_indices,
        );
    }

    let mut removed = 0usize;
    {
        let objects = page.objects_mut();
        // Remove nested Form XObject text objects first (deepest paths & descending indices)
        let mut form_paths: Vec<(Vec<usize>, BTreeSet<usize>)> = form_indices.into_iter().collect();
        form_paths.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| b.0.cmp(&a.0)));
        for (path, set) in form_paths {
            let desc: Vec<usize> = set.into_iter().rev().collect();
            removed += remove_nested_form_indices(objects, &path, &desc);
        }

        // Remove top-level text objects in strictly descending index order
        for idx in top_indices.into_iter().rev() {
            if idx < objects.len() && objects.remove_object_at_index(idx).is_ok() {
                removed += 1;
            }
        }
    }

    if removed == 0 && !secondary_rects.is_empty() {
        let mut retry_top = BTreeSet::new();
        let mut retry_form = BTreeMap::new();
        collect_rect_matched_paths_recursive(
            page.objects().iter(),
            "pdfium",
            &[],
            PdfMatrix::IDENTITY,
            page_info,
            &secondary_rects,
            &mut retry_top,
            &mut retry_form,
        );
        let objects = page.objects_mut();
        for (path, set) in retry_form {
            let desc: Vec<usize> = set.into_iter().rev().collect();
            removed += remove_nested_form_indices(objects, &path, &desc);
        }
        for idx in retry_top.into_iter().rev() {
            if idx < objects.len() && objects.remove_object_at_index(idx).is_ok() {
                removed += 1;
            }
        }
    }

    if removed > 0 {
        page.regenerate_content()
            .map_err(|e| format!("PDFium regenerate_content failed: {e}"))?;
    }

    Ok(removed)
}

pub fn render_page_preview_png(
    pdf_bytes: &[u8],
    page_index: usize,
    extra_rot: i32,
    target_width_px: u32,
    targets: &[TextRemovalTarget],
) -> Result<(Vec<u8>, u32, u32, usize), String> {
    let _guard = PDFIUM_LOCK.lock().unwrap();
    let pdfium = bind_pdfium()?;
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| format!("PDFium failed to load PDF: {e}"))?;
    let mut page = doc
        .pages()
        .get(page_index as i32)
        .map_err(|e| format!("PDFium page {page_index} out of range: {e}"))?;
    let page_info = page_box_info_from_pdfium(&page);

    let stripped_count = remove_targets_from_pdfium_page(&mut page, &page_info, targets)?;

    let width_px = target_width_px.clamp(64, 4096) as i32;
    let mut cfg = PdfRenderConfig::new()
        .set_clear_color(PdfiumColor::WHITE)
        .set_target_width(width_px);

    let norm_rot = ((extra_rot % 360) + 360) % 360;
    cfg = match norm_rot {
        90 => cfg.rotate(PdfPageRenderRotation::Degrees90, true),
        180 => cfg.rotate(PdfPageRenderRotation::Degrees180, true),
        270 => cfg.rotate(PdfPageRenderRotation::Degrees270, true),
        _ => cfg,
    };

    let bitmap = page
        .render_with_config(&cfg)
        .map_err(|e| format!("PDFium render failed: {e}"))?;
    let w = bitmap.width() as u32;
    let h = bitmap.height() as u32;
    let rgba = bitmap.as_rgba_bytes();

    let mut png_bytes = Vec::new();
    PngEncoder::new(&mut png_bytes)
        .write_image(&rgba, w, h, ExtendedColorType::Rgba8)
        .map_err(|e| format!("PNG encode failed: {e}"))?;

    Ok((png_bytes, w, h, stripped_count))
}

pub fn strip_pages_and_save_pdfium(
    pdf_bytes: &[u8],
    page_targets: &[(usize, Vec<TextRemovalTarget>)],
) -> Result<(Vec<u8>, HashMap<usize, usize>), String> {
    let _guard = PDFIUM_LOCK.lock().unwrap();
    let pdfium = bind_pdfium()?;
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| format!("PDFium failed to load PDF for export: {e}"))?;

    let mut counts = HashMap::new();
    for (page_index, targets) in page_targets {
        if targets.is_empty() {
            continue;
        }
        let mut page = doc
            .pages()
            .get(*page_index as i32)
            .map_err(|e| format!("PDFium page {page_index} out of range: {e}"))?;
        let page_info = page_box_info_from_pdfium(&page);
        let stripped = remove_targets_from_pdfium_page(&mut page, &page_info, targets)?;
        counts.insert(*page_index, stripped);
    }

    let saved = doc
        .save_to_bytes()
        .map_err(|e| format!("PDFium save_to_bytes failed: {e}"))?;
    Ok((saved, counts))
}

fn color_to_pdfium(item: &VectorTextItem) -> PdfiumColor {
    let (r, g, b) = match item.fill_color.as_ref() {
        Some(PdfColor::Rgb { r, g, b }) => (*r, *g, *b),
        Some(PdfColor::Gray { g }) => (*g, *g, *g),
        Some(PdfColor::Cmyk { c, m, y, k }) => (
            (1.0 - c) * (1.0 - k),
            (1.0 - m) * (1.0 - k),
            (1.0 - y) * (1.0 - k),
        ),
        None => match PdfColor::from_hex(&item.color_hex) {
            PdfColor::Rgb { r, g, b } => (r, g, b),
            PdfColor::Gray { g } => (g, g, g),
            PdfColor::Cmyk { c, m, y, k } => (
                (1.0 - c) * (1.0 - k),
                (1.0 - m) * (1.0 - k),
                (1.0 - y) * (1.0 - k),
            ),
        },
    };
    let to_u8 = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let alpha = (item.opacity.clamp(0.05, 1.0) * 255.0).round() as u8;
    PdfiumColor::new(to_u8(r), to_u8(g), to_u8(b), alpha)
}

/// Fallback vector export using PDFium directly if `lopdf` cannot open an exotic or encrypted PDF.
pub fn export_with_pdfium_fallback(
    pdf_bytes: &[u8],
    page_edits: &[VectorPageEdits],
) -> Result<Vec<u8>, String> {
    let _guard = PDFIUM_LOCK.lock().unwrap();
    let pdfium = bind_pdfium()?;
    let mut doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| format!("PDFium fallback load failed: {e}"))?;
    let font_index = NativeFontIndex::global();
    let mut loaded_fonts = HashMap::new();

    for pe in page_edits {
        let mut targets = Vec::new();
        for item in &pe.items {
            if (item.modified || item.is_deleted) && (!item.op_refs.is_empty() || item.orig_rect.is_some()) {
                targets.push(TextRemovalTarget {
                    op_refs: item.op_refs.clone(),
                    fallback_rect: item.orig_rect.clone(),
                });
            }
        }

        let page_info = {
            let mut page = doc
                .pages()
                .get(pe.page_index as i32)
                .map_err(|e| format!("PDFium page {} out of range: {e}", pe.page_index))?;
            let info = page_box_info_from_pdfium(&page);
            if !targets.is_empty() {
                remove_targets_from_pdfium_page(&mut page, &info, &targets)?;
            }
            info
        };

        // Load needed fonts into document before acquiring mutable page borrow
        let mut item_font_tokens = Vec::with_capacity(pe.items.len());
        for item in &pe.items {
            if item.is_deleted || !item.modified || item.text.trim().is_empty() {
                item_font_tokens.push(None);
                continue;
            }
            let weight = item.font_weight.unwrap_or(if item.bold { 700 } else { 400 });
            let face_id = item
                .face_id
                .clone()
                .filter(|id| font_index.get_entry(id).is_some())
                .or_else(|| {
                    let q = item
                        .orig_font_name
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Microsoft YaHei");
                    font_index
                        .match_pdf_font(q, weight, item.italic, &item.text)
                        .map(|m| m.face_id)
                });
            let token = if let Some(fid) = face_id {
                if let Some(&tok) = loaded_fonts.get(&fid) {
                    tok
                } else {
                    let sfnt = font_index.load_face_standalone_sfnt(&fid)?;
                    let tok = doc
                        .fonts_mut()
                        .load_true_type_from_bytes(&sfnt, true)
                        .map_err(|e| format!("PDFium font embed failed: {e}"))?;
                    loaded_fonts.insert(fid, tok);
                    tok
                }
            } else {
                doc.fonts_mut().helvetica()
            };
            item_font_tokens.push(Some(token));
        }

        let mut page = doc
            .pages()
            .get(pe.page_index as i32)
            .map_err(|e| format!("PDFium page {} out of range: {e}", pe.page_index))?;
        {
            let objects = page.objects_mut();
            for (item, token_opt) in pe.items.iter().zip(item_font_tokens.into_iter()) {
                let Some(token) = token_opt else {
                    continue;
                };
                let font_pt = item.font_pt.max(4.0);
                let line_ratio = if item.line_height >= 0.8 { item.line_height } else { 1.15 };
                let line_h_pt = font_pt * line_ratio;
                let line0_v = item
                    .baseline_v
                    .unwrap_or_else(|| item.v + (font_pt * 0.85) / page_info.visual_h.max(1.0));
                let color = color_to_pdfium(item);

                for (idx, line) in item.text.replace("\r\n", "\n").split('\n').enumerate() {
                    if line.is_empty() {
                        continue;
                    }
                    let cur_v = line0_v + ((idx as f64) * line_h_pt) / page_info.visual_h.max(1.0);
                    let (px, py) = visual_norm_to_pdf_point(item.u, cur_v, &page_info);
                    let mut tobj = PdfPageTextObject::new(&doc, line, token, PdfPoints::new(font_pt as f32))
                        .map_err(|e| format!("PDFium create text object failed: {e}"))?;
                    tobj.set_fill_color(color)
                        .map_err(|e| format!("PDFium set fill color failed: {e}"))?;
                    let _ = tobj.translate(PdfPoints::new(px as f32), PdfPoints::new(py as f32));
                    objects
                        .add_text_object(tobj)
                        .map_err(|e| format!("PDFium add text object failed: {e}"))?;
                }
            }
        }
        page.regenerate_content()
            .map_err(|e| format!("PDFium fallback regenerate_content failed: {e}"))?;
    }

    doc.save_to_bytes()
        .map_err(|e| format!("PDFium fallback save failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object, Stream};

    fn build_two_line_lopdf_bytes() -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let res_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => font_id,
            },
        });
        let content_bytes = b"BT\n/F1 18 Tf\n1 0 0 rg\n100 700 Td\n(First Line) Tj\nET\nBT\n/F1 16 Tf\n0 0 0 1 k\n100 640 Td\n(Second Line) Tj\nET\n";
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes.to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => res_id,
            "Contents" => content_id,
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn pdfium_binds_extracts_removes_and_renders_clean_png() {
        assert!(is_pdfium_available(), "pdfium.dll must be available in resources");
        let pdf_bytes = build_two_line_lopdf_bytes();

        let runs = extract_page_text_objects(&pdf_bytes, 0).expect("PDFium extract");
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].text, "First Line");
        assert_eq!(runs[0].stream_key, "pdfium");
        assert_eq!(runs[1].text, "Second Line");
        assert_eq!(
            runs[1].fill_color,
            PdfColor::Cmyk {
                c: 0.0,
                m: 0.0,
                y: 0.0,
                k: 1.0
            }
        );

        let target = vec![TextRemovalTarget {
            op_refs: vec![crate::pdf_content::TextOpRef {
                stream_key: runs[0].stream_key.clone(),
                op_index: runs[0].op_index,
            }],
            fallback_rect: None,
        }];

        let (png, w, h, stripped) =
            render_page_preview_png(&pdf_bytes, 0, 0, 600, &target).expect("PDFium PNG preview");
        assert_eq!(stripped, 1);
        assert_eq!(w, 600);
        assert!(h > 700);
        assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");

        let (stripped_pdf, counts) =
            strip_pages_and_save_pdfium(&pdf_bytes, &[(0, target)]).expect("PDFium strip & save");
        assert_eq!(counts.get(&0).copied(), Some(1));

        let after = extract_page_text_objects(&stripped_pdf, 0).expect("extract after PDFium strip");
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].text, "Second Line");
    }
}
