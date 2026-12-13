import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Link2,
  RotateCcw,
  Search,
  Zap,
  X,
} from "lucide-react";
import type {
  AnchorTarget,
  ToolsCatalog,
  ToolsCatalogCsr,
  ToolsCsrKind,
  ToolsXlen,
} from "../../types";
import { formatHash, type Route } from "../../lib/route";
import {
  decodeTrapCause,
  extractCsrFields,
  formatHexBigInt,
  generateCsrSnippets,
  parseHexBigInt,
  parseIsaString,
  resolveCsrWidth,
  setCsrFieldValue,
  toggleCsrBit,
} from "../../lib/tools";
import { toolsCsrsQueryOptions } from "../../utils/dataClient";
import { BitRuler } from "./BitRuler";
import { Segmented, cx } from "../ui";

interface CsrToolProps {
  catalog: ToolsCatalog;
  route: Route;
  demoMode: boolean;
  dataVersion: string;
  vParam?: string;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onCopyShareLink: () => void;
  onNotify: (msg: string) => void;
}

const QUICK_REGS = ["mstatus", "satp", "mcause", "scause", "misa", "dcsr", "dmcontrol"];
const TRAP_CAUSE_REGS = new Set(["mcause", "scause", "vscause"]);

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

function kindBadge(kind: ToolsCsrKind): string {
  if (kind === "debug_core") return "Debug Core";
  if (kind === "debug_dm") return "Debug DM";
  return "CSR";
}

function findRegByParam(csrs: ToolsCatalogCsr[], param?: string): ToolsCatalogCsr | undefined {
  if (!param) return csrs.find((c) => c.name === "mstatus") ?? csrs[0];
  const lower = param.trim().toLowerCase();
  const byId = csrs.find((c) => c.id.toLowerCase() === lower);
  if (byId) return byId;
  const byName = csrs.find((c) => c.name.toLowerCase() === lower);
  if (byName) return byName;
  if (/^0x[0-9a-f]+$/.test(lower)) {
    const addr = Number.parseInt(lower, 16);
    const byAddr = csrs.find((c) => c.address === addr);
    if (byAddr) return byAddr;
  }
  return csrs.find((c) => c.name === "mstatus") ?? csrs[0];
}

const FieldHexInput: React.FC<{
  ariaLabel: string;
  valueHex: string;
  maxValue: bigint;
  onCommit: (next: bigint) => void;
}> = ({ ariaLabel, valueHex, maxValue, onCommit }) => {
  const [draft, setDraft] = useState(valueHex);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(valueHex);
    }
  }, [valueHex, focused]);

  return (
    <input
      type="text"
      aria-label={ariaLabel}
      value={draft}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        const trimmed = draft.trim();
        if (!trimmed) {
          setDraft(valueHex);
          return;
        }
        const p = parseHexBigInt(trimmed, 64);
        if (p.ok) {
          const clamped = p.value > maxValue ? maxValue : p.value;
          onCommit(clamped);
          setDraft(`0x${clamped.toString(16)}`);
        } else {
          setDraft(valueHex);
        }
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (!trimmed || /^0[xXbB]$/.test(trimmed)) return;
        const p = parseHexBigInt(trimmed, 64);
        if (p.ok) {
          const clamped = p.value > maxValue ? maxValue : p.value;
          onCommit(clamped);
        }
      }}
      spellCheck={false}
      className="h-8 w-32 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] px-2.5 text-right font-mono text-[12.5px] tabular-nums text-[var(--fg)] outline-none focus:border-[var(--accent)]"
    />
  );
};

export const CsrTool: React.FC<CsrToolProps> = ({
  catalog,
  route,
  demoMode,
  dataVersion,
  vParam,
  onUpdateRoute,
  onCopyShareLink,
  onNotify,
}) => {
  const xlen: ToolsXlen = route.xlen === "32" ? 32 : 64;
  const [pickerQuery, setPickerQuery] = useState(route.q ?? "");
  const [kindFilter, setKindFilter] = useState<"all" | ToolsCsrKind>("all");
  const [selectedField, setSelectedField] = useState<string | null>(null);
  const [hoveredField, setHoveredField] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<"c" | "asm">("c");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const csrsQuery = useQuery(toolsCsrsQueryOptions(demoMode, dataVersion));
  const csrDetails = csrsQuery.data ?? null;

  const marchScope = useMemo(() => {
    if (!route.march) return null;
    const parsed = parseIsaString(route.march, catalog);
    return {
      canonical: parsed.canonicalString,
      ids: new Set(parsed.enabledCsrIds),
    };
  }, [route.march, catalog]);

  const activeReg = useMemo(
    () => findRegByParam(catalog.csrs, route.reg),
    [catalog.csrs, route.reg],
  );

  const activeWidth: 32 | 64 = activeReg ? resolveCsrWidth(activeReg, xlen) : xlen;
  const [valInput, setValInput] = useState<string>(route.val ?? "0x0");
  const lastPushedValRef = useRef<string | undefined>(route.val);
  const lastRegIdRef = useRef<string | undefined>(activeReg?.id);

  useEffect(() => {
    const regChanged = activeReg?.id !== lastRegIdRef.current;
    lastRegIdRef.current = activeReg?.id;
    if (!regChanged && route.val === lastPushedValRef.current) {
      return;
    }
    lastPushedValRef.current = route.val;
    setValInput(route.val ?? "0x0");
  }, [route.val, activeReg?.id]);

  const parsedVal = useMemo(
    () => parseHexBigInt(valInput, activeWidth),
    [valInput, activeWidth],
  );
  const currentValue = parsedVal.ok ? parsedVal.value : 0n;

  const activeDetail = activeReg ? csrDetails?.csrs[activeReg.id] : undefined;

  const extracted = useMemo(() => {
    if (!activeReg || !activeDetail) return null;
    return extractCsrFields(currentValue, xlen, activeDetail, activeReg);
  }, [activeReg, activeDetail, currentValue, xlen]);

  const isTrapCauseReg = Boolean(activeReg && TRAP_CAUSE_REGS.has(activeReg.name.toLowerCase()));
  const trapDecoded = useMemo(() => {
    if (!isTrapCauseReg) return null;
    return decodeTrapCause(currentValue, xlen, catalog.trap_causes);
  }, [isTrapCauseReg, currentValue, xlen, catalog.trap_causes]);

  const snippets = useMemo(() => {
    if (!activeReg) return null;
    return generateCsrSnippets(activeReg, activeDetail, currentValue, xlen, 0n);
  }, [activeReg, activeDetail, currentValue, xlen]);

  const filteredRegs = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    return catalog.csrs.filter((csr) => {
      if (marchScope && !marchScope.ids.has(csr.id)) return false;
      if (kindFilter !== "all" && csr.kind !== kindFilter) return false;
      if (q) {
        const hay = `${csr.name} ${csr.long_name} ${csr.address_hex} ${csr.priv_mode} ${csr.exts.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog.csrs, marchScope, kindFilter, pickerQuery]);

  const commitValue = (next: bigint) => {
    const hex = formatHexBigInt(next, activeWidth);
    const nextRouteVal = next === 0n ? undefined : hex;
    lastPushedValRef.current = nextRouteVal;
    setValInput(hex);
    onUpdateRoute({ val: nextRouteVal }, true);
  };

  const selectReg = (csr: ToolsCatalogCsr, presetVal?: string) => {
    setSelectedField(null);
    setHoveredField(null);
    const nextVal = presetVal ?? undefined;
    lastPushedValRef.current = nextVal;
    lastRegIdRef.current = csr.id;
    setValInput(nextVal ?? "0x0");
    onUpdateRoute({ reg: csr.name, val: nextVal }, true);
  };

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(`已复制${label}`);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
    } catch {
      onNotify("复制失败，请手动复制");
    }
  };

  const activeHighlight = hoveredField ?? selectedField;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[17.5rem_minmax(0,1fr)]">
      {/* Left sidebar: Register picker */}
      <aside className="flex flex-col rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] lg:max-h-[calc(100dvh-10rem)]">
        <div className="space-y-2.5 border-b border-[var(--line)] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-[var(--fg)]">寄存器列表</h2>
            <span className="font-mono text-[11.5px] text-[var(--fg-faint)]">
              {filteredRegs.length}
            </span>
          </div>

          <label className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] focus-within:border-[var(--accent)]">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--fg-faint)]" />
            <input
              type="text"
              value={pickerQuery}
              onChange={(e) => setPickerQuery(e.target.value)}
              placeholder="名称或 0x 地址…"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--fg-faint)]"
            />
            {pickerQuery && (
              <button
                type="button"
                onClick={() => setPickerQuery("")}
                aria-label="清空搜索"
                className="cursor-pointer text-[var(--fg-faint)] hover:text-[var(--fg)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </label>

          <div className="flex flex-wrap gap-1">
            {(
              [
                ["all", "全部"],
                ["csr", "CSR"],
                ["debug_core", "Debug Core"],
                ["debug_dm", "Debug DM"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setKindFilter(val)}
                className={cx(
                  "cursor-pointer rounded-md px-2 py-0.5 text-[11.5px] transition-colors",
                  kindFilter === val
                    ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-fg)]"
                    : "bg-[var(--bg-subtle)]/70 text-[var(--fg-muted)] hover:text-[var(--fg)]",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {marchScope && (
            <div className="flex items-center justify-between gap-1 rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2 py-1 font-mono text-[11px] text-[var(--accent-fg)]">
              <span className="truncate">-march={marchScope.canonical}</span>
              <button
                type="button"
                onClick={() => onUpdateRoute({ march: undefined }, true)}
                aria-label="清除 -march 筛选"
                className="shrink-0 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {/* Quick popular registers */}
        <div className="flex flex-wrap gap-1 border-b border-[var(--line)] bg-[var(--bg-subtle)]/35 px-3 py-2">
          {QUICK_REGS.map((name) => {
            const match = catalog.csrs.find((c) => c.name === name);
            if (!match) return null;
            const active = activeReg?.id === match.id;
            return (
              <button
                key={name}
                type="button"
                onClick={() => selectReg(match)}
                className={cx(
                  "cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                  active
                    ? "bg-[var(--accent)] font-medium text-white dark:text-[#141519]"
                    : "bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg)]",
                )}
              >
                {name}
              </button>
            );
          })}
        </div>

        {/* Scrollable register list */}
        <div className="scroll-quiet max-h-[16rem] flex-1 overflow-y-auto p-1.5 lg:max-h-none">
          <ul className="space-y-0.5">
            {filteredRegs.slice(0, 250).map((csr) => {
              const active = activeReg?.id === csr.id;
              return (
                <li key={csr.id}>
                  <button
                    type="button"
                    onClick={() => selectReg(csr)}
                    className={cx(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                      active
                        ? "bg-[var(--accent-soft)] text-[var(--accent-fg)]"
                        : "text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]",
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-[12.5px] font-semibold">
                          {csr.name}
                        </span>
                        <span className="rounded bg-[var(--bg-subtle)] px-1 font-mono text-[10px] text-[var(--fg-faint)]">
                          {csr.priv_mode}
                        </span>
                      </div>
                      <div className="truncate text-[11px] text-[var(--fg-faint)]">
                        {csr.long_name}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums opacity-80">
                      {csr.address_hex}
                    </span>
                  </button>
                </li>
              );
            })}
            {filteredRegs.length === 0 && (
              <li className="py-8 text-center text-[12.5px] text-[var(--fg-faint)]">
                无匹配寄存器
              </li>
            )}
          </ul>
        </div>
      </aside>

      {/* Main workbench */}
      <div className="min-w-0 space-y-4">
        {!activeReg ? (
          <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-8 text-center text-sm text-[var(--fg-faint)]">
            请从左侧选择一个 CSR 或 Debug 寄存器
          </div>
        ) : (
          <>
            {/* Register header & hex control */}
            <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] pb-3.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-mono text-[1.25rem] font-bold text-[var(--fg)]">
                      {activeReg.name}
                    </h2>
                    <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[12px] font-semibold text-[var(--accent-fg)]">
                      {activeReg.address_hex}
                    </span>
                    <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)]">
                      {activeReg.priv_mode} · {kindBadge(activeReg.kind)}
                    </span>
                    <span className="rounded-md border border-[var(--line)] px-2 py-0.5 font-mono text-[11px] text-[var(--fg-faint)]">
                      {String(activeReg.length)} ({activeWidth}-bit)
                    </span>
                  </div>
                  <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{activeReg.long_name}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Segmented
                    ariaLabel="XLEN 位宽"
                    value={String(xlen) as "32" | "64"}
                    onChange={(v) => onUpdateRoute({ xlen: v }, true)}
                    options={[
                      { value: "32", label: "RV32" },
                      { value: "64", label: "RV64" },
                    ]}
                  />
                  {!isTrapCauseReg && (
                    <button
                      type="button"
                      onClick={() => {
                        const mcause = catalog.csrs.find((c) => c.name === "mcause");
                        if (mcause) {
                          selectReg(
                            mcause,
                            xlen === 64 ? "0x8000000000000007" : "0x80000007",
                          );
                        }
                      }}
                      className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                    >
                      <Zap className="h-3.5 w-3.5 text-[var(--mod-line)]" />
                      <span>Trap Cause 速查</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onCopyShareLink}
                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">分享</span>
                  </button>
                  {anchorHref(activeReg.manual_anchor, vParam) && (
                    <a
                      href={anchorHref(activeReg.manual_anchor, vParam)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-soft)]"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      <span>手册</span>
                    </a>
                  )}
                </div>
              </div>

              {/* Hex Value Input Bar */}
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-xl border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2 focus-within:border-[var(--accent)]">
                  <span className="shrink-0 text-[12px] font-medium text-[var(--fg-faint)]">
                    寄存器值
                  </span>
                  <input
                    type="text"
                    value={valInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setValInput(raw);
                      const p = parseHexBigInt(raw, activeWidth);
                      if (p.ok) {
                        const nextRouteVal =
                          p.value === 0n ? undefined : formatHexBigInt(p.value, activeWidth);
                        lastPushedValRef.current = nextRouteVal;
                        onUpdateRoute({ val: nextRouteVal }, true);
                      }
                    }}
                    spellCheck={false}
                    className="min-w-0 flex-1 bg-transparent font-mono text-[14.5px] font-semibold tabular-nums text-[var(--fg)] outline-none"
                  />
                </label>

                <button
                  type="button"
                  onClick={() =>
                    void copyText("hex", formatHexBigInt(currentValue, activeWidth, { pad: true }), "十六进制值")
                  }
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 text-[12.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  {copiedKey === "hex" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>复制</span>
                </button>
                <button
                  type="button"
                  onClick={() => commitValue(0n)}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 text-[12.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>清零</span>
                </button>
              </div>

              {!parsedVal.ok && (
                <div className="flex items-center gap-2 rounded-lg bg-[var(--del-bg)] px-3 py-2 text-[12.5px] text-[var(--del-line)]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{parsedVal.error}</span>
                </div>
              )}
              {parsedVal.ok && parsedVal.clamped && (
                <div className="flex items-center gap-2 rounded-lg bg-[var(--mod-bg)] px-3 py-2 text-[12.5px] text-[var(--mod-line)]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>输入超出 {activeWidth} 位范围，已按低 {activeWidth} 位截断显示。</span>
                </div>
              )}

              {/* Trap Cause Quick-Decoder when mcause / scause / vscause */}
              {trapDecoded && (
                <div className="space-y-3 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/35 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Zap className="h-4 w-4 text-[var(--accent-fg)]" />
                      <span className="text-[13px] font-semibold text-[var(--fg)]">
                        Trap Cause 异常/中断速查
                      </span>
                      <span
                        className={cx(
                          "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                          trapDecoded.interrupt
                            ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                            : "bg-indigo-500/15 text-indigo-800 dark:text-indigo-300",
                        )}
                      >
                        {trapDecoded.categoryZh} (Bit {xlen - 1} = {trapDecoded.interrupt ? "1" : "0"})
                      </span>
                    </div>
                    <span className="font-mono text-[12px] text-[var(--fg-muted)]">
                      Code = {trapDecoded.code.toString(10)} ({trapDecoded.codeHex})
                    </span>
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-[var(--bg-elevated)] px-3 py-2.5">
                    <div>
                      <div className="text-[14.5px] font-semibold text-[var(--fg)]">
                        {trapDecoded.titleZh}
                      </div>
                      <div className="text-[12px] text-[var(--fg-muted)]" lang="en">
                        {trapDecoded.titleEn}
                      </div>
                    </div>
                    <select
                      aria-label="选择常见异常或中断码"
                      value=""
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (!raw) return;
                        const [isIntStr, codeStr] = raw.split(":");
                        const isInt = isIntStr === "1";
                        const codeVal = BigInt(codeStr);
                        const nextVal = isInt ? (1n << BigInt(xlen - 1)) | codeVal : codeVal;
                        commitValue(nextVal);
                      }}
                      className="h-8 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2 text-[12px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="">快速选择标准 Trap Cause…</option>
                      <optgroup label="同步异常 (Interrupt = 0)">
                        {catalog.trap_causes
                          .filter((c) => !c.interrupt)
                          .map((c) => (
                            <option key={`e-${c.code}`} value={`0:${c.code}`}>
                              [{c.code}] {c.label_zh}
                            </option>
                          ))}
                      </optgroup>
                      <optgroup label="异步中断 (Interrupt = 1)">
                        {catalog.trap_causes
                          .filter((c) => c.interrupt)
                          .map((c) => (
                            <option key={`i-${c.code}`} value={`1:${c.code}`}>
                              [{c.code}] {c.label_zh}
                            </option>
                          ))}
                      </optgroup>
                    </select>
                  </div>
                </div>
              )}

              {/* Interactive BitRuler */}
              {extracted ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px] text-[var(--fg-faint)]">
                    <span>点击底部 0/1 位格可直接翻转对应比特位</span>
                    <span className="font-mono text-[11px]">{extracted.hexPadded}</span>
                  </div>
                  <BitRuler
                    width={extracted.width}
                    segments={extracted.segments}
                    value={currentValue}
                    selectedId={selectedField}
                    hoveredId={hoveredField}
                    onHoverChange={setHoveredField}
                    onSelectSegment={(seg) => {
                      const key = seg.groupId ?? seg.id;
                      setSelectedField((cur) => (cur === key ? null : key));
                    }}
                    onToggleBit={(bitIdx) =>
                      commitValue(toggleCsrBit(currentValue, bitIdx, extracted.width))
                    }
                  />
                </div>
              ) : csrsQuery.isPending ? (
                <p className="py-4 text-center text-[13px] text-[var(--fg-faint)]">
                  正在加载寄存器位域定义…
                </p>
              ) : null}

              {activeDetail?.description && (
                <p className="text-[12.5px] leading-relaxed text-[var(--fg-muted)]" lang="en">
                  {activeDetail.description}
                </p>
              )}
            </section>

            {/* Interactive Field Editor Table */}
            {extracted && (
              <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-[14.5px] font-semibold text-[var(--fg)]">
                    位域编辑器（RV{extracted.width}）
                  </h3>
                  <span className="text-[12px] text-[var(--fg-faint)]">
                    {extracted.fields.length} 个位域
                  </span>
                </div>

                {extracted.fields.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-[var(--fg-faint)]">
                    该寄存器在 RV{extracted.width} 下未定义命名位域（可直接编辑上方十六进制值或点击位格）。
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--line)]">
                    {extracted.fields.map((ef) => {
                      const highlighted = activeHighlight === ef.field.name;
                      const isSingleBit = ef.bitWidth === 1;
                      const hasValues = Boolean(ef.field.values && ef.field.values.length > 0);
                      return (
                        <div
                          key={`${ef.field.name}-${ef.location}`}
                          onMouseEnter={() => setHoveredField(ef.field.name)}
                          onMouseLeave={() => setHoveredField(null)}
                          className={cx(
                            "flex flex-col gap-2 py-3 transition-colors sm:flex-row sm:items-start sm:justify-between sm:gap-4",
                            highlighted && "-mx-2 rounded-lg bg-[var(--accent-soft)]/35 px-2",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code className="font-mono text-[13.5px] font-semibold text-[var(--fg)]">
                                {ef.field.name}
                              </code>
                              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]">
                                [{ef.location}]
                              </span>
                              <span className="rounded border border-[var(--line)] px-1.5 py-0.5 text-[10.5px] text-[var(--fg-faint)]">
                                {ef.accessLabelZh}
                              </span>
                              {ef.field.reset_value !== undefined && (
                                <span className="font-mono text-[10.5px] text-[var(--fg-faint)]">
                                  reset={ef.field.reset_value}
                                </span>
                              )}
                            </div>
                            {ef.field.description && (
                              <p
                                className="mt-1 text-[12.5px] leading-relaxed text-[var(--fg-muted)]"
                                lang="en"
                              >
                                {ef.field.description}
                              </p>
                            )}
                            {ef.matchedEnum && (
                              <div className="mt-1 text-[12px] text-[var(--accent-fg)]">
                                当前枚举：
                                <span className="font-mono font-medium">
                                  {ef.matchedEnum.name ?? ef.matchedEnum.value}
                                </span>
                                {ef.matchedEnum.description ? ` — ${ef.matchedEnum.description}` : ""}
                              </div>
                            )}
                          </div>

                          {/* Control */}
                          <div className="flex shrink-0 items-center gap-2">
                            {isSingleBit ? (
                              <button
                                type="button"
                                onClick={() =>
                                  commitValue(
                                    setCsrFieldValue(
                                      currentValue,
                                      ef,
                                      ef.value === 0n ? 1n : 0n,
                                      extracted.width,
                                    ),
                                  )
                                }
                                className={cx(
                                  "inline-flex h-8 min-w-[4.25rem] cursor-pointer items-center justify-center rounded-lg border px-3 font-mono text-[12.5px] font-semibold transition-colors",
                                  ef.value === 1n
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-white dark:text-[#141519]"
                                    : "border-[var(--line-strong)] bg-[var(--bg)] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)]",
                                )}
                              >
                                {ef.value === 1n ? "1 (ON)" : "0 (OFF)"}
                              </button>
                            ) : hasValues ? (
                              <div className="flex items-center gap-1.5">
                                <select
                                  aria-label={`选择 ${ef.field.name} 枚举值`}
                                  value={ef.value.toString(10)}
                                  onChange={(e) => {
                                    const p = parseHexBigInt(e.target.value, 64);
                                    if (p.ok) {
                                      commitValue(
                                        setCsrFieldValue(currentValue, ef, p.value, extracted.width),
                                      );
                                    }
                                  }}
                                  className="h-8 max-w-[12rem] rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] px-2 font-mono text-[12px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
                                >
                                  {!ef.matchedEnum && (
                                    <option value={ef.value.toString(10)}>
                                      {ef.hexValue} (自定义)
                                    </option>
                                  )}
                                  {ef.field.values!.map((opt) => {
                                    const p = parseHexBigInt(opt.value, 64);
                                    const optKey = p.ok ? p.value.toString(10) : opt.value;
                                    return (
                                      <option key={opt.value} value={optKey}>
                                        {opt.value}
                                        {opt.name ? ` · ${opt.name}` : ""}
                                      </option>
                                    );
                                  })}
                                </select>
                              </div>
                            ) : (
                              <FieldHexInput
                                ariaLabel={`编辑 ${ef.field.name}`}
                                valueHex={ef.hexValue}
                                maxValue={ef.maxValue}
                                onCommit={(clamped) =>
                                  commitValue(
                                    setCsrFieldValue(currentValue, ef, clamped, extracted.width),
                                  )
                                }
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Live C Macro & Assembly Snippets */}
            {snippets && (
              <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-[14.5px] font-semibold text-[var(--fg)]">代码片段生成</h3>
                    <Segmented
                      ariaLabel="代码语言"
                      value={snippetTab}
                      onChange={setSnippetTab}
                      options={[
                        { value: "c", label: "C 位掩码宏" },
                        { value: "asm", label: "RISC-V 汇编" },
                      ]}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        snippetTab,
                        snippetTab === "c" ? snippets.cMacros : snippets.asmSnippet,
                        snippetTab === "c" ? "C 宏定义" : "汇编片段",
                      )
                    }
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                  >
                    {copiedKey === snippetTab ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>复制代码</span>
                  </button>
                </div>
                <pre className="max-h-[18rem] overflow-auto rounded-xl border border-[var(--line)] bg-[var(--bg-code)] p-3.5 font-mono text-[12px] leading-relaxed text-[var(--fg)]">
                  <code>{snippetTab === "c" ? snippets.cMacros : snippets.asmSnippet}</code>
                </pre>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};
