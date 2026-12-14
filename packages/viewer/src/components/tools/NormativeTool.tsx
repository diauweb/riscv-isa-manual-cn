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
import { VOLUME_META, type TranslationStatus, type VolumeId } from "../../types";
import { formatManualAnchorHref } from "../../lib/anchors";
import { formatHash, type Route } from "../../lib/route";
import {
  compareCanonicalExtOrder,
  exportNormativeCsv,
  exportNormativeMarkdown,
  exportParamsCsv,
  exportParamsMarkdown,
  filterNormativeRules,
  filterParams,
} from "../../lib/tools";
import { toolsNormativeQueryOptions } from "../../utils/dataClient";
import { primaryText, referenceHref } from "../../lib/reference";
import type { ReadingLang } from "../../lib/settings";
import { useI18n } from "../../lib/i18n";
import { descriptionPreview } from "../reference/Prose";
import { Spinner, cx } from "../ui";

interface NormativeToolProps {
  route: Route;
  demoMode: boolean;
  dataVersion: string;
  manualVersion?: string;
  vParam?: string;
  lang?: ReadingLang;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onCopyShareLink: () => void;
  onNotify: (msg: string) => void;
}

const STORAGE_KEY = "riscv-cn:normative-checked:v1";
const PAGE_SIZE = 50;

const STATUS_BADGE_CLS: Record<TranslationStatus, string> = {
  approved: "bg-[var(--add-bg)] text-[var(--add-line)] border-[var(--add-line)]/30",
  machine: "bg-[var(--accent-soft)] text-[var(--accent-fg)] border-[var(--accent)]/30",
  untranslated: "bg-[var(--bg-subtle)] text-[var(--fg-faint)] border-[var(--line)]",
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

export const NormativeTool: React.FC<NormativeToolProps> = ({
  route,
  demoMode,
  dataVersion,
  manualVersion,
  vParam,
  lang = "zh",
  onUpdateRoute,
  onCopyShareLink,
  onNotify,
}) => {
  const { locale, t } = useI18n();
  const baseManualVersion = manualVersion ?? vParam;
  const showRules = route.page === "rules";
  const [statusFilter, setStatusFilter] = useState<TranslationStatus | "all">("all");
  const [checkFilter, setCheckFilter] = useState<"all" | "checked" | "unchecked">("all");
  const paramExtFilter = route.ext ?? "all";
  const paramTypeFilter = route.filter ?? "all";
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => loadCheckedIds());
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [copiedMd, setCopiedMd] = useState(false);

  const volFilter = (route.vol as VolumeId | undefined) ?? "all";
  const chFilter = route.ch ?? "all";
  const keyword = route.q ?? "";

  const normQuery = useQuery(toolsNormativeQueryOptions(demoMode, dataVersion));
  const rules = showRules ? normQuery.data?.rules ?? [] : [];
  const params = showRules ? [] : normQuery.data?.params ?? [];

  useEffect(() => {
    if (showRules) saveCheckedIds(checkedIds);
  }, [checkedIds, showRules]);

  const availableChapters = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rules) {
      if (volFilter !== "all" && r.volume_id !== volFilter) continue;
      if (!map.has(r.chapter_id)) {
        const title =
          locale === "en"
            ? (r.chapter_title_en || r.chapter_title_zh || r.chapter_id)
            : (r.chapter_title_zh || r.chapter_title_en || r.chapter_id);
        map.set(r.chapter_id, title);
      }
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], locale === "en" ? "en" : "zh-CN"));
  }, [rules, volFilter, locale]);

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
    return [...set].sort(compareCanonicalExtOrder);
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
    onNotify(t.normative.checkAllFilteredToast(filteredRules.length));
  };

  const clearChecked = () => {
    setCheckedIds(new Set());
    onNotify(t.normative.clearCheckedToast);
  };

  const handleExportMd = () => {
    if (showRules) {
      const md = exportNormativeMarkdown(filteredRules, { checkedIds, includeEnglish: true, locale });
      downloadFile("riscv-normative-checklist.md", md, "text/markdown;charset=utf-8");
      onNotify(t.normative.exportRulesMdToast(filteredRules.length));
    } else {
      const md = exportParamsMarkdown(filteredParams, { lang, locale });
      downloadFile("riscv-implementation-params.md", md, "text/markdown;charset=utf-8");
      onNotify(t.normative.exportParamsMdToast(filteredParams.length));
    }
  };

  const handleExportCsv = () => {
    if (showRules) {
      const csv = exportNormativeCsv(filteredRules, { checkedIds, bom: true });
      downloadFile("riscv-normative-checklist.csv", csv, "text/csv;charset=utf-8");
      onNotify(t.normative.exportRulesCsvToast(filteredRules.length));
    } else {
      const csv = exportParamsCsv(filteredParams, { bom: true });
      downloadFile("riscv-implementation-params.csv", csv, "text/csv;charset=utf-8");
      onNotify(t.normative.exportParamsCsvToast(filteredParams.length));
    }
  };

  const handleCopyMd = async () => {
    const md =
      showRules
        ? exportNormativeMarkdown(filteredRules, { checkedIds, includeEnglish: true, locale })
        : exportParamsMarkdown(filteredParams, { lang, locale });
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      onNotify(t.normative.copyMdToast);
      window.setTimeout(() => setCopiedMd(false), 1400);
    } catch {
      onNotify(t.normative.copyMdErrorToast);
    }
  };

  if (normQuery.isPending) {
    return <Spinner label={t.normative.loadingData} />;
  }

  if (normQuery.error) {
    return (
      <div className="rounded-2xl border border-[var(--del-line)]/30 bg-[var(--del-bg)] p-6 text-center text-sm text-[var(--del-line)]">
        {t.normative.loadError(
          normQuery.error instanceof Error ? normQuery.error.message : String(normQuery.error),
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <section className="space-y-3.5 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {!showRules && <span className="text-sm text-[var(--fg-muted)]">{t.normative.paramsTotal(filteredParams.length)}</span>}
            {showRules && (
              <span className="text-[12.5px] text-[var(--fg-muted)]">
                {t.normative.checkedCountPrefix}{" "}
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
              <span>{t.normative.copyMd}</span>
            </button>
            <button
              type="button"
              onClick={handleExportMd}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t.normative.markdownBtn}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t.normative.csvBtn}</span>
            </button>
            {showRules && <button
              aria-label={t.normative.copyShareAria}
              type="button"
              onClick={onCopyShareLink}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.normative.shareBtn}</span>
            </button>}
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
                showRules
                  ? t.normative.searchRulesPlaceholder
                  : t.normative.searchParamsPlaceholder
              }
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[var(--fg-faint)]"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => onUpdateRoute({ q: undefined }, true)}
                aria-label={t.normative.clearSearchAria}
                className="cursor-pointer text-[var(--fg-faint)] hover:text-[var(--fg)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </label>

          {showRules ? (
            <>
              <select
                aria-label={t.normative.filterByVolAria}
                value={volFilter}
                onChange={(e) => {
                  const v = e.target.value;
                  setVisibleLimit(PAGE_SIZE);
                  onUpdateRoute({ vol: v === "all" ? undefined : v, ch: undefined }, true);
                }}
                className="h-8.5 max-w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">{t.normative.allVolumesOption}</option>
                {(Object.keys(VOLUME_META) as VolumeId[]).map((vid) => (
                  <option key={vid} value={vid}>
                    {locale === "en" ? VOLUME_META[vid].title_en : VOLUME_META[vid].title_zh}
                  </option>
                ))}
              </select>

              <select
                aria-label={t.normative.filterByChapAria}
                value={chFilter}
                onChange={(e) => {
                  const ch = e.target.value;
                  setVisibleLimit(PAGE_SIZE);
                  onUpdateRoute({ ch: ch === "all" ? undefined : ch }, true);
                }}
                className="h-8.5 max-w-[14rem] rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">{t.normative.allChaptersOption(availableChapters.length)}</option>
                {availableChapters.map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </select>

              <select
                aria-label={t.normative.filterByStatusAria}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as TranslationStatus | "all");
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 max-w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">{t.normative.allStatusOption}</option>
                <option value="approved">{t.common.status.approved}</option>
                <option value="machine">{t.common.status.machine}</option>
                <option value="untranslated">{t.common.status.untranslated}</option>
              </select>

              <select
                aria-label={t.normative.filterByCheckAria}
                value={checkFilter}
                onChange={(e) => {
                  setCheckFilter(e.target.value as "all" | "checked" | "unchecked");
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 max-w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">{t.normative.allRulesOption}</option>
                <option value="checked">{t.normative.checkedOnlyOption}</option>
                <option value="unchecked">{t.normative.uncheckedOnlyOption}</option>
              </select>
            </>
          ) : (
            <>
              <select
                aria-label={t.normative.filterParamExtAria}
                value={paramExtFilter}
                onChange={(e) => {
                  onUpdateRoute({ ext: e.target.value === "all" ? undefined : e.target.value });
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 max-w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">{t.normative.allExtsOption(paramExts.length)}</option>
                {paramExts.map((ext) => (
                  <option key={ext} value={ext}>
                    {ext}
                  </option>
                ))}
              </select>

              <select
                aria-label={t.normative.filterParamTypeAria}
                value={paramTypeFilter}
                onChange={(e) => {
                  onUpdateRoute({ filter: e.target.value === "all" ? undefined : e.target.value });
                  setVisibleLimit(PAGE_SIZE);
                }}
                className="h-8.5 max-w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              >
                <option value="all">{t.normative.allTypesOption}</option>
                {paramTypes.map((tp) => (
                  <option key={tp} value={tp}>
                    {tp}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        {/* Checklist bulk actions */}
        {showRules && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-[12px] text-[var(--fg-faint)]">
            <span>
              {t.normative.exportKeepsCheckedHint}
            </span>
            <div className="flex items-center gap-2">
              {filteredRules.length > 0 && (
                <button
                  type="button"
                  onClick={checkAllFiltered}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  <span>{t.normative.checkAllFiltered}</span>
                </button>
              )}
              {checkedIds.size > 0 && (
                <button
                  type="button"
                  onClick={clearChecked}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[var(--del-line)] hover:bg-[var(--del-bg)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t.normative.clearChecked(checkedIds.size)}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Content list */}
      {showRules ? (
        <section className="space-y-2.5">
          {filteredRules.slice(0, visibleLimit).map((rule) => {
            const checked = checkedIds.has(rule.id);
            const stCls = STATUS_BADGE_CLS[rule.status];
            const stLabel = t.common.statusShort[rule.status];
            const volMeta = VOLUME_META[rule.volume_id];
            const volLabel = locale === "en" ? (volMeta?.title_en ?? rule.volume_id) : (volMeta?.title_zh ?? rule.volume_id);
            const chapLabel = locale === "en" ? (rule.chapter_title_en || rule.chapter_title_zh) : (rule.chapter_title_zh || rule.chapter_title_en);
            const manualHref = formatHash({
              page: "chapter",
              volume: rule.volume_id,
              chapter: rule.chapter_id,
              v: baseManualVersion,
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
                    aria-label={checked ? t.normative.uncheckRuleAria(rule.id) : t.normative.checkRuleAria(rule.id)}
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
                        <code className="break-all font-mono text-[13px] font-semibold text-[var(--fg)]">
                          {rule.id}
                        </code>
                        <span
                          className={cx(
                            "rounded border px-1.5 py-0.5 text-[10.5px] font-medium",
                            stCls,
                          )}
                        >
                          {stLabel}
                        </span>
                        <span className="text-[11.5px] text-[var(--fg-faint)]">
                          {volLabel} · {chapLabel}
                        </span>
                      </div>

                      <a
                        href={manualHref}
                        className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--accent-fg)] hover:underline"
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        <span>{t.normative.viewInManual}</span>
                      </a>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                      <div className="text-[13.5px] leading-relaxed text-[var(--fg)]" lang="zh-CN">
                        {rule.zh_text || (
                          <span className="italic text-[var(--fg-faint)]">{t.normative.ruleUntranslatedPlaceholder}</span>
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
              {t.normative.noMatchingRules}
            </div>
          )}

          {filteredRules.length > visibleLimit && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                className="cursor-pointer rounded-lg border border-[var(--line)] bg-[var(--bg-elevated)] px-5 py-2 text-[13px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
              >
                {t.normative.loadMoreRules(filteredRules.length - visibleLimit)}
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div className="overflow-x-auto">
            <table className="ref-parameter-table w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-[var(--line)] text-[11.5px] text-[var(--fg-faint)]">
                  <th className="py-2 pr-3 font-medium">{t.normative.colParamName}</th>
                  <th className="py-2 pr-3 font-medium">{t.normative.colExts}</th>
                  <th className="py-2 pr-3 font-medium">{t.normative.colTypeConstraints}</th>
                  <th className="py-2 pr-3 font-medium">{lang === "en" ? t.normative.colDescEn : t.normative.colDesc}</th>
                  <th className="py-2 text-right font-medium">{t.normative.colManual}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {filteredParams.slice(0, visibleLimit).map((p) => {
                  const href = formatManualAnchorHref(p.manual_anchor, baseManualVersion);
                  const paramLongName = primaryText(p.long_name, p.long_name_zh, lang);
                  const hasZhDesc = lang !== "en" && Boolean(p.description_zh_html || p.description_zh);
                  return (
                    <tr key={p.name} className="align-top hover:bg-[var(--bg-subtle)]/45">
                      <td className="py-2.5 pr-3">
                        <a href={referenceHref(route, "parameters", p.name)} className="ref-text-link">
                          <code>{p.name}</code>
                        </a>
                        {paramLongName && paramLongName !== p.name && paramLongName !== "TODO" && (
                          <div className="mt-0.5 text-[11.5px] text-[var(--fg-faint)]">
                            {paramLongName}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {[...p.exts].sort(compareCanonicalExtOrder).map((e) => (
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
                        {p.schema_type === "unknown" ? t.normative.paramUnspecified : p.schema_summary || p.schema_type}
                      </td>
                      <td
                        className="max-w-[26rem] py-2.5 pr-3 text-[12.5px] leading-relaxed text-[var(--fg-muted)]"
                        lang={hasZhDesc ? "zh-CN" : "en"}
                      >
                        {descriptionPreview(p, lang) || "—"}
                      </td>
                      <td className="py-2.5 text-right">
                        {href ? (
                          <a
                            href={href}
                            aria-label={t.normative.viewParamInManualAria(p.name)}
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
                {t.normative.noMatchingParams}
              </p>
            )}
            {filteredParams.length > visibleLimit && (
              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                  className="cursor-pointer rounded-lg border border-[var(--line)] px-4 py-1.5 text-[12.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  {t.normative.loadMoreParams(filteredParams.length - visibleLimit)}
                </button>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

export default NormativeTool;
