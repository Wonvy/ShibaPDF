import React from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import { useUiStore, type ToastKind } from "@/store/useUiStore";

function ToastIcon({ kind }: { kind: ToastKind }) {
  if (kind === "error") return <XCircle size={16} />;
  if (kind === "warn") return <AlertTriangle size={16} />;
  if (kind === "success") return <CheckCircle2 size={16} />;
  return <Info size={16} />;
}

export function ToastContainer() {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);

  if (!toasts.length) return null;

  return (
    <div id="shibaToastContainer" className="shiba-toast-container" aria-live="polite">
      {toasts.map((item) => (
        <div
          key={item.id}
          className={`shiba-toast shiba-toast-${item.kind}`}
          role={item.kind === "error" ? "alert" : "status"}
        >
          <span className="shiba-toast-icon">
            <ToastIcon kind={item.kind} />
          </span>
          <span className="shiba-toast-msg">{item.message}</span>
          <button
            type="button"
            className="shiba-toast-close"
            aria-label="Close"
            onClick={() => dismissToast(item.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
