import React, { useEffect, useRef, useState } from "react";
import { RadioGroup } from "radix-ui";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Download,
  GitCompareArrows,
  List,
  Menu,
  Monitor,
  Moon,
  Search,
  Settings,
  Smartphone,
  Sun,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { SiteIndex, SiteSnapshot, SiteVolume, VolumeId } from "../types";
import { formatCacheBytes, useOfflineSnapshot, usePwaInstall } from "../lib/pwa";
import type { ReaderSettings, ReadingLang } from "../lib/settings";
import { shortVolumeLabel } from "../lib/snapshots";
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
  toolsHref: string;
  isToolsPage?: boolean;
  demoMode: boolean;
  settings: ReaderSettings;
  onUpdateSettings: <K extends keyof ReaderSettings>(k: K, v: ReaderSettings[K]) => void;
  onSelectVolume: (v: VolumeId) => void;
  onSelectSnapshot: (s: SiteSnapshot) => void;
  canCompare: boolean;
  compare: CompareBarModel | null;
  onStartCompare: () => void;
  onOpenSearch: () => void;
  onOpenMobileNav: () => void;
}

const READING_MODES: Array<{
  value: ReadingLang;
  label: string;
  title: string;
  graphic: React.ReactNode;
}> = [
  {
    value: "zh",
    label: "中文",
    title: "中文译文为主",
    graphic: <span className="text-[13px] leading-4 font-semibold">中</span>,
  },
  {
    value: "parallel",
    label: "双栏",
    title: "左右双栏对照（窄屏自动上下排列）",
    graphic: (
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
  },
  {
    value: "interleave",
    label: "逐段",
    title: "中上英下逐段对照",
    graphic: (
      <svg viewBox="0 0 22 14" aria-hidden="true" className="h-3.5 w-[22px]">
        <rect x="2" y="1.5" width="18" height="2" rx="1" fill="currentColor" />
        <rect x="2" y="4.75" width="14" height="1.75" rx="0.875" fill="currentColor" opacity="0.42" />
        <rect x="2" y="8.5" width="16" height="2" rx="1" fill="currentColor" />
        <rect x="2" y="11.75" width="12.5" height="1.75" rx="0.875" fill="currentColor" opacity="0.42" />
      </svg>
    ),
  },
  {
    value: "en",
    label: "English",
    title: "英文原文",
    graphic: <span className="font-mono text-[12px] leading-4 font-semibold">EN</span>,
  },
];

const SettingsPanel: React.FC<{
  settings: ReaderSettings;
  update: TopBarProps["onUpdateSettings"];
  index: SiteIndex;
  snapshot: SiteSnapshot;
  volumes: SiteVolume[];
  demoMode: boolean;
}> = ({ settings, update, index, snapshot, volumes, demoMode }) => {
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
          title={`移除其他版本的离线数据（约释放 ${formatCacheBytes(offline.stats.otherBytes)}），保留当前版本与阅读设置`}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] px-2 text-[12px] text-[var(--fg-muted)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)] disabled:opacity-50"
        >
          <span>{offline.busyAction === "pruning" ? "清理中…" : "清理旧版"}</span>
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
        title="清空全部离线缓存（保留阅读偏好设置）"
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
            ? "清空中…"
            : confirmClear
              ? "确认清空"
              : "清空"}
        </span>
      </button>
    </div>
  );

  return (
    <div className="w-full space-y-3.5 px-4 pt-3 pb-2 sm:w-[21.5rem] sm:p-4">
      {/* --------------------------------------------------- reading mode */}
      <div className="space-y-1.5">
        <div className="text-[11.5px] font-medium text-[var(--fg-faint)]">阅读模式</div>
        <RadioGroup.Root
          value={settings.lang}
          onValueChange={(v) => update("lang", v as ReadingLang)}
          aria-label="阅读模式"
          className="grid grid-cols-4 gap-1.5"
        >
          {READING_MODES.map((m) => {
            const active = settings.lang === m.value;
            return (
              <RadioGroup.Item
                key={m.value}
                value={m.value}
                title={m.title}
                className={cx(
                  "flex min-h-[3.25rem] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-[12px] transition-colors",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent-fg)]"
                    : "border-[var(--line)] bg-[var(--bg-subtle)]/50 text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]",
                )}
              >
                <span className="flex h-4 items-center justify-center">{m.graphic}</span>
                <span className="leading-none">{m.label}</span>
              </RadioGroup.Item>
            );
          })}
        </RadioGroup.Root>
      </div>

      {/* -------------------------------------------- appearance & sizing */}
      <div className="space-y-2 border-t border-[var(--line)] pt-3">
        <div className="flex items-center gap-3">
          <span className="w-9 shrink-0 text-[13px] text-[var(--fg-muted)]">外观</span>
          <Segmented
            ariaLabel="外观"
            className="min-w-0 flex-1"
            value={settings.theme}
            onChange={(v) => update("theme", v)}
            options={[
              {
                value: "system",
                title: "跟随系统深浅色",
                label: (
                  <span className="inline-flex items-center justify-center gap-1">
                    <Monitor className="h-3.5 w-3.5" />
                    <span>系统</span>
                  </span>
                ),
              },
              {
                value: "light",
                label: (
                  <span className="inline-flex items-center justify-center gap-1">
                    <Sun className="h-3.5 w-3.5" />
                    <span>浅色</span>
                  </span>
                ),
              },
              {
                value: "dark",
                label: (
                  <span className="inline-flex items-center justify-center gap-1">
                    <Moon className="h-3.5 w-3.5" />
                    <span>深色</span>
                  </span>
                ),
              },
            ]}
          />
        </div>

        <div className="flex items-center gap-3">
          <span className="w-9 shrink-0 text-[13px] text-[var(--fg-muted)]">字号</span>
          <Segmented
            ariaLabel="字号"
            className="min-w-0 flex-1"
            value={settings.fontSize}
            onChange={(v) => update("fontSize", v)}
            options={[
              { value: "sm", label: "小" },
              { value: "md", label: "标准" },
              { value: "lg", label: "大" },
            ]}
          />
        </div>
      </div>

      {/* --------------------------------------------------- reading aids */}
      <div className="border-t border-[var(--line)] pt-2">
        <Switch
          checked={settings.showStatus}
          onChange={(v) => update("showStatus", v)}
          label="标记机翻段落"
          hint={
            settings.lang === "en"
              ? "仅在包含中文译文的模式下生效"
              : "在左侧边栏用虚线标出尚未人工审校的译文"
          }
        />
        <Switch
          checked={settings.tapToReveal}
          onChange={(v) => update("tapToReveal", v)}
          label="点按段落展开对照"
          hint={
            settings.lang === "zh" || settings.lang === "en"
              ? "点击正文段落查看另一语言与段落工具"
              : "触屏下点击段落展开快捷操作栏"
          }
        />
        <Switch
          checked={settings.showAnchors}
          onChange={(v) => update("showAnchors", v)}
          label="显示规范锚点"
          hint="在段落旁常驻显示 #anchor 标识"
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
                    <span className="font-medium text-[var(--fg)]">正在缓存当前版本…</span>
                    <span className="inline-flex items-center gap-2">
                      <span className="font-mono text-[11.5px] tabular-nums text-[var(--fg-muted)]">
                        {offline.progress.done}/{offline.progress.total}
                      </span>
                      <button
                        type="button"
                        onClick={offline.cancelDownload}
                        className="cursor-pointer text-[12px] text-[var(--accent-fg)] hover:underline"
                      >
                        取消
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
                      <span className="truncate">当前版本已离线就绪</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-[var(--fg-faint)]">
                      占用 {formatCacheBytes(offline.stats.totalBytes)}
                      {offline.stats.otherBytes > 0
                        ? ` · 含旧版 ${formatCacheBytes(offline.stats.otherBytes)}`
                        : " · 含全文与检索"}
                    </div>
                  </div>
                  {renderCacheActions()}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-[13px] text-[var(--fg)]">离线阅读</div>
                      <div
                        className={cx(
                          "mt-0.5 truncate text-[11.5px]",
                          offline.status === "error"
                            ? "text-[var(--del-line)]"
                            : "text-[var(--fg-faint)]",
                        )}
                      >
                        {offline.status === "checking"
                          ? "正在统计本地缓存…"
                          : offline.status === "error"
                            ? "缓存未完成，请点击重试"
                            : offline.stats.hasContent
                              ? `已缓存 ${formatCacheBytes(offline.stats.totalBytes)}（部分章节）`
                              : "缓存当前版本章节与检索索引"}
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
                      <span>{offline.status === "error" ? "重试" : "缓存当前"}</span>
                    </button>
                  </div>
                  {offline.stats.hasContent && (
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-subtle)]/55 px-2.5 py-1.5 text-[11.5px] text-[var(--fg-faint)]">
                      <span className="truncate">
                        {offline.stats.otherBytes > 0
                          ? `含其他版本数据 ${formatCacheBytes(offline.stats.otherBytes)}`
                          : "可清理已浏览章节的缓存"}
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
                <div className="text-[13px] text-[var(--fg)]">安装应用</div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--fg-faint)]">
                  添加到桌面或主屏幕独立运行
                </div>
              </div>
              <button
                type="button"
                onClick={() => void promptInstall()}
                className="inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 text-[12.5px] font-medium text-[var(--accent-fg)] transition-opacity hover:opacity-90 active:opacity-80"
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" />
                <span>安装</span>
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
          <ArrowUp className="h-3.5 w-3.5" /> 回到顶部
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
  toolsHref,
  isToolsPage = false,
  demoMode,
  settings,
  onUpdateSettings,
  onSelectVolume,
  onSelectSnapshot,
  canCompare,
  compare,
  onStartCompare,
  onOpenSearch,
  onOpenMobileNav,
}) => {
  const progress = useScrollProgress();
  const activeSection = sections.find((s) => s.id === activeSectionId);
  const showSectionBar = Boolean(chapterId && sections.length > 0 && sectionHref && !compare);

  return (
    <header
      id="site-header"
      className="sticky top-0 z-40 border-b border-[var(--line)] bg-[color-mix(in_srgb,var(--bg)_88%,transparent)] pt-[env(safe-area-inset-top)] backdrop-blur-md"
    >
      <div className="flex h-[var(--header-h)] items-center gap-1.5 pl-[max(0.625rem,env(safe-area-inset-left))] pr-[max(0.625rem,env(safe-area-inset-right))] sm:gap-2 sm:pl-[max(1rem,env(safe-area-inset-left))] sm:pr-[max(1rem,env(safe-area-inset-right))]">
        <IconButton className="lg:hidden" onClick={onOpenMobileNav} aria-label="打开目录">
          <Menu className="h-4.5 w-4.5" />
        </IconButton>

        <a href={homeHref} aria-label="RISC-V 指令集手册" className="mr-1 flex shrink-0 items-center gap-2 sm:mr-2">
          <RiscvLogo className="h-7 w-7" />
          <span className="hidden text-[14px] font-semibold sm:block">RISC-V 指令集手册</span>
          {demoMode && (
            <span className="hidden rounded bg-[var(--mod-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--mod-line)] min-[380px]:inline">
              DEMO
            </span>
          )}
        </a>

        {volumes.length > 0 && (
          <nav className="ml-2 hidden items-center gap-1 md:flex">
            {volumes.length > 1 &&
              volumes.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onSelectVolume(v.id)}
                  className={cx(
                    "cursor-pointer rounded-md px-2.5 py-1.5 text-[13.5px] transition-colors",
                    !isToolsPage && activeVolumeId === v.id
                      ? "font-medium text-[var(--fg)]"
                      : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
                  )}
                >
                  {shortVolumeLabel(v, settings.lang)}
                  <span
                    className={cx(
                      "mx-auto mt-0.5 block h-0.5 rounded-full transition-all",
                      !isToolsPage && activeVolumeId === v.id ? "w-4 bg-[var(--accent)]" : "w-0",
                    )}
                  />
                </button>
              ))}
            {volumes.length > 1 && (
              <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--line)]" />
            )}
            <a
              href={toolsHref}
              className={cx(
                "inline-flex flex-col items-center rounded-md px-2.5 py-1.5 text-[13.5px] transition-colors",
                isToolsPage
                  ? "font-medium text-[var(--fg)]"
                  : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                <Wrench className="h-3.5 w-3.5" />
                <span>工具箱</span>
              </span>
              <span
                className={cx(
                  "mx-auto mt-0.5 block h-0.5 rounded-full transition-all",
                  isToolsPage ? "w-4 bg-[var(--accent)]" : "w-0",
                )}
              />
            </a>
          </nav>
        )}

        <div className="flex-1" />

        <a
          href={toolsHref}
          aria-label="工具箱"
          title="工具箱"
          className={cx(
            "inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg px-2 transition-colors md:hidden",
            isToolsPage
              ? "bg-[var(--accent-soft)] text-[var(--accent-fg)]"
              : "text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)] active:bg-[var(--bg-subtle)]",
          )}
        >
          <Wrench className="h-4 w-4" />
        </a>

        <button
          type="button"
          onClick={onOpenSearch}
          className="hidden h-8 w-48 cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--bg-elevated)] px-2.5 text-[13px] text-[var(--fg-faint)] transition-colors hover:border-[var(--line-strong)] md:flex xl:w-60"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="flex-1 text-left">搜索…</span>
          <Kbd>⌘K</Kbd>
        </button>
        <IconButton className="md:hidden" onClick={onOpenSearch} aria-label="搜索">
          <Search className="h-4 w-4" />
        </IconButton>

        {!compare && (
          <VersionPicker
            index={index}
            value={snapshot}
            onSelect={onSelectSnapshot}
            volumeId={activeVolumeId}
            chapterId={chapterId}
          />
        )}

        {canCompare && !compare && (
          <IconButton onClick={onStartCompare} title="对比版本" aria-label="对比版本">
            <GitCompareArrows className="h-4 w-4" />
            <span className="hidden xl:inline">对比</span>
          </IconButton>
        )}

        <Popover
          align="right"
          ariaLabel="阅读设置"
          mobileTitle="阅读设置"
          panelClassName="w-full sm:w-[21.5rem]"
          trigger={({ open, toggle }) => (
            <IconButton onClick={toggle} active={open} title="阅读设置" aria-label="阅读设置">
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
            ariaLabel="目录"
            mobileTitle="本章目录"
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
                    "目录"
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
              aria-label="回到顶部"
              title="回到顶部"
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
            只看变更
          </label>
          <div className="flex-1" />
          <IconButton
            onClick={compare.onExit}
            aria-label="退出对比"
            title="退出对比"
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
