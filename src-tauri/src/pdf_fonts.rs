use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NativeFontEntry {
    pub face_id: String,
    pub family: String,
    pub families: Vec<String>,
    pub post_script_name: String,
    pub weight: u16,
    pub italic: bool,
    pub monospaced: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NativeFontMatch {
    pub face_id: String,
    pub family: String,
    pub post_script_name: String,
    pub weight: u16,
    pub italic: bool,
    pub match_kind: String, // "exact_ps" | "exact_family" | "alias" | "fallback"
}

#[derive(Clone, Debug)]
struct IndexedFace {
    face_id: String,
    db_id: fontdb::ID,
    family: String,
    families: Vec<String>,
    norm_families: Vec<String>,
    post_script_name: String,
    norm_ps: String,
    weight: u16,
    italic: bool,
    monospaced: bool,
    category: &'static str,
}

pub struct NativeFontIndex {
    db: fontdb::Database,
    faces: Vec<IndexedFace>,
    by_face_id: HashMap<String, usize>,
}

static FONT_INDEX: OnceLock<NativeFontIndex> = OnceLock::new();

pub fn strip_subset_prefix(name: &str) -> &str {
    let bytes = name.as_bytes();
    if bytes.len() > 7 && bytes[6] == b'+' && bytes[..6].iter().all(|b| b.is_ascii_uppercase()) {
        &name[7..]
    } else {
        name
    }
}

pub fn normalize_font_token(name: &str) -> String {
    strip_subset_prefix(name)
        .chars()
        .filter(|c| c.is_alphanumeric() || *c > '\u{007F}')
        .flat_map(|c| c.to_lowercase())
        .collect()
}

pub fn infer_font_category(name: &str, monospaced: bool) -> &'static str {
    if monospaced {
        return "mono";
    }
    let low = strip_subset_prefix(name).to_ascii_lowercase();
    let raw_low = name.to_lowercase();
    if low.contains("mono")
        || low.contains("courier")
        || low.contains("consolas")
        || low.contains("menlo")
        || low.contains("jetbrains")
        || low.contains("fira")
    {
        return "mono";
    }
    if low.contains("fangsong") || raw_low.contains("仿宋") {
        return "fangsong";
    }
    if low.contains("kaiti")
        || low.contains("stkaiti")
        || low.contains("biao")
        || raw_low.contains("楷体")
        || raw_low.contains("楷")
    {
        return "kai";
    }
    if low.contains("youyuan")
        || low.contains("yuanti")
        || low.contains("round")
        || raw_low.contains("幼圆")
        || raw_low.contains("圆体")
    {
        return "round";
    }
    if low.contains("song")
        || low.contains("simsun")
        || low.contains("nsimsun")
        || low.contains("ming")
        || low.contains("serif")
        || low.contains("times")
        || low.contains("georgia")
        || low.contains("garamond")
        || low.contains("palatino")
        || raw_low.contains("宋体")
        || raw_low.contains("明体")
    {
        return "serif";
    }
    "sans"
}

fn infer_weight_from_name(name: &str, fallback_weight: u16) -> u16 {
    let low = strip_subset_prefix(name).to_ascii_lowercase();
    if low.contains("black") || low.contains("heavy") || low.contains("ultra") || low.contains("w9") {
        return 900;
    }
    if low.contains("extrabold") || low.contains("w8") {
        return 800;
    }
    if low.contains("semibold")
        || low.contains("demibold")
        || low.contains("-db")
        || low.contains("_db")
        || low.contains("w6")
    {
        return 600;
    }
    if low.contains("bold") || low.ends_with("-b") || low.contains("-b-") || low.contains("w7") {
        return 700;
    }
    if low.contains("medium") || low.contains("w5") {
        return 500;
    }
    if low.contains("light") || low.contains("w3") {
        return 300;
    }
    if low.contains("thin") || low.contains("extralight") || low.contains("w1") || low.contains("w2") {
        return 200;
    }
    if fallback_weight >= 100 && fallback_weight <= 900 {
        fallback_weight
    } else {
        400
    }
}

fn expand_pdf_font_aliases(pdf_name: &str) -> Vec<&'static str> {
    let clean = strip_subset_prefix(pdf_name);
    let low = clean.to_lowercase();
    if low.contains("sourcehansans") || low.contains("notosanscjk") || low.contains("思源黑") {
        return vec![
            "Source Han Sans SC",
            "Source Han Sans CN",
            "思源黑体 CN",
            "思源黑体",
            "Noto Sans CJK SC",
            "Noto Sans SC",
        ];
    }
    if low.contains("sourcehanserif") || low.contains("notoserifcjk") || low.contains("思源宋") {
        return vec![
            "Source Han Serif SC",
            "Source Han Serif CN",
            "思源宋体 CN",
            "思源宋体",
            "Noto Serif CJK SC",
            "Noto Serif SC",
        ];
    }
    if low.contains("pingfang") || low.contains("苹方") {
        return vec!["PingFang SC", "苹方-简", "Microsoft YaHei", "微软雅黑"];
    }
    if low.contains("dengxian") || low.contains("等线") {
        return vec!["DengXian", "等线"];
    }
    if low.contains("yahei") || low.contains("msyh") || low.contains("雅黑") {
        return vec!["Microsoft YaHei", "微软雅黑", "Microsoft YaHei UI"];
    }
    if low.contains("simhei") || low == "heiti" || low.contains("黑体") {
        return vec!["SimHei", "黑体", "Heiti SC"];
    }
    if low.contains("nsimsun") || low.contains("新宋体") {
        return vec!["NSimSun", "新宋体", "SimSun", "宋体"];
    }
    if low.contains("simsun") || low.contains("宋体") {
        return vec!["SimSun", "宋体", "NSimSun", "新宋体", "Songti SC"];
    }
    if low.contains("stsong") || low.contains("华文宋") {
        return vec!["STSong", "华文宋体", "Songti SC", "SimSun", "宋体"];
    }
    if low.contains("stkaiti") || low.contains("华文楷") {
        return vec!["STKaiti", "华文楷体", "Kaiti SC", "KaiTi", "楷体"];
    }
    if low.contains("kaiti") || low.contains("楷体") {
        return vec!["KaiTi", "楷体", "STKaiti", "Kaiti SC"];
    }
    if low.contains("fangsong") || low.contains("stfangsong") || low.contains("仿宋") {
        return vec!["FangSong", "仿宋", "STFangsong", "华文仿宋", "FangSong_GB2312"];
    }
    if low.contains("alibaba") || low.contains("puhuiti") || low.contains("普惠") {
        return vec![
            "Alibaba PuHuiTi 3.0",
            "Alibaba PuHuiTi 2.0",
            "Alibaba PuHuiTi",
            "阿里巴巴普惠体 3.0",
            "阿里巴巴普惠体 2.0",
            "阿里巴巴普惠体",
        ];
    }
    if low.contains("harmonyos") || low.contains("鸿蒙") {
        return vec!["HarmonyOS Sans SC", "HarmonyOS Sans"];
    }
    if low.contains("fzlt") || low.contains("lanting") || low.contains("兰亭") {
        return vec![
            "FZLanTingHeiS-R-GB",
            "FZLanTingHeiS-DB-GB",
            "FZLanTingHeiS-B-GB",
            "方正兰亭黑简体",
            "方正兰亭黑_GBK",
            "方正兰亭中黑_GBK",
        ];
    }
    if low.contains("times") {
        return vec!["Times New Roman", "Times", "Liberation Serif"];
    }
    if low.contains("arial") || low.contains("helvetica") {
        return vec!["Arial", "Helvetica Neue", "Helvetica", "Liberation Sans"];
    }
    if low.contains("courier") {
        return vec!["Courier New", "Courier", "Consolas", "Liberation Mono"];
    }
    if low.contains("consolas") {
        return vec!["Consolas", "Courier New"];
    }
    Vec::new()
}

fn pick_preferred_display_family(families: &[(String, fontdb::Language)]) -> String {
    if families.is_empty() {
        return "Unknown Font".to_string();
    }
    // Prefer Simplified Chinese / Chinese display name if present, else English, else first
    for (name, lang) in families {
        let lang_str = format!("{lang:?}").to_lowercase();
        if lang_str.contains("chinese") && !name.starts_with('@') {
            return name.clone();
        }
    }
    for (name, _) in families {
        if name.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c)) && !name.starts_with('@') {
            return name.clone();
        }
    }
    for (name, _) in families {
        if !name.starts_with('@') {
            return name.clone();
        }
    }
    families[0].0.clone()
}

impl NativeFontIndex {
    pub fn global() -> &'static NativeFontIndex {
        FONT_INDEX.get_or_init(Self::build)
    }

    fn build() -> Self {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();

        let mut faces = Vec::new();
        let mut by_face_id = HashMap::new();

        for (idx, info) in db.faces().enumerate() {
            let family = pick_preferred_display_family(&info.families);
            if family.starts_with('@') {
                continue;
            }
            let mut fam_list: Vec<String> = Vec::new();
            for (nm, _) in &info.families {
                if !nm.starts_with('@') && !fam_list.contains(nm) {
                    fam_list.push(nm.clone());
                }
            }
            if fam_list.is_empty() {
                fam_list.push(family.clone());
            }
            let norm_families = fam_list.iter().map(|f| normalize_font_token(f)).collect();
            let norm_ps = normalize_font_token(&info.post_script_name);
            let category = infer_font_category(&format!("{} {}", family, info.post_script_name), info.monospaced);
            let face_id = format!("nf_{idx}");
            let italic = matches!(info.style, fontdb::Style::Italic | fontdb::Style::Oblique);
            let pos = faces.len();
            by_face_id.insert(face_id.clone(), pos);
            faces.push(IndexedFace {
                face_id,
                db_id: info.id,
                family,
                families: fam_list,
                norm_families,
                post_script_name: info.post_script_name.clone(),
                norm_ps,
                weight: info.weight.0,
                italic,
                monospaced: info.monospaced,
                category,
            });
        }

        Self {
            db,
            faces,
            by_face_id,
        }
    }

    pub fn list_families_deduped(&self) -> Vec<NativeFontEntry> {
        let mut by_family: HashMap<String, &IndexedFace> = HashMap::new();
        for f in &self.faces {
            let key = f.family.to_lowercase();
            match by_family.get(&key) {
                None => {
                    by_family.insert(key, f);
                }
                Some(prev) => {
                    let prev_score = (prev.weight as i32 - 400).abs() + if prev.italic { 500 } else { 0 };
                    let cur_score = (f.weight as i32 - 400).abs() + if f.italic { 500 } else { 0 };
                    if cur_score < prev_score {
                        by_family.insert(key, f);
                    }
                }
            }
        }
        let mut out: Vec<NativeFontEntry> = by_family
            .into_values()
            .map(|f| NativeFontEntry {
                face_id: f.face_id.clone(),
                family: f.family.clone(),
                families: f.families.clone(),
                post_script_name: f.post_script_name.clone(),
                weight: f.weight,
                italic: f.italic,
                monospaced: f.monospaced,
            })
            .collect();
        out.sort_by(|a, b| a.family.to_lowercase().cmp(&b.family.to_lowercase()));
        out
    }

    pub fn get_entry(&self, face_id: &str) -> Option<NativeFontEntry> {
        let idx = *self.by_face_id.get(face_id)?;
        let f = &self.faces[idx];
        Some(NativeFontEntry {
            face_id: f.face_id.clone(),
            family: f.family.clone(),
            families: f.families.clone(),
            post_script_name: f.post_script_name.clone(),
            weight: f.weight,
            italic: f.italic,
            monospaced: f.monospaced,
        })
    }

    pub fn load_face_raw_data(&self, face_id: &str) -> Result<(Vec<u8>, u32), String> {
        let idx = *self
            .by_face_id
            .get(face_id)
            .ok_or_else(|| format!("Unknown native face_id: {face_id}"))?;
        let db_id = self.faces[idx].db_id;
        self.db
            .with_face_data(db_id, |data, face_index| (data.to_vec(), face_index))
            .ok_or_else(|| format!("Failed to read font bytes for {face_id}"))
    }

    pub fn load_face_standalone_sfnt(&self, face_id: &str) -> Result<Vec<u8>, String> {
        let (raw, face_index) = self.load_face_raw_data(face_id)?;
        extract_single_face_sfnt(&raw, face_index)
    }

    fn face_coverage_ratio(&self, face: &IndexedFace, sample_chars: &[char]) -> f64 {
        if sample_chars.is_empty() {
            return 1.0;
        }
        self.db
            .with_face_data(face.db_id, |data, face_index| {
                let Ok(parsed) = ttf_parser::Face::parse(data, face_index) else {
                    return 0.0;
                };
                let hit = sample_chars
                    .iter()
                    .filter(|&&ch| parsed.glyph_index(ch).map(|g| g.0 != 0).unwrap_or(false))
                    .count();
                hit as f64 / sample_chars.len() as f64
            })
            .unwrap_or(0.0)
    }

    pub fn match_pdf_font(
        &self,
        pdf_font_name: &str,
        target_weight: u16,
        italic: bool,
        sample_text: &str,
    ) -> Option<NativeFontMatch> {
        if self.faces.is_empty() {
            return None;
        }
        let clean = strip_subset_prefix(pdf_font_name);
        let norm_query = normalize_font_token(clean);
        let norm_base_no_style = normalize_font_token(
            clean
                .split(&['-', ','][..])
                .next()
                .unwrap_or(clean),
        );
        let eff_weight = infer_weight_from_name(clean, target_weight);
        let target_cat = infer_font_category(clean, false);
        let aliases: Vec<String> = expand_pdf_font_aliases(clean)
            .into_iter()
            .map(normalize_font_token)
            .collect();
        let sample_chars: Vec<char> = sample_text
            .chars()
            .filter(|c| !c.is_whitespace())
            .take(24)
            .collect();

        let mut best: Option<(f64, &IndexedFace, &'static str)> = None;

        for f in &self.faces {
            let (tier_score, kind) = if !norm_query.is_empty() && f.norm_ps == norm_query {
                (1000.0, "exact_ps")
            } else if !norm_query.is_empty()
                && (f.norm_families.iter().any(|nf| nf == &norm_query)
                    || (!norm_base_no_style.is_empty() && f.norm_families.iter().any(|nf| nf == &norm_base_no_style)))
            {
                (860.0, "exact_family")
            } else if !aliases.is_empty()
                && aliases.iter().any(|al| f.norm_families.iter().any(|nf| nf == al) || f.norm_ps == *al)
            {
                (720.0, "alias")
            } else if !norm_base_no_style.is_empty()
                && norm_base_no_style.len() >= 4
                && (f.norm_ps.contains(&norm_base_no_style)
                    || f.norm_families.iter().any(|nf| nf.contains(&norm_base_no_style)))
            {
                (620.0, "alias")
            } else if f.category == target_cat {
                (220.0, "fallback")
            } else {
                (100.0, "fallback")
            };

            let weight_pen = (f.weight as f64 - eff_weight as f64).abs() * 0.15;
            let italic_pen = if f.italic == italic { 0.0 } else { 60.0 };
            let mut score = tier_score - weight_pen - italic_pen;

            // Prefer standard CJK/Latin fallback families when falling back
            if kind == "fallback" {
                let low = f.family.to_lowercase();
                if low.contains("microsoft yahei")
                    || low.contains("pingfang")
                    || low.contains("source han")
                    || low.contains("noto sans")
                    || low.contains("simsun")
                    || low.contains("simhei")
                    || low.contains("times new roman")
                    || low.contains("arial")
                {
                    score += 45.0;
                }
            }

            // Early prune before checking glyph coverage if score cannot beat current best
            if let Some((best_score, _, _)) = best {
                if score + 250.0 < best_score {
                    continue;
                }
            }

            let cov = self.face_coverage_ratio(f, &sample_chars);
            score += cov * 240.0;

            if best.map(|(bs, _, _)| score > bs).unwrap_or(true) {
                best = Some((score, f, kind));
            }
        }

        best.map(|(_, f, kind)| NativeFontMatch {
            face_id: f.face_id.clone(),
            family: f.family.clone(),
            post_script_name: f.post_script_name.clone(),
            weight: f.weight,
            italic: f.italic,
            match_kind: kind.to_string(),
        })
    }

    pub fn find_fallback_face_for_char(
        &self,
        ch: char,
        preferred_category: &str,
        weight: u16,
        italic: bool,
    ) -> Option<String> {
        let mut best: Option<(f64, &IndexedFace)> = None;
        for f in &self.faces {
            let mut score = if f.category == preferred_category { 100.0 } else { 20.0 };
            score -= (f.weight as f64 - weight as f64).abs() * 0.1;
            if f.italic == italic {
                score += 20.0;
            }
            let low = f.family.to_lowercase();
            if low.contains("microsoft yahei")
                || low.contains("pingfang")
                || low.contains("simsun")
                || low.contains("simhei")
                || low.contains("noto")
                || low.contains("source han")
                || low.contains("seguisym")
                || low.contains("arial")
            {
                score += 30.0;
            }
            if best.map(|(bs, _)| score <= bs).unwrap_or(false) {
                continue;
            }
            let has_glyph = self
                .db
                .with_face_data(f.db_id, |data, face_index| {
                    ttf_parser::Face::parse(data, face_index)
                        .ok()
                        .and_then(|parsed| parsed.glyph_index(ch))
                        .map(|g| g.0 != 0)
                        .unwrap_or(false)
                })
                .unwrap_or(false);
            if has_glyph {
                best = Some((score, f));
            }
        }
        best.map(|(_, f)| f.face_id.clone())
    }

    pub fn category_of(&self, face_id: &str) -> &'static str {
        self.by_face_id
            .get(face_id)
            .and_then(|&idx| self.faces.get(idx))
            .map(|f| f.category)
            .unwrap_or("sans")
    }
}

/// Extracts a standalone SFNT (.ttf / .otf) font buffer from either an SFNT or a TTC collection.
/// WebView2 / browser `new FontFace(...)` requires single-face SFNT bytes and rejects raw `.ttc` blobs.
pub fn extract_single_face_sfnt(data: &[u8], face_index: u32) -> Result<Vec<u8>, String> {
    if data.len() < 12 {
        return Err("Font data too short".to_string());
    }
    if &data[0..4] != b"ttcf" {
        return Ok(data.to_vec());
    }
    let num_fonts = u32::from_be_bytes([data[8], data[9], data[10], data[11]]);
    if face_index >= num_fonts {
        return Err(format!(
            "TTC face index {face_index} out of bounds (numFonts={num_fonts})"
        ));
    }
    let offset_pos = 12usize + (face_index as usize) * 4;
    if offset_pos + 4 > data.len() {
        return Err("Truncated TTC offset table".to_string());
    }
    let sfnt_offset = u32::from_be_bytes([
        data[offset_pos],
        data[offset_pos + 1],
        data[offset_pos + 2],
        data[offset_pos + 3],
    ]) as usize;
    if sfnt_offset + 12 > data.len() {
        return Err("Invalid TTC face SFNT offset".to_string());
    }

    let num_tables = u16::from_be_bytes([data[sfnt_offset + 4], data[sfnt_offset + 5]]) as usize;
    let dir_end = sfnt_offset + 12 + num_tables * 16;
    if dir_end > data.len() {
        return Err("Truncated SFNT table directory inside TTC".to_string());
    }

    struct TableSlice {
        tag: [u8; 4],
        checksum: u32,
        src_offset: usize,
        length: usize,
    }

    let mut tables = Vec::with_capacity(num_tables);
    for i in 0..num_tables {
        let rec = sfnt_offset + 12 + i * 16;
        let tag = [data[rec], data[rec + 1], data[rec + 2], data[rec + 3]];
        let checksum = u32::from_be_bytes([data[rec + 4], data[rec + 5], data[rec + 6], data[rec + 7]]);
        let src_offset = u32::from_be_bytes([data[rec + 8], data[rec + 9], data[rec + 10], data[rec + 11]]) as usize;
        let length = u32::from_be_bytes([data[rec + 12], data[rec + 13], data[rec + 14], data[rec + 15]]) as usize;
        if src_offset + length > data.len() {
            return Err("Truncated SFNT table payload inside TTC".to_string());
        }
        tables.push(TableSlice {
            tag,
            checksum,
            src_offset,
            length,
        });
    }

    let header_size = 12 + num_tables * 16;
    let mut total_size = header_size;
    for t in &tables {
        total_size += (t.length + 3) & !3;
    }

    let mut out = vec![0u8; total_size];
    // Copy 12-byte offset table (sfntVersion, numTables, searchRange, entrySelector, rangeShift)
    out[0..12].copy_from_slice(&data[sfnt_offset..sfnt_offset + 12]);

    let mut cursor = header_size;
    for (i, t) in tables.iter().enumerate() {
        let rec = 12 + i * 16;
        out[rec..rec + 4].copy_from_slice(&t.tag);
        out[rec + 4..rec + 8].copy_from_slice(&t.checksum.to_be_bytes());
        out[rec + 8..rec + 12].copy_from_slice(&(cursor as u32).to_be_bytes());
        out[rec + 12..rec + 16].copy_from_slice(&(t.length as u32).to_be_bytes());

        out[cursor..cursor + t.length].copy_from_slice(&data[t.src_offset..t.src_offset + t.length]);
        cursor += (t.length + 3) & !3;
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_six_letter_pdf_subset_prefix() {
        assert_eq!(strip_subset_prefix("ABCDEF+SimHei"), "SimHei");
        assert_eq!(strip_subset_prefix("XYZABC+PingFangSC-Regular"), "PingFangSC-Regular");
        assert_eq!(strip_subset_prefix("SimSun"), "SimSun");
        assert_eq!(strip_subset_prefix("Abcdef+SimHei"), "Abcdef+SimHei");
    }

    #[test]
    fn extracts_single_face_sfnt_from_synthetic_ttc() {
        // Build a synthetic 2-face TTC sharing a `head` table and having distinct `name` tables.
        let shared_head = b"HEAD_DATA_123456"; // 16 bytes
        let face0_name = b"FACE0_NAME"; // 10 bytes
        let face1_name = b"FACE1_NAME_DATA!"; // 16 bytes

        let header_len = 12 + 2 * 4; // 20
        let face0_dir_off = header_len; // 20
        let face0_dir_len = 12 + 2 * 16; // 44
        let face1_dir_off = face0_dir_off + face0_dir_len; // 64
        let face1_dir_len = 12 + 2 * 16; // 44

        let shared_head_off = face1_dir_off + face1_dir_len; // 108
        let face0_name_off = shared_head_off + 16; // 124
        let face1_name_off = face0_name_off + 12; // 136 (aligned)
        let total = face1_name_off + 16;

        let mut ttc = vec![0u8; total];
        ttc[0..4].copy_from_slice(b"ttcf");
        ttc[4..8].copy_from_slice(&0x00010000u32.to_be_bytes());
        ttc[8..12].copy_from_slice(&2u32.to_be_bytes());
        ttc[12..16].copy_from_slice(&(face0_dir_off as u32).to_be_bytes());
        ttc[16..20].copy_from_slice(&(face1_dir_off as u32).to_be_bytes());

        let write_dir = |buf: &mut [u8], dir_off: usize, name_off: usize, name_len: usize| {
            buf[dir_off..dir_off + 4].copy_from_slice(&0x00010000u32.to_be_bytes());
            buf[dir_off + 4..dir_off + 6].copy_from_slice(&2u16.to_be_bytes());
            buf[dir_off + 6..dir_off + 8].copy_from_slice(&32u16.to_be_bytes());
            buf[dir_off + 8..dir_off + 10].copy_from_slice(&1u16.to_be_bytes());
            buf[dir_off + 10..dir_off + 12].copy_from_slice(&0u16.to_be_bytes());
            // Table 0: head
            let r0 = dir_off + 12;
            buf[r0..r0 + 4].copy_from_slice(b"head");
            buf[r0 + 4..r0 + 8].copy_from_slice(&0x11223344u32.to_be_bytes());
            buf[r0 + 8..r0 + 12].copy_from_slice(&(shared_head_off as u32).to_be_bytes());
            buf[r0 + 12..r0 + 16].copy_from_slice(&16u32.to_be_bytes());
            // Table 1: name
            let r1 = dir_off + 28;
            buf[r1..r1 + 4].copy_from_slice(b"name");
            buf[r1 + 4..r1 + 8].copy_from_slice(&0x55667788u32.to_be_bytes());
            buf[r1 + 8..r1 + 12].copy_from_slice(&(name_off as u32).to_be_bytes());
            buf[r1 + 12..r1 + 16].copy_from_slice(&(name_len as u32).to_be_bytes());
        };

        write_dir(&mut ttc, face0_dir_off, face0_name_off, face0_name.len());
        write_dir(&mut ttc, face1_dir_off, face1_name_off, face1_name.len());
        ttc[shared_head_off..shared_head_off + 16].copy_from_slice(shared_head);
        ttc[face0_name_off..face0_name_off + face0_name.len()].copy_from_slice(face0_name);
        ttc[face1_name_off..face1_name_off + face1_name.len()].copy_from_slice(face1_name);

        let sfnt1 = extract_single_face_sfnt(&ttc, 1).expect("extract face 1");
        assert_eq!(&sfnt1[0..4], &0x00010000u32.to_be_bytes());
        assert_eq!(u16::from_be_bytes([sfnt1[4], sfnt1[5]]), 2);

        let r0_off = u32::from_be_bytes([sfnt1[12 + 8], sfnt1[12 + 9], sfnt1[12 + 10], sfnt1[12 + 11]]) as usize;
        let r0_len = u32::from_be_bytes([sfnt1[12 + 12], sfnt1[12 + 13], sfnt1[12 + 14], sfnt1[12 + 15]]) as usize;
        assert_eq!(&sfnt1[r0_off..r0_off + r0_len], shared_head);

        let r1_off = u32::from_be_bytes([sfnt1[28 + 8], sfnt1[28 + 9], sfnt1[28 + 10], sfnt1[28 + 11]]) as usize;
        let r1_len = u32::from_be_bytes([sfnt1[28 + 12], sfnt1[28 + 13], sfnt1[28 + 14], sfnt1[28 + 15]]) as usize;
        assert_eq!(&sfnt1[r1_off..r1_off + r1_len], face1_name);
    }

    #[test]
    fn loads_system_fonts_and_matches_common_font() {
        let idx = NativeFontIndex::global();
        let list = idx.list_families_deduped();
        assert!(!list.is_empty(), "Expected at least one system font");
        let matched = idx.match_pdf_font("ABCDEF+Arial", 400, false, "Hello");
        assert!(matched.is_some());
    }
}
