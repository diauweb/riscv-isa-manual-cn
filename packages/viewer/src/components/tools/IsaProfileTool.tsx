import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Link2,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { AnchorTarget, ToolsCatalog, ToolsCatalogExt } from "../../types";
import { formatHash, type Route } from "../../lib/route";
import {
  buildProfileMatrix,
  compareIsaWithProfile,
  parseIsaString,
  type ProfileMatrixCell,
} from "../../lib/tools";
import { Switch, cx } from "../ui";

interface IsaProfileToolProps {
  catalog: ToolsCatalog;
  route: Route;
  vParam?: string;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onCopyShareLink: () => void;
  onNotify: (msg: string) => void;
}

const MARCH_PRESETS: Array<{ label: string; value: string; hint: string }> = [
  { label: "rv64gc", value: "rv64gc", hint: "通用 64 位" },
  { label: "rv32imac", value: "rv32imac", hint: "嵌入式 32 位" },
  { label: "rv64gc_zba_zbb_zbs", value: "rv64gc_zba_zbb_zbs", hint: "含位操作" },
  { label: "rv64gcv", value: "rv64gcv", hint: "含向量 V" },
  { label: "rv64id", value: "rv64id", hint: "隐式推导 F/Zicsr" },
  { label: "rv64ic_zcf", value: "rv64ic_zcf", hint: "RV32 专属校验示例" },
  { label: "rv64gc_zfinx", value: "rv64gc_zfinx", hint: "扩展冲突示例" },
];

const DEFAULT_PROFILE_NAMES = ["RVA20U64", "RVA22U64", "RVA23U64", "RVB23U64"];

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

function presenceBadge(cell: ProfileMatrixCell): { label: string; className: string } {
  switch (cell) {
    case "mandatory":
      return {
        label: "必需",
        className:
          "border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:border-emerald-400/35 dark:text-emerald-300",
      };
    case "optional":
      return {
        label: "可选",
        className:
          "border-sky-500/35 bg-sky-500/12 text-sky-800 dark:border-sky-400/35 dark:text-sky-300",
      };
    case "expansion":
      return {
        label: "扩展",
        className:
          "border-violet-500/35 bg-violet-500/12 text-violet-800 dark:border-violet-400/35 dark:text-violet-300",
      };
    case "development":
      return {
        label: "开发",
        className:
          "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:text-amber-300",
      };
    case "localized":
      return {
        label: "本地化",
        className:
          "border-[var(--line-strong)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]",
      };
    default:
      return {
        label: "—",
        className: "border-transparent text-[var(--fg-faint)]",
      };
  }
}

export const IsaProfileTool: React.FC<IsaProfileToolProps> = ({
  catalog,
  route,
  vParam,
  onUpdateRoute,
  onCopyShareLink,
  onNotify,
}) => {
  const marchInput = route.march ?? "rv64gc_zba_zbb";
  const [diffOnly, setDiffOnly] = useState(false);
  const [matrixFilter, setMatrixFilter] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const extByLower = useMemo(() => {
    const m = new Map<string, ToolsCatalogExt>();
    for (const e of catalog.extensions) {
      m.set(e.name.toLowerCase(), e);
    }
    return m;
  }, [catalog.extensions]);

  const parsed = useMemo(() => parseIsaString(marchInput, catalog), [marchInput, catalog]);

  // Selected profiles for side-by-side matrix
  const selectedProfileNames = useMemo(() => {
    if (route.profile) {
      const wanted = route.profile
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const valid = wanted.filter((name) =>
        catalog.profiles.some((p) => p.name.toLowerCase() === name.toLowerCase()),
      );
      if (valid.length > 0) {
        return valid.map(
          (w) => catalog.profiles.find((p) => p.name.toLowerCase() === w.toLowerCase())!.name,
        );
      }
    }
    const defaults = DEFAULT_PROFILE_NAMES.filter((n) =>
      catalog.profiles.some((p) => p.name === n),
    );
    return defaults.length > 0 ? defaults : catalog.profiles.slice(0, 4).map((p) => p.name);
  }, [route.profile, catalog.profiles]);

  const selectedProfiles = useMemo(
    () =>
      selectedProfileNames
        .map((name) => catalog.profiles.find((p) => p.name === name))
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
    [selectedProfileNames, catalog.profiles],
  );

  const profileComparisons = useMemo(() => {
    if (!parsed.ok) return [];
    return selectedProfiles.map((p) => compareIsaWithProfile(parsed, p));
  }, [parsed, selectedProfiles]);

  const matrixRows = useMemo(() => {
    const rows = buildProfileMatrix(selectedProfiles, { diffOnly });
    const q = matrixFilter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const ext = extByLower.get(row.extName.toLowerCase());
      const hay = `${row.extName} ${ext?.long_name ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [selectedProfiles, diffOnly, matrixFilter, extByLower]);

  const toggleProfile = (name: string) => {
    const exists = selectedProfileNames.includes(name);
    let next: string[];
    if (exists) {
      if (selectedProfileNames.length <= 1) return;
      next = selectedProfileNames.filter((n) => n !== name);
    } else {
      next = [...selectedProfileNames, name];
    }
    onUpdateRoute({ profile: next.join(",") }, true);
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

  const instLink = formatHash({
    page: "tools",
    tool: "inst",
    march: parsed.canonicalString || marchInput,
    xlen: String(parsed.xlen) as "32" | "64",
    v: vParam,
  });

  const csrLink = formatHash({
    page: "tools",
    tool: "csr",
    march: parsed.canonicalString || marchInput,
    xlen: String(parsed.xlen) as "32" | "64",
    v: vParam,
  });

  const errors = parsed.diagnostics.filter((d) => d.level === "error");
  const warnings = parsed.diagnostics.filter((d) => d.level === "warning");
  const infos = parsed.diagnostics.filter((d) => d.level === "info");

  return (
    <div className="space-y-5">
      {/* -march Analyzer */}
      <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15.5px] font-semibold text-[var(--fg)]">
              <code className="font-mono">-march</code> ISA 字符串解析与依赖校验
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--fg-muted)]">
              自动规范化排序、展开 G 宏与传递依赖、检查前置缺失与扩展冲突，并统计激活的指令与 CSR
            </p>
          </div>
          <button
            type="button"
            onClick={onCopyShareLink}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] px-2.5 text-[12.5px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>复制分享链接</span>
          </button>
        </div>

        {/* Input */}
        <div className="flex items-center gap-2 rounded-xl border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2 focus-within:border-[var(--accent)]">
          <span className="shrink-0 font-mono text-[13px] font-medium text-[var(--fg-faint)]">
            -march=
          </span>
          <input
            type="text"
            value={marchInput}
            onChange={(e) => onUpdateRoute({ march: e.target.value || undefined }, true)}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="none"
            placeholder="例如：rv64gc_zba_zbb_zbs"
            className="min-w-0 flex-1 bg-transparent font-mono text-[14.5px] font-medium text-[var(--fg)] outline-none placeholder:font-sans placeholder:text-[var(--fg-faint)]"
          />
          {marchInput && (
            <button
              type="button"
              onClick={() => onUpdateRoute({ march: "rv64gc" }, true)}
              aria-label="重置为 rv64gc"
              className="cursor-pointer rounded p-1 text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Presets */}
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--fg-faint)]">常用配置：</span>
          {MARCH_PRESETS.map((p) => (
            <button
              key={p.value}
              type="button"
              onClick={() => onUpdateRoute({ march: p.value }, true)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--bg-subtle)]/55 px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <span>{p.label}</span>
              <span className="font-sans text-[10.5px] text-[var(--fg-faint)]">({p.hint})</span>
            </button>
          ))}
        </div>

        {/* Canonical String & Macro Expansion */}
        {parsed.canonicalString && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="font-medium text-[var(--fg-muted)]">规范形式：</span>
              <code className="font-mono text-[13.5px] font-semibold text-[var(--fg)]">
                {parsed.canonicalString}
              </code>
              {parsed.usedGShortcut && (
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-fg)]">
                  <Sparkles className="h-3 w-3" />G 已展开为 IMAFD + Zicsr + Zifencei
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {marchInput.trim().toLowerCase() !== parsed.canonicalString.toLowerCase() && (
                <button
                  type="button"
                  onClick={() => onUpdateRoute({ march: parsed.canonicalString }, true)}
                  className="cursor-pointer rounded-md bg-[var(--accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent-fg)] hover:opacity-90"
                >
                  采用规范写法
                </button>
              )}
              <button
                type="button"
                onClick={() => void copyText("canon", parsed.canonicalString, "规范 -march")}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[12px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
              >
                {copiedKey === "canon" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>复制</span>
              </button>
            </div>
          </div>
        )}

        {/* Diagnostics */}
        {(errors.length > 0 || warnings.length > 0 || infos.length > 0) && (
          <div className="space-y-1.5">
            {errors.map((d, i) => (
              <div
                key={`e-${i}`}
                className="flex items-start gap-2 rounded-xl border border-[var(--del-line)]/30 bg-[var(--del-bg)] px-3 py-2 text-[12.5px] text-[var(--del-line)]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{d.message}</span>
              </div>
            ))}
            {warnings.map((d, i) => (
              <div
                key={`w-${i}`}
                className="flex items-start gap-2 rounded-xl border border-[var(--mod-line)]/30 bg-[var(--mod-bg)] px-3 py-2 text-[12.5px] text-[var(--mod-line)]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{d.message}</span>
              </div>
            ))}
            {infos.map((d, i) => (
              <div
                key={`i-${i}`}
                className="flex items-start gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)]/60 px-3 py-2 text-[12.5px] text-[var(--fg-muted)]"
              >
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{d.message}</span>
              </div>
            ))}
          </div>
        )}

        {/* Metrics & Clickable Deep Links into InstTool / CsrTool */}
        {parsed.ok && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5">
              <div className="text-[11.5px] text-[var(--fg-faint)]">基础架构与生效扩展</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="font-mono text-[1.25rem] font-bold text-[var(--fg)]">
                  RV{parsed.xlen}
                  {parsed.base}
                </span>
                <span className="text-[12.5px] text-[var(--fg-muted)]">
                  共 {parsed.effectiveExts.length} 个扩展（含 {parsed.impliedExts.length} 个隐式依赖）
                </span>
              </div>
            </div>

            <a
              href={instLink}
              className="group flex flex-col justify-between rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 transition-colors hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)]/25"
            >
              <div className="flex items-center justify-between text-[11.5px] text-[var(--fg-faint)]">
                <span>已激活指令数</span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-fg)] transition-transform group-hover:translate-x-0.5" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="font-mono text-[1.25rem] font-bold tabular-nums text-[var(--accent-fg)]">
                  {parsed.enabledInstructionCount}
                </span>
                <span className="text-[12px] text-[var(--fg-muted)] group-hover:text-[var(--accent-fg)]">
                  在指令编解码器中筛选
                </span>
              </div>
            </a>

            <a
              href={csrLink}
              className="group flex flex-col justify-between rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 transition-colors hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)]/25"
            >
              <div className="flex items-center justify-between text-[11.5px] text-[var(--fg-faint)]">
                <span>已激活 CSR 数</span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-fg)] transition-transform group-hover:translate-x-0.5" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="font-mono text-[1.25rem] font-bold tabular-nums text-[var(--accent-fg)]">
                  {parsed.enabledCsrCount}
                </span>
                <span className="text-[12px] text-[var(--fg-muted)] group-hover:text-[var(--accent-fg)]">
                  在 CSR 计算器中筛选
                </span>
              </div>
            </a>
          </div>
        )}

        {/* Active Extensions Breakdown */}
        {parsed.effectiveExts.length > 0 && (
          <div className="space-y-2 border-t border-[var(--line)] pt-3">
            <div className="text-[12px] font-medium text-[var(--fg-faint)]">
              生效扩展明细（实线为显式指定，虚线为传递隐式引入；点击跳转手册）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {parsed.effectiveExts.map((extName) => {
                const isImplied = parsed.impliedExts.includes(extName);
                const ext = extByLower.get(extName.toLowerCase());
                const href = anchorHref(ext?.manual_anchor, vParam);
                const chipClass = cx(
                  "inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[12px] transition-colors",
                  isImplied
                    ? "border-dashed border-[var(--line-strong)] bg-[var(--bg-subtle)]/40 text-[var(--fg-muted)]"
                    : "border-[var(--accent)]/35 bg-[var(--accent-soft)]/70 font-medium text-[var(--accent-fg)]",
                  href && "hover:border-[var(--accent)]",
                );
                return href ? (
                  <a
                    key={extName}
                    href={href}
                    title={ext?.long_name ?? extName}
                    className={chipClass}
                  >
                    <span>{extName}</span>
                    <BookOpen className="h-3 w-3 opacity-65" />
                  </a>
                ) : (
                  <span key={extName} title={ext?.long_name ?? extName} className={chipClass}>
                    {extName}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Profile compatibility quick cards */}
        {profileComparisons.length > 0 && (
          <div className="space-y-2 border-t border-[var(--line)] pt-3">
            <div className="text-[12px] font-medium text-[var(--fg-faint)]">
              与所选 Profile 的兼容性检查
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {profileComparisons.map((cmp) => {
                const pct = Math.round(cmp.mandatoryRatio * 100);
                return (
                  <div
                    key={cmp.profile.name}
                    className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[13px] font-semibold text-[var(--fg)]">
                        {cmp.profile.name}
                      </span>
                      {cmp.compatible ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--add-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--add-line)]">
                          <CheckCircle2 className="h-3 w-3" /> 兼容
                        </span>
                      ) : (
                        <span className="rounded-full bg-[var(--mod-bg)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--mod-line)]">
                          {pct}%
                        </span>
                      )}
                    </div>
                    {!cmp.xlenMatches ? (
                      <p className="mt-1.5 text-[11.5px] text-[var(--del-line)]">
                        要求 RV{cmp.profile.base}（当前为 RV{parsed.xlen}）
                      </p>
                    ) : cmp.missingMandatory.length > 0 ? (
                      <p className="mt-1.5 line-clamp-2 text-[11.5px] text-[var(--fg-muted)]">
                        缺少必选：{cmp.missingMandatory.map((e) => e.name).join(", ")}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11.5px] text-[var(--fg-muted)]">
                        已满足全部 {cmp.satisfiedMandatory.length} 项必选扩展
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Side-by-side Profile Comparison Matrix */}
      <section className="space-y-3.5 rounded-2xl border border-[var(--line)] bg-[var(--bg-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
          <div>
            <h2 className="text-[15.5px] font-semibold text-[var(--fg)]">Profile 横向对比矩阵</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--fg-muted)]">
              勾选要对比的 RISC-V Profiles，快速定位必选/可选扩展演进差异
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] focus-within:border-[var(--accent)]">
              <Search className="h-3.5 w-3.5 text-[var(--fg-faint)]" />
              <input
                type="text"
                value={matrixFilter}
                onChange={(e) => setMatrixFilter(e.target.value)}
                placeholder="筛选扩展…"
                className="w-28 bg-transparent outline-none placeholder:text-[var(--fg-faint)] sm:w-36"
              />
            </label>
            <div className="w-32">
              <Switch checked={diffOnly} onChange={setDiffOnly} label="仅看差异" />
            </div>
          </div>
        </div>

        {/* Profile multi-select chips */}
        <div className="flex flex-wrap gap-1.5">
          {catalog.profiles.map((p) => {
            const active = selectedProfileNames.includes(p.name);
            return (
              <button
                key={p.name}
                type="button"
                onClick={() => toggleProfile(p.name)}
                className={cx(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[12px] transition-colors",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-fg)]"
                    : "border-[var(--line)] bg-[var(--bg)] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:text-[var(--fg)]",
                )}
              >
                <span>{p.name}</span>
                <span className="text-[10.5px] opacity-70">RV{p.base}{p.mode}</span>
              </button>
            );
          })}
        </div>

        {/* Matrix Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--line)] text-[12px] text-[var(--fg-muted)]">
                <th className="py-2 pr-3 font-semibold">扩展</th>
                <th className="hidden py-2 pr-3 font-medium md:table-cell">名称</th>
                {selectedProfiles.map((p) => {
                  const href = anchorHref(p.manual_anchor, vParam);
                  return (
                    <th key={p.name} className="px-2 py-2 text-center font-mono font-semibold">
                      <div className="inline-flex items-center gap-1">
                        <span>{p.name}</span>
                        {href && (
                          <a
                            href={href}
                            title={`在手册中查看 ${p.name}`}
                            className="text-[var(--fg-faint)] hover:text-[var(--accent-fg)]"
                          >
                            <BookOpen className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {matrixRows.map((row) => {
                const ext = extByLower.get(row.extName.toLowerCase());
                const href = anchorHref(ext?.manual_anchor, vParam);
                return (
                  <tr
                    key={row.extName}
                    className={cx(
                      "transition-colors hover:bg-[var(--bg-subtle)]/55",
                      row.hasDiff && !diffOnly && "bg-[var(--accent-soft)]/15",
                    )}
                  >
                    <td className="py-2 pr-3 font-mono font-semibold text-[var(--fg)]">
                      <div className="flex items-center gap-1.5">
                        {href ? (
                          <a
                            href={href}
                            className="inline-flex items-center gap-1 text-[var(--accent-fg)] hover:underline"
                          >
                            <span>{row.extName}</span>
                            <BookOpen className="h-3 w-3 opacity-65" />
                          </a>
                        ) : (
                          <span>{row.extName}</span>
                        )}
                      </div>
                    </td>
                    <td className="hidden max-w-[18rem] truncate py-2 pr-3 text-[var(--fg-muted)] md:table-cell">
                      {ext?.long_name ?? "—"}
                    </td>
                    {selectedProfiles.map((p) => {
                      const cell = row.cells[p.name] ?? "none";
                      const badge = presenceBadge(cell);
                      return (
                        <td key={p.name} className="px-2 py-2 text-center">
                          <span
                            className={cx(
                              "inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium",
                              badge.className,
                            )}
                          >
                            {badge.label}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {matrixRows.length === 0 && (
            <p className="py-8 text-center text-[13px] text-[var(--fg-faint)]">
              当前筛选条件下没有扩展记录
            </p>
          )}
        </div>
      </section>
    </div>
  );
};
