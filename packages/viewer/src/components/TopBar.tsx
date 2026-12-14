import React, { useEffect, useRef, useState } from "react";
import { RadioGroup } from "radix-ui";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Download,
  GitCompareArrows,
  Languages,
  List,
  Menu,
  Monitor,
  Moon,
  Search,
  Settings,
  Smartphone,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import type { SiteIndex, SiteSnapshot, SiteVolume, VolumeId } from "../types";
import { useI18n } from "../lib/i18n";
import { formatCacheBytes, useOfflineSnapshot, usePwaInstall } from "../lib/pwa";
import type { ReaderSettings, ReadingLang, UiLang } from "../lib/settings";
import { useScrollProgress } from "../lib/scroll";
import type { TocSection } from "./Navigation";
import { VersionPicker } from "./VersionPicker";
import { IconButton, Kbd, Popover, RiscvLogo, Segmented, Switch, cx } from "./ui";

export interface CompareBarModel {
  base: SiteSnapshot;
  target: SiteSnapshot;
  stats: { added: number; modified: number; moved: number; deleted: number };
  changesOnly: boolean;
  onSelectBase: (s: SiteSnapshot) => void;
  onSelectTarget: (s: SiteSnapshot) => void;
  onToggleChangesOnly: (v: boolean) => void;
  onExit: () => void;
}

interface TopBarProps {
  index: SiteIndex;
  snapshot: SiteSnapshot;
  volumes: SiteVolume[];
  activeVolumeId?: VolumeId;
  chapterId?: string;
  sections?: TocSection[];
  activeSectionId?: string | null;
  sectionHref?: (id: string) => string;
  homeHref: string;
  manualHref: string;
  referenceHref: string;
  architecturePicker?: React.ReactNode;
  hideVersion?: boolean;
  demoMode: boolean;
  settings: ReaderSettings;
  onUpdateSettings: <K extends keyof ReaderSettings>(k: K, v: ReaderSettings[K]) => void;
  onSelectSnapshot: (s: SiteSnapshot) => void;
  canCompare: boolean;
  compare: CompareBarModel | null;
  onStartCompare: () => void;
  onOpenSearch: () => void;
  onOpenMobileNav: () => void;
}

const READING_MODE_GRAPHICS: Record<ReadingLang, React.ReactNode> = {
  zh: <span className="text-[13px] leading-4 font-semibold">中</span>,
  parallel: (
    <svg viewBox="0 0 22 14" aria-hidden="true" className="h-3.5 w-[22px]">
      <rect x="1" y="2" width="8" height="2" rx="1" fill="currentColor" />
      <rect x="1" y="6" width="6.5" height="2" rx="1" fill="currentColor" />
      <rect x="1" y="10" width="7.5" height="2" rx="1" fill="currentColor" />
      <rect x="10.5" y="1" width="1" height="12" rx="0.5" fill="currentColor" opacity="0.22" />
      <rect x="13" y="2" width="8" height="2" rx="1" fill="currentColor" opacity="0.45" />
      <rect x="13" y="6" width="6.5" height="2" rx="1" fill="currentColor" opacity="0.45" />
      <rect x="13" y="10" width="7.5" height="2" rx="1" fill="currentColor" opacity="0.45" />
    </svg>
  ),
  interleave: (
    <svg viewBox="0 0 22 14" aria-hidden="true" className="h-3.5 w-[22px]">
      <rect x="2" y="1.5" width="18" height="2" rx="1" fill="currentColor" />
      <rect x="2" y="4.75" width="14" height="1.75" rx="0.875" fill="currentColor" opacity="0.42" />
      <rect x="2" y="8.5" width="16" height="2" rx="1" fill="currentColor" />
      <rect x="2" y="11.75" width="12.5" height="1.75" rx="0.875" fill="currentColor" opacity="0.42" />
    </svg>
  ),
  en: <span className="font-mono text-[12px] leading-4 font-semibold">EN</span>,
};

const SettingsPanel: React.FC<{
  settings: ReaderSettings;
  update: TopBarProps["onUpdateSettings"];
  index: SiteIndex;
  snapshot: SiteSnapshot;
  volumes: SiteVolume[];
  demoMode: boolean;
}> = ({ settings, update, index, snapshot, volumes, demoMode }) => {
  const { t } = useI18n();
  const { canInstall, promptInstall } = usePwaInstall();
  const offline = useOfflineSnapshot(index, snapshot, volumes, demoMode);
  const [confirmClear, setConfirmClear] = useState(false);
  const showPwaFooter = canInstall || offline.supported;

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const progressPct =
    offline.progress.total > 0
      ? Math.min(100, Math.round((offline.progress.done / offline.progress.total) * 100))
      : 0;

  const renderCacheActions = () => (
    <div className="flex shrink-0 items-center gap-1.5">
      {offline.stats.otherBytes > 0 && (
        <button
          type="button"
          disabled={offline.busyAction !== null}
          onClick={() => {
            setConfirmClear(false);
            void offline.pruneOthers();
          }}
          title={t.settings.offlinePruneTitle(formatCacheBytes(offline.stats.otherBytes))}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] px-2 text-[12px] text-[var(--fg-muted)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)] disabled:opacity-50"
        >
          <span>{offline.busyAction === "pruning" ? t.settings.offlinePruning : t.settings.offlinePrune}</span>
        </button>
      )}
      <button
        type="button"
        disabled={offline.busyAction !== null}
        onClick={() => {
          if (!confirmClear) {
            setConfirmClear(true);
            return;
          }
          setConfirmClear(false);
          void offline.clearAll();
        }}
        title={t.settings.offlineClearAllTitle}
        className={cx(
          "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-[12px] transition-colors disabled:opacity-50",
          confirmClear
            ? "border-[var(--del-line)] bg-[var(--del-bg)] font-medium text-[var(--del-line)]"
            : "border-[var(--line)] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]",
        )}
      >
        <Trash2 className="h-3 w-3 shrink-0" />
        <span>
          {offline.busyAction === "clearing"
            ? t.settings.offlineClearing
            : confirmClear
              ? t.settings.offlineConfirmClear
              : t.settings.offlineClear}
        </span>
      </button>
    </div>
  );

  return (
    <div className="w-full space-y-3.5 px-4 pt-3 pb-2 sm:w-[21.5rem] sm:p-4">
      {/* --------------------------------------------------- reading mode */}
      <div className="space-y-1.5">
        <div className="text-[11.5px] font-medium text-[var(--fg-faint)]">{t.settings.readingModeLabel}</div>
        <RadioGroup.Root
          value={settings.lang}
          onValueChange={(v) => update("lang", v as ReadingLang)}
          aria-label={t.settings.readingModeLabel}
          className="grid grid-cols-4 gap-1.5"
        >
          {(["zh", "parallel", "interleave", "en"] as const).map((value) => {
            const active = settings.lang === value;
            const meta = t.settings.readingModes[value];
            return (
              <RadioGroup.Item
                key={value}
                value={value}
                title={meta.title}
                className={cx(
                  "flex min-h-[3.25rem] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-[12px] transition-colors",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent-fg)]"
                    : "border-[var(--line)] bg-[var(--bg-subtle)]/50 text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]",
                )}
              >
                <span className="flex h-4 items-center justify-center">{READING_MODE_GRAPHICS[value]}</span>
                <span className="leading-none">{meta.label}</span>
              </RadioGroup.Item>
            );
          })}
        </RadioGroup.Root>
      </div>

      {/* -------------------------------------------- appearance & sizing */}
      <div className="space-y-2 border-t border-[var(--line)] pt-3">
        <div className="flex items-center gap-3">
          <span className="w-16 shrink-0 text-[13px] text-[var(--fg-muted)]">{t.settings.uiLanguageLabel}</span>
          <Segmented<UiLang>
            ariaLabel={t.settings.uiLanguageAria}
            className="min-w-0 flex-1"
            value={settings.uiLang}
            onChange={(v) => update("uiLang", v)}
            options={[
              {
                value: "system",
                title: t.settings.uiLanguageOptions.system.title,
                label: t.settings.uiLanguageOptions.system.label,
              },
              {
                value: "zh",
                label: t.settings.uiLanguageOptions.zh.label,
              },
              {
                value: "en",
                label: t.settings.uiLanguageOptions.en.label,
              },
            ]}
          />
        </div>

        <div className="flex items-center gap-3">
          <span className="w-16 shrink-0 text-[13px] text-[var(--fg-muted)]">{t.settings.themeLabel}</span>
          <Segmented
            ariaLabel={t.settings.themeAria}
            className="min-w-0 flex-1"
            value={settings.theme}
            onChange={(v) => update("theme", v)}
            options={[
              {
                value: "system",
                title: t.settings.themes.system.title,
                label: (
                  <span className="inline-flex items-center justify-center gap-1">
                    <Monitor className="h-3.5 w-3.5" />
                    <span>{t.settings.themes.system.label}</span>
                  </span>
                ),
              },
              {
                value: "light",
                label: (
                  <span className="inline-flex items-center justify-center gap-1">
                    <Sun className="h-3.5 w-3.5" />
                    <span>{t.settings.themes.light.label}</span>
                  </span>
                ),
              },
              {
                value: "dark",
                label: (
                  <span className="inline-flex items-center justify-center gap-1">
                    <Moon className="h-3.5 w-3.5" />
                    <span>{t.settings.themes.dark.label}</span>
                  </span>
                ),
              },
            ]}
          />
        </div>

        <div className="flex items-center gap-3">
          <span className="w-16 shrink-0 text-[13px] text-[var(--fg-muted)]">{t.settings.fontSizeLabel}</span>
          <Segmented
            ariaLabel={t.settings.fontSizeAria}
            className="min-w-0 flex-1"
            value={settings.fontSize}
            onChange={(v) => update("fontSize", v)}
            options={[
              { value: "sm", label: t.settings.fontSizes.sm },
              { value: "md", label: t.settings.fontSizes.md },
              { value: "lg", label: t.settings.fontSizes.lg },
            ]}
          />
        </div>
      </div>

      {/* --------------------------------------------------- reading aids */}
      <div className="border-t border-[var(--line)] pt-2">
        <Switch
          checked={settings.showStatus}
          onChange={(v) => update("showStatus", v)}
          label={t.settings.showStatusLabel}
          hint={
            settings.lang === "en"
              ? t.settings.showStatusHintEn
              : t.settings.showStatusHintActive
          }
        />
        <Switch
          checked={settings.tapToReveal}
          onChange={(v) => update("tapToReveal", v)}
          label={t.settings.tapToRevealLabel}
          hint={
            settings.lang === "zh" || settings.lang === "en"
              ? t.settings.tapToRevealHintSingle
              : t.settings.tapToRevealHintBilingual
          }
        />
        <Switch
          checked={settings.showAnchors}
          onChange={(v) => update("showAnchors", v)}
          label={t.settings.showAnchorsLabel}
          hint={t.settings.showAnchorsHint}
        />
      </div>

      {/* ------------------------------------------------- offline & app */}
      {showPwaFooter && (
        <div className="space-y-2.5 border-t border-[var(--line)] pt-3">
          {offline.supported && (
            <>
              {offline.status === "caching" ? (
                <div className="space-y-1.5 rounded-xl bg-[var(--bg-subtle)]/70 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="font-medium text-[var(--fg)]">{t.settings.offlineCachingTitle}</span>
                    <span className="inline-flex items-center gap-2">
                      <span className="font-mono text-[11.5px] tabular-nums text-[var(--fg-muted)]">
                        {offline.progress.done}/{offline.progress.total}
                      </span>
                      <button
                        type="button"
                        onClick={offline.cancelDownload}
                        className="cursor-pointer text-[12px] text-[var(--accent-fg)] hover:underline"
                      >
                        {t.common.cancel}
                      </button>
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              ) : offline.status === "cached" ? (
                <div className="flex items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--fg)]">
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--add-line)]" />
                      <span className="truncate">{t.settings.offlineReadyTitle}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-[var(--fg-faint)]">
                      {t.settings.offlineUsageBase(formatCacheBytes(offline.stats.totalBytes))}
                      {offline.stats.otherBytes > 0
                        ? t.settings.offlineUsageWithOthers(formatCacheBytes(offline.stats.otherBytes))
                        : t.settings.offlineUsageFull}
                    </div>
                  </div>
                  {renderCacheActions()}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-[13px] text-[var(--fg)]">{t.settings.offlineReadingTitle}</div>
                      <div
                        className={cx(
                          "mt-0.5 truncate text-[11.5px]",
                          offline.status === "error"
                            ? "text-[var(--del-line)]"
                            : "text-[var(--fg-faint)]",
                        )}
                      >
                        {offline.status === "checking"
                          ? t.settings.offlineStatusChecking
                          : offline.status === "error"
                            ? t.settings.offlineStatusError
                            : offline.stats.hasContent
                              ? t.settings.offlineStatusPartial(formatCacheBytes(offline.stats.totalBytes))
                              : t.settings.offlineStatusIdle}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={offline.status === "checking" || offline.busyAction !== null}
                      onClick={() => {
                        setConfirmClear(false);
                        void offline.download();
                      }}
                      className="inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)]/70 px-2.5 text-[12.5px] font-medium text-[var(--fg)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-subtle)] disabled:cursor-default disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5 shrink-0 text-[var(--fg-muted)]" />
                      <span>{offline.status === "error" ? t.common.retry : t.settings.offlineCacheCurrent}</span>
                    </button>
                  </div>
                  {offline.stats.hasContent && (
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-subtle)]/55 px-2.5 py-1.5 text-[11.5px] text-[var(--fg-faint)]">
                      <span className="truncate">
                        {offline.stats.otherBytes > 0
                          ? t.settings.offlineOtherData(formatCacheBytes(offline.stats.otherBytes))
                          : t.settings.offlineClearVisitedHint}
                      </span>
                      {renderCacheActions()}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {canInstall && (
            <div className="flex items-center justify-between gap-2.5">
              <div className="min-w-0">
                <div className="text-[13px] text-[var(--fg)]">{t.settings.installTitle}</div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--fg-faint)]">
                  {t.settings.installSubtitle}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void promptInstall()}
                className="inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 text-[12.5px] font-medium text-[var(--accent-fg)] transition-opacity hover:opacity-90 active:opacity-80"
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" />
                <span>{t.settings.installButton}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const MobileSectionList: React.FC<{
  sections: TocSection[];
  activeId: string | null;
  sectionHref: (id: string) => string;
  onPick: () => void;
}> = ({ sections, activeId, sectionHref, onPick }) => {
  const { t } = useI18n();
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>("[data-mobile-toc-active]");
    activeEl?.scrollIntoView({ block: "center" });
  }, []);

  return (
    <div className="flex max-h-[min(28rem,calc(100dvh-9rem))] min-h-0 flex-1 flex-col">
      <ul
        ref={listRef}
        className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
      >
        {sections.map((s) => {
          const active = s.id === activeId;
          return (
            <li key={s.id}>
              <a
                href={sectionHref(s.id)}
                onClick={onPick}
                data-mobile-toc-active={active ? "" : undefined}
                className={cx(
                  "block rounded-lg py-2 pr-3 text-[13.5px] leading-snug transition-colors sm:py-1.5 sm:text-[13px]",
                  s.level === 2 ? "pl-3" : s.level === 3 ? "pl-6" : "pl-9",
                  active
                    ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-fg)]"
                    : "text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]",
                )}
              >
                {s.sectnum && (
                  <span className="mr-1.5 tabular-nums opacity-80">
                    {s.sectnum}
                  </span>
                )}
                {s.title}
              </a>
            </li>
          );
        })}
      </ul>
      <div className="border-t border-[var(--line)] px-3 py-1.5">
        <button
          type="button"
          onClick={() => {
            onPick();
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]"
        >
          <ArrowUp className="h-3.5 w-3.5" /> {t.topBar.backToTop}
        </button>
      </div>
    </div>
  );
};

export const TopBar: React.FC<TopBarProps> = ({
  index,
  snapshot,
  volumes,
  activeVolumeId,
  chapterId,
  sections = [],
  activeSectionId = null,
  sectionHref,
  homeHref,
  manualHref,
  referenceHref,
  architecturePicker,
  hideVersion,
  demoMode,
  settings,
  onUpdateSettings,
  onSelectSnapshot,
  canCompare,
  compare,
  onStartCompare,
  onOpenSearch,
  onOpenMobileNav,
}) => {
  const { locale, t } = useI18n();
  const progress = useScrollProgress();
  const activeSection = sections.find((s) => s.id === activeSectionId);
  const showSectionBar = Boolean(chapterId && sections.length > 0 && sectionHref && !compare);

  return (
    <header
      id="site-header"
      className="sticky top-0 z-40 border-b border-[var(--line)] bg-[color-mix(in_srgb,var(--bg)_88%,transparent)] pt-[env(safe-area-inset-top)] backdrop-blur-md"
    >
      <div className="flex h-[var(--header-h)] items-center gap-0.5 pl-[max(0.25rem,env(safe-area-inset-left))] pr-[max(0.25rem,env(safe-area-inset-right))] sm:gap-2 sm:pl-[max(1rem,env(safe-area-inset-left))] sm:pr-[max(1rem,env(safe-area-inset-right))]">
        <IconButton className="lg:hidden" onClick={onOpenMobileNav} aria-label={t.topBar.openNav}>
          <Menu className="h-4.5 w-4.5" />
        </IconButton>

        <a href={homeHref} aria-label={t.common.siteTitle} className="mr-2 hidden shrink-0 items-center gap-2 min-[390px]:flex">
          <RiscvLogo className="h-7 w-7" />
          <span className="hidden text-[14px] font-semibold lg:block">{t.common.siteTitle}</span>
          {demoMode && (
            <span className="hidden rounded bg-[var(--mod-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--mod-line)] lg:inline">
              {t.common.demoBadge}
            </span>
          )}
        </a>

        <nav aria-label={t.topBar.mainNavAria} className="flex h-full shrink-0 items-stretch gap-3 sm:ml-3 sm:gap-5">
          {[
            { key: "manual", title: t.topBar.navManual, href: manualHref, active: !architecturePicker },
            { key: "reference", title: t.topBar.navReference, href: referenceHref, active: !!architecturePicker },
          ].map(({ key, title, href, active }) => (
            <a
              key={key}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cx(
                "flex items-center border-b-2 pt-0.5 text-[13px] transition-colors sm:text-sm",
                active
                  ? "border-[var(--accent)] font-semibold text-[var(--accent-fg)]"
                  : "border-transparent text-[var(--fg-muted)] hover:text-[var(--fg)]",
              )}
            >
              {title}
            </a>
          ))}
        </nav>
        <div className="flex-1" />

        <button
          type="button"
          onClick={onOpenSearch}
          className="hidden h-8 min-w-24 w-40 cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--fg-faint)] transition-colors hover:border-[var(--line-strong)] md:flex xl:w-60"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="flex-1 text-left">{t.topBar.searchPlaceholder}</span>
          <Kbd>⌘K</Kbd>
        </button>
        <IconButton className="md:hidden" onClick={onOpenSearch} aria-label={t.topBar.searchAria}>
          <Search className="h-4 w-4" />
        </IconButton>

        {architecturePicker}
        {!compare && !hideVersion && (
          <VersionPicker
            index={index}
            value={snapshot}
            onSelect={onSelectSnapshot}
            volumeId={activeVolumeId}
            chapterId={chapterId}
          />
        )}

        {canCompare && !compare && (
          <IconButton onClick={onStartCompare} title={t.topBar.compareTitle} aria-label={t.topBar.compareTitle}>
            <GitCompareArrows className="h-4 w-4" />
            <span className="hidden xl:inline">{t.topBar.compareButton}</span>
          </IconButton>
        )}

        <IconButton
          className="hidden sm:inline-flex"
          onClick={() => onUpdateSettings("uiLang", locale === "zh" ? "en" : "zh")}
          title={t.topBar.toggleLanguageTitle}
          aria-label={t.topBar.toggleLanguageAria}
        >
          <Languages className="h-4 w-4" />
        </IconButton>

        <Popover
          align="right"
          ariaLabel={t.topBar.settingsAria}
          mobileTitle={t.topBar.settingsTitle}
          panelClassName="w-full sm:w-[21.5rem]"
          trigger={({ open, toggle }) => (
            <IconButton onClick={toggle} active={open} title={t.topBar.settingsTitle} aria-label={t.topBar.settingsAria}>
              <Settings className="h-4 w-4" />
            </IconButton>
          )}
        >
          {() => (
            <SettingsPanel
              settings={settings}
              update={onUpdateSettings}
              index={index}
              snapshot={snapshot}
              volumes={volumes}
              demoMode={demoMode}
            />
          )}
        </Popover>
      </div>

      {showSectionBar && sectionHref && (
        <div
          className={cx(
            "flex h-9 items-center justify-between gap-2 border-t border-[var(--line)] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] text-[12.5px] sm:pl-[max(1rem,env(safe-area-inset-left))] sm:pr-[max(1rem,env(safe-area-inset-right))]",
            settings.lang === "parallel" ? "2xl:hidden" : "xl:hidden",
          )}
        >
          <Popover
            align="left"
            ariaLabel={t.topBar.tocPopoverAria}
            mobileTitle={t.topBar.tocMobileTitle}
            className="min-w-0 flex-1"
            panelClassName="w-[22rem]"
            trigger={({ open, toggle }) => (
              <button
                type="button"
                onClick={toggle}
                aria-expanded={open}
                className="flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left transition-colors hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-subtle)]"
              >
                <List className="h-3.5 w-3.5 shrink-0 text-[var(--fg-faint)]" />
                <span className="truncate text-[var(--fg-muted)]">
                  {activeSection ? (
                    <>
                      {activeSection.sectnum && (
                        <span className="mr-1.5 tabular-nums">
                          {activeSection.sectnum}
                        </span>
                      )}
                      {activeSection.title}
                    </>
                  ) : (
                    t.topBar.tocPlaceholder
                  )}
                </span>
                <ChevronDown
                  className={cx(
                    "h-3.5 w-3.5 shrink-0 text-[var(--fg-faint)] transition-transform",
                    open && "rotate-180",
                  )}
                />
              </button>
            )}
          >
            {(close) => (
              <MobileSectionList
                sections={sections}
                activeId={activeSectionId}
                sectionHref={sectionHref}
                onPick={close}
              />
            )}
          </Popover>

          {progress > 0.04 && (
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              aria-label={t.topBar.backToTop}
              title={t.topBar.backToTop}
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--fg-faint)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {compare && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-[var(--line)] py-1.5 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] text-[12.5px] sm:gap-x-3.5 sm:pl-[max(1rem,env(safe-area-inset-left))] sm:pr-[max(1rem,env(safe-area-inset-right))] sm:text-[13px]">
          <span className="inline-flex min-w-0 items-center gap-1">
            <GitCompareArrows className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <VersionPicker
              variant="inline"
              align="left"
              index={index}
              value={compare.base}
              onSelect={compare.onSelectBase}
              volumeId={activeVolumeId}
              chapterId={chapterId}
            />
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--fg-faint)]" />
            <VersionPicker
              variant="inline"
              align="left"
              index={index}
              value={compare.target}
              onSelect={compare.onSelectTarget}
              volumeId={activeVolumeId}
              chapterId={chapterId}
            />
          </span>
          <span className="inline-flex gap-2 font-mono text-[12px] sm:gap-2.5">
            <span className="text-[var(--add-line)]">+{compare.stats.added}</span>
            <span className="text-[var(--mod-line)]">~{compare.stats.modified}</span>
            <span className="text-[var(--move-line)]">⇄{compare.stats.moved}</span>
            <span className="text-[var(--del-line)]">−{compare.stats.deleted}</span>
          </span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 py-0.5 text-[var(--fg-muted)]">
            <input
              type="checkbox"
              checked={compare.changesOnly}
              onChange={(e) => compare.onToggleChangesOnly(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)] sm:h-3.5 sm:w-3.5"
            />
            {t.topBar.changesOnly}
          </label>
          <div className="flex-1" />
          <IconButton
            onClick={compare.onExit}
            aria-label={t.topBar.exitCompare}
            title={t.topBar.exitCompare}
            className="h-7 min-w-7 px-1.5"
          >
            <X className="h-4 w-4" />
          </IconButton>
        </div>
      )}

      <div
        className="absolute bottom-[-1px] left-0 h-[2px] bg-[var(--accent)] transition-[width] duration-75"
        style={{ width: `${progress * 100}%`, opacity: progress > 0.002 ? 0.7 : 0 }}
      />
    </header>
  );
};
