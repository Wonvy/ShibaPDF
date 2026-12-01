import React, { useState } from "react";
import {
  BookOpen,
  ExternalLink,
  FolderCog,
  HardDrive,
  Monitor,
  Moon,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sun,
  Trash2,
  Wrench,
  X
} from "lucide-react";
import { isTauriDesktop } from "@/platform/files";
import { clearWorkspaceStorage } from "@/platform/storage";
import {
  useUiStore,
  type CompressPreset,
  type ExportImgDpi,
  type ExportImgFormat,
  type Lang,
  type ReaderPageTone,
  type ReaderRenderQuality,
  type StartupPillar,
  type ThemePreference
} from "@/store/useUiStore";

type SettingsTab = "general" | "reading" | "workspace" | "system";

function SettingRow({
  title,
  desc,
  children
}: {
  title: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-row">
      <div className="settings-row-info">
        <div className="settings-row-title">{title}</div>
        <div className="settings-row-desc">{desc}</div>
      </div>
      <div className="settings-row-ctrl">{children}</div>
    </div>
  );
}

function SettingSwitch({
  checked,
  ariaLabel,
  onChange
}: {
  checked: boolean;
  ariaLabel: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="switch-ctrl">
      <input
        type="checkbox"
        checked={checked}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-track" />
    </label>
  );
}

export function SettingsModal() {
  const {
    lang,
    themePreference,
    navSubLayout,
    defaultPillar,
    orgPreviewOpen,
    readerDefaultLayout,
    readerDefaultFit,
    readerRenderQuality,
    readerTextLayerEnabled,
    readerPageTone,
    autoFocusOnExternalOpen,
    autoSaveWorkspace,
    autoPreflightOnImport,
    defaultCompressPreset,
    defaultExportImgFormat,
    defaultExportImgDpi,
    autoCheckUpdate,
    settingsModalOpen,
    setSettingsModalOpen,
    setShellModalOpen,
    setThemePreference,
    setLang,
    setNavSubLayout,
    setDefaultPillar,
    setOrgPreviewOpen,
    setReaderDefaultLayout,
    setReaderDefaultFit,
    setReaderRenderQuality,
    setReaderTextLayerEnabled,
    setReaderPageTone,
    setAutoFocusOnExternalOpen,
    setAutoSaveWorkspace,
    setAutoPreflightOnImport,
    setDefaultCompressPreset,
    setDefaultExportImgFormat,
    setDefaultExportImgDpi,
    setAutoCheckUpdate,
    resetPanelWidths,
    resetAllSettings,
    pushToast,
    t
  } = useUiStore();

  const [tab, setTab] = useState<SettingsTab>("general");
  const [clearingCache, setClearingCache] = useState(false);

  if (!settingsModalOpen) return null;

  const inDesktop = isTauriDesktop();

  const handleClearCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    try {
      await clearWorkspaceStorage();
      pushToast(t("setClearCacheDone"), "success");
    } finally {
      setClearingCache(false);
    }
  };

  const handleResetWidths = () => {
    resetPanelWidths();
    pushToast(t("setResetLayoutDone"), "success");
  };

  const handleResetAll = () => {
    resetAllSettings();
    pushToast(t("setResetAllDone"), "success");
  };

  const handleOpenShellModal = () => {
    setSettingsModalOpen(false);
    setShellModalOpen(true);
  };

  const navItems: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: "general", label: t("settingsTabGeneral"), icon: <SlidersHorizontal size={14} /> },
    { id: "reading", label: t("settingsTabReading"), icon: <BookOpen size={14} /> },
    { id: "workspace", label: t("settingsTabWorkspace"), icon: <FolderCog size={14} /> },
    { id: "system", label: t("settingsTabSystem"), icon: <HardDrive size={14} /> }
  ];

  return (
    <div
      className="info-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setSettingsModalOpen(false);
      }}
    >
      <div
        className="info-modal-card settings-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={t("settingsModalTitle")}
      >
        <header className="info-modal-header settings-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Settings size={16} />
            <strong>{t("settingsModalTitle")}</strong>
          </div>
          <button
            type="button"
            className="ghost-btn icon-only-btn"
            aria-label={t("infoCloseBtn")}
            onClick={() => setSettingsModalOpen(false)}
          >
            <X size={15} />
          </button>
        </header>

        <div className="settings-modal-body">
          <aside className="settings-nav" role="tablist" aria-label={t("settingsModalTitle")}>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`settings-nav-btn${tab === item.id ? " active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </aside>

          <div className="settings-content" role="tabpanel">
            {tab === "general" && (
              <div className="settings-section">
                <div className="settings-group">
                  <SettingRow title={t("setThemeTitle")} desc={t("setThemeDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "system", label: t("setThemeSystem"), icon: <Monitor size={12} /> },
                          { id: "light", label: t("setThemeLight"), icon: <Sun size={12} /> },
                          { id: "dark", label: t("setThemeDark"), icon: <Moon size={12} /> },
                          { id: "paper", label: t("setThemePaper"), icon: <BookOpen size={12} /> }
                        ] as { id: ThemePreference; label: string; icon: React.ReactNode }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${themePreference === opt.id ? " active" : ""}`}
                          onClick={() => setThemePreference(opt.id)}
                        >
                          {opt.icon}
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setLangTitle")} desc={t("setLangDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "zh", label: "简体中文" },
                          { id: "en", label: "English" }
                        ] as { id: Lang; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${lang === opt.id ? " active" : ""}`}
                          onClick={() => setLang(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setNavLayoutTitle")} desc={t("setNavLayoutDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "list", label: t("setNavLayoutList") },
                          { id: "grid", label: t("setNavLayoutGrid") }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${navSubLayout === opt.id ? " active" : ""}`}
                          onClick={() => setNavSubLayout(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setStartupPillarTitle")} desc={t("setStartupPillarDesc")}>
                    <select
                      className="settings-select"
                      aria-label={t("setStartupPillarTitle")}
                      value={defaultPillar}
                      onChange={(e) => setDefaultPillar(e.target.value as StartupPillar)}
                    >
                      <option value="pages">{t("pillarPages")}</option>
                      <option value="read">{t("pillarRead")}</option>
                      <option value="merge">{t("pillarMerge")}</option>
                      <option value="prepress">{t("pillarPrepress")}</option>
                      <option value="convert">{t("pillarConvert")}</option>
                    </select>
                  </SettingRow>

                  <SettingRow title={t("setOrgPreviewTitle")} desc={t("setOrgPreviewDesc")}>
                    <SettingSwitch
                      checked={orgPreviewOpen}
                      ariaLabel={t("setOrgPreviewTitle")}
                      onChange={setOrgPreviewOpen}
                    />
                  </SettingRow>
                </div>
              </div>
            )}

            {tab === "reading" && (
              <div className="settings-section">
                <div className="settings-group">
                  <SettingRow title={t("setReaderLayoutTitle")} desc={t("setReaderLayoutDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "single", label: t("readSinglePage") },
                          { id: "scroll", label: t("readScrollPage") },
                          { id: "dual", label: t("readDualPage") }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${readerDefaultLayout === opt.id ? " active" : ""}`}
                          onClick={() => setReaderDefaultLayout(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setReaderFitTitle")} desc={t("setReaderFitDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "fit-width", label: t("readFitWidth") },
                          { id: "fit-page", label: t("readFitPage") },
                          { id: "custom", label: t("setReaderFitActual") }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${readerDefaultFit === opt.id ? " active" : ""}`}
                          onClick={() => setReaderDefaultFit(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setRenderQualityTitle")} desc={t("setRenderQualityDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "standard", label: t("setQualityStandard") },
                          { id: "high", label: t("setQualityHigh") },
                          { id: "ultra", label: t("setQualityUltra") }
                        ] as { id: ReaderRenderQuality; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${readerRenderQuality === opt.id ? " active" : ""}`}
                          onClick={() => setReaderRenderQuality(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setPageToneTitle")} desc={t("setPageToneDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "original", label: t("readToneOriginal") },
                          { id: "warm", label: t("readToneWarm") },
                          { id: "night", label: t("readToneNight") }
                        ] as { id: ReaderPageTone; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${readerPageTone === opt.id ? " active" : ""}`}
                          onClick={() => setReaderPageTone(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setTextLayerTitle")} desc={t("setTextLayerDesc")}>
                    <SettingSwitch
                      checked={readerTextLayerEnabled}
                      ariaLabel={t("setTextLayerTitle")}
                      onChange={setReaderTextLayerEnabled}
                    />
                  </SettingRow>

                  <SettingRow title={t("setExtFocusTitle")} desc={t("setExtFocusDesc")}>
                    <SettingSwitch
                      checked={autoFocusOnExternalOpen}
                      ariaLabel={t("setExtFocusTitle")}
                      onChange={setAutoFocusOnExternalOpen}
                    />
                  </SettingRow>
                </div>
              </div>
            )}

            {tab === "workspace" && (
              <div className="settings-section">
                <div className="settings-group">
                  <SettingRow title={t("setAutoSaveTitle")} desc={t("setAutoSaveDesc")}>
                    <SettingSwitch
                      checked={autoSaveWorkspace}
                      ariaLabel={t("setAutoSaveTitle")}
                      onChange={setAutoSaveWorkspace}
                    />
                  </SettingRow>

                  <SettingRow title={t("setAutoPreflightTitle")} desc={t("setAutoPreflightDesc")}>
                    <SettingSwitch
                      checked={autoPreflightOnImport}
                      ariaLabel={t("setAutoPreflightTitle")}
                      onChange={setAutoPreflightOnImport}
                    />
                  </SettingRow>

                  <SettingRow title={t("setCompressPresetTitle")} desc={t("setCompressPresetDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "high", label: t("setCompressHigh") },
                          { id: "balanced", label: t("setCompressBalanced") },
                          { id: "max", label: t("setCompressMax") }
                        ] as { id: CompressPreset; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${defaultCompressPreset === opt.id ? " active" : ""}`}
                          onClick={() => setDefaultCompressPreset(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setExportFmtTitle")} desc={t("setExportFmtDesc")}>
                    <div className="soft-pills">
                      {(
                        [
                          { id: "png", label: "PNG" },
                          { id: "jpg", label: "JPG" }
                        ] as { id: ExportImgFormat; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`soft-pill${defaultExportImgFormat === opt.id ? " active" : ""}`}
                          onClick={() => setDefaultExportImgFormat(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow title={t("setExportDpiTitle")} desc={t("setExportDpiDesc")}>
                    <div className="soft-pills">
                      {([150, 220, 300, 600] as ExportImgDpi[]).map((dpi) => (
                        <button
                          key={dpi}
                          type="button"
                          className={`soft-pill${defaultExportImgDpi === dpi ? " active" : ""}`}
                          onClick={() => setDefaultExportImgDpi(dpi)}
                        >
                          {dpi} DPI
                        </button>
                      ))}
                    </div>
                  </SettingRow>
                </div>
              </div>
            )}

            {tab === "system" && (
              <div className="settings-section">
                <div className="settings-group">
                  {inDesktop && (
                    <>
                      <SettingRow title={t("setAutoUpdateTitle")} desc={t("setAutoUpdateDesc")}>
                        <SettingSwitch
                          checked={autoCheckUpdate}
                          ariaLabel={t("setAutoUpdateTitle")}
                          onChange={setAutoCheckUpdate}
                        />
                      </SettingRow>

                      <SettingRow title={t("setShellTitle")} desc={t("setShellDesc")}>
                        <button type="button" className="ghost-btn" onClick={handleOpenShellModal}>
                          <Wrench size={13} />
                          <span>{t("setShellOpenBtn")}</span>
                        </button>
                      </SettingRow>
                    </>
                  )}

                  <SettingRow title={t("setResetLayoutTitle")} desc={t("setResetLayoutDesc")}>
                    <button type="button" className="ghost-btn" onClick={handleResetWidths}>
                      <RotateCcw size={13} />
                      <span>{t("setResetLayoutBtn")}</span>
                    </button>
                  </SettingRow>

                  <SettingRow title={t("setClearCacheTitle")} desc={t("setClearCacheDesc")}>
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={clearingCache}
                      onClick={() => void handleClearCache()}
                    >
                      <Trash2 size={13} />
                      <span>{t("setClearCacheBtn")}</span>
                    </button>
                  </SettingRow>

                  <SettingRow title={t("setResetAllTitle")} desc={t("setResetAllDesc")}>
                    <button type="button" className="ghost-btn" onClick={handleResetAll}>
                      <RotateCcw size={13} />
                      <span>{t("setResetAllBtn")}</span>
                    </button>
                  </SettingRow>
                </div>

                <div className="settings-group" style={{ marginTop: 12 }}>
                  <div className="settings-section-title">{t("setShortcutsTitle")}</div>
                  <div className="settings-shortcut-list">
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutPageTurn")}</span>
                      <kbd className="settings-kbd">← / →</kbd>
                    </div>
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutFullscreen")}</span>
                      <kbd className="settings-kbd">F11 / F</kbd>
                    </div>
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutSearch")}</span>
                      <kbd className="settings-kbd">Ctrl + F</kbd>
                    </div>
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutSettings")}</span>
                      <kbd className="settings-kbd">Ctrl + ,</kbd>
                    </div>
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutInfo")}</span>
                      <kbd className="settings-kbd">Ctrl + D</kbd>
                    </div>
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutUndo")}</span>
                      <kbd className="settings-kbd">Ctrl + Z / Y</kbd>
                    </div>
                    <div className="settings-shortcut-item">
                      <span>{t("setShortcutFlipbook")}</span>
                      <kbd className="settings-kbd">F5</kbd>
                    </div>
                  </div>
                </div>

                <div className="settings-group" style={{ marginTop: 12 }}>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-title">
                        {t("setAboutTitle")} <span className="version-pill">v{__APP_VERSION__}</span>
                      </div>
                      <div className="settings-row-desc">{t("setAboutDesc")}</div>
                    </div>
                    <div className="settings-row-ctrl">
                      <a
                        className="ghost-btn"
                        href="https://github.com/Wonvy/ShibaPDF"
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ textDecoration: "none" }}
                      >
                        <ExternalLink size={13} />
                        <span>GitHub</span>
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
