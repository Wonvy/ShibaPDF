// Typed ES Module bridge over battle-tested ShibaPDF engine modules (zero-regression Phase 1 facade)
import { ShibaRuntime } from "./runtime-utils";
import { ShibaZip } from "./zip";
import { initPdfRuntime } from "./pdf-runtime";

// Attach runtime prerequisites before importing legacy IIFE engine modules
if (typeof window !== "undefined") {
  const w = window as unknown as Record<string, unknown>;
  w.ShibaRuntime = ShibaRuntime;
  w.ShibaZip = ShibaZip;
}

initPdfRuntime();

import "../i18n.js";
import "../prepress-k100.js";
import "../pdf-info.js";
import "../imposition.js";
import "../convert-compress.js";
import "../image-edit.js";
import "../edit-props.js";
import "../annotate.js";
import "../flipbook-3d.js";

const win = (typeof window !== "undefined" ? window : globalThis) as unknown as Record<string, any>;

export const SHIBA_I18N: Record<"zh" | "en", Record<string, string>> = win.SHIBA_I18N;
export const ShibaPrepress = win.ShibaPrepress;
export const ShibaPdfInfo = win.ShibaPdfInfo;
export const ShibaImpose = win.ShibaImpose;
export const ShibaConvert = win.ShibaConvert;
export const ShibaImageEdit = win.ShibaImageEdit;
export const ShibaEditProps = win.ShibaEditProps;
export const ShibaAnnotate = win.ShibaAnnotate;
export const ShibaFlipbook3D = win.ShibaFlipbook;

export function translate(lang: "zh" | "en", key: string, vars?: Record<string, string | number>): string {
  const dict = SHIBA_I18N?.[lang] || SHIBA_I18N?.zh || {};
  let text = dict[key] ?? SHIBA_I18N?.en?.[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return text;
}
