use crate::pdf_content::{
    compress_flate, get_page_box_info, get_page_object_id, get_page_resources_dict, make_flate_stream,
    strip_text_ops_in_doc, visual_norm_to_pdf_point, NormRect, PageBoxInfo, PdfColor, TextOpRef,
    TextRemovalTarget,
};
use crate::pdf_fonts::{infer_font_category, NativeFontIndex};
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use subsetter::GlyphRemapper;
use ttf_parser::{Face, RawFace, Tag};

#[derive(Clone, Debug, Deserialize)]
pub struct VectorTextItem {
    pub u: f64,
    pub v: f64,
    pub baseline_v: Option<f64>,
    pub text: String,
    pub font_pt: f64,
    pub face_id: Option<String>,
    pub orig_font_name: Option<String>,
    pub font_key: Option<String>,
    pub font_weight: Option<u16>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub text_align: String, // "left" | "center" | "right" | "justify"
    pub line_height: f64,
    pub letter_spacing: f64,
    pub opacity: f64,
    pub box_width_u: Option<f64>,
    pub color_hex: String,
    pub fill_color: Option<PdfColor>,
    pub mask_bg: bool,
    pub bg_color: String,
    pub orig_rect: Option<NormRect>,
    #[serde(default)]
    pub op_refs: Vec<TextOpRef>,
    #[serde(default)]
    pub modified: bool,
    #[serde(default)]
    pub is_deleted: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VectorPageEdits {
    pub page_index: usize,
    pub items: Vec<VectorTextItem>,
}

struct FontSubsetEntry {
    raw_bytes: Vec<u8>,
    face_index: u32,
    remapper: GlyphRemapper,
    gid_to_unicode: BTreeMap<u16, char>,
    gid_widths_1000: BTreeMap<u16, u16>,
    post_script_name: String,
    font_bbox: [i32; 4],
    ascent_1000: i32,
    descent_1000: i32,
    cap_height_1000: i32,
    italic_angle: f64,
    flags: i32,
    stem_v: i32,
    res_name: String,
}

struct ResolvedGlyph {
    face_id: String,
    new_gid: u16,
    advance_pt: f64,
    ch: char,
}

struct LaidOutLine {
    glyphs: Vec<ResolvedGlyph>,
    width_pt: f64,
    is_para_end: bool,
}

struct PreparedItem<'a> {
    item: &'a VectorTextItem,
    lines: Vec<LaidOutLine>,
    max_line_w_pt: f64,
    ascent_ratio: f64,
    stripped_cleanly: bool,
}

struct CachedParsedFont {
    raw_bytes: Vec<u8>,
    face_index: u32,
    post_script_name: String,
}

struct SubsetContext<'a> {
    font_index: &'a NativeFontIndex,
    raw_cache: HashMap<String, CachedParsedFont>,
    entries: BTreeMap<String, FontSubsetEntry>,
    next_res_idx: usize,
}

impl<'a> SubsetContext<'a> {
    fn new(font_index: &'a NativeFontIndex) -> Self {
        Self {
            font_index,
            raw_cache: HashMap::new(),
            entries: BTreeMap::new(),
            next_res_idx: 0,
        }
    }

    fn ensure_cached_raw(&mut self, face_id: &str) -> Result<(), String> {
        if self.raw_cache.contains_key(face_id) {
            return Ok(());
        }
        let (raw_bytes, face_index) = self.font_index.load_face_raw_data(face_id)?;
        let entry_meta = self.font_index.get_entry(face_id);
        let ps = entry_meta
            .map(|e| e.post_script_name)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("ShibaFont_{face_id}"));
        self.raw_cache.insert(
            face_id.to_string(),
            CachedParsedFont {
                raw_bytes,
                face_index,
                post_script_name: ps,
            },
        );
        Ok(())
    }

    fn map_char_in_face(
        &mut self,
        face_id: &str,
        ch: char,
        font_pt: f64,
    ) -> Option<(u16, f64, f64)> {
        self.ensure_cached_raw(face_id).ok()?;
        let cached = self.raw_cache.get(face_id)?;
        let parsed = Face::parse(&cached.raw_bytes, cached.face_index).ok()?;
        let old_gid = parsed.glyph_index(ch)?.0;
        if old_gid == 0 {
            return None;
        }
        let upem = parsed.units_per_em().max(1);
        let hor_adv = parsed.glyph_hor_advance(ttf_parser::GlyphId(old_gid)).unwrap_or(upem / 2);
        let width_1000 = ((hor_adv as f64 / upem as f64) * 1000.0).round().clamp(0.0, 4000.0) as u16;
        let advance_pt = (hor_adv as f64 / upem as f64) * font_pt;
        let asc_ratio = (parsed.ascender() as f64 / upem as f64).clamp(0.6, 1.1);

        let entry = self.entries.entry(face_id.to_string()).or_insert_with(|| {
            let bbox = parsed.global_bounding_box();
            let scale_1000 = |v: i16| -> i32 { ((v as f64 / upem as f64) * 1000.0).round() as i32 };
            let cap_h = parsed.capital_height().map(scale_1000).unwrap_or_else(|| scale_1000(parsed.ascender()));
            let italic_angle = parsed.italic_angle() as f64;
            let mut flags = 32i32; // Nonsymbolic
            if parsed.is_monospaced() {
                flags |= 1;
            }
            if italic_angle.abs() > 0.5 || parsed.is_italic() {
                flags |= 64;
            }
            let stem_v = if parsed.weight().to_number() >= 700 { 120 } else { 80 };
            let res_name = format!("ShibaF{}", self.next_res_idx);
            self.next_res_idx += 1;

            FontSubsetEntry {
                raw_bytes: cached.raw_bytes.clone(),
                face_index: cached.face_index,
                remapper: GlyphRemapper::new(),
                gid_to_unicode: BTreeMap::new(),
                gid_widths_1000: BTreeMap::new(),
                post_script_name: cached.post_script_name.clone(),
                font_bbox: [
                    scale_1000(bbox.x_min),
                    scale_1000(bbox.y_min),
                    scale_1000(bbox.x_max),
                    scale_1000(bbox.y_max),
                ],
                ascent_1000: scale_1000(parsed.ascender()),
                descent_1000: scale_1000(parsed.descender()),
                cap_height_1000: cap_h,
                italic_angle,
                flags,
                stem_v,
                res_name,
            }
        });

        let new_gid = entry.remapper.remap(old_gid);
        entry.gid_to_unicode.entry(new_gid).or_insert(ch);
        entry.gid_widths_1000.entry(new_gid).or_insert(width_1000);
        Some((new_gid, advance_pt, asc_ratio))
    }

    fn resolve_char(
        &mut self,
        primary_face_id: &str,
        fallback_cat: &str,
        weight: u16,
        italic: bool,
        ch: char,
        font_pt: f64,
    ) -> Result<(ResolvedGlyph, f64), String> {
        if let Some((new_gid, adv, asc)) = self.map_char_in_face(primary_face_id, ch, font_pt) {
            return Ok((
                ResolvedGlyph {
                    face_id: primary_face_id.to_string(),
                    new_gid,
                    advance_pt: adv,
                    ch,
                },
                asc,
            ));
        }

        // Glyph-level fallback: locate a system font that actually has this character's glyph
        if let Some(fb_face) = self
            .font_index
            .find_fallback_face_for_char(ch, fallback_cat, weight, italic)
        {
            if let Some((new_gid, adv, asc)) = self.map_char_in_face(&fb_face, ch, font_pt) {
                return Ok((
                    ResolvedGlyph {
                        face_id: fb_face,
                        new_gid,
                        advance_pt: adv,
                        ch,
                    },
                    asc,
                ));
            }
        }

        // Last resort: use .notdef (gid 0) in primary face so export never fails on exotic control chars
        self.ensure_cached_raw(primary_face_id)?;
        let fallback_w = if ch.is_whitespace() {
            font_pt * 0.3
        } else {
            font_pt * 0.5
        };
        if let Some(entry) = self.entries.get_mut(primary_face_id) {
            entry.gid_widths_1000.entry(0).or_insert(500);
        }
        Ok((
            ResolvedGlyph {
                face_id: primary_face_id.to_string(),
                new_gid: 0,
                advance_pt: fallback_w,
                ch,
            },
            0.85,
        ))
    }
}

fn resolve_primary_face_id(index: &NativeFontIndex, item: &VectorTextItem) -> Result<String, String> {
    let weight = item.font_weight.unwrap_or(if item.bold { 700 } else { 400 });
    if let Some(fid) = &item.face_id {
        if !fid.is_empty() && index.get_entry(fid).is_some() {
            // If user explicitly picked a face_id, honor it (even if some chars fallback per-glyph)
            return Ok(fid.clone());
        }
    }

    let query = item
        .orig_font_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            item.font_key.as_deref().map(|k| {
                if let Some(rest) = k.strip_prefix("orig:") {
                    rest
                } else if let Some(rest) = k.strip_prefix("local:") {
                    rest
                } else {
                    match k {
                        "serif" => "SimSun",
                        "kai" => "KaiTi",
                        "fangsong" => "FangSong",
                        "mono" => "Courier New",
                        "times" => "Times New Roman",
                        "helvetica" => "Arial",
                        _ => "Microsoft YaHei",
                    }
                }
            })
        })
        .unwrap_or("Microsoft YaHei");

    if let Some(m) = index.match_pdf_font(query, weight, item.italic, &item.text) {
        return Ok(m.face_id);
    }
    index
        .list_families_deduped()
        .into_iter()
        .next()
        .map(|f| f.face_id)
        .ok_or_else(|| "No system fonts available for vector PDF embedding".to_string())
}

fn tokenize_paragraph_for_wrap(para: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut buf = String::new();
    let mut mode = 0u8; // 0 = none, 1 = ascii word, 2 = whitespace

    let is_word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ',' | ';' | ':' | '\'' | '"' | '!' | '?' | '-');

    for ch in para.chars() {
        if is_word(ch) {
            if mode == 2 && !buf.is_empty() {
                tokens.push(std::mem::take(&mut buf));
            }
            mode = 1;
            buf.push(ch);
        } else if ch.is_whitespace() {
            if mode == 1 && !buf.is_empty() {
                tokens.push(std::mem::take(&mut buf));
            }
            mode = 2;
            buf.push(ch);
        } else {
            if !buf.is_empty() {
                tokens.push(std::mem::take(&mut buf));
            }
            mode = 0;
            tokens.push(ch.to_string());
        }
    }
    if !buf.is_empty() {
        tokens.push(buf);
    }
    tokens
}

fn layout_vector_item(
    ctx: &mut SubsetContext,
    item: &VectorTextItem,
    primary_face: &str,
    visual_page_w: f64,
) -> Result<(Vec<LaidOutLine>, f64, f64), String> {
    let font_pt = item.font_pt.max(4.0);
    let weight = item.font_weight.unwrap_or(if item.bold { 700 } else { 400 });
    let cat_hint = item
        .orig_font_name
        .as_deref()
        .map(|n| infer_font_category(n, false))
        .unwrap_or_else(|| ctx.font_index.category_of(primary_face));
    let letter_sp = item.letter_spacing;
    let box_w_pt = item
        .box_width_u
        .filter(|&w| w > 0.015)
        .map(|w| w * visual_page_w)
        .unwrap_or(0.0);

    let mut lines = Vec::new();
    let mut asc_sum = 0.0;
    let mut asc_cnt = 0usize;

    let measure_glyphs = |gs: &[ResolvedGlyph]| -> f64 {
        if gs.is_empty() {
            return 0.0;
        }
        let sum: f64 = gs.iter().map(|g| g.advance_pt).sum();
        (sum + ((gs.len() - 1) as f64) * letter_sp).max(0.0)
    };

    for raw_para in item.text.replace("\r\n", "\n").split('\n') {
        if raw_para.is_empty() {
            lines.push(LaidOutLine {
                glyphs: Vec::new(),
                width_pt: 0.0,
                is_para_end: true,
            });
            continue;
        }

        let resolve_str = |s: &str, ctx: &mut SubsetContext, asc_sum: &mut f64, asc_cnt: &mut usize| -> Result<Vec<ResolvedGlyph>, String> {
            let mut out = Vec::new();
            for ch in s.chars() {
                let (rg, asc) = ctx.resolve_char(primary_face, cat_hint, weight, item.italic, ch, font_pt)?;
                *asc_sum += asc;
                *asc_cnt += 1;
                out.push(rg);
            }
            Ok(out)
        };

        if box_w_pt <= 4.0 {
            let gs = resolve_str(raw_para, ctx, &mut asc_sum, &mut asc_cnt)?;
            let w = measure_glyphs(&gs);
            lines.push(LaidOutLine {
                glyphs: gs,
                width_pt: w,
                is_para_end: true,
            });
            continue;
        }

        let tokens = tokenize_paragraph_for_wrap(raw_para);
        let mut cur_glyphs: Vec<ResolvedGlyph> = Vec::new();

        for tok in tokens {
            let tok_glyphs = resolve_str(&tok, ctx, &mut asc_sum, &mut asc_cnt)?;
            let mut cand_w = measure_glyphs(&cur_glyphs) + measure_glyphs(&tok_glyphs);
            if !cur_glyphs.is_empty() && !tok_glyphs.is_empty() {
                cand_w += letter_sp;
            }
            if !cur_glyphs.is_empty() && cand_w > box_w_pt + 0.5 {
                while cur_glyphs.last().map(|g| g.ch.is_whitespace()).unwrap_or(false) {
                    cur_glyphs.pop();
                }
                let lw = measure_glyphs(&cur_glyphs);
                lines.push(LaidOutLine {
                    glyphs: std::mem::take(&mut cur_glyphs),
                    width_pt: lw,
                    is_para_end: false,
                });
                let trimmed_tok: Vec<ResolvedGlyph> = tok_glyphs
                    .into_iter()
                    .skip_while(|g| g.ch.is_whitespace())
                    .collect();
                if measure_glyphs(&trimmed_tok) > box_w_pt + 0.5 {
                    for g in trimmed_tok {
                        let mut next_w = measure_glyphs(&cur_glyphs) + g.advance_pt;
                        if !cur_glyphs.is_empty() {
                            next_w += letter_sp;
                        }
                        if !cur_glyphs.is_empty() && next_w > box_w_pt + 0.5 {
                            let lw2 = measure_glyphs(&cur_glyphs);
                            lines.push(LaidOutLine {
                                glyphs: std::mem::take(&mut cur_glyphs),
                                width_pt: lw2,
                                is_para_end: false,
                            });
                        }
                        cur_glyphs.push(g);
                    }
                } else {
                    cur_glyphs = trimmed_tok;
                }
            } else {
                cur_glyphs.extend(tok_glyphs);
            }
        }

        while cur_glyphs.last().map(|g| g.ch.is_whitespace()).unwrap_or(false) {
            cur_glyphs.pop();
        }
        let lw = measure_glyphs(&cur_glyphs);
        lines.push(LaidOutLine {
            glyphs: cur_glyphs,
            width_pt: lw,
            is_para_end: true,
        });
    }

    let mut max_line_w = box_w_pt;
    for l in &lines {
        if l.width_pt > max_line_w {
            max_line_w = l.width_pt;
        }
    }
    let avg_asc = if asc_cnt > 0 { asc_sum / asc_cnt as f64 } else { 0.85 };
    Ok((lines, max_line_w, avg_asc))
}

fn build_tounicode_cmap_bytes(gid_to_unicode: &BTreeMap<u16, char>) -> Vec<u8> {
    let mut s = String::new();
    s.push_str("/CIDInit /ProcSet findresource begin\n");
    s.push_str("12 dict begin\n");
    s.push_str("begincmap\n");
    s.push_str("/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n");
    s.push_str("/CMapName /Adobe-Identity-UCS def\n");
    s.push_str("/CMapType 2 def\n");
    s.push_str("1 begincodespacerange\n");
    s.push_str("<0000> <FFFF>\n");
    s.push_str("endcodespacerange\n");

    let entries: Vec<(u16, char)> = gid_to_unicode.iter().map(|(&g, &c)| (g, c)).collect();
    for chunk in entries.chunks(100) {
        s.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for &(gid, ch) in chunk {
            let mut u16_buf = [0u16; 2];
            let units = ch.encode_utf16(&mut u16_buf);
            let mut uni_hex = String::new();
            for u in units {
                uni_hex.push_str(&format!("{u:04X}"));
            }
            s.push_str(&format!("<{gid:04X}> <{uni_hex}>\n"));
        }
        s.push_str("endbfchar\n");
    }

    s.push_str("endcmap\n");
    s.push_str("CMapName currentdict /CMap defineresource pop\n");
    s.push_str("end\n");
    s.push_str("end\n");
    s.into_bytes()
}

fn build_cid_widths_array(gid_widths_1000: &BTreeMap<u16, u16>) -> Object {
    let mut arr = Vec::new();
    for (&gid, &w) in gid_widths_1000 {
        arr.push(Object::Integer(gid as i64));
        arr.push(Object::Array(vec![Object::Integer(w as i64)]));
    }
    Object::Array(arr)
}

fn embed_subset_font_into_doc(doc: &mut Document, entry: &FontSubsetEntry) -> Result<ObjectId, String> {
    let subset_sfnt = subsetter::subset(&entry.raw_bytes, entry.face_index, &entry.remapper)
        .map_err(|e| format!("Font subsetter failed for {}: {:?}", entry.post_script_name, e))?;

    let raw_face = RawFace::parse(&subset_sfnt, 0)
        .map_err(|e| format!("Failed to parse subsetted SFNT for {}: {:?}", entry.post_script_name, e))?;

    let is_cff = raw_face.table(Tag::from_bytes(b"glyf")).is_none()
        && raw_face.table(Tag::from_bytes(b"CFF ")).is_some();

    let base_font_name = format!("SHIBA+{}", entry.post_script_name.replace(' ', "-"));

    let mut fd_dict = dictionary! {
        "Type" => "FontDescriptor",
        "FontName" => Object::Name(base_font_name.as_bytes().to_vec()),
        "Flags" => entry.flags,
        "FontBBox" => vec![
            Object::Integer(entry.font_bbox[0] as i64),
            Object::Integer(entry.font_bbox[1] as i64),
            Object::Integer(entry.font_bbox[2] as i64),
            Object::Integer(entry.font_bbox[3] as i64),
        ],
        "ItalicAngle" => Object::Real(entry.italic_angle as f32),
        "Ascent" => entry.ascent_1000,
        "Descent" => entry.descent_1000,
        "CapHeight" => entry.cap_height_1000,
        "StemV" => entry.stem_v,
    };

    let cid_subtype = if is_cff {
        let cff_bytes = raw_face
            .table(Tag::from_bytes(b"CFF "))
            .ok_or_else(|| "Missing CFF table".to_string())?;
        let compressed = compress_flate(cff_bytes);
        let mut ff3_dict = Dictionary::new();
        ff3_dict.set("Subtype", Object::Name(b"CIDFontType0C".to_vec()));
        ff3_dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
        ff3_dict.set("Length", Object::Integer(compressed.len() as i64));
        let ff3_id = doc.add_object(Object::Stream(Stream::new(ff3_dict, compressed)));
        fd_dict.set("FontFile3", Object::Reference(ff3_id));
        "CIDFontType0"
    } else {
        let compressed = compress_flate(&subset_sfnt);
        let mut ff2_dict = Dictionary::new();
        ff2_dict.set("Length1", Object::Integer(subset_sfnt.len() as i64));
        ff2_dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
        ff2_dict.set("Length", Object::Integer(compressed.len() as i64));
        let ff2_id = doc.add_object(Object::Stream(Stream::new(ff2_dict, compressed)));
        fd_dict.set("FontFile2", Object::Reference(ff2_id));
        "CIDFontType2"
    };

    let fd_id = doc.add_object(Object::Dictionary(fd_dict));

    let mut cid_dict = dictionary! {
        "Type" => "Font",
        "Subtype" => cid_subtype,
        "BaseFont" => Object::Name(base_font_name.as_bytes().to_vec()),
        "CIDSystemInfo" => dictionary! {
            "Registry" => Object::string_literal("Adobe"),
            "Ordering" => Object::string_literal("Identity"),
            "Supplement" => 0,
        },
        "FontDescriptor" => Object::Reference(fd_id),
        "DW" => 1000,
        "W" => build_cid_widths_array(&entry.gid_widths_1000),
    };
    if cid_subtype == "CIDFontType2" {
        cid_dict.set("CIDToGIDMap", Object::Name(b"Identity".to_vec()));
    }
    let cid_id = doc.add_object(Object::Dictionary(cid_dict));

    let tounicode_bytes = build_tounicode_cmap_bytes(&entry.gid_to_unicode);
    let tounicode_id = doc.add_object(Object::Stream(make_flate_stream(&tounicode_bytes)));

    let type0_dict = dictionary! {
        "Type" => "Font",
        "Subtype" => "Type0",
        "BaseFont" => Object::Name(base_font_name.as_bytes().to_vec()),
        "Encoding" => "Identity-H",
        "DescendantFonts" => vec![Object::Reference(cid_id)],
        "ToUnicode" => Object::Reference(tounicode_id),
    };
    Ok(doc.add_object(Object::Dictionary(type0_dict)))
}

fn push_color_ops(ops: &mut Vec<Operation>, color: &PdfColor, stroke: bool) {
    match *color {
        PdfColor::Cmyk { c, m, y, k } => {
            ops.push(Operation::new(
                if stroke { "K" } else { "k" },
                vec![
                    Object::Real(c as f32),
                    Object::Real(m as f32),
                    Object::Real(y as f32),
                    Object::Real(k as f32),
                ],
            ));
        }
        PdfColor::Gray { g } => {
            ops.push(Operation::new(
                if stroke { "G" } else { "g" },
                vec![Object::Real(g as f32)],
            ));
        }
        PdfColor::Rgb { r, g, b } => {
            ops.push(Operation::new(
                if stroke { "RG" } else { "rg" },
                vec![
                    Object::Real(r as f32),
                    Object::Real(g as f32),
                    Object::Real(b as f32),
                ],
            ));
        }
    }
}

fn rotation_basis(rotate: i32) -> (f64, f64, f64, f64) {
    match rotate {
        90 => (0.0, 1.0, -1.0, 0.0),
        180 => (-1.0, 0.0, 0.0, -1.0),
        270 => (0.0, -1.0, 1.0, 0.0),
        _ => (1.0, 0.0, 0.0, 1.0),
    }
}

fn ensure_page_mutable_resources_dict(doc: &mut Document, page_id: ObjectId) -> Result<(), String> {
    let existing_res = doc
        .get_object(page_id)
        .ok()
        .and_then(|o| o.as_dict().ok())
        .and_then(|d| d.get(b"Resources").ok().cloned());

    match existing_res {
        Some(Object::Dictionary(_)) => Ok(()),
        Some(Object::Reference(rid)) => {
            let cloned = doc
                .get_object(rid)
                .ok()
                .and_then(|o| o.as_dict().ok())
                .cloned()
                .unwrap_or_default();
            if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
                pdict.set("Resources", Object::Dictionary(cloned));
            }
            Ok(())
        }
        _ => {
            let inherited = get_page_resources_dict(doc, page_id).cloned().unwrap_or_default();
            if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
                pdict.set("Resources", Object::Dictionary(inherited));
            }
            Ok(())
        }
    }
}

fn ensure_subdict_in_page_resources(
    doc: &mut Document,
    page_id: ObjectId,
    subdict_key: &[u8],
) -> Result<(), String> {
    ensure_page_mutable_resources_dict(doc, page_id)?;
    let resolved_sub = {
        let pdict = doc
            .get_object(page_id)
            .map_err(|e| format!("{e}"))?
            .as_dict()
            .map_err(|e| format!("{e}"))?;
        let res_dict = pdict
            .get(b"Resources")
            .map_err(|e| format!("{e}"))?
            .as_dict()
            .map_err(|e| format!("{e}"))?;
        match res_dict.get(subdict_key).ok().cloned() {
            Some(Object::Dictionary(d)) => Some(d),
            Some(Object::Reference(rid)) => doc
                .get_object(rid)
                .ok()
                .and_then(|o| o.as_dict().ok())
                .cloned(),
            _ => None,
        }
    };
    let sub = resolved_sub.unwrap_or_default();
    if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
        if let Ok(Object::Dictionary(res_d)) = pdict.get_mut(b"Resources") {
            res_d.set(subdict_key, Object::Dictionary(sub));
        }
    }
    Ok(())
}

fn build_page_vector_operations(
    doc: &mut Document,
    page_id: ObjectId,
    page_info: &PageBoxInfo,
    prepared: &[PreparedItem],
    subset_ctx: &SubsetContext,
    embedded_font_ids: &HashMap<String, ObjectId>,
) -> Result<Vec<Operation>, String> {
    let mut ops = Vec::new();
    let mut used_fonts: HashMap<String, ObjectId> = HashMap::new();
    let mut used_alphas: HashMap<String, ObjectId> = HashMap::new();
    let (ax, ay, bx, by) = rotation_basis(page_info.rotate);

    for p in prepared {
        let item = p.item;
        // 1. Only draw a background mask rectangle if user explicitly opted into maskBg or span wasn't cleanly stripped
        if item.mask_bg && (!p.stripped_cleanly || item.orig_rect.is_some()) {
            if let Some(r) = &item.orig_rect {
                let bg_col = PdfColor::from_hex(&item.bg_color);
                let (x1, y1) = visual_norm_to_pdf_point(r.u, r.v + r.vh, page_info);
                let (x2, y2) = visual_norm_to_pdf_point(r.u + r.uw, r.v, page_info);
                let rx = x1.min(x2) - 0.5;
                let ry = y1.min(y2) - 0.5;
                let rw = (x2 - x1).abs() + 1.0;
                let rh = (y2 - y1).abs() + 1.0;
                ops.push(Operation::new("q", vec![]));
                push_color_ops(&mut ops, &bg_col, false);
                ops.push(Operation::new(
                    "re",
                    vec![
                        Object::Real(rx as f32),
                        Object::Real(ry as f32),
                        Object::Real(rw as f32),
                        Object::Real(rh as f32),
                    ],
                ));
                ops.push(Operation::new("f", vec![]));
                ops.push(Operation::new("Q", vec![]));
            }
        }

        if item.is_deleted || !item.modified || item.text.trim().is_empty() {
            continue;
        }

        let font_pt = item.font_pt.max(4.0);
        let line_ratio = if item.line_height >= 0.8 { item.line_height } else { 1.15 };
        let line_h_pt = font_pt * line_ratio;
        let opacity = item.opacity.clamp(0.05, 1.0);
        let color = item
            .fill_color
            .clone()
            .unwrap_or_else(|| PdfColor::from_hex(&item.color_hex));

        ops.push(Operation::new("q", vec![]));
        if opacity < 0.999 {
            let gs_name = format!("ShibaGS{}", (opacity * 1000.0).round() as i32);
            if !used_alphas.contains_key(&gs_name) {
                let gs_id = doc.add_object(Object::Dictionary(dictionary! {
                    "Type" => "ExtGState",
                    "ca" => Object::Real(opacity as f32),
                    "CA" => Object::Real(opacity as f32),
                }));
                used_alphas.insert(gs_name.clone(), gs_id);
            }
            ops.push(Operation::new("gs", vec![Object::Name(gs_name.as_bytes().to_vec())]));
        }

        push_color_ops(&mut ops, &color, false);
        push_color_ops(&mut ops, &color, true);

        let line0_v = item
            .baseline_v
            .unwrap_or_else(|| item.v + (font_pt * p.ascent_ratio) / page_info.visual_h.max(1.0));
        let single_line_justify = item.text_align == "justify" && p.lines.len() == 1 && p.max_line_w_pt > 8.0;

        for (line_idx, line) in p.lines.iter().enumerate() {
            if line.glyphs.is_empty() {
                continue;
            }
            let mut offset_u_pt = 0.0;
            let mut extra_gap_pt = 0.0;
            let mut drawn_w_pt = line.width_pt;

            match item.text_align.as_str() {
                "center" => {
                    offset_u_pt = ((p.max_line_w_pt - line.width_pt) / 2.0).max(0.0);
                }
                "right" => {
                    offset_u_pt = (p.max_line_w_pt - line.width_pt).max(0.0);
                }
                "justify" if line.glyphs.len() > 1 && (!line.is_para_end || single_line_justify) => {
                    let slack = p.max_line_w_pt - line.width_pt;
                    if slack > 0.5 {
                        extra_gap_pt = slack / (line.glyphs.len() - 1) as f64;
                        drawn_w_pt = p.max_line_w_pt;
                    }
                }
                _ => {}
            }

            let cur_u = item.u + offset_u_pt / page_info.visual_w.max(1.0);
            let cur_v = line0_v + ((line_idx as f64) * line_h_pt) / page_info.visual_h.max(1.0);
            let (px, py) = visual_norm_to_pdf_point(cur_u, cur_v, page_info);

            ops.push(Operation::new("BT", vec![]));
            ops.push(Operation::new(
                "Tm",
                vec![
                    Object::Real(ax as f32),
                    Object::Real(ay as f32),
                    Object::Real(bx as f32),
                    Object::Real(by as f32),
                    Object::Real(px as f32),
                    Object::Real(py as f32),
                ],
            ));

            // Group contiguous glyphs by face_id so fallback characters switch fonts mid-line seamlessly
            let mut cursor = 0usize;
            while cursor < line.glyphs.len() {
                let run_face = &line.glyphs[cursor].face_id;
                let mut end = cursor + 1;
                while end < line.glyphs.len() && &line.glyphs[end].face_id == run_face {
                    end += 1;
                }

                let res_name = &subset_ctx.entries[run_face].res_name;
                if let Some(&fid_obj) = embedded_font_ids.get(run_face) {
                    used_fonts.insert(res_name.clone(), fid_obj);
                }
                ops.push(Operation::new(
                    "Tf",
                    vec![Object::Name(res_name.as_bytes().to_vec()), Object::Real(font_pt as f32)],
                ));

                let spacing_total = item.letter_spacing + extra_gap_pt;
                if spacing_total.abs() < 0.01 {
                    let mut hex_bytes = Vec::with_capacity((end - cursor) * 2);
                    for g in &line.glyphs[cursor..end] {
                        hex_bytes.extend_from_slice(&g.new_gid.to_be_bytes());
                    }
                    ops.push(Operation::new(
                        "Tj",
                        vec![Object::String(hex_bytes, StringFormat::Hexadecimal)],
                    ));
                } else {
                    let mut tj_arr = Vec::new();
                    for g_idx in cursor..end {
                        let g = &line.glyphs[g_idx];
                        tj_arr.push(Object::String(
                            g.new_gid.to_be_bytes().to_vec(),
                            StringFormat::Hexadecimal,
                        ));
                        if g_idx + 1 < line.glyphs.len() {
                            // PDF TJ adjustment is subtracted from glyph advance in 1/1000 em units
                            let adj_1000 = -((spacing_total / font_pt) * 1000.0);
                            tj_arr.push(Object::Real(adj_1000 as f32));
                        }
                    }
                    ops.push(Operation::new("TJ", vec![Object::Array(tj_arr)]));
                }
                cursor = end;
            }
            ops.push(Operation::new("ET", vec![]));

            // Crisp vector underline & strikethrough
            let stroke_w = (font_pt * 0.065).max(0.5);
            if item.underline {
                let uy = cur_v + (font_pt * 0.12) / page_info.visual_h.max(1.0);
                let u_end = cur_u + drawn_w_pt / page_info.visual_w.max(1.0);
                let (ux1, uy1) = visual_norm_to_pdf_point(cur_u, uy, page_info);
                let (ux2, uy2) = visual_norm_to_pdf_point(u_end, uy, page_info);
                ops.push(Operation::new("w", vec![Object::Real(stroke_w as f32)]));
                ops.push(Operation::new("m", vec![Object::Real(ux1 as f32), Object::Real(uy1 as f32)]));
                ops.push(Operation::new("l", vec![Object::Real(ux2 as f32), Object::Real(uy2 as f32)]));
                ops.push(Operation::new("S", vec![]));
            }
            if item.strike {
                let sy = cur_v - (font_pt * 0.28) / page_info.visual_h.max(1.0);
                let s_end = cur_u + drawn_w_pt / page_info.visual_w.max(1.0);
                let (sx1, sy1) = visual_norm_to_pdf_point(cur_u, sy, page_info);
                let (sx2, sy2) = visual_norm_to_pdf_point(s_end, sy, page_info);
                ops.push(Operation::new("w", vec![Object::Real(stroke_w as f32)]));
                ops.push(Operation::new("m", vec![Object::Real(sx1 as f32), Object::Real(sy1 as f32)]));
                ops.push(Operation::new("l", vec![Object::Real(sx2 as f32), Object::Real(sy2 as f32)]));
                ops.push(Operation::new("S", vec![]));
            }
        }
        ops.push(Operation::new("Q", vec![]));
    }

    if !used_fonts.is_empty() {
        ensure_subdict_in_page_resources(doc, page_id, b"Font")?;
        if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
            if let Ok(Object::Dictionary(res_d)) = pdict.get_mut(b"Resources") {
                if let Ok(Object::Dictionary(fonts_d)) = res_d.get_mut(b"Font") {
                    for (name, obj_id) in used_fonts {
                        fonts_d.set(name.as_bytes(), Object::Reference(obj_id));
                    }
                }
            }
        }
    }
    if !used_alphas.is_empty() {
        ensure_subdict_in_page_resources(doc, page_id, b"ExtGState")?;
        if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
            if let Ok(Object::Dictionary(res_d)) = pdict.get_mut(b"Resources") {
                if let Ok(Object::Dictionary(gs_d)) = res_d.get_mut(b"ExtGState") {
                    for (name, obj_id) in used_alphas {
                        gs_d.set(name.as_bytes(), Object::Reference(obj_id));
                    }
                }
            }
        }
    }

    Ok(ops)
}

fn append_operations_to_page(doc: &mut Document, page_id: ObjectId, extra_ops: Vec<Operation>) -> Result<(), String> {
    if extra_ops.is_empty() {
        return Ok(());
    }
    let existing_raw = doc.get_page_content(page_id);
    let extra_raw = Content {
        operations: extra_ops,
    }
    .encode()
    .map_err(|e| format!("Failed to encode appended vector ops: {e}"))?;

    // Wrap existing page stream in q...Q so arbitrary state inside existing page cannot corrupt ours
    let mut combined = Vec::with_capacity(existing_raw.len() + extra_raw.len() + 16);
    combined.extend_from_slice(b"q\n");
    combined.extend_from_slice(&existing_raw);
    combined.extend_from_slice(b"\nQ\n");
    combined.extend_from_slice(&extra_raw);

    let stream = make_flate_stream(&combined);
    let stream_id = doc.add_object(Object::Stream(stream));
    if let Ok(Object::Dictionary(pdict)) = doc.get_object_mut(page_id) {
        pdict.set("Contents", Object::Reference(stream_id));
    }
    Ok(())
}

pub fn export_vector_pdf(pdf_bytes: &[u8], page_edits: &[VectorPageEdits]) -> Result<Vec<u8>, String> {
    export_vector_pdf_with_options(pdf_bytes, page_edits, &HashSet::new())
}

pub fn export_vector_pdf_with_options(
    pdf_bytes: &[u8],
    page_edits: &[VectorPageEdits],
    pre_stripped_pages: &HashSet<usize>,
) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem(pdf_bytes).map_err(|e| format!("Failed to load PDF for vector export: {e}"))?;
    let font_index = NativeFontIndex::global();

    // Phase A: Strip original PDF text operators for modified or deleted spans (unless pre-stripped by PDFium)
    let mut stripped_item_keys: HashSet<(usize, usize)> = HashSet::new();
    for pe in page_edits {
        if pre_stripped_pages.contains(&pe.page_index) {
            for (idx, item) in pe.items.iter().enumerate() {
                if (item.modified || item.is_deleted) && (!item.op_refs.is_empty() || item.orig_rect.is_some()) {
                    stripped_item_keys.insert((pe.page_index, idx));
                }
            }
            continue;
        }
        let mut targets = Vec::new();
        let mut target_item_indices = Vec::new();
        for (idx, item) in pe.items.iter().enumerate() {
            if (item.modified || item.is_deleted) && !item.op_refs.is_empty() {
                targets.push(TextRemovalTarget {
                    op_refs: item.op_refs.clone(),
                    fallback_rect: item.orig_rect.clone(),
                });
                target_item_indices.push(idx);
            }
        }
        if !targets.is_empty() {
            let stripped = strip_text_ops_in_doc(&mut doc, pe.page_index, &targets)?;
            if stripped > 0 {
                for idx in target_item_indices {
                    stripped_item_keys.insert((pe.page_index, idx));
                }
            }
        }
    }

    // Phase B: Resolve fonts, glyphs (with per-glyph fallback), wrapping, and collect subset plan
    let mut subset_ctx = SubsetContext::new(font_index);
    let mut page_prepared: Vec<(usize, PageBoxInfo, Vec<PreparedItem>)> = Vec::with_capacity(page_edits.len());

    for pe in page_edits {
        let page_id = get_page_object_id(&doc, pe.page_index)?;
        let page_info = get_page_box_info(&doc, page_id)?;
        let mut items_out = Vec::with_capacity(pe.items.len());

        for (idx, item) in pe.items.iter().enumerate() {
            let stripped_cleanly = stripped_item_keys.contains(&(pe.page_index, idx));
            if item.is_deleted || !item.modified || item.text.trim().is_empty() {
                items_out.push(PreparedItem {
                    item,
                    lines: Vec::new(),
                    max_line_w_pt: 0.0,
                    ascent_ratio: 0.85,
                    stripped_cleanly,
                });
                continue;
            }
            let primary_face = resolve_primary_face_id(font_index, item)?;
            let (lines, max_line_w_pt, ascent_ratio) =
                layout_vector_item(&mut subset_ctx, item, &primary_face, page_info.visual_w)?;
            items_out.push(PreparedItem {
                item,
                lines,
                max_line_w_pt,
                ascent_ratio,
                stripped_cleanly,
            });
        }

        page_prepared.push((pe.page_index, page_info, items_out));
    }

    // Phase C: Subset and embed CID fonts into the PDF document
    let mut embedded_font_ids: HashMap<String, ObjectId> = HashMap::new();
    for (face_id, entry) in &subset_ctx.entries {
        let font_obj_id = embed_subset_font_into_doc(&mut doc, entry)?;
        embedded_font_ids.insert(face_id.clone(), font_obj_id);
    }

    // Phase D: Append true vector text & decoration ops to each modified page
    for (page_index, page_info, prepared) in &page_prepared {
        let page_id = get_page_object_id(&doc, *page_index)?;
        let ops = build_page_vector_operations(
            &mut doc,
            page_id,
            page_info,
            prepared,
            &subset_ctx,
            &embedded_font_ids,
        )?;
        append_operations_to_page(&mut doc, page_id, ops)?;
    }

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to save vector PDF: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_content::extract_page_text_runs;

    fn build_sample_pdf_bytes() -> Vec<u8> {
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
        let content_bytes = b"BT\n/F1 18 Tf\n100 700 Td\n(Old Title) Tj\nET\n";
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
    fn round_trip_strips_old_and_embeds_vector_cjk_with_k100() {
        let pdf_bytes = build_sample_pdf_bytes();
        let loaded = Document::load_mem(&pdf_bytes).unwrap();
        let orig_runs = extract_page_text_runs(&loaded, 0).unwrap();
        assert_eq!(orig_runs.len(), 1);
        assert_eq!(orig_runs[0].text, "Old Title");

        let edits = vec![VectorPageEdits {
            page_index: 0,
            items: vec![VectorTextItem {
                u: orig_runs[0].u,
                v: orig_runs[0].v,
                baseline_v: Some(orig_runs[0].baseline_v),
                text: "Hello 侨安教育集团".to_string(),
                font_pt: 20.0,
                face_id: None,
                orig_font_name: Some("Microsoft YaHei".to_string()),
                font_key: None,
                font_weight: Some(700),
                bold: true,
                italic: false,
                underline: true,
                strike: false,
                text_align: "left".to_string(),
                line_height: 1.12,
                letter_spacing: 0.0,
                opacity: 1.0,
                box_width_u: None,
                color_hex: "#000000".to_string(),
                fill_color: Some(PdfColor::Cmyk {
                    c: 0.0,
                    m: 0.0,
                    y: 0.0,
                    k: 1.0,
                }),
                mask_bg: false,
                bg_color: "#ffffff".to_string(),
                orig_rect: None,
                op_refs: vec![TextOpRef {
                    stream_key: orig_runs[0].stream_key.clone(),
                    op_index: orig_runs[0].op_index,
                }],
                modified: true,
                is_deleted: false,
            }],
        }];

        let exported = export_vector_pdf(&pdf_bytes, &edits).expect("vector export");
        let reloaded = Document::load_mem(&exported).expect("reload exported PDF");

        // Verify CMYK K100 operator and absence of old stripped text in page stream
        let page_id = get_page_object_id(&reloaded, 0).unwrap();
        let page_content = reloaded.get_page_content(page_id);
        let decoded = Content::decode(&page_content).unwrap();
        let has_k100 = decoded.operations.iter().any(|op| {
            op.operator == "k"
                && op.operands.len() == 4
                && matches!(op.operands[3], Object::Real(v) if (v - 1.0).abs() < 1e-4)
        });
        assert!(has_k100, "Expected CMYK K100 operator `0 0 0 1 k` in exported stream");

        // Verify Type0 CID font with ToUnicode & FontFile2/FontFile3 is attached
        let res = get_page_resources_dict(&reloaded, page_id).unwrap();
        let fonts = crate::pdf_content::dict_get_deref(&reloaded, res, b"Font")
            .and_then(|o| o.as_dict().ok())
            .unwrap();
        let has_shiba_type0 = fonts.iter().any(|(k, v)| {
            String::from_utf8_lossy(k).starts_with("ShibaF")
                && crate::pdf_content::deref_obj(&reloaded, v)
                    .and_then(|o| o.as_dict().ok())
                    .and_then(|d| d.get(b"ToUnicode").ok())
                    .is_some()
        });
        assert!(has_shiba_type0, "Expected embedded Type0 font with ToUnicode CMap");

        // Verify extract_page_text_runs reads back the newly written vector text and NOT "Old Title"
        let new_runs = extract_page_text_runs(&reloaded, 0).expect("extract new runs");
        let joined: String = new_runs.iter().map(|r| r.text.as_str()).collect();
        assert!(!joined.contains("Old Title"), "Old text should be stripped: {joined}");
        assert!(joined.contains("Hello"), "Expected 'Hello' in {joined}");
        assert!(joined.contains("侨安教育集团"), "Expected '侨安教育集团' in {joined}");
    }
}
