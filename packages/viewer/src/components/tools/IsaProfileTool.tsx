import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Info,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { ToolsCatalog, ToolsCatalogExt } from "../../types";
import type { Route } from "../../lib/route";
import { primaryText, referenceHref, withArchitecture } from "../../lib/reference";
import type { ReadingLang } from "../../lib/settings";
import { useI18n, type Messages } from "../../lib/i18n";
import { scrollToElement } from "../../lib/anchors";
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
  lang?: ReadingLang;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onNotify: (msg: string) => void;
}

const MARCH_PRESET_VALUES = [
  "rv64gc",
  "rv32imac",
  "rv64gc_zba_zbb_zbs",
  "rv64gcv",
  "rv64id",
  "rv64ic_zcf",
  "rv64gc_zfinx",
] as const;

const DEFAULT_PROFILE_NAMES = ["RVA20U64", "RVA22U64", "RVA23U64", "RVB23U64"];

function presenceBadge(
  cell: ProfileMatrixCell,
  labels: Messages["isaTool"]["presence"],
): { label: string; className: string } {
  switch (cell) {
    case "mandatory":
      return {
        label: labels.mandatory,
        className:
          "border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:border-emerald-400/35 dark:text-emerald-300",
      };
    case "optional":
      return {
        label: labels.optional,
        className:
          "border-sky-500/35 bg-sky-500/12 text-sky-800 dark:border-sky-400/35 dark:text-sky-300",
      };
    case "expansion":
      return {
        label: labels.expansion,
        className:
          "border-violet-500/35 bg-violet-500/12 text-violet-800 dark:border-violet-400/35 dark:text-violet-300",
      };
    case "development":
      return {
        label: labels.development,
        className:
          "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:text-amber-300",
      };
    case "localized":
      return {
        label: labels.localized,
        className:
          "border-[var(--line-strong)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]",
      };
    default:
      return {
        label: labels.none,
        className: "border-transparent text-[var(--fg-faint)]",
      };
  }
}

export const IsaProfileTool: React.FC<IsaProfileToolProps> = ({
  catalog,
  route,
  lang = "zh",
  onUpdateRoute,
  onNotify,
}) => {
  const { locale, t } = useI18n();
  const profileWidth = catalog.profiles.find((p) => p.name === route.target)?.base;
  const marchInput = route.q ?? route.march ?? (route.xlen === "32" || profileWidth === 32 ? "rv32imac" : "rv64gc");
  useEffect(() => {
    if (route.at !== "matrix") return;
    const matrix = document.getElementById("matrix");
    if (matrix) scrollToElement(matrix, false);
  }, [route.at]);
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

  const parsed = useMemo(() => parseIsaString(marchInput, catalog, locale), [marchInput, catalog, locale]);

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
      const hay = `${row.extName} ${ext?.long_name ?? ""} ${ext?.long_name_zh ?? ""}`.toLowerCase();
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
      onNotify(t.reference.copiedItemToast(label));
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
    } catch {
      onNotify(t.common.copyFailed);
    }
  };

  const next = withArchitecture(route, { march: marchInput.trim() });
  const instLink = referenceHref(next, "instructions");
  const csrLink = referenceHref(next, "registers");

  const errors = parsed.diagnostics.filter((d) => d.level === "error");
  const warnings = parsed.diagnostics.filter((d) => d.level === "warning");
  const infos = parsed.diagnostics.filter((d) => d.level === "info");

  return (
    <div className="space-y-5">
      <section className="space-y-4">
        <p className="ref-caption">{t.isaTool.caption}</p>

        {/* Input */}
        <div className="flex items-center gap-2 rounded-xl border border-[var(--line-strong)] bg-[var(--bg)] px-3 py-2 focus-within:border-[var(--accent)]">
          <span className="shrink-0 font-mono text-[13px] font-medium text-[var(--fg-faint)]">
            -march=
          </span>
          <input
            type="text"
            aria-label={t.isaTool.marchAria}
            value={marchInput}
            onChange={(e) => onUpdateRoute({ q: e.target.value, at: undefined }, true)}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="none"
            placeholder={t.isaTool.marchPlaceholder}
            className="min-w-0 flex-1 bg-transparent font-mono text-[14.5px] font-medium text-[var(--fg)] outline-none placeholder:font-sans placeholder:text-[var(--fg-faint)]"
          />
          {marchInput && (
            <button
              type="button"
              onClick={() => onUpdateRoute({ q: "rv64gc" }, true)}
              aria-label={t.isaTool.resetToRv64gcAria}
              className="cursor-pointer rounded p-1 text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="ref-button ref-primary"
            disabled={!parsed.ok || route.march === marchInput.trim()}
            onClick={() => { onUpdateRoute(next, false); onNotify(t.isaTool.appliedNotify); }}>
            {route.march === marchInput.trim() ? t.isaTool.appliedToCatalog : t.isaTool.applyToCatalog}
          </button>
          {(route.march || route.xlen || route.target) && (
            <button type="button" className="ref-action" onClick={() => onUpdateRoute(withArchitecture(route, {}), false)}>{t.isaTool.clearArchFilter}</button>
          )}
        </div>
        {/* Presets */}
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--fg-faint)]">{t.isaTool.presetsLabel}</span>
          {MARCH_PRESET_VALUES.map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => onUpdateRoute({ q: val }, true)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--bg-subtle)]/55 px-2 py-0.5 font-mono text-[11.5px] text-[var(--fg-muted)] hover:border-[var(--line-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
            >
              <span>{val}</span>
              <span className="font-sans text-[10.5px] text-[var(--fg-faint)]">({t.isaTool.presets[val] ?? val})</span>
            </button>
          ))}
        </div>

        {/* Canonical String & Macro Expansion */}
        {parsed.canonicalString && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="font-medium text-[var(--fg-muted)]">{t.isaTool.canonicalLabel}</span>
              <code className="font-mono text-[13.5px] font-semibold text-[var(--fg)]">
                {parsed.canonicalString}
              </code>
              {parsed.usedGShortcut && (
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-fg)]">
                  <Sparkles className="h-3 w-3" />{t.isaTool.gExpandedBadge}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {marchInput.trim().toLowerCase() !== parsed.canonicalString.toLowerCase() && (
                <button
                  type="button"
                  onClick={() => onUpdateRoute({ q: parsed.canonicalString }, true)}
                  className="cursor-pointer rounded-md bg-[var(--accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent-fg)] hover:opacity-90"
                >
                  {t.isaTool.useCanonical}
                </button>
              )}
              <button
                type="button"
                onClick={() => void copyText("canon", parsed.canonicalString, t.isaTool.canonicalToastLabel)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[12px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
              >
                {copiedKey === "canon" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{t.common.copy}</span>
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

        {/* Counts and filtered reference links */}
        {parsed.ok && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5">
              <div className="text-[11.5px] text-[var(--fg-faint)]">{t.isaTool.baseArchLabel}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="font-mono text-[1.25rem] font-bold text-[var(--fg)]">
                  RV{parsed.xlen}
                  {parsed.base}
                </span>
                <span className="text-[12.5px] text-[var(--fg-muted)]">
                  {t.isaTool.effectiveExtsSummary(parsed.effectiveExts.length, parsed.impliedExts.length)}
                </span>
              </div>
            </div>

            <a
              href={instLink}
              className="group flex flex-col justify-between rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 transition-colors hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)]/25"
            >
              <div className="flex items-center justify-between text-[11.5px] text-[var(--fg-faint)]">
                <span>{t.isaTool.enabledInstsLabel}</span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-fg)] transition-transform group-hover:translate-x-0.5" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="font-mono text-[1.25rem] font-bold tabular-nums text-[var(--accent-fg)]">
                  {parsed.enabledInstructionCount}
                </span>
                <span className="text-[12px] text-[var(--fg-muted)] group-hover:text-[var(--accent-fg)]">
                  {t.isaTool.viewInsts}
                </span>
              </div>
            </a>

            <a
              href={csrLink}
              className="group flex flex-col justify-between rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 transition-colors hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)]/25"
            >
              <div className="flex items-center justify-between text-[11.5px] text-[var(--fg-faint)]">
                <span>{t.isaTool.enabledCsrsLabel}</span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-fg)] transition-transform group-hover:translate-x-0.5" />
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="font-mono text-[1.25rem] font-bold tabular-nums text-[var(--accent-fg)]">
                  {parsed.enabledCsrCount}
                </span>
                <span className="text-[12px] text-[var(--fg-muted)] group-hover:text-[var(--accent-fg)]">
                  {t.isaTool.viewRegs}
                </span>
              </div>
            </a>
          </div>
        )}

        {/* Active Extensions Breakdown */}
        {parsed.effectiveExts.length > 0 && (
          <div className="space-y-2 border-t border-[var(--line)] pt-3">
            <div className="text-[12px] font-medium text-[var(--fg-faint)]">
              {t.isaTool.activeExtsHeading}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {parsed.effectiveExts.map((extName) => {
                const isImplied = parsed.impliedExts.includes(extName);
                const ext = extByLower.get(extName.toLowerCase());
                const href = ext ? referenceHref(route, "extensions", ext.name) : undefined;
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
                    title={primaryText(ext?.long_name, ext?.long_name_zh, lang) ?? extName}
                    className={chipClass}
                  >
                    <span>{extName}</span>
                    <BookOpen className="h-3 w-3 opacity-65" />
                  </a>
                ) : (
                  <span key={extName} title={primaryText(ext?.long_name, ext?.long_name_zh, lang) ?? extName} className={chipClass}>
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
              {t.isaTool.coverageHeading}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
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
                          <CheckCircle2 className="h-3 w-3" /> {t.isaTool.coveredBadge}
                        </span>
                      ) : (
                        <span className="rounded-full bg-[var(--mod-bg)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--mod-line)]">
                          {pct}%
                        </span>
                      )}
                    </div>
                    {!cmp.xlenMatches ? (
                      <p className="mt-1.5 text-[11.5px] text-[var(--del-line)]">
                        {t.isaTool.requiresXlen(cmp.profile.base, parsed.xlen)}
                      </p>
                    ) : cmp.missingMandatory.length > 0 ? (
                      <p className="mt-1.5 line-clamp-2 text-[11.5px] text-[var(--fg-muted)]">
                        {t.isaTool.missingMandatoryList(cmp.missingMandatory.map((e) => e.name).join(", "))}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11.5px] text-[var(--fg-muted)]">
                        {t.isaTool.satisfiedAllMandatory(cmp.satisfiedMandatory.length)}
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
      <section id="matrix" className="ref-section space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
          <div>
            <h2 className="text-[15.5px] font-semibold text-[var(--fg)]">{t.isaTool.profileComparisonTitle}</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--fg-muted)]">
              {t.isaTool.profileComparisonSubtitle}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1 text-[12.5px] focus-within:border-[var(--accent)]">
              <Search className="h-3.5 w-3.5 text-[var(--fg-faint)]" />
              <input
                type="text"
                value={matrixFilter}
                onChange={(e) => setMatrixFilter(e.target.value)}
                placeholder={t.isaTool.filterExtsPlaceholder}
                className="w-28 bg-transparent outline-none placeholder:text-[var(--fg-faint)] sm:w-36"
              />
            </label>
            <div className="px-2">
              <Switch checked={diffOnly} onChange={setDiffOnly} label={t.isaTool.diffOnlySwitch} />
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
                aria-pressed={active}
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
                <th className="py-2 pr-3 font-semibold">{t.isaTool.colExt}</th>
                <th className="hidden py-2 pr-3 font-medium md:table-cell">{t.isaTool.colName}</th>
                {selectedProfiles.map((p) => {
                  const href = referenceHref(route, "profiles", p.name);
                  return (
                    <th key={p.name} className="px-2 py-2 text-center font-mono font-semibold">
                      <div className="inline-flex items-center gap-1">
                        <span>{p.name}</span>
                        {href && (
                          <a
                            href={href}
                            title={t.isaTool.viewProfileTitle(p.name)}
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
                const href = ext ? referenceHref(route, "extensions", ext.name) : undefined;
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
                      {primaryText(ext?.long_name, ext?.long_name_zh, lang) ?? "—"}
                    </td>
                    {selectedProfiles.map((p) => {
                      const cell = row.cells[p.name] ?? "none";
                      const badge = presenceBadge(cell, t.isaTool.presence);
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
              {t.isaTool.noMatrixRows}
            </p>
          )}
        </div>
      </section>
    </div>
  );
};
