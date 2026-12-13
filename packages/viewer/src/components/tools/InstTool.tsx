import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Link2,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AnchorTarget,
  ToolsCatalog,
  ToolsCatalogInst,
  ToolsInstDetail,
  ToolsXlen,
} from "../../types";
import { formatHash, type Route } from "../../lib/route";
import {
  decodeInstruction,
  detectInstInput,
  encodeAssembly,
  parseIsaString,
  type DecodedInstruction,
} from "../../lib/tools";
import { toolsInstDetailsQueryOptions } from "../../utils/dataClient";
import { BitRuler, type BitSegment } from "./BitRuler";
import { Segmented, cx } from "../ui";

interface InstToolProps {
  catalog: ToolsCatalog;
  route: Route;
  demoMode: boolean;
  dataVersion: string;
  vParam?: string;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onCopyShareLink: () => void;
  onNotify: (msg: string) => void;
}

const PRESETS: Array<{ label: string; value: string; hint: string }> = [
  { label: "addi a0, a1, -16", value: "addi a0, a1, -16", hint: "汇编编码" },
  { label: "0x30200073", value: "0x30200073", hint: "mret" },
  { label: "0x00812083", value: "0x00812083", hint: "lw ra, 8(sp)" },
  { label: "beq t0, t1, 16", value: "beq t0, t1, 16", hint: "B-type 立即数" },
  { label: "0x0505", value: "0x0505", hint: "16位压缩 c.addi" },
];

const PAGE_SIZE = 60;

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

function groupBinary(bin: string): string {
  return bin.replace(/(.{4})(?=.)/g, "$1 ");
}

function buildTemplateSegments(inst: ToolsCatalogInst, detail?: ToolsInstDetail): BitSegment[] {
  const segs: BitSegment[] = [];
  if (detail && detail.variables.length > 0) {
    for (const v of detail.variables) {
      const parts = v.location
        .split("|")
        .map((p) => p.trim())
        .filter(Boolean);
      const lower = v.name.toLowerCase();
      const kind =
        lower === "xd" || lower === "rd" || lower === "fd" || lower === "vd"
          ? "rd"
          : lower === "xs1" || lower === "rs1" || lower === "fs1" || lower === "vs1"
            ? "rs1"
            : lower === "xs2" || lower === "rs2" || lower === "fs2" || lower === "vs2"
              ? "rs2"
              : lower === "csr"
                ? "csr"
                : "imm";
      parts.forEach((part, idx) => {
        const m = /^(\d+)\s*[-:]\s*(\d+)$/.exec(part);
        const msb = m ? Math.max(Number(m[1]), Number(m[2])) : Number(part);
        const lsb = m ? Math.min(Number(m[1]), Number(m[2])) : Number(part);
        if (!Number.isFinite(msb) || !Number.isFinite(lsb)) return;
        segs.push({
          id: `${v.name}-${idx}`,
          groupId: v.name,
          msb,
          lsb,
          label: v.name,
          sublabel: msb === lsb ? `bit ${msb}` : `${msb}:${lsb}`,
          kind,
          clickable: true,
        });
      });
    }
  }

  // Add fixed bit runs from pattern
  const len = inst.length;
  let i = 0;
  while (i < len) {
    if (inst.pattern[i] === "-") {
      i++;
      continue;
    }
    const start = i;
    while (i < len && inst.pattern[i] !== "-") i++;
    const bits = inst.pattern.slice(start, i);
    const msb = len - 1 - start;
    const lsb = len - i;
    segs.push({
      id: `fixed-${msb}-${lsb}`,
      msb,
      lsb,
      label: lsb === 0 && msb <= 6 ? "opcode" : bits.length <= 4 ? bits : "fixed",
      sublabel: bits,
      bits,
      kind: lsb === 0 && msb <= 6 ? "opcode" : "fixed",
    });
  }
  return segs;
}

export const InstTool: React.FC<InstToolProps> = ({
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
  const query = route.q ?? "";
  const [extFilter, setExtFilter] = useState<string>("all");
  const [lenFilter, setLenFilter] = useState<"all" | "16" | "32">("all");
  const [selectedSeg, setSelectedSeg] = useState<string | null>(null);
  const [hoveredSeg, setHoveredSeg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  const detailsQuery = useQuery(toolsInstDetailsQueryOptions(demoMode, dataVersion));
  const instDetails = detailsQuery.data ?? null;

  const marchScope = useMemo(() => {
    if (!route.march) return null;
    const parsed = parseIsaString(route.march, catalog);
    return {
      raw: route.march,
      canonical: parsed.canonicalString,
      ids: new Set(parsed.enabledInstructionIds),
    };
  }, [route.march, catalog]);

  const detection = useMemo(() => detectInstInput(query), [query]);

  const codecOutcome = useMemo(() => {
    if (detection.kind === "word") {
      const res = decodeInstruction(detection.word, catalog, instDetails, {
        xlen,
        width: detection.width,
      });
      return { mode: "decode" as const, res };
    }
    if (detection.kind === "assembly") {
      const res = encodeAssembly(query, catalog, instDetails, { xlen });
      return { mode: "encode" as const, res };
    }
    return { mode: "browse" as const };
  }, [detection, query, catalog, instDetails, xlen]);

  // Exact mnemonic match when browsing (e.g. user clicked "addi" or typed "mret")
  const exactMnemonicInst = useMemo(() => {
    if (codecOutcome.mode !== "browse") return null;
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const matches = catalog.instructions.filter((i) => i.name.toLowerCase() === q);
    if (matches.length === 0) return null;
    return (
      matches.find((i) => i.xlen === xlen) ??
      matches.find((i) => i.xlen === undefined) ??
      matches[0]
    );
  }, [codecOutcome.mode, query, catalog.instructions, xlen]);

  // If the exact mnemonic is a 0-operand instruction (like `mret`), auto-decode its fixed word!
  const activeDecoded: DecodedInstruction | null = useMemo(() => {
    if (codecOutcome.mode === "decode" && codecOutcome.res.ok) {
      return codecOutcome.res.decoded;
    }
    if (codecOutcome.mode === "encode" && codecOutcome.res.ok) {
      return codecOutcome.res.decoded;
    }
    if (exactMnemonicInst && exactMnemonicInst.variables.length === 0) {
      const r = decodeInstruction(exactMnemonicInst.match, catalog, instDetails, {
        xlen,
        width: exactMnemonicInst.length,
      });
      if (r.ok) return r.decoded;
    }
    return null;
  }, [codecOutcome, exactMnemonicInst, catalog, instDetails, xlen]);

  const allExts = useMemo(() => {
    const set = new Set<string>();
    for (const inst of catalog.instructions) {
      for (const e of inst.exts) set.add(e);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [catalog.instructions]);

  const filteredInsts = useMemo(() => {
    const qLower = detection.kind === "search" ? detection.query.toLowerCase() : "";
    return catalog.instructions.filter((inst) => {
      if (marchScope && !marchScope.ids.has(inst.id)) return false;
      if (extFilter !== "all" && !inst.exts.includes(extFilter)) return false;
      if (lenFilter !== "all" && String(inst.length) !== lenFilter) return false;
      if (qLower) {
        const hay = `${inst.name} ${inst.long_name} ${inst.assembly} ${inst.exts.join(" ")}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });
  }, [catalog.instructions, marchScope, extFilter, lenFilter, detection]);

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

  const setInput = (next: string) => {
    setSelectedSeg(null);
    setVisibleLimit(PAGE_SIZE);
    onUpdateRoute({ q: next || undefined }, true);
  };

  const activeHighlight = hoveredSeg ?? selectedSeg;
  const activeDetail: ToolsInstDetail | undefined = activeDecoded
    ? (activeDecoded.detail ?? instDetails?.instructions[activeDecoded.inst.id])
    : exactMnemonicInst
      ? instDetails?.instructions[exactMnemonicInst.id]
      : undefined;

  const templateSegments = useMemo(() => {
    if (activeDecoded || !exactMnemonicInst) return [];
    return buildTemplateSegments(exactMnemonicInst, activeDetail);
  }, [activeDecoded, exactMnemonicInst, activeDetail]);

  const decodeError =
    codecOutcome.mode === "decode" && !codecOutcome.res.ok
      ? codecOutcome.res.error
      : codecOutcome.mode === "encode" && !codecOutcome.res.ok
        ? codecOutcome.res.error
        : null;

  const pseudoExpanded =
    codecOutcome.mode === "encode" && codecOutcome.res.ok
      ? codecOutcome.res.pseudoExpanded
      : undefined;

  return (
    <div className="space-y-5">
      {/* Input card */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15.5px] font-semibold text-[var(--fg)]">指令编解码与检索</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--fg-muted)]">
              支持输入 16/32 位十六进制或二进制机器码解码、输入汇编语句编码，或按助记符筛选
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Segmented
              ariaLabel="XLEN 位宽"
              value={String(xlen) as "32" | "64"}
              onChange={(v) => onUpdateRoute({ xlen: v }, true)}
              options={[
                { value: "32", label: "RV32" },
                { value: "64", label: "RV64" },
              ]}
            />
            <button
              type="button"
              onClick={onCopyShareLink}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12.5px] text-[var(--fg-muted)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">复制分享链接</span>
            </button>
          </div>
        </div>

        {/* Smart single input */}
        <div className="mt-3.5 flex items-center gap-2 rounded-xl border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2 focus-within:border-[var(--accent)]">
          <Search className="h-4 w-4 shrink-0 text-[var(--fg-faint)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="none"
            placeholder="例如：0x30200073 · 0x0505 · 0b0000... · addi a0, a1, -16 · beq"
            className="min-w-0 flex-1 bg-transparent font-mono text-[14px] text-[var(--fg)] outline-none placeholder:font-sans placeholder:text-[var(--fg-faint)]"
          />
          {detection.kind !== "empty" && (
            <span className="hidden shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-fg)] sm:inline">
              {detection.kind === "word"
                ? `${detection.width}-bit 机器码解码`
                : detection.kind === "assembly"
                  ? "汇编编码"
                  : "指令检索"}
            </span>
          )}
          {query && (
            <button
              type="button"
              onClick={() => setInput("")}
              aria-label="清空输入"
              className="cursor-pointer rounded-md p-1 text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Presets */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--fg-faint)]">示例：</span>
          {PRESETS.map((p) => (
            <button
              key={p.value}
              type="button"
              onClick={() => setInput(p.value)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--bg-subtle)]/55 px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <span>{p.label}</span>
              <span className="font-sans text-[10.5px] text-[var(--fg-faint)]">({p.hint})</span>
            </button>
          ))}
        </div>

        {/* Error banner */}
        {decodeError && (
          <div className="mt-3.5 flex items-start gap-2 rounded-xl border border-[var(--del-line)]/30 bg-[var(--del-bg)] px-3.5 py-2.5 text-[13px] text-[var(--del-line)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{decodeError}</span>
          </div>
        )}
      </section>

      {/* Decoded / Encoded result workbench */}
      {activeDecoded && (
        <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] pb-3.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[1.25rem] font-bold text-[var(--fg)]">
                  {activeDecoded.inst.name}
                </span>
                <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11.5px] font-semibold text-[var(--accent-fg)]">
                  {activeDecoded.width}-bit
                </span>
                {activeDecoded.inst.exts.map((ext) => (
                  <span
                    key={ext}
                    className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)]"
                  >
                    {ext}
                  </span>
                ))}
                {activeDecoded.inst.xlen && (
                  <span className="rounded-md border border-[var(--line)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--fg-faint)]">
                    仅 RV{activeDecoded.inst.xlen}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[13px] text-[var(--fg-muted)]">
                {activeDecoded.inst.long_name}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {anchorHref(activeDecoded.inst.manual_anchor, vParam) && (
                <a
                  href={anchorHref(activeDecoded.inst.manual_anchor, vParam)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] font-medium text-[var(--accent-fg)] transition-colors hover:border-[var(--accent)]/40 hover:bg-[var(--accent-soft)]"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>在手册中查看</span>
                </a>
              )}
            </div>
          </div>

          {pseudoExpanded && (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--accent)]/25 bg-[var(--accent-soft)]/50 px-3 py-2 text-[12.5px] text-[var(--accent-fg)]">
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>
                伪指令展开为：<code className="font-mono font-semibold">{pseudoExpanded}</code>
              </span>
            </div>
          )}

          {activeDecoded.warnings.length > 0 && (
            <div className="space-y-1 rounded-xl border border-[var(--mod-line)]/35 bg-[var(--mod-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--mod-line)]">
              {activeDecoded.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Disassembly & machine word summary */}
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--fg-faint)]">
                <span>反汇编（ABI 寄存器名）</span>
                <button
                  type="button"
                  onClick={() => void copyText("disasm", activeDecoded.disassembly, "反汇编")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-[var(--fg)]"
                >
                  {copiedKey === "disasm" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <div className="mt-1 font-mono text-[14.5px] font-semibold text-[var(--fg)]">
                {activeDecoded.disassembly}
              </div>
              {activeDecoded.disassemblyCanonical !== activeDecoded.disassembly && (
                <div className="mt-0.5 font-mono text-[11.5px] text-[var(--fg-faint)]">
                  规范名：{activeDecoded.disassemblyCanonical}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--fg-faint)]">
                <span>十六进制机器码</span>
                <button
                  type="button"
                  onClick={() => void copyText("hex", activeDecoded.hex, "十六进制")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-[var(--fg)]"
                >
                  {copiedKey === "hex" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <div className="mt-1 font-mono text-[14.5px] font-semibold tabular-nums text-[var(--fg)]">
                {activeDecoded.hex}
              </div>
              <div className="mt-0.5 font-mono text-[11.5px] text-[var(--fg-faint)]">
                小端字节序：
                {activeDecoded.width === 16
                  ? [activeDecoded.word & 0xff, (activeDecoded.word >>> 8) & 0xff]
                      .map((b) => b.toString(16).padStart(2, "0"))
                      .join(" ")
                  : [
                      activeDecoded.word & 0xff,
                      (activeDecoded.word >>> 8) & 0xff,
                      (activeDecoded.word >>> 16) & 0xff,
                      (activeDecoded.word >>> 24) & 0xff,
                    ]
                      .map((b) => b.toString(16).padStart(2, "0"))
                      .join(" ")}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--fg-faint)]">
                <span>二进制位串</span>
                <button
                  type="button"
                  onClick={() => void copyText("bin", `0b${activeDecoded.binary}`, "二进制")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-[var(--fg)]"
                >
                  {copiedKey === "bin" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <div className="mt-1 break-all font-mono text-[12px] leading-relaxed text-[var(--fg)]">
                {groupBinary(activeDecoded.binary)}
              </div>
            </div>
          </div>

          {/* Interactive BitRuler */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px] text-[var(--fg-faint)]">
              <span>交互位域标尺（悬停或点击任意字段高亮对应位段）</span>
              <span className="font-mono text-[11px]">syntax: {activeDecoded.inst.name} {activeDecoded.inst.assembly}</span>
            </div>
            <BitRuler
              width={activeDecoded.width}
              segments={activeDecoded.segments}
              value={activeDecoded.word}
              selectedId={selectedSeg}
              hoveredId={hoveredSeg}
              onHoverChange={setHoveredSeg}
              onSelectSegment={(seg) => {
                const key = seg.groupId ?? seg.id;
                setSelectedSeg((cur) => (cur === key ? null : key));
              }}
            />
          </div>

          {/* Decoded variables & step-by-step immediate breakdown */}
          {activeDecoded.variables.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-[13px] font-semibold text-[var(--fg)]">操作数与立即数拆解</h3>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {activeDecoded.variables.map((v) => {
                  const isHighlighted = activeHighlight === v.name;
                  return (
                    <div
                      key={v.name}
                      onMouseEnter={() => setHoveredSeg(v.name)}
                      onMouseLeave={() => setHoveredSeg(null)}
                      className={cx(
                        "rounded-xl border p-3 transition-colors",
                        isHighlighted
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]/35"
                          : "border-[var(--line)] bg-[var(--bg)]",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <code className="font-mono text-[13px] font-semibold text-[var(--fg)]">
                            {v.name}
                          </code>
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]">
                            位 [{v.location}]
                          </span>
                          {v.signExtend && (
                            <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-300">
                              符号扩展
                            </span>
                          )}
                          {v.leftShift > 0 && (
                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]">
                              &lt;&lt; {v.leftShift}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[13px] font-semibold text-[var(--accent-fg)]">
                          {v.displayValue}
                          {v.regInfo && v.regInfo.canonical !== v.regInfo.abi && (
                            <span className="ml-1.5 text-[11.5px] font-normal text-[var(--fg-faint)]">
                              ({v.regInfo.canonical})
                            </span>
                          )}
                        </div>
                      </div>

                      {v.csrMatch && (
                        <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
                          <span className="text-[var(--fg-muted)]">
                            CSR: {v.csrMatch.name} ({v.csrMatch.address_hex}) · {v.csrMatch.long_name}
                          </span>
                          <a
                            href={formatHash({
                              page: "tools",
                              tool: "csr",
                              reg: v.csrMatch.name,
                              xlen: String(xlen) as "32" | "64",
                              v: vParam,
                            })}
                            className="shrink-0 text-[var(--accent-fg)] hover:underline"
                          >
                            打开 CSR →
                          </a>
                        </div>
                      )}

                      {v.immSteps && v.immSteps.length > 0 && (
                        <ol className="mt-2 space-y-1 border-t border-[var(--line)] pt-2 text-[12px]">
                          {v.immSteps.map((step, i) => (
                            <li key={i} className="flex gap-2">
                              <span className="shrink-0 font-mono text-[11px] text-[var(--fg-faint)]">
                                {i + 1}.
                              </span>
                              <div className="min-w-0">
                                <span className="font-medium text-[var(--fg-muted)]">{step.title}：</span>
                                <span className="break-all font-mono text-[11.5px] text-[var(--fg)]">
                                  {step.detail}
                                </span>
                              </div>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Description & operation() IDL */}
          {activeDetail && (
            <div className="grid grid-cols-1 gap-3 border-t border-[var(--line)] pt-3.5 lg:grid-cols-2">
              {activeDetail.description && (
                <div>
                  <div className="mb-1 text-[12px] font-medium text-[var(--fg-faint)]">
                    规范说明 (UDB English)
                  </div>
                  <p className="text-[13px] leading-relaxed text-[var(--fg-muted)]" lang="en">
                    {activeDetail.description}
                  </p>
                </div>
              )}
              {activeDetail.operation && (
                <div>
                  <div className="mb-1 flex items-center justify-between text-[12px] font-medium text-[var(--fg-faint)]">
                    <span>operation() 伪代码 (UDB IDL)</span>
                    <button
                      type="button"
                      onClick={() => void copyText("idl", activeDetail.operation!, "IDL 伪代码")}
                      className="inline-flex cursor-pointer items-center gap-1 hover:text-[var(--fg)]"
                    >
                      {copiedKey === "idl" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>复制</span>
                    </button>
                  </div>
                  <pre className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--bg-code)] p-3 font-mono text-[12px] leading-relaxed text-[var(--fg)]">
                    <code>{activeDetail.operation}</code>
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* Alternative matches */}
          {activeDecoded.alternatives.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--line)] pt-3 text-[12px] text-[var(--fg-faint)]">
              <span>其他候选编码：</span>
              {activeDecoded.alternatives.slice(0, 6).map((alt) => (
                <button
                  key={alt.id}
                  type="button"
                  onClick={() => setInput(alt.name)}
                  className="cursor-pointer rounded border border-[var(--line)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
                >
                  {alt.name} ({alt.exts.join("/")})
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Template view when exact mnemonic matched (no operands provided yet) */}
      {!activeDecoded && exactMnemonicInst && (
        <section className="space-y-3.5 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] pb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[1.2rem] font-bold text-[var(--fg)]">
                  {exactMnemonicInst.name}
                </span>
                <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11.5px] font-semibold text-[var(--accent-fg)]">
                  {exactMnemonicInst.length}-bit
                </span>
                {exactMnemonicInst.exts.map((ext) => (
                  <span
                    key={ext}
                    className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)]"
                  >
                    {ext}
                  </span>
                ))}
              </div>
              <p className="mt-1 text-[13px] text-[var(--fg-muted)]">
                {exactMnemonicInst.long_name} ·{" "}
                <code className="font-mono text-[12.5px] text-[var(--fg)]">
                  {exactMnemonicInst.name} {exactMnemonicInst.assembly}
                </code>
              </p>
            </div>
            <div className="flex items-center gap-2">
              {anchorHref(exactMnemonicInst.manual_anchor, vParam) && (
                <a
                  href={anchorHref(exactMnemonicInst.manual_anchor, vParam)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-soft)]"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>在手册中查看</span>
                </a>
              )}
            </div>
          </div>

          <BitRuler
            width={exactMnemonicInst.length}
            segments={templateSegments}
            showBitRow={false}
            selectedId={selectedSeg}
            hoveredId={hoveredSeg}
            onHoverChange={setHoveredSeg}
            onSelectSegment={(seg) => setSelectedSeg(seg.groupId ?? seg.id)}
          />

          {activeDetail && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {activeDetail.description && (
                <p className="text-[13px] leading-relaxed text-[var(--fg-muted)]" lang="en">
                  {activeDetail.description}
                </p>
              )}
              {activeDetail.operation && (
                <pre className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--bg-code)] p-3 font-mono text-[12px] leading-relaxed text-[var(--fg)]">
                  <code>{activeDetail.operation}</code>
                </pre>
              )}
            </div>
          )}
        </section>
      )}

      {/* Extension-filtered instruction reference table */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--line)] pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14.5px] font-semibold text-[var(--fg)]">指令参考表</h3>
            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)]">
              {filteredInsts.length} 条
            </span>
            {marchScope && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[11.5px] text-[var(--accent-fg)]">
                <span>-march={marchScope.canonical}</span>
                <button
                  type="button"
                  onClick={() => onUpdateRoute({ march: undefined }, true)}
                  aria-label="清除 -march 筛选"
                  className="cursor-pointer hover:opacity-75"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="按扩展筛选"
              value={extFilter}
              onChange={(e) => {
                setExtFilter(e.target.value);
                setVisibleLimit(PAGE_SIZE);
              }}
              className="h-8 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
            >
              <option value="all">全部扩展 ({allExts.length})</option>
              {allExts.map((ext) => (
                <option key={ext} value={ext}>
                  {ext}
                </option>
              ))}
            </select>

            <Segmented
              ariaLabel="指令长度筛选"
              value={lenFilter}
              onChange={(v) => {
                setLenFilter(v);
                setVisibleLimit(PAGE_SIZE);
              }}
              options={[
                { value: "all", label: "全部" },
                { value: "32", label: "32-bit" },
                { value: "16", label: "16-bit" },
              ]}
            />
          </div>
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--line)] text-[11.5px] text-[var(--fg-faint)]">
                <th className="py-2 pr-3 font-medium">助记符</th>
                <th className="py-2 pr-3 font-medium">汇编格式</th>
                <th className="py-2 pr-3 font-medium">扩展</th>
                <th className="hidden py-2 pr-3 font-medium md:table-cell">位宽</th>
                <th className="hidden py-2 pr-3 font-medium lg:table-cell">说明</th>
                <th className="py-2 text-right font-medium">手册</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {filteredInsts.slice(0, visibleLimit).map((inst) => {
                const href = anchorHref(inst.manual_anchor, vParam);
                return (
                  <tr
                    key={inst.id}
                    onClick={() => setInput(inst.name)}
                    className="cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]/65"
                  >
                    <td className="py-2 pr-3 font-mono font-semibold text-[var(--accent-fg)]">
                      {inst.name}
                      {inst.xlen && (
                        <span className="ml-1 text-[10px] font-normal text-[var(--fg-faint)]">
                          RV{inst.xlen}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[12px] text-[var(--fg)]">
                      {inst.assembly ? `${inst.name} ${inst.assembly}` : inst.name}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap gap-1">
                        {inst.exts.slice(0, 3).map((e) => (
                          <span
                            key={e}
                            className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]"
                          >
                            {e}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="hidden py-2 pr-3 font-mono text-[12px] text-[var(--fg-muted)] md:table-cell">
                      {inst.length}b
                    </td>
                    <td className="hidden max-w-[20rem] truncate py-2 pr-3 text-[12.5px] text-[var(--fg-muted)] lg:table-cell">
                      {inst.long_name}
                    </td>
                    <td
                      className="py-2 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {href ? (
                        <a
                          href={href}
                          className="inline-flex items-center gap-1 text-[12px] text-[var(--fg-muted)] hover:text-[var(--accent-fg)]"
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
          {filteredInsts.length === 0 && (
            <p className="py-10 text-center text-[13px] text-[var(--fg-faint)]">
              当前筛选条件下没有匹配的指令
            </p>
          )}
          {filteredInsts.length > visibleLimit && (
            <div className="mt-3 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                className="cursor-pointer rounded-lg border border-[var(--line)] px-4 py-1.5 text-[12.5px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
              >
                加载更多（剩余 {filteredInsts.length - visibleLimit} 条）
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
