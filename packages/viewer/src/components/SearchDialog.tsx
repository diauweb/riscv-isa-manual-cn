import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import {
  ArrowUpRight,
  Binary,
  CornerDownLeft,
  Cpu,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type {
  SearchEntry,
  ToolsCatalog,
  ToolsCatalogCsr,
  ToolsCatalogInst,
  ToolsInstDetails,
} from "../types";
import type { ReadingLang } from "../lib/settings";
import { formatHash, type Route } from "../lib/route";
import {
  buildSearchIndex,
  runSearch,
  tokenizeQuery,
} from "../lib/search";
import {
  decodeInstruction,
  detectInstInput,
  encodeAssembly,
  type DecodedInstruction,
  type EncodeAssemblyResult,
} from "../lib/tools";
import {
  searchIndexQueryOptions,
  toolsCatalogQueryOptions,
  toolsInstDetailsQueryOptions,
} from "../utils/dataClient";
import { cx } from "./ui";

export type SearchInstantMatch =
  | { kind: "csr"; csr: ToolsCatalogCsr; fieldName?: string; matchedBy: "address" | "name" }
  | { kind: "decoded_inst"; decoded: DecodedInstruction }
  | { kind: "encoded_inst"; encoded: Extract<EncodeAssemblyResult, { ok: true }> }
  | { kind: "inst"; inst: ToolsCatalogInst };

export function resolveSearchInstantMatch(
  rawQuery: string,
  catalog: ToolsCatalog,
  instDetails?: ToolsInstDetails | null,
): SearchInstantMatch | null {
  const q = rawQuery.trim();
  if (!q) return null;

  // 1. Hex CSR / Debug register address (e.g. 0x300, 0x180, 0x7b0, 0x10)
  const hexAddrMatch = /^0[xX]([0-9a-fA-F]{1,3})$/.exec(q);
  if (hexAddrMatch) {
    const addr = Number.parseInt(hexAddrMatch[1], 16);
    const hits = catalog.csrs.filter((c) => c.address === addr);
    if (hits.length > 0) {
      const preferred =
        hits.find((c) => c.kind === "csr") ??
        hits.find((c) => c.kind === "debug_core") ??
        hits[0];
      return { kind: "csr", csr: preferred, matchedBy: "address" };
    }
  }

  // 2. Machine word decode or assembly encode
  const detection = detectInstInput(q);
  if (detection.kind === "word") {
    const res = decodeInstruction(detection.word, catalog, instDetails, {
      width: detection.width,
    });
    if (res.ok) {
      return { kind: "decoded_inst", decoded: res.decoded };
    }
  } else if (detection.kind === "assembly") {
    const res = encodeAssembly(q, catalog, instDetails);
    if (res.ok) {
      return { kind: "encoded_inst", encoded: res };
    }
  }

  // 3. Exact CSR name or csr.field (e.g. mstatus, mstatus.TSR, dmcontrol)
  const clean = q.replace(/^#+/, "");
  const dotIdx = clean.indexOf(".");
  if (dotIdx > 0 && !/\s/.test(clean)) {
    const left = clean.slice(0, dotIdx).toLowerCase();
    const right = clean.slice(dotIdx + 1);
    const csr =
      catalog.csrs.find((c) => c.name.toLowerCase() === left && c.kind === "csr") ??
      catalog.csrs.find((c) => c.name.toLowerCase() === left);
    if (csr && /^[A-Za-z][A-Za-z0-9_]*$/.test(right)) {
      return { kind: "csr", csr, fieldName: right, matchedBy: "name" };
    }
  }

  const lower = clean.toLowerCase();
  if (!/\s/.test(lower)) {
    const csr =
      catalog.csrs.find((c) => c.name.toLowerCase() === lower && c.kind === "csr") ??
      catalog.csrs.find((c) => c.name.toLowerCase() === lower);
    if (csr) {
      return { kind: "csr", csr, matchedBy: "name" };
    }

    // 4. Exact instruction mnemonic (e.g. addi, beq, c.addi, mret)
    const instMatches = catalog.instructions.filter((i) => i.name.toLowerCase() === lower);
    if (instMatches.length > 0) {
      const inst =
        instMatches.find((i) => i.xlen === undefined) ??
        instMatches.find((i) => i.xlen === 64) ??
        instMatches[0];
      return { kind: "inst", inst };
    }
  }

  return null;
}

interface SearchDialogProps {
  open: boolean;
  demoMode: boolean;
  dataVersion?: string;
  lang?: ReadingLang;
  vParam?: string;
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
  vParam,
  onClose,
  onPick,
  onNavigate,
}) => {
  const versionKey = demoMode ? "demo" : dataVersion;
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [vvHeight, setVvHeight] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const searchQuery = useQuery({
    ...searchIndexQueryOptions(demoMode, versionKey),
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

  const instantMatch = useMemo(() => {
    if (!toolsCatalogQuery.data || !query.trim()) return null;
    return resolveSearchInstantMatch(
      query,
      toolsCatalogQuery.data,
      toolsInstDetailsQuery.data ?? null,
    );
  }, [toolsCatalogQuery.data, toolsInstDetailsQuery.data, query]);

  const index = useMemo(
    () => (searchQuery.data ? buildSearchIndex(searchQuery.data) : null),
    [searchQuery.data],
  );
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

  const showBody = Boolean(error || instantMatch || terms.length > 0);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-[60] bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          style={vvHeight ? { maxHeight: `${Math.max(220, vvHeight - 20)}px` } : undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
            inputRef.current?.select();
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((i) => Math.min(results.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && results[sel]) {
              e.preventDefault();
              pick(results[sel]);
            }
          }}
          className="pop-in fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-[60] mx-auto flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] shadow-[var(--shadow-pop)] outline-none sm:top-[12vh] sm:max-h-[70dvh] sm:w-[calc(100%-1.5rem)]"
        >
          <Dialog.Title className="sr-only">搜索手册</Dialog.Title>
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
              placeholder="搜索章节、指令、CSR、0x300 或机器码…"
              className="h-12 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[var(--fg-faint)] sm:h-13 sm:text-[15px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                aria-label="清空输入"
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
                取消
              </button>
            </Dialog.Close>
            {!query && (
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="hidden cursor-pointer rounded-md p-1.5 text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] sm:inline-flex"
                  aria-label="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            )}
          </div>

          {showBody && (
            <div ref={listRef} className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 sm:p-2">
              {instantMatch && (
                <div className="mb-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 p-3">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent-fg)]">
                        {instantMatch.kind === "csr" ? (
                          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                        ) : instantMatch.kind === "inst" ? (
                          <Cpu className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Binary className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>
                          {instantMatch.kind === "csr"
                            ? "即时速查 · CSR / Debug"
                            : instantMatch.kind === "decoded_inst"
                              ? "即时解码 · 机器码"
                              : instantMatch.kind === "encoded_inst"
                                ? "即时编码 · 汇编"
                                : "即时速查 · 指令"}
                        </span>
                      </div>

                      {instantMatch.kind === "csr" && (
                        <div className="mt-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="font-mono text-[14px] font-semibold text-[var(--fg)]">
                              {instantMatch.fieldName
                                ? `${instantMatch.csr.name}.${instantMatch.fieldName}`
                                : instantMatch.csr.name}
                            </code>
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-fg)]">
                              {instantMatch.csr.address_hex}
                            </span>
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]">
                              {instantMatch.csr.priv_mode} · {String(instantMatch.csr.length)}
                            </span>
                          </div>
                          <p className="truncate text-[12px] text-[var(--fg-muted)]">
                            {instantMatch.csr.long_name} · {instantMatch.csr.field_count} 个位域
                          </p>
                        </div>
                      )}

                      {instantMatch.kind === "decoded_inst" && (
                        <div className="mt-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="font-mono text-[14px] font-semibold text-[var(--fg)]">
                              {instantMatch.decoded.disassembly}
                            </code>
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-fg)]">
                              {instantMatch.decoded.hex} ({instantMatch.decoded.width}-bit)
                            </span>
                          </div>
                          <p className="truncate text-[12px] text-[var(--fg-muted)]">
                            {instantMatch.decoded.inst.long_name} · {instantMatch.decoded.inst.exts.join(", ")}
                          </p>
                        </div>
                      )}

                      {instantMatch.kind === "encoded_inst" && (
                        <div className="mt-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="font-mono text-[14px] font-semibold text-[var(--fg)]">
                              {instantMatch.encoded.hex}
                            </code>
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-fg)]">
                              {instantMatch.encoded.decoded.disassembly}
                            </span>
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]">
                              {instantMatch.encoded.width}-bit
                            </span>
                          </div>
                          <p className="truncate text-[12px] text-[var(--fg-muted)]">
                            {instantMatch.encoded.decoded.inst.long_name}
                          </p>
                        </div>
                      )}

                      {instantMatch.kind === "inst" && (
                        <div className="mt-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="font-mono text-[14px] font-semibold text-[var(--fg)]">
                              {instantMatch.inst.assembly
                                ? `${instantMatch.inst.name} ${instantMatch.inst.assembly}`
                                : instantMatch.inst.name}
                            </code>
                            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-fg)]">
                              {instantMatch.inst.length}-bit
                            </span>
                            {instantMatch.inst.exts.slice(0, 2).map((e) => (
                              <span
                                key={e}
                                className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]"
                              >
                                {e}
                              </span>
                            ))}
                          </div>
                          <p className="truncate text-[12px] text-[var(--fg-muted)]">
                            {instantMatch.inst.long_name}
                          </p>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        if (instantMatch.kind === "csr") {
                          openInstantRoute({
                            page: "tools",
                            tool: "csr",
                            reg: instantMatch.csr.name,
                            v: vParam,
                          });
                        } else {
                          openInstantRoute({
                            page: "tools",
                            tool: "inst",
                            q: query.trim(),
                            v: vParam,
                          });
                        }
                      }}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 dark:text-[#141519]"
                    >
                      <span>在工具箱中打开</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {error ? (
                <p className="p-6 text-center text-sm text-[var(--del-line)]">{error}</p>
              ) : !index ? (
                <p className="p-6 text-center text-sm text-[var(--fg-faint)]">正在加载索引…</p>
              ) : results.length === 0 && !instantMatch ? (
                <p className="p-6 text-center text-sm text-[var(--fg-faint)]">无匹配结果</p>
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
                      data-idx={i}
                      onPointerMove={(e) => {
                        if (e.pointerType === "mouse") setSel(i);
                      }}
                      onClick={() => pick(r)}
                      className={cx(
                        "block w-full cursor-pointer rounded-xl px-3 py-2.5 text-left transition-colors active:bg-[var(--accent-soft)] sm:px-3.5",
                        i === sel ? "bg-[var(--accent-soft)]" : "",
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
                        {i === sel && (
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
