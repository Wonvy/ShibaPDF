// Unified PDF.js + pdf-lib bootstrapper (works identically in Web, Single-File Offline HTML, and Tauri)
import * as PDFLib from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerCode from "pdfjs-dist/build/pdf.worker.min.js?raw";

let initialized = false;
let workerBlobUrl: string | null = null;

export function initPdfRuntime(): { PDFLib: typeof PDFLib; pdfjsLib: typeof pdfjsLib } {
  if (!initialized) {
    if (typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).PDFLib = PDFLib;
      (window as unknown as Record<string, unknown>).pdfjsLib = pdfjsLib;
    }

    if (typeof Blob !== "undefined" && typeof URL !== "undefined" && pdfWorkerCode.length > 50) {
      const blob = new Blob([pdfWorkerCode], { type: "text/javascript" });
      workerBlobUrl = URL.createObjectURL(blob);
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerBlobUrl;
    }
    initialized = true;
  }
  return { PDFLib, pdfjsLib };
}

export function getWorkerBlobUrl(): string | null {
  return workerBlobUrl;
}

export { PDFLib, pdfjsLib };
