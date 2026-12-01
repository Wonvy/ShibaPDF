use crate::pdf_fonts::strip_subset_prefix;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Write;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "space", rename_all = "lowercase")]
pub enum PdfColor {
    Rgb { r: f64, g: f64, b: f64 },
    Cmyk { c: f64, m: f64, y: f64, k: f64 },
    Gray { g: f64 },
}

impl Default for PdfColor {
    fn default() -> Self {
        PdfColor::Gray { g: 0.0 }
    }
}

impl PdfColor {
    pub fn to_hex(&self) -> String {
        let (r, g, b) = match *self {
            PdfColor::Rgb { r, g, b } => (r, g, b),
            PdfColor::Gray { g } => (g, g, g),
            PdfColor::Cmyk { c, m, y, k } => (
                (1.0 - c) * (1.0 - k),
                (1.0 - m) * (1.0 - k),
                (1.0 - y) * (1.0 - k),
            ),
        };
        let to_u8 = |v: f64| -> u8 { (v.clamp(0.0, 1.0) * 255.0).round() as u8 };
        format!("#{:02x}{:02x}{:02x}", to_u8(r), to_u8(g), to_u8(b))
    }

    pub fn from_hex(hex: &str) -> Self {
        let h = hex.trim().trim_start_matches('#');
        if h.len() >= 6 {
            let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(0) as f64 / 255.0;
            let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(0) as f64 / 255.0;
            let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(0) as f64 / 255.0;
            PdfColor::Rgb { r, g, b }
        } else {
            PdfColor::Gray { g: 0.0 }
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct TextOpRef {
    pub stream_key: String, // "page" or "xobj:<obj>_<gen>"
    pub op_index: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NormRect {
    pub u: f64,
    pub v: f64,
    pub uw: f64,
    pub vh: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TextRemovalTarget {
    pub op_refs: Vec<TextOpRef>,
    pub fallback_rect: Option<NormRect>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NativeTextRun {
    pub stream_key: String,
    pub op_index: usize,
    pub text: String,
    pub u: f64,
    pub v: f64,
    pub uw: f64,
    pub vh: f64,
    pub baseline_v: f64,
    pub font_pt: f64,
    pub orig_font_name: String,
    pub font_weight: u16,
    pub bold: bool,
    pub italic: bool,
    pub color_hex: String,
    pub fill_color: PdfColor,
    pub opacity: f64,
    pub char_space: f64,
    pub horiz_scale: f64,
    pub rotation_deg: f64,
    pub render_mode: i64,
}

#[derive(Clone, Debug)]
pub struct PageBoxInfo {
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_w: f64,
    pub crop_h: f64,
    pub rotate: i32,
    pub visual_w: f64,
    pub visual_h: f64,
}

pub fn obj_to_f64(obj: &Object) -> Option<f64> {
    match obj {
        Object::Real(v) => Some(*v as f64),
        Object::Integer(v) => Some(*v as f64),
        _ => None,
    }
}

pub fn obj_to_i64(obj: &Object) -> Option<i64> {
    match obj {
        Object::Integer(v) => Some(*v),
        Object::Real(v) => Some(*v as i64),
        _ => None,
    }
}

pub fn deref_obj<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Object> {
    let mut cur = obj;
    for _ in 0..8 {
        match cur {
            Object::Reference(id) => {
                cur = doc.get_object(*id).ok()?;
            }
            _ => return Some(cur),
        }
    }
    Some(cur)
}

pub fn dict_get_deref<'a>(doc: &'a Document, dict: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    let raw = dict.get(key).ok()?;
    deref_obj(doc, raw)
}

fn find_inherited_attr<'a>(doc: &'a Document, page_id: ObjectId, key: &[u8]) -> Option<&'a Object> {
    let mut cur_id = Some(page_id);
    let mut depth = 0;
    while let Some(id) = cur_id {
        if depth > 16 {
            break;
        }
        depth += 1;
        let Ok(Object::Dictionary(dict)) = doc.get_object(id) else {
            break;
        };
        if let Some(val) = dict_get_deref(doc, dict, key) {
            return Some(val);
        }
        cur_id = match dict.get(b"Parent").ok() {
            Some(Object::Reference(pid)) => Some(*pid),
            _ => None,
        };
    }
    None
}

fn parse_rect_array(doc: &Document, obj: &Object) -> Option<[f64; 4]> {
    let arr = match deref_obj(doc, obj)? {
        Object::Array(a) if a.len() >= 4 => a,
        _ => return None,
    };
    let x1 = obj_to_f64(deref_obj(doc, &arr[0])?)?;
    let y1 = obj_to_f64(deref_obj(doc, &arr[1])?)?;
    let x2 = obj_to_f64(deref_obj(doc, &arr[2])?)?;
    let y2 = obj_to_f64(deref_obj(doc, &arr[3])?)?;
    let lx = x1.min(x2);
    let ly = y1.min(y2);
    let rx = x1.max(x2);
    let ry = y1.max(y2);
    Some([lx, ly, (rx - lx).max(1.0), (ry - ly).max(1.0)])
}

pub fn get_page_box_info(doc: &Document, page_id: ObjectId) -> Result<PageBoxInfo, String> {
    let media = find_inherited_attr(doc, page_id, b"MediaBox")
        .and_then(|o| parse_rect_array(doc, o))
        .unwrap_or([0.0, 0.0, 595.28, 841.89]);

    let crop = find_inherited_attr(doc, page_id, b"CropBox")
        .and_then(|o| parse_rect_array(doc, o))
        .unwrap_or(media);

    // Intersect CropBox with MediaBox as per PDF spec
    let x1 = crop[0].max(media[0]);
    let y1 = crop[1].max(media[1]);
    let x2 = (crop[0] + crop[2]).min(media[0] + media[2]);
    let y2 = (crop[1] + crop[3]).min(media[1] + media[3]);
    let (crop_x, crop_y, crop_w, crop_h) = if x2 > x1 + 1.0 && y2 > y1 + 1.0 {
        (x1, y1, x2 - x1, y2 - y1)
    } else {
        (media[0], media[1], media[2], media[3])
    };

    let raw_rot = find_inherited_attr(doc, page_id, b"Rotate")
        .and_then(obj_to_i64)
        .unwrap_or(0);
    let rotate = ((raw_rot % 360 + 360) % 360) as i32;
    let rotate = match rotate {
        90 | 180 | 270 => rotate,
        _ => 0,
    };

    let (visual_w, visual_h) = if rotate == 90 || rotate == 270 {
        (crop_h, crop_w)
    } else {
        (crop_w, crop_h)
    };

    Ok(PageBoxInfo {
        crop_x,
        crop_y,
        crop_w,
        crop_h,
        rotate,
        visual_w,
        visual_h,
    })
}

pub fn pdf_point_to_visual_norm(x: f64, y: f64, info: &PageBoxInfo) -> (f64, f64) {
    let nx = (x - info.crop_x) / info.crop_w.max(1.0);
    let ny = (y - info.crop_y) / info.crop_h.max(1.0);
    match info.rotate {
        90 => (ny, nx),
        180 => (1.0 - nx, ny),
        270 => (1.0 - ny, 1.0 - nx),
        _ => (nx, 1.0 - ny),
    }
}

pub fn visual_norm_to_pdf_point(u: f64, v: f64, info: &PageBoxInfo) -> (f64, f64) {
    let (nx, ny) = match info.rotate {
        90 => (v, u),
        180 => (1.0 - u, v),
        270 => (1.0 - v, 1.0 - u),
        _ => (u, 1.0 - v),
    };
    (
        info.crop_x + nx * info.crop_w,
        info.crop_y + ny * info.crop_h,
    )
}

#[derive(Clone, Debug)]
struct ParsedPdfFont {
    orig_font_name: String,
    font_weight: u16,
    bold: bool,
    italic: bool,
    ascent: f64,
    descent: f64,
    is_two_byte: bool,
    to_unicode: HashMap<u32, String>,
    code_bytes: usize, // 1 or 2 (0 = auto)
    widths: HashMap<u32, f64>, // glyph/char code -> width in 1/1000 em
    default_width: f64,
}

impl Default for ParsedPdfFont {
    fn default() -> Self {
        Self {
            orig_font_name: String::new(),
            font_weight: 400,
            bold: false,
            italic: false,
            ascent: 0.86,
            descent: 0.20,
            is_two_byte: false,
            to_unicode: HashMap::new(),
            code_bytes: 1,
            widths: HashMap::new(),
            default_width: 550.0,
        }
    }
}

fn decode_utf16be_hex(hex: &str) -> String {
    let clean: String = hex.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.len() < 2 {
        return String::new();
    }
    let mut bytes = Vec::with_capacity(clean.len() / 2);
    for chunk in clean.as_bytes().chunks(2) {
        if chunk.len() == 2 {
            if let Ok(b) = u8::from_str_radix(std::str::from_utf8(chunk).unwrap_or("00"), 16) {
                bytes.push(b);
            }
        }
    }
    if bytes.len() == 1 {
        return (bytes[0] as char).to_string();
    }
    let u16s: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_be_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&u16s)
}

fn parse_hex_u32(hex: &str) -> Option<(u32, usize)> {
    let clean: String = hex.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.is_empty() || clean.len() > 8 {
        return None;
    }
    let val = u32::from_str_radix(&clean, 16).ok()?;
    Some((val, (clean.len() + 1) / 2))
}

fn tokenize_cmap(data: &[u8]) -> Vec<String> {
    let s = String::from_utf8_lossy(data);
    let mut tokens = Vec::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if b == b'<' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'<' {
                tokens.push("<<".to_string());
                i += 2;
                continue;
            }
            let start = i;
            i += 1;
            while i < bytes.len() && bytes[i] != b'>' {
                i += 1;
            }
            if i < bytes.len() {
                i += 1;
            }
            tokens.push(s[start..i].to_string());
            continue;
        }
        if b == b'>' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'>' {
                tokens.push(">>".to_string());
                i += 2;
            } else {
                tokens.push(">".to_string());
                i += 1;
            }
            continue;
        }
        if b == b'[' || b == b']' {
            tokens.push((b as char).to_string());
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'<' | b'>' | b'[' | b']') {
            i += 1;
        }
        if i == start {
            i += 1;
        } else {
            tokens.push(s[start..i].to_string());
        }
    }
    tokens
}

fn increment_hex_string(hex_tok: &str, delta: u32) -> String {
    let clean: String = hex_tok.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.len() <= 4 {
        let v = u32::from_str_radix(&clean, 16).unwrap_or(0).saturating_add(delta);
        decode_utf16be_hex(&format!("{v:04X}"))
    } else if clean.len() >= 8 {
        let prefix = &clean[..clean.len() - 4];
        let tail = u32::from_str_radix(&clean[clean.len() - 4..], 16)
            .unwrap_or(0)
            .saturating_add(delta);
        decode_utf16be_hex(&format!("{prefix}{tail:04X}"))
    } else {
        decode_utf16be_hex(&clean)
    }
}

fn parse_to_unicode_cmap(data: &[u8]) -> (HashMap<u32, String>, usize) {
    let tokens = tokenize_cmap(data);
    let mut map = HashMap::new();
    let mut code_bytes = 0usize;
    let mut i = 0;

    while i < tokens.len() {
        if tokens[i] == "beginbfchar" {
            i += 1;
            while i + 1 < tokens.len() && tokens[i] != "endbfchar" {
                let src_tok = &tokens[i];
                let dst_tok = &tokens[i + 1];
                if src_tok.starts_with('<') && dst_tok.starts_with('<') {
                    if let Some((src, nbytes)) = parse_hex_u32(src_tok) {
                        code_bytes = code_bytes.max(nbytes);
                        let uni = decode_utf16be_hex(dst_tok);
                        if !uni.is_empty() {
                            map.insert(src, uni);
                        }
                    }
                }
                i += 2;
            }
        } else if tokens[i] == "beginbfrange" {
            i += 1;
            while i + 2 < tokens.len() && tokens[i] != "endbfrange" {
                let lo_tok = &tokens[i];
                let hi_tok = &tokens[i + 1];
                if let (Some((lo, nb1)), Some((hi, nb2))) = (parse_hex_u32(lo_tok), parse_hex_u32(hi_tok)) {
                    code_bytes = code_bytes.max(nb1).max(nb2);
                    let count = hi.saturating_sub(lo).min(4096);
                    if tokens[i + 2] == "[" {
                        let mut j = i + 3;
                        let mut k = 0u32;
                        while j < tokens.len() && tokens[j] != "]" {
                            if k <= count && tokens[j].starts_with('<') {
                                let uni = decode_utf16be_hex(&tokens[j]);
                                if !uni.is_empty() {
                                    map.insert(lo + k, uni);
                                }
                            }
                            k += 1;
                            j += 1;
                        }
                        i = if j < tokens.len() { j + 1 } else { tokens.len() };
                        continue;
                    } else if tokens[i + 2].starts_with('<') {
                        let dst_tok = &tokens[i + 2];
                        for d in 0..=count {
                            let uni = increment_hex_string(dst_tok, d);
                            if !uni.is_empty() {
                                map.insert(lo + d, uni);
                            }
                        }
                        i += 3;
                        continue;
                    }
                }
                i += 1;
            }
        }
        i += 1;
    }

    (map, code_bytes)
}

fn parse_cid_widths(doc: &Document, arr_obj: &Object) -> HashMap<u32, f64> {
    let mut widths = HashMap::new();
    let Some(Object::Array(arr)) = deref_obj(doc, arr_obj) else {
        return widths;
    };
    let mut i = 0;
    while i + 1 < arr.len() {
        let Some(first) = deref_obj(doc, &arr[i]).and_then(obj_to_i64) else {
            i += 1;
            continue;
        };
        let second = deref_obj(doc, &arr[i + 1]);
        match second {
            Some(Object::Array(wlist)) => {
                for (offset, item) in wlist.iter().enumerate() {
                    if let Some(w) = deref_obj(doc, item).and_then(obj_to_f64) {
                        widths.insert((first + offset as i64) as u32, w);
                    }
                }
                i += 2;
            }
            Some(other) => {
                if i + 2 < arr.len() {
                    if let (Some(last), Some(w)) = (
                        obj_to_i64(other),
                        deref_obj(doc, &arr[i + 2]).and_then(obj_to_f64),
                    ) {
                        let span = (last - first).clamp(0, 8192);
                        for offset in 0..=span {
                            widths.insert((first + offset) as u32, w);
                        }
                        i += 3;
                        continue;
                    }
                }
                i += 1;
            }
            None => i += 1,
        }
    }
    widths
}

fn classify_font_flags(clean_name: &str, desc_opt: Option<&Dictionary>, doc: &Document) -> (u16, bool, bool, f64, f64) {
    let mut weight = 400u16;
    let mut bold = false;
    let mut italic = false;
    let mut ascent = 0.86;
    let mut descent = 0.20;

    if let Some(desc) = desc_opt {
        if let Some(w) = dict_get_deref(doc, desc, b"FontWeight").and_then(obj_to_f64) {
            if (100.0..=900.0).contains(&w) {
                weight = w.round() as u16;
                if weight >= 650 {
                    bold = true;
                }
            }
        }
        if let Some(flags) = dict_get_deref(doc, desc, b"Flags").and_then(obj_to_i64) {
            if (flags & 64) != 0 {
                italic = true;
            }
            if (flags & (1 << 18)) != 0 {
                bold = true;
                if weight < 700 {
                    weight = 700;
                }
            }
        }
        if let Some(a) = dict_get_deref(doc, desc, b"Ascent").and_then(obj_to_f64) {
            let norm = a / 1000.0;
            if (0.45..=1.15).contains(&norm) {
                ascent = norm;
            }
        }
        if let Some(d) = dict_get_deref(doc, desc, b"Descent").and_then(obj_to_f64) {
            let norm = d.abs() / 1000.0;
            if (0.05..=0.5).contains(&norm) {
                descent = norm;
            }
        }
    }

    let low = clean_name.to_ascii_lowercase();
    if low.contains("bold") || low.contains("heavy") || low.contains("black") || low.contains("-b") || low.contains("_b") {
        bold = true;
        if weight < 700 {
            weight = 700;
        }
    } else if low.contains("semibold") || low.contains("demi") || low.contains("-db") {
        if weight < 600 {
            weight = 600;
        }
    }
    if low.contains("italic") || low.contains("oblique") || low.ends_with("it") {
        italic = true;
    }

    (weight, bold, italic, ascent, descent)
}

fn parse_font_from_dict(doc: &Document, font_dict: &Dictionary) -> ParsedPdfFont {
    let mut parsed = ParsedPdfFont::default();

    let raw_base = dict_get_deref(doc, font_dict, b"BaseFont")
        .and_then(|o| match o {
            Object::Name(n) => Some(String::from_utf8_lossy(n).to_string()),
            _ => None,
        })
        .unwrap_or_default();
    let clean_base = strip_subset_prefix(&raw_base).to_string();
    parsed.orig_font_name = clean_base.clone();

    let subtype = dict_get_deref(doc, font_dict, b"Subtype")
        .and_then(|o| match o {
            Object::Name(n) => Some(String::from_utf8_lossy(n).to_string()),
            _ => None,
        })
        .unwrap_or_default();

    if let Some(Object::Stream(s)) = dict_get_deref(doc, font_dict, b"ToUnicode") {
        let data = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
        let (map, cb) = parse_to_unicode_cmap(&data);
        parsed.to_unicode = map;
        if cb > 0 {
            parsed.code_bytes = cb;
        }
    }

    if subtype == "Type0" {
        parsed.is_two_byte = true;
        if parsed.code_bytes == 1 {
            // Identity-H / Identity-V Type0 uses 2-byte codes unless ToUnicode specifies 1
            if let Some(Object::Name(enc)) = dict_get_deref(doc, font_dict, b"Encoding") {
                let enc_s = String::from_utf8_lossy(enc);
                if enc_s.contains("Identity") || enc_s.contains("UTF16") || enc_s.contains("UCS2") {
                    parsed.code_bytes = 2;
                }
            } else {
                parsed.code_bytes = 2;
            }
        }
        if let Some(Object::Array(desc_arr)) = dict_get_deref(doc, font_dict, b"DescendantFonts") {
            if let Some(Object::Dictionary(cid_dict)) = desc_arr.first().and_then(|o| deref_obj(doc, o)) {
                if let Some(dw) = dict_get_deref(doc, cid_dict, b"DW").and_then(obj_to_f64) {
                    parsed.default_width = dw.max(100.0);
                } else {
                    parsed.default_width = 1000.0;
                }
                if let Some(w_obj) = dict_get_deref(doc, cid_dict, b"W") {
                    parsed.widths = parse_cid_widths(doc, w_obj);
                }
                let fd = dict_get_deref(doc, cid_dict, b"FontDescriptor").and_then(|o| match o {
                    Object::Dictionary(d) => Some(d),
                    _ => None,
                });
                let (w, b, it, asc, desc) = classify_font_flags(&clean_base, fd, doc);
                parsed.font_weight = w;
                parsed.bold = b;
                parsed.italic = it;
                parsed.ascent = asc;
                parsed.descent = desc;
                return parsed;
            }
        }
    }

    // Simple font (Type1 / TrueType / MMType1 / Type3)
    parsed.is_two_byte = false;
    parsed.code_bytes = 1;
    let first_char = dict_get_deref(doc, font_dict, b"FirstChar")
        .and_then(obj_to_i64)
        .unwrap_or(0) as u32;
    if let Some(Object::Array(w_arr)) = dict_get_deref(doc, font_dict, b"Widths") {
        for (i, item) in w_arr.iter().enumerate() {
            if let Some(w) = deref_obj(doc, item).and_then(obj_to_f64) {
                parsed.widths.insert(first_char + i as u32, w);
            }
        }
    }
    let fd = dict_get_deref(doc, font_dict, b"FontDescriptor").and_then(|o| match o {
        Object::Dictionary(d) => Some(d),
        _ => None,
    });
    let (w, b, it, asc, desc) = classify_font_flags(&clean_base, fd, doc);
    parsed.font_weight = w;
    parsed.bold = b;
    parsed.italic = it;
    parsed.ascent = asc;
    parsed.descent = desc;
    parsed
}

fn load_resource_fonts(doc: &Document, res_dict: Option<&Dictionary>) -> HashMap<String, ParsedPdfFont> {
    let mut map = HashMap::new();
    let Some(res) = res_dict else {
        return map;
    };
    let Some(Object::Dictionary(fonts)) = dict_get_deref(doc, res, b"Font") else {
        return map;
    };
    for (name_bytes, val) in fonts.iter() {
        if let Some(Object::Dictionary(fd)) = deref_obj(doc, val) {
            let key = String::from_utf8_lossy(name_bytes).to_string();
            map.insert(key, parse_font_from_dict(doc, fd));
        }
    }
    map
}

fn load_resource_extgstate_alpha(doc: &Document, res_dict: Option<&Dictionary>) -> HashMap<String, f64> {
    let mut map = HashMap::new();
    let Some(res) = res_dict else {
        return map;
    };
    let Some(Object::Dictionary(gs)) = dict_get_deref(doc, res, b"ExtGState") else {
        return map;
    };
    for (name_bytes, val) in gs.iter() {
        if let Some(Object::Dictionary(gd)) = deref_obj(doc, val) {
            if let Some(ca) = dict_get_deref(doc, gd, b"ca").and_then(obj_to_f64) {
                map.insert(String::from_utf8_lossy(name_bytes).to_string(), ca.clamp(0.0, 1.0));
            }
        }
    }
    map
}

fn decode_pdf_bytes_with_font(bytes: &[u8], font: Option<&ParsedPdfFont>) -> (String, f64) {
    let Some(f) = font else {
        let text: String = bytes
            .iter()
            .filter(|&&b| b >= 0x20)
            .map(|&b| b as char)
            .collect();
        let w = (bytes.len() as f64) * 520.0;
        return (text, w);
    };

    let step = if f.code_bytes == 2 || (f.is_two_byte && bytes.len() >= 2 && bytes.len() % 2 == 0) {
        2
    } else {
        1
    };

    let mut text = String::new();
    let mut total_w = 0.0;

    if step == 2 {
        for chunk in bytes.chunks_exact(2) {
            let code = ((chunk[0] as u32) << 8) | (chunk[1] as u32);
            if let Some(u) = f.to_unicode.get(&code) {
                text.push_str(u);
            } else if code >= 0x20 && code <= 0x7E {
                text.push(code as u8 as char);
            }
            let w = f.widths.get(&code).copied().unwrap_or(f.default_width);
            total_w += w;
        }
    } else {
        for &b in bytes {
            let code = b as u32;
            if let Some(u) = f.to_unicode.get(&code) {
                text.push_str(u);
            } else if b >= 0x20 {
                text.push(winansi_byte_to_char(b));
            }
            let w = f.widths.get(&code).copied().unwrap_or(f.default_width);
            total_w += w;
        }
    }

    (text, total_w)
}

fn winansi_byte_to_char(b: u8) -> char {
    match b {
        0x80 => '\u{20AC}',
        0x82 => '\u{201A}',
        0x83 => '\u{0192}',
        0x84 => '\u{201E}',
        0x85 => '\u{2026}',
        0x86 => '\u{2020}',
        0x87 => '\u{2021}',
        0x88 => '\u{02C6}',
        0x89 => '\u{2030}',
        0x8A => '\u{0160}',
        0x8B => '\u{2039}',
        0x8C => '\u{0152}',
        0x8E => '\u{017D}',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201C}',
        0x94 => '\u{201D}',
        0x95 => '\u{2022}',
        0x96 => '\u{2013}',
        0x97 => '\u{2014}',
        0x98 => '\u{02DC}',
        0x99 => '\u{2122}',
        0x9A => '\u{0161}',
        0x9B => '\u{203A}',
        0x9C => '\u{0153}',
        0x9E => '\u{017E}',
        0x9F => '\u{0178}',
        _ => b as char,
    }
}

#[derive(Clone, Debug)]
struct GraphicsState {
    ctm: [f64; 6],
    fill_color: PdfColor,
    stroke_color: PdfColor,
    fill_alpha: f64,
    font_name: String,
    font_size: f64,
    char_space: f64,
    word_space: f64,
    horiz_scale: f64, // percentage, default 100.0
    leading: f64,
    render_mode: i64,
    text_rise: f64,
}

impl Default for GraphicsState {
    fn default() -> Self {
        Self {
            ctm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            fill_color: PdfColor::Gray { g: 0.0 },
            stroke_color: PdfColor::Gray { g: 0.0 },
            fill_alpha: 1.0,
            font_name: String::new(),
            font_size: 12.0,
            char_space: 0.0,
            word_space: 0.0,
            horiz_scale: 100.0,
            leading: 0.0,
            render_mode: 0,
            text_rise: 0.0,
        }
    }
}

fn mul_mat(a: [f64; 6], b: [f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

fn transform_pt(m: [f64; 6], x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

fn compute_text_op_advance(op: &Operation, gs: &GraphicsState, font: Option<&ParsedPdfFont>) -> (String, f64, usize) {
    let scale_h = gs.horiz_scale / 100.0;
    let mut text = String::new();
    let mut tx_advance = 0.0;
    let mut raw_units = 0usize;
    let is_two_byte = font
        .map(|f| f.is_two_byte || f.code_bytes == 2)
        .unwrap_or(false);

    let process_str = |bytes: &[u8], txt: &mut String, dx: &mut f64, units: &mut usize| {
        if bytes.is_empty() {
            return;
        }
        *units += if is_two_byte {
            (bytes.len() / 2).max(1)
        } else {
            bytes.len()
        };
        let (decoded, w1000) = decode_pdf_bytes_with_font(bytes, font);
        let char_count = decoded.chars().count();
        let space_count = decoded.chars().filter(|&c| c == ' ').count();
        txt.push_str(&decoded);
        let glyph_w = (w1000 / 1000.0) * gs.font_size;
        *dx += (glyph_w + (char_count as f64) * gs.char_space + (space_count as f64) * gs.word_space) * scale_h;
    };

    match op.operator.as_str() {
        "Tj" | "'" => {
            if let Some(Object::String(bytes, _)) = op.operands.first() {
                process_str(bytes, &mut text, &mut tx_advance, &mut raw_units);
            }
        }
        "\"" => {
            if let Some(Object::String(bytes, _)) = op.operands.get(2) {
                process_str(bytes, &mut text, &mut tx_advance, &mut raw_units);
            }
        }
        "TJ" => {
            if let Some(Object::Array(items)) = op.operands.first() {
                for item in items {
                    match item {
                        Object::String(bytes, _) => {
                            process_str(bytes, &mut text, &mut tx_advance, &mut raw_units);
                        }
                        num => {
                            if let Some(adj) = obj_to_f64(num) {
                                tx_advance -= (adj / 1000.0) * gs.font_size * scale_h;
                            }
                        }
                    }
                }
            }
        }
        _ => {}
    }

    (text, tx_advance, raw_units)
}

fn update_color_from_op(op: &Operation, gs: &mut GraphicsState) {
    match op.operator.as_str() {
        "rg" if op.operands.len() >= 3 => {
            if let (Some(r), Some(g), Some(b)) = (
                obj_to_f64(&op.operands[0]),
                obj_to_f64(&op.operands[1]),
                obj_to_f64(&op.operands[2]),
            ) {
                gs.fill_color = PdfColor::Rgb { r, g, b };
            }
        }
        "RG" if op.operands.len() >= 3 => {
            if let (Some(r), Some(g), Some(b)) = (
                obj_to_f64(&op.operands[0]),
                obj_to_f64(&op.operands[1]),
                obj_to_f64(&op.operands[2]),
            ) {
                gs.stroke_color = PdfColor::Rgb { r, g, b };
            }
        }
        "g" if !op.operands.is_empty() => {
            if let Some(g) = obj_to_f64(&op.operands[0]) {
                gs.fill_color = PdfColor::Gray { g };
            }
        }
        "G" if !op.operands.is_empty() => {
            if let Some(g) = obj_to_f64(&op.operands[0]) {
                gs.stroke_color = PdfColor::Gray { g };
            }
        }
        "k" if op.operands.len() >= 4 => {
            if let (Some(c), Some(m), Some(y), Some(k)) = (
                obj_to_f64(&op.operands[0]),
                obj_to_f64(&op.operands[1]),
                obj_to_f64(&op.operands[2]),
                obj_to_f64(&op.operands[3]),
            ) {
                gs.fill_color = PdfColor::Cmyk { c, m, y, k };
            }
        }
        "K" if op.operands.len() >= 4 => {
            if let (Some(c), Some(m), Some(y), Some(k)) = (
                obj_to_f64(&op.operands[0]),
                obj_to_f64(&op.operands[1]),
                obj_to_f64(&op.operands[2]),
                obj_to_f64(&op.operands[3]),
            ) {
                gs.stroke_color = PdfColor::Cmyk { c, m, y, k };
            }
        }
        "sc" | "scn" => {
            let nums: Vec<f64> = op.operands.iter().filter_map(obj_to_f64).collect();
            match nums.len() {
                1 => gs.fill_color = PdfColor::Gray { g: nums[0] },
                3 => gs.fill_color = PdfColor::Rgb { r: nums[0], g: nums[1], b: nums[2] },
                4 => gs.fill_color = PdfColor::Cmyk { c: nums[0], m: nums[1], y: nums[2], k: nums[3] },
                _ => {}
            }
        }
        "SC" | "SCN" => {
            let nums: Vec<f64> = op.operands.iter().filter_map(obj_to_f64).collect();
            match nums.len() {
                1 => gs.stroke_color = PdfColor::Gray { g: nums[0] },
                3 => gs.stroke_color = PdfColor::Rgb { r: nums[0], g: nums[1], b: nums[2] },
                4 => gs.stroke_color = PdfColor::Cmyk { c: nums[0], m: nums[1], y: nums[2], k: nums[3] },
                _ => {}
            }
        }
        _ => {}
    }
}

fn walk_stream_extract(
    doc: &Document,
    stream_key: &str,
    content_bytes: &[u8],
    res_dict: Option<&Dictionary>,
    parent_fonts: Option<&HashMap<String, ParsedPdfFont>>,
    parent_alphas: Option<&HashMap<String, f64>>,
    page_info: &PageBoxInfo,
    init_gs: GraphicsState,
    visited_xobj: &mut HashSet<ObjectId>,
    out_runs: &mut Vec<NativeTextRun>,
) {
    let Ok(content) = Content::decode(content_bytes) else {
        return;
    };

    let mut fonts = parent_fonts.cloned().unwrap_or_default();
    fonts.extend(load_resource_fonts(doc, res_dict));
    let mut gs_alphas = parent_alphas.cloned().unwrap_or_default();
    gs_alphas.extend(load_resource_extgstate_alpha(doc, res_dict));

    let mut stack: Vec<GraphicsState> = Vec::new();
    let mut gs = init_gs;
    let mut tm = [1.0f64, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut tlm = [1.0f64, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut in_text = false;

    for (op_idx, op) in content.operations.iter().enumerate() {
        match op.operator.as_str() {
            "q" => stack.push(gs.clone()),
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
            }
            "cm" if op.operands.len() >= 6 => {
                if let (Some(a), Some(b), Some(c), Some(d), Some(e), Some(f)) = (
                    obj_to_f64(&op.operands[0]),
                    obj_to_f64(&op.operands[1]),
                    obj_to_f64(&op.operands[2]),
                    obj_to_f64(&op.operands[3]),
                    obj_to_f64(&op.operands[4]),
                    obj_to_f64(&op.operands[5]),
                ) {
                    gs.ctm = mul_mat(gs.ctm, [a, b, c, d, e, f]);
                }
            }
            "gs" if !op.operands.is_empty() => {
                if let Object::Name(nm) = &op.operands[0] {
                    let key = String::from_utf8_lossy(nm).to_string();
                    if let Some(&a) = gs_alphas.get(&key) {
                        gs.fill_alpha = a;
                    }
                }
            }
            "rg" | "RG" | "g" | "G" | "k" | "K" | "sc" | "scn" | "SC" | "SCN" => {
                update_color_from_op(op, &mut gs);
            }
            "BT" => {
                in_text = true;
                tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
                tlm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
            }
            "ET" => {
                in_text = false;
            }
            "Tf" if op.operands.len() >= 2 => {
                if let Object::Name(nm) = &op.operands[0] {
                    gs.font_name = String::from_utf8_lossy(nm).to_string();
                }
                if let Some(sz) = obj_to_f64(&op.operands[1]) {
                    gs.font_size = sz;
                }
            }
            "Tc" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.char_space = v;
                }
            }
            "Tw" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.word_space = v;
                }
            }
            "Tz" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.horiz_scale = v;
                }
            }
            "TL" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.leading = v;
                }
            }
            "Tr" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_i64(&op.operands[0]) {
                    gs.render_mode = v;
                }
            }
            "Ts" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.text_rise = v;
                }
            }
            "Tm" if op.operands.len() >= 6 => {
                if let (Some(a), Some(b), Some(c), Some(d), Some(e), Some(f)) = (
                    obj_to_f64(&op.operands[0]),
                    obj_to_f64(&op.operands[1]),
                    obj_to_f64(&op.operands[2]),
                    obj_to_f64(&op.operands[3]),
                    obj_to_f64(&op.operands[4]),
                    obj_to_f64(&op.operands[5]),
                ) {
                    tm = [a, b, c, d, e, f];
                    tlm = tm;
                }
            }
            "Td" | "TD" if op.operands.len() >= 2 => {
                if let (Some(tx), Some(ty)) = (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1])) {
                    if op.operator == "TD" {
                        gs.leading = -ty;
                    }
                    tlm = mul_mat(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                    tm = tlm;
                }
            }
            "T*" => {
                tlm = mul_mat(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.leading]);
                tm = tlm;
            }
            "Tj" | "TJ" | "'" | "\"" if in_text => {
                if op.operator == "'" {
                    tlm = mul_mat(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.leading]);
                    tm = tlm;
                } else if op.operator == "\"" && op.operands.len() >= 2 {
                    if let (Some(aw), Some(ac)) = (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1])) {
                        gs.word_space = aw;
                        gs.char_space = ac;
                    }
                    tlm = mul_mat(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.leading]);
                    tm = tlm;
                }

                let font_opt = fonts.get(&gs.font_name);
                let (text, tx_adv, raw_units) = compute_text_op_advance(op, &gs, font_opt);

                // Text Rendering Matrix: Trm = Tlm/Tm * [fs*Tz, 0, 0, fs, 0, rise] -> CTM * Tm
                let trm = mul_mat(gs.ctm, tm);
                let sx = trm[0].hypot(trm[1]).max(0.001);
                let sy = trm[2].hypot(trm[3]).max(0.001);
                let font_pt = (gs.font_size.abs() * sy).max(1.0);
                let rotation_deg = trm[1].atan2(trm[0]).to_degrees();

                let asc = font_opt.map(|f| f.ascent).unwrap_or(0.86);
                let desc = font_opt.map(|f| f.descent).unwrap_or(0.20);

                // 4 corners in text space: (0, -desc*fs) .. (tx_adv, asc*fs)
                let rise = gs.text_rise;
                let fs = gs.font_size;
                let adv_ts = if tx_adv.abs() > 0.01 {
                    tx_adv
                } else {
                    (raw_units.max(text.chars().count()).max(1) as f64) * fs * 0.55
                };
                let corners = [
                    transform_pt(trm, 0.0, rise - desc * fs),
                    transform_pt(trm, adv_ts, rise - desc * fs),
                    transform_pt(trm, 0.0, rise + asc * fs),
                    transform_pt(trm, adv_ts, rise + asc * fs),
                ];

                let mut min_u = f64::INFINITY;
                let mut min_v = f64::INFINITY;
                let mut max_u = f64::NEG_INFINITY;
                let mut max_v = f64::NEG_INFINITY;
                for (px, py) in corners {
                    let (u, v) = pdf_point_to_visual_norm(px, py, page_info);
                    min_u = min_u.min(u);
                    min_v = min_v.min(v);
                    max_u = max_u.max(u);
                    max_v = max_v.max(v);
                }

                let (bx, by) = transform_pt(trm, 0.0, rise);
                let (_bu, bv) = pdf_point_to_visual_norm(bx, by, page_info);

                let is_only_decoded_ws = !text.is_empty() && text.trim().is_empty();
                if raw_units > 0 && !is_only_decoded_ws && gs.render_mode != 3 {
                    let eff_color = if gs.render_mode == 1 {
                        gs.stroke_color.clone()
                    } else {
                        gs.fill_color.clone()
                    };
                    let u = min_u.clamp(0.0, 0.99);
                    let v = min_v.clamp(0.0, 0.99);
                    let uw = (max_u - min_u).clamp(0.004, 1.0 - u);
                    let vh = (max_v - min_v).clamp(0.006, 1.0 - v);

                    out_runs.push(NativeTextRun {
                        stream_key: stream_key.to_string(),
                        op_index: op_idx,
                        text,
                        u,
                        v,
                        uw,
                        vh,
                        baseline_v: bv.clamp(0.0, 1.0),
                        font_pt: (font_pt * 100.0).round() / 100.0,
                        orig_font_name: font_opt.map(|f| f.orig_font_name.clone()).unwrap_or_default(),
                        font_weight: font_opt.map(|f| f.font_weight).unwrap_or(400),
                        bold: font_opt.map(|f| f.bold).unwrap_or(false),
                        italic: font_opt.map(|f| f.italic).unwrap_or(false),
                        color_hex: eff_color.to_hex(),
                        fill_color: eff_color,
                        opacity: gs.fill_alpha,
                        char_space: gs.char_space * sx,
                        horiz_scale: gs.horiz_scale,
                        rotation_deg: (rotation_deg * 100.0).round() / 100.0,
                        render_mode: gs.render_mode,
                    });
                }

                // Advance text matrix horizontally
                tm = mul_mat(tm, [1.0, 0.0, 0.0, 1.0, tx_adv, 0.0]);
            }
            "Do" if !op.operands.is_empty() => {
                if let (Some(res), Object::Name(nm)) = (res_dict, &op.operands[0]) {
                    if let Some(Object::Dictionary(xobjs)) = dict_get_deref(doc, res, b"XObject") {
                        if let Ok(Object::Reference(xid)) = xobjs.get(nm) {
                            if !visited_xobj.contains(xid) {
                                if let Ok(Object::Stream(xstream)) = doc.get_object(*xid) {
                                    let is_form = dict_get_deref(doc, &xstream.dict, b"Subtype")
                                        .and_then(|o| match o {
                                            Object::Name(s) => Some(s.as_slice() == b"Form"),
                                            _ => None,
                                        })
                                        .unwrap_or(false);
                                    if is_form {
                                        visited_xobj.insert(*xid);
                                        let mut child_gs = gs.clone();
                                        if let Some(Object::Array(marr)) = dict_get_deref(doc, &xstream.dict, b"Matrix") {
                                            if marr.len() >= 6 {
                                                if let (Some(a), Some(b), Some(c), Some(d), Some(e), Some(f)) = (
                                                    deref_obj(doc, &marr[0]).and_then(obj_to_f64),
                                                    deref_obj(doc, &marr[1]).and_then(obj_to_f64),
                                                    deref_obj(doc, &marr[2]).and_then(obj_to_f64),
                                                    deref_obj(doc, &marr[3]).and_then(obj_to_f64),
                                                    deref_obj(doc, &marr[4]).and_then(obj_to_f64),
                                                    deref_obj(doc, &marr[5]).and_then(obj_to_f64),
                                                ) {
                                                    child_gs.ctm = mul_mat(child_gs.ctm, [a, b, c, d, e, f]);
                                                }
                                            }
                                        }
                                        let child_res = dict_get_deref(doc, &xstream.dict, b"Resources")
                                            .and_then(|o| match o {
                                                Object::Dictionary(d) => Some(d),
                                                _ => None,
                                            })
                                            .or(res_dict);
                                        let xbytes = xstream
                                            .decompressed_content()
                                            .unwrap_or_else(|_| xstream.content.clone());
                                        let child_key = format!("xobj:{}_{}", xid.0, xid.1);
                                        walk_stream_extract(
                                            doc,
                                            &child_key,
                                            &xbytes,
                                            child_res,
                                            Some(&fonts),
                                            Some(&gs_alphas),
                                            page_info,
                                            child_gs,
                                            visited_xobj,
                                            out_runs,
                                        );
                                        visited_xobj.remove(xid);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

pub fn get_page_object_id(doc: &Document, page_index: usize) -> Result<ObjectId, String> {
    let pages = doc.get_pages();
    pages
        .get(&((page_index + 1) as u32))
        .copied()
        .ok_or_else(|| format!("Page index {page_index} out of range (total {})", pages.len()))
}

pub fn get_page_resources_dict<'a>(doc: &'a Document, page_id: ObjectId) -> Option<&'a Dictionary> {
    find_inherited_attr(doc, page_id, b"Resources").and_then(|o| match o {
        Object::Dictionary(d) => Some(d),
        _ => None,
    })
}

pub fn extract_page_text_runs(doc: &Document, page_index: usize) -> Result<Vec<NativeTextRun>, String> {
    let page_id = get_page_object_id(doc, page_index)?;
    let page_info = get_page_box_info(doc, page_id)?;
    let res_dict = get_page_resources_dict(doc, page_id);
    let content_bytes = doc.get_page_content(page_id);
    let mut runs = Vec::new();
    let mut visited = HashSet::new();
    walk_stream_extract(
        doc,
        "page",
        &content_bytes,
        res_dict,
        None,
        None,
        &page_info,
        GraphicsState::default(),
        &mut visited,
        &mut runs,
    );
    Ok(runs)
}

fn strip_ops_from_stream_bytes(
    doc: &Document,
    raw_bytes: &[u8],
    res_dict: Option<&Dictionary>,
    parent_res_dict: Option<&Dictionary>,
    kill_indices: &HashSet<usize>,
) -> Result<(Vec<u8>, usize), String> {
    let content = Content::decode(raw_bytes).map_err(|e| format!("Content decode failed: {e}"))?;
    let mut fonts = load_resource_fonts(doc, parent_res_dict);
    fonts.extend(load_resource_fonts(doc, res_dict));
    let mut gs = GraphicsState::default();
    let mut stack: Vec<GraphicsState> = Vec::new();
    let mut in_text = false;
    let mut pending_dx = 0.0f64;
    let mut new_ops = Vec::with_capacity(content.operations.len());
    let mut stripped_count = 0usize;

    for (idx, op) in content.operations.into_iter().enumerate() {
        let is_kill = kill_indices.contains(&idx);
        match op.operator.as_str() {
            "q" => {
                stack.push(gs.clone());
                new_ops.push(op);
            }
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
                new_ops.push(op);
            }
            "BT" => {
                in_text = true;
                pending_dx = 0.0;
                new_ops.push(op);
            }
            "ET" => {
                in_text = false;
                pending_dx = 0.0;
                new_ops.push(op);
            }
            "Tf" if op.operands.len() >= 2 => {
                if let Object::Name(nm) = &op.operands[0] {
                    gs.font_name = String::from_utf8_lossy(nm).to_string();
                }
                if let Some(sz) = obj_to_f64(&op.operands[1]) {
                    gs.font_size = sz;
                }
                new_ops.push(op);
            }
            "Tc" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.char_space = v;
                }
                new_ops.push(op);
            }
            "Tw" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.word_space = v;
                }
                new_ops.push(op);
            }
            "Tz" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.horiz_scale = v;
                }
                new_ops.push(op);
            }
            "TL" if !op.operands.is_empty() => {
                if let Some(v) = obj_to_f64(&op.operands[0]) {
                    gs.leading = v;
                }
                new_ops.push(op);
            }
            "Tm" | "Td" | "TD" | "T*" => {
                if op.operator == "TD" && op.operands.len() >= 2 {
                    if let Some(ty) = obj_to_f64(&op.operands[1]) {
                        gs.leading = -ty;
                    }
                }
                pending_dx = 0.0;
                new_ops.push(op);
            }
            "'" if in_text && is_kill => {
                pending_dx = 0.0;
                stripped_count += 1;
                new_ops.push(Operation::new("T*", vec![]));
            }
            "\"" if in_text && is_kill => {
                pending_dx = 0.0;
                stripped_count += 1;
                if op.operands.len() >= 2 {
                    if let (Some(aw), Some(ac)) = (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1])) {
                        gs.word_space = aw;
                        gs.char_space = ac;
                        new_ops.push(Operation::new("Tw", vec![Object::Real(aw as f32)]));
                        new_ops.push(Operation::new("Tc", vec![Object::Real(ac as f32)]));
                    }
                }
                new_ops.push(Operation::new("T*", vec![]));
            }
            "Tj" | "TJ" if in_text && is_kill => {
                let font_opt = fonts.get(&gs.font_name);
                let (_, adv, _) = compute_text_op_advance(&op, &gs, font_opt);
                pending_dx += adv;
                stripped_count += 1;
            }
            "Tj" | "TJ" | "'" | "\"" if in_text => {
                if op.operator == "'" || op.operator == "\"" {
                    pending_dx = 0.0;
                    if op.operator == "\"" && op.operands.len() >= 2 {
                        if let (Some(aw), Some(ac)) = (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1])) {
                            gs.word_space = aw;
                            gs.char_space = ac;
                        }
                    }
                } else if pending_dx.abs() > 1e-4 {
                    new_ops.push(Operation::new(
                        "Td",
                        vec![Object::Real(pending_dx as f32), Object::Integer(0)],
                    ));
                    pending_dx = 0.0;
                }
                new_ops.push(op);
            }
            _ => {
                new_ops.push(op);
            }
        }
    }

    let encoded = Content { operations: new_ops }
        .encode()
        .map_err(|e| format!("Content encode failed: {e}"))?;
    Ok((encoded, stripped_count))
}

pub fn compress_flate(raw: &[u8]) -> Vec<u8> {
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    if enc.write_all(raw).is_ok() {
        if let Ok(out) = enc.finish() {
            return out;
        }
    }
    raw.to_vec()
}

pub fn make_flate_stream(raw: &[u8]) -> Stream {
    let compressed = compress_flate(raw);
    let mut dict = Dictionary::new();
    dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
    dict.set("Length", Object::Integer(compressed.len() as i64));
    Stream::new(dict, compressed)
}

fn parse_xobj_key(key: &str) -> Option<ObjectId> {
    let rest = key.strip_prefix("xobj:")?;
    let mut parts = rest.split('_');
    let obj_num = parts.next()?.parse::<u32>().ok()?;
    let gen_num = parts.next()?.parse::<u16>().ok()?;
    Some((obj_num, gen_num))
}

fn collect_xobj_refs_on_page(doc: &Document, page_id: ObjectId, out: &mut HashSet<ObjectId>) {
    let Some(res) = get_page_resources_dict(doc, page_id) else {
        return;
    };
    let mut queue = Vec::new();
    if let Some(Object::Dictionary(xobjs)) = dict_get_deref(doc, res, b"XObject") {
        for (_, v) in xobjs.iter() {
            if let Ok(id) = v.as_reference() {
                queue.push(id);
            }
        }
    }
    while let Some(id) = queue.pop() {
        if !out.insert(id) {
            continue;
        }
        if let Ok(Object::Stream(st)) = doc.get_object(id) {
            if let Some(Object::Dictionary(sub_res)) = dict_get_deref(doc, &st.dict, b"Resources") {
                if let Some(Object::Dictionary(xobjs)) = dict_get_deref(doc, sub_res, b"XObject") {
                    for (_, v) in xobjs.iter() {
                        if let Ok(cid) = v.as_reference() {
                            queue.push(cid);
                        }
                    }
                }
            }
        }
    }
}

fn replace_xobj_ref_in_page_tree(
    doc: &mut Document,
    page_id: ObjectId,
    old_id: ObjectId,
    new_id: ObjectId,
) {
    // Ensure page has its own /Resources dict if inherited, then rewrite matching XObject refs
    let page_res_ref = doc
        .get_object(page_id)
        .ok()
        .and_then(|o| o.as_dict().ok())
        .and_then(|d| d.get(b"Resources").ok().cloned());

    let mut stack = Vec::new();
    if let Some(r) = page_res_ref {
        match r {
            Object::Reference(rid) => stack.push(rid),
            Object::Dictionary(_) => {
                if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
                    if let Ok(Object::Dictionary(res_d)) = pdict.get_mut(b"Resources") {
                        if let Ok(Object::Dictionary(xobjs)) = res_d.get_mut(b"XObject") {
                            for (_, v) in xobjs.iter_mut() {
                                if let Object::Reference(rid) = v {
                                    if *rid == old_id {
                                        *rid = new_id;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let mut visited = HashSet::new();
    while let Some(res_or_xobj_id) = stack.pop() {
        if !visited.insert(res_or_xobj_id) {
            continue;
        }
        let mut child_xobjs = Vec::new();
        if let Ok(obj) = doc.get_object_mut(res_or_xobj_id) {
            let dict_opt = match obj {
                Object::Dictionary(d) => Some(d),
                Object::Stream(s) => Some(&mut s.dict),
                _ => None,
            };
            if let Some(d) = dict_opt {
                if let Ok(Object::Dictionary(xobjs)) = d.get_mut(b"XObject") {
                    for (_, v) in xobjs.iter_mut() {
                        if let Object::Reference(rid) = v {
                            if *rid == old_id {
                                *rid = new_id;
                            } else {
                                child_xobjs.push(*rid);
                            }
                        }
                    }
                }
                if let Ok(Object::Reference(sub_res)) = d.get(b"Resources") {
                    stack.push(*sub_res);
                }
            }
        }
        stack.extend(child_xobjs);
    }
}

fn collect_fallback_stream_targets(
    doc: &Document,
    page_index: usize,
    fallback_rects: &[NormRect],
    by_stream: &mut HashMap<String, HashSet<usize>>,
) {
    if fallback_rects.is_empty() {
        return;
    }
    if let Ok(runs) = extract_page_text_runs(doc, page_index) {
        for run in runs {
            let cx = run.u + run.uw * 0.5;
            let cy = run.v + run.vh * 0.5;
            if fallback_rects.iter().any(|r| {
                let v_pad = if r.vh > 0.008 { r.vh * 0.1 } else { 0.0 };
                cx >= r.u - 0.004
                    && cx <= r.u + r.uw + 0.004
                    && cy >= r.v + v_pad
                    && cy <= r.v + r.vh - v_pad
            }) {
                by_stream
                    .entry(run.stream_key)
                    .or_default()
                    .insert(run.op_index);
            }
        }
    }
}

fn execute_strip_by_stream(
    doc: &mut Document,
    page_id: ObjectId,
    mut by_stream: HashMap<String, HashSet<usize>>,
) -> Result<usize, String> {
    if by_stream.is_empty() {
        return Ok(0);
    }

    let mut total_stripped = 0usize;
    let page_res_owned = get_page_resources_dict(doc, page_id).cloned();

    // 1. Strip main page stream
    if let Some(indices) = by_stream.remove("page") {
        let raw_bytes = doc.get_page_content(page_id);
        let (encoded, cnt) = strip_ops_from_stream_bytes(doc, &raw_bytes, page_res_owned.as_ref(), None, &indices)?;
        if cnt > 0 {
            total_stripped += cnt;
            let new_stream = make_flate_stream(&encoded);
            let new_stream_id = doc.add_object(Object::Stream(new_stream));
            if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
                pdict.set("Contents", Object::Reference(new_stream_id));
            }
        }
    }

    // 2. Strip referenced Form XObjects (clone if shared with other pages)
    if !by_stream.is_empty() {
        let all_pages: Vec<ObjectId> = doc.get_pages().into_values().collect();
        let mut other_page_xobjs = HashSet::new();
        for pid in all_pages {
            if pid != page_id {
                collect_xobj_refs_on_page(doc, pid, &mut other_page_xobjs);
            }
        }

        for (skey, indices) in by_stream {
            let Some(xid) = parse_xobj_key(&skey) else {
                continue;
            };
            let Ok(Object::Stream(xstream)) = doc.get_object(xid) else {
                continue;
            };
            let raw_bytes = xstream
                .decompressed_content()
                .unwrap_or_else(|_| xstream.content.clone());
            let xres_owned = dict_get_deref(doc, &xstream.dict, b"Resources").and_then(|o| match o {
                Object::Dictionary(d) => Some(d.clone()),
                _ => None,
            });

            let (encoded, cnt) = strip_ops_from_stream_bytes(
                doc,
                &raw_bytes,
                xres_owned.as_ref(),
                page_res_owned.as_ref(),
                &indices,
            )?;
            if cnt == 0 {
                continue;
            }
            total_stripped += cnt;

            let mut updated_dict = xstream.dict.clone();
            let compressed = compress_flate(&encoded);
            updated_dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
            updated_dict.set("Length", Object::Integer(compressed.len() as i64));
            updated_dict.remove(b"DecodeParms");

            if other_page_xobjs.contains(&xid) {
                let cloned_id = doc.add_object(Object::Stream(Stream::new(updated_dict, compressed)));
                replace_xobj_ref_in_page_tree(doc, page_id, xid, cloned_id);
            } else if let Ok(Object::Stream(mut_stream)) = doc.get_object_mut(xid) {
                mut_stream.dict = updated_dict;
                mut_stream.content = compressed;
            }
        }
    }

    Ok(total_stripped)
}

pub fn strip_text_ops_in_doc(
    doc: &mut Document,
    page_index: usize,
    targets: &[TextRemovalTarget],
) -> Result<usize, String> {
    if targets.is_empty() {
        return Ok(0);
    }
    let page_id = get_page_object_id(doc, page_index)?;

    let mut page_xobj_ids = HashSet::new();
    collect_xobj_refs_on_page(doc, page_id, &mut page_xobj_ids);

    let mut by_stream: HashMap<String, HashSet<usize>> = HashMap::new();
    let mut fallback_rects: Vec<NormRect> = Vec::new();
    let mut secondary_rects: Vec<NormRect> = Vec::new();

    for tgt in targets {
        if !tgt.op_refs.is_empty() {
            let mut has_stale_xobj = false;
            for r in &tgt.op_refs {
                if r.stream_key == "page" {
                    by_stream
                        .entry(r.stream_key.clone())
                        .or_default()
                        .insert(r.op_index);
                } else if let Some(xid) = parse_xobj_key(&r.stream_key) {
                    if page_xobj_ids.contains(&xid) {
                        by_stream
                            .entry(r.stream_key.clone())
                            .or_default()
                            .insert(r.op_index);
                    } else {
                        has_stale_xobj = true;
                    }
                }
            }
            if let Some(rect) = &tgt.fallback_rect {
                if has_stale_xobj {
                    fallback_rects.push(rect.clone());
                } else {
                    secondary_rects.push(rect.clone());
                }
            }
        } else if let Some(rect) = &tgt.fallback_rect {
            fallback_rects.push(rect.clone());
        }
    }

    collect_fallback_stream_targets(doc, page_index, &fallback_rects, &mut by_stream);
    let mut total_stripped = execute_strip_by_stream(doc, page_id, by_stream)?;

    if total_stripped == 0 && !secondary_rects.is_empty() {
        let mut retry_map = HashMap::new();
        collect_fallback_stream_targets(doc, page_index, &secondary_rects, &mut retry_map);
        total_stripped += execute_strip_by_stream(doc, page_id, retry_map)?;
    }

    Ok(total_stripped)
}

pub fn build_stripped_preview_page_pdf(
    pdf_bytes: &[u8],
    page_index: usize,
    targets: &[TextRemovalTarget],
) -> Result<(Vec<u8>, usize), String> {
    let mut doc = Document::load_mem(pdf_bytes).map_err(|e| format!("Failed to load PDF: {e}"))?;
    let stripped_count = strip_text_ops_in_doc(&mut doc, page_index, targets)?;
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to save preview PDF: {e}"))?;
    Ok((out, stripped_count))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object, Stream};

    fn build_two_line_test_pdf() -> Document {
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
        // Two text ops: line 1 in RGB red, line 2 in CMYK K100 using "'" (next-line) and back-to-back Tj
        let content_bytes = b"BT\n/F1 18 Tf\n18 TL\n1 0 0 rg\n100 700 Td\n(Hello ) Tj\n(World) Tj\n0 0 0 1 k\n(Keep Me) '\nET\n";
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
        doc
    }

    #[test]
    fn coordinate_round_trip_all_rotations_and_cropbox() {
        for rot in [0, 90, 180, 270] {
            let (vw, vh) = if rot == 90 || rot == 270 {
                (700.0, 500.0)
            } else {
                (500.0, 700.0)
            };
            let info = PageBoxInfo {
                crop_x: 20.0,
                crop_y: 30.0,
                crop_w: 500.0,
                crop_h: 700.0,
                rotate: rot,
                visual_w: vw,
                visual_h: vh,
            };
            let (px, py) = (145.5, 412.25);
            let (u, v) = pdf_point_to_visual_norm(px, py, &info);
            let (rx, ry) = visual_norm_to_pdf_point(u, v, &info);
            assert!((rx - px).abs() < 1e-6, "rot={rot} rx={rx} px={px}");
            assert!((ry - py).abs() < 1e-6, "rot={rot} ry={ry} py={py}");
        }
    }

    #[test]
    fn extracts_colors_and_strips_first_run_preserving_sibling_and_k100() {
        let mut doc = build_two_line_test_pdf();
        let runs = extract_page_text_runs(&doc, 0).expect("extract runs");
        assert_eq!(runs.len(), 3);
        assert_eq!(runs[0].text, "Hello ");
        assert_eq!(runs[0].color_hex, "#ff0000");
        assert_eq!(runs[1].text, "World");
        assert_eq!(runs[2].text, "Keep Me");
        assert_eq!(
            runs[2].fill_color,
            PdfColor::Cmyk {
                c: 0.0,
                m: 0.0,
                y: 0.0,
                k: 1.0
            }
        );

        let world_u_before = runs[1].u;
        let keep_v_before = runs[2].v;

        // Strip "Hello " (runs[0]) — "World" must receive Td compensation so its X stays intact, and "Keep Me" stays intact!
        let stripped = strip_text_ops_in_doc(
            &mut doc,
            0,
            &[TextRemovalTarget {
                op_refs: vec![TextOpRef {
                    stream_key: runs[0].stream_key.clone(),
                    op_index: runs[0].op_index,
                }],
                fallback_rect: None,
            }],
        )
        .expect("strip run 0");
        assert_eq!(stripped, 1);

        let after_runs = extract_page_text_runs(&doc, 0).expect("extract after strip");
        assert_eq!(after_runs.len(), 2);
        assert_eq!(after_runs[0].text, "World");
        assert_eq!(after_runs[1].text, "Keep Me");
        assert!((after_runs[0].u - world_u_before).abs() < 1e-4);
        assert!((after_runs[1].v - keep_v_before).abs() < 1e-4);
    }

    #[test]
    fn extracts_and_strips_type0_cid_without_tounicode() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let cid_font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "CIDFontType2",
            "BaseFont" => "ABCDEF+SimHei",
            "DW" => 1000,
        });
        let type0_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type0",
            "BaseFont" => "ABCDEF+SimHei",
            "Encoding" => "Identity-H",
            "DescendantFonts" => vec![cid_font_id.into()],
        });
        let res_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "C2_0" => type0_id,
            },
        });
        let content_bytes = b"BT\n/C2_0 24 Tf\n80 680 Td\n<001200130014> Tj\nET\n";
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

        let runs = extract_page_text_runs(&doc, 0).expect("extract CID without ToUnicode");
        assert_eq!(runs.len(), 1, "Undecoded CID run must still be emitted");
        assert_eq!(runs[0].orig_font_name, "SimHei");
        assert!(runs[0].uw > 0.05);

        let mut raw_pdf = Vec::new();
        doc.save_to(&mut raw_pdf).unwrap();
        let (stripped_pdf, cnt) = build_stripped_preview_page_pdf(
            &raw_pdf,
            0,
            &[TextRemovalTarget {
                op_refs: vec![TextOpRef {
                    stream_key: runs[0].stream_key.clone(),
                    op_index: runs[0].op_index,
                }],
                fallback_rect: None,
            }],
        )
        .expect("strip CID run");
        assert_eq!(cnt, 1);

        let after_doc = Document::load_mem(&stripped_pdf).unwrap();
        let after_runs = extract_page_text_runs(&after_doc, 0).unwrap();
        assert!(after_runs.is_empty());
    }
}
