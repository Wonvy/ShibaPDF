import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Combine,
  Copy,
  FileOutput,
  FileText,
  FolderInput,
  GripVertical,
  Plus,
  RotateCw,
  Trash2,
  Upload
} from "lucide-react";
import { computeMergePlan } from "@/core/merge-engine";
import { openFilesWithPicker } from "@/platform/files";
import { useMergeStore } from "@/store/useMergeStore";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MergeView() {
  const { lang, t, setRightStatus } = useUiStore();
  const docOrderCount = useWorkspaceStore((s) => s.docOrder.length);
  const {
    items,
    outputName,
    padDuplexBlank,
    loading,
    merging,
    progress,
    addFiles,
    importFromWorkspace,
    removeItem,
    duplicateItem,
    rotateItem,
    setItemPageRange,
    moveItem,
    sortByName,
    reverseOrder,
    clearItems,
    setOutputName,
    setPadDuplexBlank,
    executeMerge
  } = useMergeStore();

  const [sortAsc, setSortAsc] = useState(true);
  const [dragIdx, setDragIdx] = useState<number>(-1);
  const [dropMarker, setDropMarker] = useState<{
    targetIdx: number;
    pos: "before" | "after";
    insertIdx: number;
  } | null>(null);

  const plan = useMemo(() => computeMergePlan(items, padDuplexBlank), [items, padDuplexBlank]);

  const totalBytes = useMemo(() => items.reduce((sum, it) => sum + (it.size || 0), 0), [items]);
  const defaultStem = items[0] ? items[0].name.replace(/\.pdf$/i, "") : "ShibaPDF";

  useEffect(() => {
    const busy = loading || merging;
    const statusMain = busy
      ? merging && progress
        ? `${t("pillarMerge")} (${progress.cur}/${progress.total})...`
        : lang === "zh"
          ? "正在解析 PDF 文档..."
          : "Parsing PDF documents..."
      : items.length === 0
        ? t("mergeStatusEmpty")
        : t("mergeStatusReady", { f: items.length, p: plan.totalOutputPages });

    setRightStatus({
      badge: t("pillarMerge"),
      badgeKind: busy ? "busy" : "default",
      main: statusMain,
      meta: items.length
        ? `${items.length} PDF · ${plan.totalOutputPages}P · ${formatFileSize(totalBytes)}`
        : ""
    });
  }, [
    loading,
    merging,
    progress,
    items.length,
    plan.totalOutputPages,
    totalBytes,
    lang,
    t,
    setRightStatus
  ]);

  const handlePickFiles = async () => {
    const files = await openFilesWithPicker(".pdf,application/pdf", true);
    if (files.length) await addFiles(files);
  };

  const applyDropMarker = (targetIdx: number, rect: DOMRect, clientY: number) => {
    if (dragIdx < 0) return;
    const pos: "before" | "after" = clientY < rect.top + rect.height / 2 ? "before" : "after";
    const rawInsertIdx = pos === "before" ? targetIdx : targetIdx + 1;
    if (rawInsertIdx === dragIdx || rawInsertIdx === dragIdx + 1) {
      setDropMarker(null);
      return;
    }
    setDropMarker({ targetIdx, pos, insertIdx: rawInsertIdx });
  };

  const commitDrop = () => {
    const fromIdx = dragIdx;
    const insertIdx = dropMarker ? dropMarker.insertIdx : -1;
    setDragIdx(-1);
    setDropMarker(null);
    document.body.classList.remove("is-sorting-pages");
    if (fromIdx < 0 || insertIdx < 0) return;
    let targetIdx = insertIdx;
    if (fromIdx < targetIdx) targetIdx -= 1;
    targetIdx = Math.max(0, Math.min(items.length - 1, targetIdx));
    if (targetIdx !== fromIdx) moveItem(fromIdx, targetIdx);
  };

  const canRun = items.length > 0 && plan.valid && !merging && !loading;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>{t("pillarMerge")}</span>
          {items.length > 0 && (
            <span className="dim-summary-txt">
              {items.length} PDF · {plan.totalOutputPages}
              {lang === "zh" ? " 页" : "P"}
            </span>
          )}
          <button
            id="mergeTopAddBtn"
            className="ghost-btn"
            type="button"
            disabled={loading || merging}
            onClick={handlePickFiles}
          >
            <Plus size={14} />
            <span>{t("mergeAddBtn")}</span>
          </button>
          {docOrderCount > 0 && (
            <button
              id="mergeImportWsBtn"
              className="ghost-btn"
              type="button"
              disabled={loading || merging}
              onClick={() => void importFromWorkspace()}
            >
              <FolderInput size={14} />
              <span>{t("mergeImportWorkspace", { n: docOrderCount })}</span>
            </button>
          )}
        </div>

        {items.length > 0 && (
          <div className="strip-right" style={{ gap: 6, flexWrap: "wrap" }}>
            <button
              className="ghost-btn"
              type="button"
              disabled={items.length < 2 || merging}
              onClick={() => {
                sortByName(sortAsc);
                setSortAsc(!sortAsc);
              }}
            >
              <ArrowUpDown size={14} />
              <span>{sortAsc ? t("mergeSortNameAsc") : t("mergeSortNameDesc")}</span>
            </button>
            <button
              className="ghost-btn"
              type="button"
              disabled={items.length < 2 || merging}
              onClick={reverseOrder}
            >
              <span>{t("mergeReverseBtn")}</span>
            </button>
            <button className="ghost-btn" type="button" disabled={merging} onClick={clearItems}>
              <Trash2 size={14} />
              <span>{t("mergeClearBtn")}</span>
            </button>
            <button
              id="mergeTopRunBtn"
              className="primary-btn"
              type="button"
              disabled={!canRun}
              onClick={() => void executeMerge("download")}
            >
              <Combine size={14} />
              <span>{t("mergeRunDownload", { p: plan.totalOutputPages })}</span>
            </button>
          </div>
        )}
      </header>

      <div className="stage-viewport align-top" style={{ flex: 1, overflow: "auto" }}>
        {items.length === 0 ? (
          <div className="center-placeholder" style={{ minHeight: "100%" }}>
            <div
              id="mergeDropzone"
              className="drop-surface"
              role="button"
              tabIndex={0}
              onClick={handlePickFiles}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  void handlePickFiles();
                }
              }}
            >
              <div className="drop-icon">
                <Combine size={30} />
              </div>
              <h2>{t("mergeEmptyTitle")}</h2>
              <p>{t("mergeEmptyDesc")}</p>
              <div className="drop-cta">
                <Upload size={16} />
                <span>{t("mergeAddBtn")}</span>
              </div>
              {docOrderCount > 0 && (
                <button
                  type="button"
                  className="ghost-btn"
                  style={{ marginTop: 4 }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void importFromWorkspace();
                  }}
                >
                  <FolderInput size={14} />
                  <span>{t("mergeImportWorkspace", { n: docOrderCount })}</span>
                </button>
              )}
              <div className="empty-foot">
                {lang === "zh"
                  ? "支持直接拖入多个 PDF · 独立队列不会覆盖当前工作区"
                  : "Drag & drop multiple PDFs here · Independent queue keeps workspace safe"}
              </div>
            </div>
          </div>
        ) : (
          <div className="merge-studio-wrap">
            <div className="merge-list">
              {items.map((item, idx) => {
                const planItem = plan.items[idx];
                const isRot90 = item.rotation % 180 !== 0;
                const wMm = Math.round(isRot90 ? item.firstPageMm.h : item.firstPageMm.w);
                const hMm = Math.round(isRot90 ? item.firstPageMm.w : item.firstPageMm.h);
                const isDragging = dragIdx === idx;
                const dropCls =
                  dropMarker && dropMarker.targetIdx === idx
                    ? dropMarker.pos === "before"
                      ? " drop-before"
                      : " drop-after"
                    : "";

                return (
                  <div
                    key={item.id}
                    draggable={!merging}
                    className={`merge-item-card${isDragging ? " dragging" : ""}${dropCls}${
                      !planItem?.valid ? " has-error" : ""
                    }`}
                    onDragStart={(ev) => {
                      if (merging) return;
                      setDragIdx(idx);
                      document.body.classList.add("is-sorting-pages");
                      ev.dataTransfer.effectAllowed = "move";
                      ev.dataTransfer.setData("text/plain", String(idx));
                    }}
                    onDragOver={(ev) => {
                      if (dragIdx < 0) return;
                      ev.preventDefault();
                      ev.stopPropagation();
                      ev.dataTransfer.dropEffect = "move";
                      applyDropMarker(idx, ev.currentTarget.getBoundingClientRect(), ev.clientY);
                    }}
                    onDrop={(ev) => {
                      if (dragIdx < 0) return;
                      ev.preventDefault();
                      ev.stopPropagation();
                      commitDrop();
                    }}
                    onDragEnd={() => {
                      setDragIdx(-1);
                      setDropMarker(null);
                      document.body.classList.remove("is-sorting-pages");
                    }}
                  >
                    <div className="merge-item-order" title={lang === "zh" ? "拖拽排序" : "Drag to reorder"}>
                      <GripVertical size={15} />
                      <span className="merge-order-num">{String(idx + 1).padStart(2, "0")}</span>
                    </div>

                    <div className="merge-thumb">
                      {item.thumbDataUrl ? (
                        <img
                          src={item.thumbDataUrl}
                          alt={item.name}
                          draggable={false}
                          style={
                            item.rotation ? { transform: `rotate(${item.rotation}deg)` } : undefined
                          }
                        />
                      ) : (
                        <FileText size={20} />
                      )}
                    </div>

                    <div className="merge-item-body">
                      <div className="merge-item-title-row">
                        <span className="merge-item-name" title={item.name}>
                          {item.name}
                        </span>
                        {planItem?.padsBlankAfter && (
                          <span className="comp-rec-pill" style={{ flexShrink: 0 }}>
                            {lang === "zh" ? "+1 空白页" : "+1 Blank"}
                          </span>
                        )}
                      </div>

                      <div className="merge-item-meta">
                        <span>
                          {item.pageCount}P · {wMm}×{hMm}mm · {formatFileSize(item.size)}
                        </span>
                        {item.rotation > 0 && <span> · +{item.rotation}°</span>}
                      </div>

                      <div className="merge-range-row">
                        <label className="merge-range-label">
                          <span>{t("mergePageRangeLabel")}</span>
                          <input
                            type="text"
                            className={`merge-range-input${!planItem?.valid ? " invalid" : ""}`}
                            value={item.pageRange}
                            placeholder={t("mergePageRangePh")}
                            disabled={merging}
                            onChange={(e) => setItemPageRange(item.id, e.target.value)}
                          />
                        </label>
                        {planItem?.valid ? (
                          <span className="merge-range-badge">
                            {lang === "zh"
                              ? `输出 ${planItem.pageIndices.length} 页`
                              : `${planItem.pageIndices.length} page(s)`}
                          </span>
                        ) : (
                          <span className="merge-range-error">
                            <AlertCircle size={13} />
                            <span>{t("mergePageRangeInvalid", { max: item.pageCount })}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="merge-item-actions">
                      <button
                        type="button"
                        className="ghost-btn icon-only-btn"
                        disabled={idx === 0 || merging}
                        title={lang === "zh" ? "上移" : "Move Up"}
                        onClick={() => moveItem(idx, idx - 1)}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="ghost-btn icon-only-btn"
                        disabled={idx === items.length - 1 || merging}
                        title={lang === "zh" ? "下移" : "Move Down"}
                        onClick={() => moveItem(idx, idx + 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="ghost-btn icon-only-btn"
                        disabled={merging}
                        title={lang === "zh" ? "顺时针旋转 90°" : "Rotate 90°"}
                        onClick={() => rotateItem(item.id)}
                      >
                        <RotateCw size={14} />
                      </button>
                      <button
                        type="button"
                        className="ghost-btn icon-only-btn"
                        disabled={merging}
                        title={lang === "zh" ? "复制一份" : "Duplicate"}
                        onClick={() => duplicateItem(item.id)}
                      >
                        <Copy size={14} />
                      </button>
                      <button
                        type="button"
                        className="ghost-btn icon-only-btn"
                        disabled={merging}
                        title={lang === "zh" ? "移除" : "Remove"}
                        onClick={() => removeItem(item.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              className="merge-add-strip"
              disabled={loading || merging}
              onClick={handlePickFiles}
            >
              <Plus size={15} />
              <span>{t("mergeAddMoreHint")}</span>
            </button>

            <div className="merge-options-stack">
              <div className="comp-option-card static">
                <div className="comp-option-copy">
                  <span className="comp-option-title">{t("mergeOutputNameLabel")}</span>
                  <span className="comp-option-sub">{t("mergeOutputNameSub")}</span>
                </div>
                <input
                  id="mergeOutputNameInput"
                  type="text"
                  className="merge-filename-input"
                  value={outputName}
                  placeholder={`${defaultStem}_merged.pdf`}
                  disabled={merging}
                  onChange={(e) => setOutputName(e.target.value)}
                />
              </div>

              <label className="comp-option-card">
                <span className="comp-option-copy">
                  <span className="comp-option-title">{t("mergeDuplexPadTitle")}</span>
                  <span className="comp-option-sub">{t("mergeDuplexPadSub")}</span>
                </span>
                <span className="switch-ctrl">
                  <input
                    id="mergeDuplexPadCheck"
                    type="checkbox"
                    checked={padDuplexBlank}
                    disabled={merging}
                    onChange={(e) => setPadDuplexBlank(e.target.checked)}
                  />
                  <span className="switch-track" />
                </span>
              </label>

              {merging && progress && (
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div
                    style={{
                      flex: 1,
                      height: 8,
                      borderRadius: 99,
                      background: "var(--bg-rail)",
                      overflow: "hidden"
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.round((progress.cur / Math.max(1, progress.total)) * 100)}%`,
                        height: "100%",
                        background: "var(--accent)",
                        transition: "width 120ms ease"
                      }}
                    />
                  </div>
                  <span style={{ fontSize: 12, minWidth: 52, fontVariantNumeric: "tabular-nums" }}>
                    {progress.cur}/{progress.total}
                  </span>
                </div>
              )}

              <div className="merge-actions-row">
                <button
                  id="mergeToWorkspaceBtn"
                  className="ghost-btn merge-secondary-btn"
                  type="button"
                  disabled={!canRun}
                  onClick={() => void executeMerge("workspace")}
                >
                  <FileOutput size={15} />
                  <span>{t("mergeRunWorkspace")}</span>
                </button>
                <button
                  id="mergeDownloadBtn"
                  className="primary-btn comp-run-btn"
                  type="button"
                  disabled={!canRun}
                  onClick={() => void executeMerge("download")}
                >
                  <Combine size={15} />
                  <span>{t("mergeRunDownload", { p: plan.totalOutputPages })}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
