import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  CheckSquare,
  Copy,
  Download,
  Link2,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { AnchorTarget, TranslationStatus, VolumeId } from "../../types";
import { formatHash, type Route } from "../../lib/route";
import {
  exportNormativeCsv,
  exportNormativeMarkdown,
  exportParamsCsv,
  exportParamsMarkdown,
  filterNormativeRules,
  filterParams,
} from "../../lib/tools";
import { toolsNormativeQueryOptions } from "../../utils/dataClient";
import { Segmented, Spinner, cx } from "../ui";

interface NormativeToolProps {
  route: Route;
  demoMode: boolean;
  dataVersion: string;
  vParam?: string;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onCopyShareLink: () => void;
  onNotify: (msg: string) => void;
}

const STORAGE_KEY = "riscv-cn:normative-checked:v1";
const PAGE_SIZE = 50;

const VOLUME_LABELS: Record<VolumeId, string> = {
  unpriv: "非特权架构卷",
  priv: "特权架构卷",
  profiles: "Profiles 规范",
  debug: "调试规范",
};

const STATUS_BADGES: Record<TranslationStatus, { label: string; cls: string }> = {
  approved: {
    label: "已审校",
    cls: "bg-[var(--add-bg)] text-[var(--add-line)] border-[var(--add-line)]/30",
  },
  machine: {
    label: "机翻",
    cls: "bg-[var(--accent-soft)] text-[var(--accent-fg)] border-[var(--accent)]/30",
  },
  untranslated: {
    label: "未译",
    cls: "bg-[var(--bg-subtle)] text-[var(--fg-faint)] border-[var(--line)]",
  },
};

function loadCheckedIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === "string"));
    }
  } catch {
    // ignore storage errors
  }
  return new Set();
}

function saveCheckedIds(ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore quota errors
  }
}

function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function anchorHref(anchor: AnchorTarget | undefined, vParam?: string): string | undefined {
  if (!anchor) return undefined;
  return formatHash({
    page: "chapter",
    volume: anchor.volume_id,
    chapter: anchor.chapter_id,
    v: vParam,
    at: anchor.anchor_id || anchor.section_id,
  });
}

export const NormativeTool: React.FC<NormativeToolProps> = ({
  route,
  demoMode,
  dataVersion,
  vParam,
  onUpdateRoute,
  onCopyShareLink,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<"rules" | "params">("rules");
  const [statusFilter, setStatusFilter] = useState<TranslationStatus | "all">("all");
  const [checkFilter, setCheckFilter] = useState<"all" | "checked" | "unchecked">("all");
  const [paramExtFilter, setParamExtFilter] = useState<string>("all");
  const [paramTypeFilter, setParamTypeFilter] = useState<string>("all");
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => loadCheckedIds());
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [copiedMd, setCopiedMd] = useState(false);

  const volFilter = (route.vol as VolumeId | undefined) ?? "all";
  const chFilter = route.ch ?? "all";
  const keyword = route.q ?? "";

  const normQuery = useQuery(toolsNormativeQueryOptions(demoMode, dataVersion));
  const rules = normQuery.data?.rules ?? [];
  const params = normQuery.data?.params ?? [];

  useEffect(() => {
    saveCheckedIds(checkedIds);
  }, [checkedIds]);

  const availableChapters = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rules) {
      if (volFilter !== "all" && r.volume_id !== volFilter) continue;
      if (!map.has(r.chapter_id)) {
        map.set(r.chapter_id, r.chapter_title_zh || r.chapter_title_en || r.chapter_id);
      }
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "zh-CN"));
  }, [rules, volFilter]);

  const filteredRules = useMemo(
    () =>
      filterNormativeRules(rules, {
        volume: volFilter,
        chapter: chFilter,
        status: statusFilter,
        query: keyword,
        checkFilter,
        checkedIds,
      }),
    [rules, volFilter, chFilter, statusFilter, keyword, checkFilter, checkedIds],
  );

  const paramExts = useMemo(() => {
    const set = new Set<string>();
    for (const p of params) {
      for (const e of p.exts) set.add(e);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [params]);

  const paramTypes = useMemo(() => {
    const set = new Set<string>();
    for (const p of params) set.add(p.schema_type);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [params]);

  const filteredParams = useMemo(
    () =>
      filterParams(params, {
        ext: paramExtFilter,
        schemaType: paramTypeFilter,
        query: keyword,
      }),
    [params, paramExtFilter, paramTypeFilter, keyword],
  );

  const checkedInFiltered = useMemo(
    () => filteredRules.filter((r) => checkedIds.has(r.id)).length,
    [filteredRules, checkedIds],
  );

  const toggleRule = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const checkAllFiltered = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const r of filteredRules) next.add(r.id);
      return next;
    });
    onNotify(`已勾选当前筛选的 ${filteredRules.length} 条规则`);
  };

  const clearChecked = () => {
    setCheckedIds(new Set());
    onNotify("已清空全部勾选记录");
  };

  const handleExportMd = () => {
    if (subTab === "rules") {
      const md = exportNormativeMarkdown(filteredRules, { checkedIds, includeEnglish: true });
      downloadFile("riscv-normative-checklist.md", md, "text/markdown;charset=utf-8");
      onNotify(`已导出 ${filteredRules.length} 条规范条款 (Markdown)`);
    } else {
      const md = exportParamsMarkdown(filteredParams);
      downloadFile("riscv-implementation-params.md", md, "text/markdown;charset=utf-8");
      onNotify(`已导出 ${filteredParams.length} 项实现参数 (Markdown)`);
    }
  };

  const handleExportCsv = () => {
    if (subTab === "rules") {
      const csv = exportNormativeCsv(filteredRules, { checkedIds, bom: true });
      downloadFile("riscv-normative-checklist.csv", csv, "text/csv;charset=utf-8");
      onNotify(`已导出 ${filteredRules.length} 条规范条款 (CSV)`);
    } else {
      const csv = exportParamsCsv(filteredParams, { bom: true });
      downloadFile("riscv-implementation-params.csv", csv, "text/csv;charset=utf-8");
      onNotify(`已导出 ${filteredParams.length} 项实现参数 (CSV)`);
    }
  };

  const handleCopyMd = async () => {
    const md =
      subTab === "rules"
        ? exportNormativeMarkdown(filteredRules, { checkedIds, includeEnglish: true })
        : exportParamsMarkdown(filteredParams);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      onNotify("已复制 Markdown 清单");
      window.setTimeout(() => setCopiedMd(false), 1400);
    } catch {
      onNotify("复制失败，请尝试导出文件");
    }
  };

  if (normQuery.isPending) {
    return <Spinner label="正在加载规范性条款与实现参数…" />;
  }

  if (normQuery.error) {
    return (
      <div className="rounded-2xl border border-[var(--del-line)]/30 bg-[var(--del-bg)] p-6 text-center text-sm text-[var(--del-line)]">
        加载规范性条款数据失败：
        {normQuery.error instanceof Error ? normQuery.error.message : String(normQuery.error)}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <section className="space-y-3.5 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              ariaLabel="核查表视图"
              value={subTab}
              onChange={(v) => {
                setSubTab(v);
                setVisibleLimit(PAGE_SIZE);
              }}
              options={[
                { value: "rules", label: `规范性条款 (${rules.length})` },
                { value: "params", label: `实现参数 (${params.length})` },
              ]}
            />
            {subTab === "rules" && (
              <span className="text-[12.5px] text-[var(--fg-muted)]">
                本地核查进度：
                <strong className="font-mono text-[var(--accent-fg)]">
                  {checkedInFiltered}/{filteredRules.length}
                </strong>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyMd()}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              {copiedMd ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>复制 MD</span>
            </button>
            <button
              type="button"
              onClick={handleExportMd}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={onCopyShareLink}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">分享</span>
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-[13rem] flex-1 items-center gap-2 rounded-xl border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-1.5 text-[13px] focus-within:border-[var(--accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--fg-faint)]" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => {
                setVisibleLimit(PAGE_SIZE);
                onUpdateRoute({ q: e.target.value || undefined }, true);
              }}
              placeholder={
                subTab === "rules"
                  ? "搜索条款 ID、中英文正文、章节或标签…"
                  : "搜索参数名、扩展或说明…"
              }
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[var(--fg-faint)]"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => onUpdateRoute({ q: undefined }, true)}
                aria-label="清空搜索"
                className="cursor-pointer text-[var(--fg-faint)] hover:text-[var(--fg)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </label>

          {subTab === "rules" ? (
            <>
              <select
                aria-label="按卷筛选"
                value={volFilter}
                onChange={(e) => {
                  const v = e.target.value;
                  setVisibleLimit(PAGE_SIZE);
                  onUpdateRoute({ vol: v === "all" ? undefined : v, ch: undefined }, true);
                }}
                className="h-8.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">全部卷册</option>
                {(Object.keys(VOLUME_LABELS) as VolumeId[]).map((vid) => (
                  <option key={vid} value={vid}>
                    {VOLUME_LABELS[vid]}
                  </option>
                ))}
              </select>

              <select
                aria-label="按章节筛选"
                value={chFilter}
                onChange={(e) => {
                  const ch = e.target.value;
                  setVisibleLimit(PAGE_SIZE);
                  onUpdateRoute({ ch: ch === "all" ? undefined : ch }, true);
                }}
                className="h-8.5 max-w-[14rem] rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">全部章节 ({availableChapters.length})</option>
                {availableChapters.map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </select>

              <select
                aria-label="按翻译状态筛选"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as TranslationStatus | "all");
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">全部翻译状态</option>
                <option value="approved">已审校</option>
                <option value="machine">机器翻译</option>
                <option value="untranslated">未翻译</option>
              </select>

              <select
                aria-label="按勾选状态筛选"
                value={checkFilter}
                onChange={(e) => {
                  setCheckFilter(e.target.value as "all" | "checked" | "unchecked");
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">全部核查项</option>
                <option value="checked">仅已勾选</option>
                <option value="unchecked">仅未勾选</option>
              </select>
            </>
          ) : (
            <>
              <select
                aria-label="按扩展筛选参数"
                value={paramExtFilter}
                onChange={(e) => {
                  setParamExtFilter(e.target.value);
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">全部扩展 ({paramExts.length})</option>
                {paramExts.map((ext) => (
                  <option key={ext} value={ext}>
                    {ext}
                  </option>
                ))}
              </select>

              <select
                aria-label="按类型筛选参数"
                value={paramTypeFilter}
                onChange={(e) => {
                  setParamTypeFilter(e.target.value);
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">全部类型</option>
                {paramTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        {/* Checklist bulk actions */}
        {subTab === "rules" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[12px] text-[var(--fg-faint)]">
            <span>
              勾选状态自动保存在本地浏览器（localStorage），导出 Markdown / CSV 时将同步保留勾选标记
            </span>
            <div className="flex items-center gap-2">
              {filteredRules.length > 0 && (
                <button
                  type="button"
                  onClick={checkAllFiltered}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  <span>勾选当前结果</span>
                </button>
              )}
              {checkedIds.size > 0 && (
                <button
                  type="button"
                  onClick={clearChecked}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[var(--del-line)] hover:bg-[var(--del-bg)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>清空已勾选 ({checkedIds.size})</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Content list */}
      {subTab === "rules" ? (
        <section className="space-y-2.5">
          {filteredRules.slice(0, visibleLimit).map((rule) => {
            const checked = checkedIds.has(rule.id);
            const st = STATUS_BADGES[rule.status];
            const manualHref = formatHash({
              page: "chapter",
              volume: rule.volume_id,
              chapter: rule.chapter_id,
              v: vParam,
              at: rule.anchor_id,
            });
            return (
              <div
                key={rule.id}
                className={cx(
                  "rounded-xl border p-3.5 transition-colors sm:p-4",
                  checked
                    ? "border-[var(--add-line)]/45 bg-[var(--add-bg)]/45"
                    : "border-[var(--line)] bg-[var(--bg-elevated)]",
                )}
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => toggleRule(rule.id)}
                    aria-label={checked ? `取消勾选 ${rule.id}` : `勾选 ${rule.id}`}
                    className="mt-0.5 shrink-0 cursor-pointer text-[var(--fg-muted)] hover:text-[var(--accent-fg)]"
                  >
                    {checked ? (
                      <CheckSquare className="h-4.5 w-4.5 text-[var(--add-line)]" />
                    ) : (
                      <Square className="h-4.5 w-4.5" />
                    )}
                  </button>

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <code className="font-mono text-[13px] font-semibold text-[var(--fg)]">
                          {rule.id}
                        </code>
                        <span
                          className={cx(
                            "rounded border px-1.5 py-0.5 text-[10.5px] font-medium",
                            st.cls,
                          )}
                        >
                          {st.label}
                        </span>
                        <span className="text-[11.5px] text-[var(--fg-faint)]">
                          {VOLUME_LABELS[rule.volume_id]} ·{" "}
                          {rule.chapter_title_zh || rule.chapter_title_en}
                        </span>
                      </div>

                      <a
                        href={manualHref}
                        className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--accent-fg)] hover:underline"
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        <span>在手册中查看</span>
                      </a>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                      <div className="text-[13.5px] leading-relaxed text-[var(--fg)]" lang="zh-CN">
                        {rule.zh_text || (
                          <span className="italic text-[var(--fg-faint)]">（暂未翻译）</span>
                        )}
                      </div>
                      <div
                        className="border-t border-[var(--line)] pt-2 text-[12.5px] leading-relaxed text-[var(--fg-muted)] lg:border-t-0 lg:border-l lg:pt-0 lg:pl-3.5"
                        lang="en"
                      >
                        {rule.en_text}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {filteredRules.length === 0 && (
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] py-12 text-center text-[13.5px] text-[var(--fg-faint)]">
              没有符合筛选条件的规范性条款
            </div>
          )}

          {filteredRules.length > visibleLimit && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                className="cursor-pointer rounded-lg border border-[var(--line)] bg-[var(--bg-elevated)] px-5 py-2 text-[13px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
              >
                加载更多（剩余 {filteredRules.length - visibleLimit} 条）
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-[var(--line)] text-[11.5px] text-[var(--fg-faint)]">
                  <th className="py-2 pr-3 font-medium">参数名</th>
                  <th className="py-2 pr-3 font-medium">扩展</th>
                  <th className="py-2 pr-3 font-medium">类型与取值约束</th>
                  <th className="py-2 pr-3 font-medium">说明 (UDB English)</th>
                  <th className="py-2 text-right font-medium">手册</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {filteredParams.slice(0, visibleLimit).map((p) => {
                  const href = anchorHref(p.manual_anchor, vParam);
                  return (
                    <tr key={p.name} className="align-top hover:bg-[var(--bg-subtle)]/45">
                      <td className="py-2.5 pr-3">
                        <code className="font-mono text-[12.5px] font-semibold text-[var(--fg)]">
                          {p.name}
                        </code>
                        {p.long_name && p.long_name !== "TODO" && (
                          <div className="mt-0.5 text-[11.5px] text-[var(--fg-faint)]">
                            {p.long_name}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {p.exts.map((e) => (
                            <span
                              key={e}
                              className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]"
                            >
                              {e}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[12px] text-[var(--accent-fg)]">
                        {p.schema_summary || p.schema_type}
                      </td>
                      <td
                        className="max-w-[26rem] py-2.5 pr-3 text-[12.5px] leading-relaxed text-[var(--fg-muted)]"
                        lang="en"
                      >
                        {p.description || "—"}
                      </td>
                      <td className="py-2.5 text-right">
                        {href ? (
                          <a
                            href={href}
                            className="inline-flex items-center gap-1 text-[12px] text-[var(--accent-fg)] hover:underline"
                          >
                            <BookOpen className="h-3.5 w-3.5" />
                          </a>
                        ) : (
                          <span className="text-[var(--fg-faint)]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {filteredParams.length === 0 && (
              <p className="py-10 text-center text-[13px] text-[var(--fg-faint)]">
                没有匹配的实现参数
              </p>
            )}
            {filteredParams.length > visibleLimit && (
              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                  className="cursor-pointer rounded-lg border border-[var(--line)] px-4 py-1.5 text-[12.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  加载更多（剩余 {filteredParams.length - visibleLimit} 项）
                </button>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
