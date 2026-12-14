import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import {
  ArrowUpRight,
  CornerDownLeft,
  Cpu,
  Search,
  X,
} from "lucide-react";
import type {
  SearchEntry,
  ToolsXlen,
} from "../types";
import type { ReadingLang } from "../lib/settings";
import { useI18n } from "../lib/i18n";
import { formatHash, type Route } from "../lib/route";
import {
  buildSearchIndex,
  runSearch,
  tokenizeQuery,
} from "../lib/search";
import { detectInstInput } from "../lib/tools";
import { referenceMatches } from "../lib/referenceSearch";
import {
  searchIndexQueryOptions,
  toolsCatalogQueryOptions,
  toolsInstDetailsQueryOptions,
} from "../utils/dataClient";
import { cx } from "./ui";

export { resolveSearchInstantMatch, type SearchInstantMatch } from "../lib/referenceSearch";

interface SearchDialogProps {
  open: boolean;
  demoMode: boolean;
  dataVersion?: string;
  lang?: ReadingLang;
  route: Route;
  xlen?: ToolsXlen;
  onClose: () => void;
  onPick: (entry: SearchEntry) => void;
  onNavigate?: (route: Route) => void;
}

function resolveHighlightTerms(clean: string, terms: string[]): string[] {
  if (terms.length === 0) return [];
  const lower = clean.toLowerCase();
  const sorted = [...new Set(terms)].sort((a, b) => b.length - a.length);
  if (sorted.some((t) => lower.includes(t))) {
    return sorted;
  }
  const subParts: string[] = [];
  for (const t of sorted) {
    if (/[.:_]/.test(t)) {
      for (const part of t.split(/[.:_]+/)) {
        if (part.length >= 2) subParts.push(part);
      }
    }
  }
  if (subParts.length === 0) return [];
  return [...new Set(subParts)].sort((a, b) => b.length - a.length);
}

/** Excerpt around the first matching term, with matches highlighted. */
function Excerpt({ text, terms, max = 140 }: { text: string; terms: string[]; max?: number }) {
  const clean = text.trim();
  const highlightTerms = resolveHighlightTerms(clean, terms);
  const lower = clean.toLowerCase();
  let first = -1;
  for (const t of highlightTerms) {
    const i = lower.indexOf(t);
    if (i >= 0 && (first < 0 || i < first)) first = i;
  }
  const start = first > 40 ? first - 40 : 0;
  let slice = clean.slice(start, start + max);
  if (start > 0) slice = `…${slice}`;
  if (start + max < clean.length) slice = `${slice}…`;
  if (highlightTerms.length === 0) return <>{slice}</>;
  const re = new RegExp(
    `(${highlightTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "gi",
  );
  return (
    <>
      {slice.split(re).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-[rgba(232,162,0,0.28)] px-px text-inherit">
            {part}
          </mark>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      )}
    </>
  );
}

function pickDisplayAnchor(entry: SearchEntry, queryLower: string): string | undefined {
  if (entry.anchor_id) return entry.anchor_id;
  if (!entry.extra_anchors?.length || !queryLower) return undefined;
  return entry.extra_anchors.find((a) => {
    const lower = a.toLowerCase();
    return (
      lower.includes(queryLower) ||
      queryLower.split(/[.:_\s]+/).some((t) => t.length > 0 && lower.includes(t))
    );
  });
}

export const SearchDialog: React.FC<SearchDialogProps> = ({
  open,
  demoMode,
  dataVersion = "",
  lang = "zh",
  route,
  xlen,
  onClose,
  onPick,
  onNavigate,
}) => {
  const { locale, t } = useI18n();
  const versionKey = demoMode ? "demo" : dataVersion;
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [vvHeight, setVvHeight] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Reading a manual excerpt also loads search.json. Only build the full-text index on demand.
  const entries = searchIndexQueryOptions(demoMode, versionKey);
  const searchQuery = useQuery({
    queryKey: [...entries.queryKey, "minisearch"],
    queryFn: async ({ client }) => buildSearchIndex(await client.ensureQueryData(entries)),
    enabled: open,
  });
  const toolsCatalogQuery = useQuery({
    ...toolsCatalogQueryOptions(demoMode, versionKey),
    enabled: open,
  });
  const instDetection = useMemo(() => detectInstInput(query), [query]);
  const needsInstDetails =
    open && (instDetection.kind === "word" || instDetection.kind === "assembly");
  const toolsInstDetailsQuery = useQuery({
    ...toolsInstDetailsQueryOptions(demoMode, versionKey),
    enabled: needsInstDetails,
  });

  const hits = useMemo(() => {
    if (!open || !toolsCatalogQuery.data || !query.trim() || (needsInstDetails && toolsInstDetailsQuery.isPending)) return [];
    return referenceMatches(query, toolsCatalogQuery.data, route, toolsInstDetailsQuery.data, xlen, lang, locale);
  }, [open, toolsCatalogQuery.data, toolsInstDetailsQuery.data, toolsInstDetailsQuery.isPending, needsInstDetails, query, route, xlen, lang, locale]);

  const index = searchQuery.data;
  const error = searchQuery.error
    ? searchQuery.error instanceof Error
      ? searchQuery.error.message
      : String(searchQuery.error)
    : null;

  useEffect(() => {
    if (!open) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => setVvHeight(vv.height);
    sync();
    vv.addEventListener("resize", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      setVvHeight(null);
    };
  }, [open]);

  const terms = useMemo(() => tokenizeQuery(query), [query]);
  const normalizedQueryLower = useMemo(
    () => query.trim().replace(/^#+/, "").toLowerCase(),
    [query],
  );

  const results = useMemo(() => {
    if (!index || !query.trim()) return [];
    return runSearch(index, query, 50);
  }, [index, query]);

  useEffect(() => setSel(0), [query]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${sel}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const pick = (e: SearchEntry) => {
    onPick(e);
    onClose();
  };

  const openInstantRoute = (targetRoute: Route) => {
    if (onNavigate) {
      onNavigate(targetRoute);
    } else {
      window.location.hash = formatHash(targetRoute);
    }
    onClose();
  };

  const showBody = Boolean(error || hits.length || terms.length > 0);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-[60] bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          style={vvHeight ? { maxHeight: `min(var(--search-max-height), ${Math.max(220, vvHeight - 20)}px)` } : undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
            inputRef.current?.select();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.target !== inputRef.current) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((i) => Math.min(Math.max(0, hits.length + results.length - 1), i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (hits[sel]) openInstantRoute(hits[sel].route);
              else if (results[sel - hits.length]) pick(results[sel - hits.length]);
            }
          }}
          className="pop-in fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-[60] mx-auto flex max-h-[var(--search-max-height)] w-[calc(100%-1rem)] max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] shadow-[var(--shadow-pop)] outline-none [--search-max-height:calc(100dvh-1rem)] sm:top-[12vh] sm:w-[calc(100%-1.5rem)] sm:[--search-max-height:70dvh]"
        >
          <Dialog.Title className="sr-only">{t.search.dialogTitle}</Dialog.Title>
          <div
            className={cx(
              "flex items-center gap-2.5 px-3.5 sm:gap-3 sm:px-4",
              showBody && "border-b border-[var(--line)]",
            )}
          >
            <Search className="h-4.5 w-4.5 shrink-0 text-[var(--fg-faint)]" />
            <input
              ref={inputRef}
              type="search"
              enterKeyHint="search"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.search.placeholder}
              className="h-12 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[var(--fg-faint)] sm:h-13 sm:text-[15px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                aria-label={t.search.clearInputAria}
                className="cursor-pointer rounded-md p-1.5 text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <Dialog.Close asChild>
              <button
                type="button"
                className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-[13.5px] font-medium text-[var(--fg-muted)] active:bg-[var(--bg-subtle)] sm:hidden"
              >
                {t.common.cancel}
              </button>
            </Dialog.Close>
            {!query && (
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="hidden cursor-pointer rounded-md p-1.5 text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] sm:inline-flex"
                  aria-label={t.common.close}
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            )}
          </div>

          {showBody && (
            <div ref={listRef} className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 sm:p-2">
              {hits.map((hit, i) => (
                <button key={formatHash(hit.route)} type="button" data-idx={i}
                  onPointerMove={(e) => { if (e.pointerType === "mouse") setSel(i); }}
                  onClick={() => openInstantRoute(hit.route)}
                  className={cx(
                    "flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-[var(--accent-soft)]",
                    i === sel && "bg-[var(--accent-soft)]",
                  )}>
                  <Cpu className="size-4 shrink-0 text-[var(--accent-fg)]" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <code className="text-sm font-semibold">{hit.name}</code>
                      <span className="text-xs text-[var(--accent-fg)]">{hit.type}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[13px] text-[var(--fg-muted)]">{hit.summary}</p>
                  </div>
                  <span className="hidden text-xs text-[var(--fg-muted)] sm:inline">{t.search.referenceBadge}</span>
                  {i === sel ? <CornerDownLeft className="size-4 shrink-0" /> : <ArrowUpRight className="size-4 shrink-0" />}
                </button>
              ))}
              {hits.length > 0 && results.length > 0 && (
                <p className="mt-2 border-t border-[var(--line)] px-3 pt-3 pb-1 text-xs text-[var(--fg-muted)]">{t.search.manualSectionHeader}</p>
              )}

              {error ? (
                <p className="p-6 text-center text-sm text-[var(--del-line)]">{error}</p>
              ) : !index ? (
                <p className="p-6 text-center text-sm text-[var(--fg-faint)]">{t.search.loadingIndex}</p>
              ) : results.length === 0 && !hits.length ? (
                <p className="p-6 text-center text-sm text-[var(--fg-faint)]">{t.search.noResults}</p>
              ) : (
                results.map((r, i) => {
                  const chapterLabel =
                    lang === "en" ? r.chapter_title : r.chapter_title_zh || r.chapter_title;
                  const sectionLabel =
                    lang === "en" ? r.section_title : r.section_title_zh || r.section_title;
                  const showSection =
                    Boolean(sectionLabel) &&
                    sectionLabel !== chapterLabel &&
                    r.kind !== "heading";
                  const displayAnchor = pickDisplayAnchor(r, normalizedQueryLower);
                  const zhClean = (r.zh ?? "").trim();
                  const enClean = r.en.trim();
                  const fallbackTitle =
                    sectionLabel || chapterLabel || (displayAnchor ? `#${displayAnchor}` : "");
                  const primaryText =
                    lang === "en"
                      ? enClean || zhClean || fallbackTitle
                      : zhClean || enClean || fallbackTitle;
                  const primaryLang =
                    lang === "en"
                      ? enClean
                        ? "en"
                        : "zh-CN"
                      : zhClean
                        ? "zh-CN"
                        : "en";
                  const secondaryRaw = lang === "en" ? zhClean : enClean;
                  const secondaryText =
                    zhClean && enClean && zhClean !== enClean ? secondaryRaw : "";
                  const secondaryLang = lang === "en" ? "zh-CN" : "en";

                  return (
                    <button
                      key={`${r.chapter_id}:${r.unit_id}:${i}`}
                      type="button"
                      data-idx={i + hits.length}
                      onPointerMove={(e) => {
                        if (e.pointerType === "mouse") setSel(i + hits.length);
                      }}
                      onClick={() => pick(r)}
                      className={cx(
                        "block w-full cursor-pointer rounded-xl px-3 py-2.5 text-left transition-colors active:bg-[var(--accent-soft)] sm:px-3.5",
                        i + hits.length === sel ? "bg-[var(--accent-soft)]" : "",
                      )}
                    >
                      <div className="flex items-center gap-2 text-[12px] text-[var(--fg-faint)]">
                        <span className="truncate">
                          {chapterLabel}
                          {showSection ? ` › ${sectionLabel}` : ""}
                        </span>
                        {displayAnchor && (
                          <span className="shrink-0 truncate font-mono">#{displayAnchor}</span>
                        )}
                        {i + hits.length === sel && (
                          <CornerDownLeft className="ml-auto hidden h-3.5 w-3.5 shrink-0 sm:block" />
                        )}
                      </div>
                      <div
                        lang={primaryLang}
                        className={cx(
                          "mt-0.5 text-[14px] leading-relaxed text-[var(--fg)]",
                          r.kind === "heading" && "font-semibold",
                        )}
                      >
                        <Excerpt text={primaryText} terms={terms} />
                      </div>
                      {secondaryText && (
                        <div
                          lang={secondaryLang}
                          className="mt-0.5 text-[12.5px] leading-snug text-[var(--fg-muted)]"
                        >
                          <Excerpt text={secondaryText} terms={terms} max={110} />
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
