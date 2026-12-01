// Frontend bridge to the Rust Tauri Native Direct PDF Editing Engine (Zero-Prompt OS Fonts + Content Stream Stripping + Vector Export)
import { isTauriDesktop } from "@/platform/files";

export interface NativeFontEntry {
  face_id: string;
  family: string;
  families: string[];
  post_script_name: string;
  weight: number;
  italic: boolean;
  monospaced: boolean;
}

export interface NativeFontMatch {
  face_id: string;
  family: string;
  post_script_name: string;
  weight: number;
  italic: boolean;
  match_kind: "exact_ps" | "exact_family" | "alias" | "fallback" | string;
}

export type PdfColor =
  | { space: "rgb"; r: number; g: number; b: number }
  | { space: "cmyk"; c: number; m: number; y: number; k: number }
  | { space: "gray"; g: number };

export interface TextOpRef {
  stream_key: string;
  op_index: number;
}

export interface NormRect {
  u: number;
  v: number;
  uw: number;
  vh: number;
}

export interface TextRemovalTarget {
  op_refs: TextOpRef[];
  fallback_rect?: NormRect | null;
}

export interface NativeTextRun {
  stream_key: string;
  op_index: number;
  text: string;
  u: number;
  v: number;
  uw: number;
  vh: number;
  baseline_v: number;
  font_pt: number;
  orig_font_name: string;
  font_weight: number;
  bold: boolean;
  italic: boolean;
  color_hex: string;
  fill_color: PdfColor;
  opacity: number;
  char_space: number;
  horiz_scale: number;
  rotation_deg: number;
  render_mode: number;
}

export interface VectorTextItem {
  u: number;
  v: number;
  baseline_v: number | null;
  text: string;
  font_pt: number;
  face_id?: string;
  orig_font_name?: string;
  font_key?: string;
  font_weight?: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  text_align: "left" | "center" | "right" | "justify";
  line_height: number;
  letter_spacing: number;
  opacity: number;
  box_width_u?: number;
  color_hex: string;
  fill_color?: PdfColor;
  mask_bg: boolean;
  bg_color: string;
  orig_rect?: NormRect;
  op_refs: TextOpRef[];
  modified: boolean;
  is_deleted: boolean;
}

export interface VectorPageEdits {
  page_index: number;
  items: VectorTextItem[];
}

const registeredDocs = new Set<string>();
const pendingRegistrations = new Map<string, Promise<boolean>>();
const loadedFontFaces = new Map<string, Promise<string | null>>();
let cachedFontListPromise: Promise<NativeFontEntry[]> | null = null;

async function getTauriInvoke() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke;
}

export async function listNativeFonts(): Promise<NativeFontEntry[]> {
  if (!isTauriDesktop()) return [];
  if (!cachedFontListPromise) {
    cachedFontListPromise = (async () => {
      try {
        const invoke = await getTauriInvoke();
        const res = await invoke<NativeFontEntry[]>("list_native_fonts");
        return Array.isArray(res) ? res : [];
      } catch (err) {
        console.warn("[ShibaPDF] list_native_fonts failed:", err);
        cachedFontListPromise = null;
        return [];
      }
    })();
  }
  return cachedFontListPromise;
}

export async function matchNativeFont(
  pdfFontName: string,
  weight = 400,
  italic = false,
  sampleText = ""
): Promise<NativeFontMatch | null> {
  if (!isTauriDesktop()) return null;
  try {
    const invoke = await getTauriInvoke();
    return await invoke<NativeFontMatch | null>("match_native_font", {
      pdfFontName,
      weight,
      italic,
      sampleText
    });
  } catch (err) {
    console.warn("[ShibaPDF] match_native_font failed:", err);
    return null;
  }
}

export async function ensureNativeFontFaceLoaded(faceId: string): Promise<string | null> {
  if (!isTauriDesktop() || !faceId || typeof FontFace === "undefined" || typeof document === "undefined") {
    return null;
  }
  const existing = loadedFontFaces.get(faceId);
  if (existing) return existing;

  const task = (async () => {
    try {
      const invoke = await getTauriInvoke();
      const buf = await invoke<ArrayBuffer>("load_native_font_bytes", { faceId });
      const cssFamily = `ShibaNative_${faceId.replace(/[^A-Za-z0-9_]/g, "_")}`;
      const face = new FontFace(cssFamily, buf);
      await face.load();
      document.fonts.add(face);
      return cssFamily;
    } catch (err) {
      console.warn("[ShibaPDF] Failed to load native FontFace:", faceId, err);
      loadedFontFaces.delete(faceId);
      return null;
    }
  })();

  loadedFontFaces.set(faceId, task);
  return task;
}

export async function registerPdfDocInEngine(docId: string, bytes: Uint8Array, force = false): Promise<boolean> {
  if (!isTauriDesktop() || !docId || !bytes.length) return false;
  if (!force && registeredDocs.has(docId)) return true;
  if (!force && pendingRegistrations.has(docId)) {
    return pendingRegistrations.get(docId)!;
  }

  const task = (async () => {
    try {
      const invoke = await getTauriInvoke();
      await invoke("register_pdf_doc_bytes", bytes, {
        headers: { "x-doc-id": docId }
      });
      registeredDocs.add(docId);
      return true;
    } catch (err) {
      console.warn("[ShibaPDF] register_pdf_doc_bytes failed:", docId, err);
      return false;
    } finally {
      pendingRegistrations.delete(docId);
    }
  })();

  pendingRegistrations.set(docId, task);
  return task;
}

export async function releasePdfDocFromEngine(docId: string): Promise<void> {
  registeredDocs.delete(docId);
  pendingRegistrations.delete(docId);
  if (!isTauriDesktop() || !docId) return;
  try {
    const invoke = await getTauriInvoke();
    await invoke("release_pdf_doc_bytes", { docId });
  } catch {
    // ignore cleanup failures
  }
}

export interface PdfEngineInfo {
  backend: "pdfium" | "lopdf" | "web";
  available: boolean;
}

export interface NativePngPreviewResult {
  pngBytes: Uint8Array;
  width: number;
  height: number;
  strippedCount: number;
}

export async function getPdfEngineInfo(): Promise<PdfEngineInfo> {
  if (!isTauriDesktop()) return { backend: "web", available: false };
  try {
    const invoke = await getTauriInvoke();
    return await invoke<PdfEngineInfo>("get_pdf_engine_info");
  } catch {
    return { backend: "lopdf", available: false };
  }
}

export async function extractNativePageText(docId: string, pageIndex: number): Promise<NativeTextRun[]> {
  if (!isTauriDesktop() || !docId) return [];
  try {
    const invoke = await getTauriInvoke();
    const runs = await invoke<NativeTextRun[]>("extract_native_page_text", {
      docId,
      pageIndex
    });
    return Array.isArray(runs) ? runs : [];
  } catch (err) {
    console.warn("[ShibaPDF] extract_native_page_text failed:", err);
    return [];
  }
}

export async function renderNativePagePreview(
  docId: string,
  pageIndex: number,
  extraRot: number,
  targetWidthPx: number,
  targets: TextRemovalTarget[]
): Promise<NativePngPreviewResult | null> {
  if (!isTauriDesktop() || !docId) return null;
  try {
    const invoke = await getTauriInvoke();
    const buf = await invoke<ArrayBuffer>("render_native_page_preview", {
      docId,
      pageIndex,
      extraRot,
      targetWidthPx,
      targets
    });
    if (!buf || buf.byteLength < 12) return null;
    const view = new DataView(buf);
    const strippedCount = view.getUint32(0, true);
    const width = view.getUint32(4, true);
    const height = view.getUint32(8, true);
    const pngBytes = new Uint8Array(buf, 12);
    return { pngBytes, width, height, strippedCount };
  } catch (err) {
    console.warn("[ShibaPDF] render_native_page_preview failed:", err);
    return null;
  }
}

export interface StrippedPreviewResult {
  bytes: Uint8Array;
  strippedCount: number;
}

export async function stripPageTextForPreview(
  docId: string,
  pageIndex: number,
  targets: TextRemovalTarget[]
): Promise<StrippedPreviewResult | null> {
  if (!isTauriDesktop() || !docId || !targets.length) return null;
  try {
    const invoke = await getTauriInvoke();
    const buf = await invoke<ArrayBuffer>("strip_page_text_for_preview", {
      docId,
      pageIndex,
      targets
    });
    if (!buf || buf.byteLength < 4) return null;
    const view = new DataView(buf);
    const strippedCount = view.getUint32(0, true);
    const bytes = new Uint8Array(buf, 4);
    return { bytes, strippedCount };
  } catch (err) {
    console.warn("[ShibaPDF] strip_page_text_for_preview failed:", err);
    return null;
  }
}

export async function exportVectorEditedPdf(
  docId: string,
  pageEdits: VectorPageEdits[]
): Promise<Uint8Array | null> {
  if (!isTauriDesktop() || !docId) return null;
  const invoke = await getTauriInvoke();
  const buf = await invoke<ArrayBuffer>("export_vector_edited_pdf", {
    docId,
    pageEdits
  });
  return new Uint8Array(buf);
}
