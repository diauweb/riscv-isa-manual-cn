import React, { useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Popover as RadixPopover } from "radix-ui";
import { ArrowUpRight, BookOpen, Cpu, SlidersHorizontal, X } from "lucide-react";
import type { ToolsCatalogCsr, ToolsCsrField } from "../../types";
import { formatHash } from "../../lib/route";
import { manualAnchorFallbackLink, manualEntry, manualSourceHref, primaryText } from "../../lib/reference";
import { symbolRoute, type InlineSymbolMatch } from "../../lib/referenceSymbols";
import type { ReadingLang } from "../../lib/settings";
import { useI18n } from "../../lib/i18n";
import { searchIndexQueryOptions, toolsCsrsQueryOptions, toolsInstDetailsQueryOptions } from "../../utils/dataClient";
import { descriptionPreview } from "../reference/Prose";
import { ShikiCode } from "../ShikiCode";
import { cx } from "../ui";

export { buildSymbolIndex, resolveInlineSymbol } from "../../lib/referenceSymbols";

export interface QuickCardTarget {
  match: InlineSymbolMatch;
  anchorEl: HTMLElement;
}

function formatFieldLocation(field: ToolsCsrField): string {
  if (field.location_rv32 && field.location_rv64) {
    if (field.location_rv32 === field.location_rv64) return `[${field.location_rv64}]`;
    return `RV32:[${field.location_rv32}] / RV64:[${field.location_rv64}]`;
  }
  if (field.location_rv64) return `RV64:[${field.location_rv64}]`;
  if (field.location_rv32) return `RV32:[${field.location_rv32}]`;
  return "";
}

function csrKindLabel(kind: ToolsCatalogCsr["kind"]): string {
  if (kind === "debug_core") return "Debug Core";
  if (kind === "debug_dm") return "Debug DM";
  return "CSR";
}

interface QuickCardProps {
  target: QuickCardTarget | null;
  demoMode: boolean;
  dataVersion: string;
  manualVersion: string;
  lang?: ReadingLang;
  vParam?: string;
  onClose: () => void;
}

export const QuickCard: React.FC<QuickCardProps> = ({
  target,
  demoMode,
  dataVersion,
  manualVersion,
  lang = "zh",
  vParam,
  onClose,
}) => {
  const { t } = useI18n();
  const virtualRef = useRef<HTMLElement | null>(null);
  virtualRef.current = target?.anchorEl ?? null;

  const isCsr = target?.match.kind === "csr";
  const isInst = target?.match.kind === "inst";

  const csrsQuery = useQuery({
    ...toolsCsrsQueryOptions(demoMode, dataVersion),
    enabled: isCsr,
  });
  const instDetailsQuery = useQuery({
    ...toolsInstDetailsQueryOptions(demoMode, dataVersion),
    enabled: isInst,
  });
  const search = useQuery({ ...searchIndexQueryOptions(demoMode, dataVersion), enabled: !!target });
  const source = useMemo(() => {
    const match = target?.match;
    if (!match || !search.data) return;
    return match.kind === "csr"
      ? manualEntry(search.data, "registers", match.csr.name, match.csr.manual_anchor)
      : manualEntry(search.data, "instructions", match.inst.name, match.inst.manual_anchor, match.inst.xlen ?? 64);
  }, [target, search.data]);

  const csrDetail = useMemo(() => {
    if (!target || target.match.kind !== "csr") return undefined;
    return csrsQuery.data?.csrs[target.match.csr.id];
  }, [target, csrsQuery.data]);

  const instDetail = useMemo(() => {
    if (!target || target.match.kind !== "inst") return undefined;
    return instDetailsQuery.data?.instructions[target.match.inst.id];
  }, [target, instDetailsQuery.data]);

  const matchedField = useMemo(() => {
    if (!target || target.match.kind !== "csr" || !target.match.fieldName || !csrDetail) {
      return undefined;
    }
    const wanted = target.match.fieldName.toLowerCase();
    return csrDetail.fields.find((f) => f.name.toLowerCase() === wanted);
  }, [target, csrDetail]);

  const previewFields = useMemo(() => {
    if (!csrDetail) return [];
    return csrDetail.fields.filter((f) => !f.reserved);
  }, [csrDetail]);

  if (!target) return null;

  const { match } = target;
  const referenceHref = formatHash(symbolRoute({ v: vParam }, match));
  const manualAnchor = match.kind === "csr" ? match.csr.manual_anchor : match.inst.manual_anchor;
  const fallbackManual = manualAnchor && !source && (!search.isPending || manualAnchor.snapshot_ref)
    ? manualAnchorFallbackLink(manualAnchor, manualVersion, lang, search.data)
    : undefined;
  const anchorHref = source ? manualSourceHref(source.entry, manualVersion) : fallbackManual?.href;
  const targetManualVersion = source ? manualVersion : (fallbackManual?.targetVersion ?? manualVersion);

  return (
    <RadixPopover.Root open onOpenChange={(next) => !next && onClose()}>
      <RadixPopover.Anchor virtualRef={virtualRef} />
      <RadixPopover.Portal>
        <RadixPopover.Content
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="pop-in z-50 w-[min(23rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg-elevated)] text-[var(--fg)] shadow-[var(--shadow-pop)] outline-none"
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {match.kind === "csr" ? (
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--accent-fg)]" />
                ) : (
                  <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--accent-fg)]" />
                )}
                <code className="font-mono text-[13.5px] font-semibold text-[var(--fg)]">
                  {match.kind === "csr"
                    ? match.fieldName
                      ? `${match.csr.name}.${match.fieldName}`
                      : match.csr.name
                    : match.inst.name}
                </code>
                {match.kind === "csr" ? (
                  <>
                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-fg)]">
                      {match.csr.address_hex}
                    </span>
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]">
                      {match.csr.priv_mode} · {csrKindLabel(match.csr.kind)}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-fg)]">
                      {match.inst.length}-bit
                    </span>
                    {match.inst.exts.slice(0, 3).map((ext) => (
                      <span
                        key={ext}
                        className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]"
                      >
                        {ext}
                      </span>
                    ))}
                  </>
                )}
              </div>
              <div className="mt-0.5 truncate text-[12px] text-[var(--fg-muted)]">
                {match.kind === "csr"
                  ? primaryText(match.csr.long_name, match.csr.long_name_zh, lang)
                  : primaryText(match.inst.long_name, match.inst.long_name_zh, lang)}
              </div>
            </div>
            <RadixPopover.Close asChild>
              <button
                type="button"
                aria-label={t.quickCard.closeAria}
                className="-mr-1 inline-flex h-6.5 w-6.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--fg-faint)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </RadixPopover.Close>
          </div>

          {/* Body */}
          <div className="max-h-[19rem] space-y-2.5 overflow-y-auto px-3.5 py-3 text-[12.5px]">
            {match.kind === "csr" ? (
              <>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-[var(--fg-faint)]">
                  <span>{t.quickCard.widthLabel}{String(match.csr.length)}</span>
                  <span>{t.quickCard.writableLabel}{match.csr.writable ? t.quickCard.writableYes : t.quickCard.writableReadOnly}</span>
                  {match.csr.exts.length > 0 && <span>{t.quickCard.extsLabel}{match.csr.exts.join(", ")}</span>}
                </div>

                {matchedField && (
                  <div className="rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)]/55 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-mono text-[12px] font-semibold text-[var(--accent-fg)]">
                        {matchedField.name}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--fg-muted)]">
                        {formatFieldLocation(matchedField)} · {matchedField.type}
                      </span>
                    </div>
                    {(matchedField.description || matchedField.description_zh) && (
                      <p className="mt-1 line-clamp-3 leading-relaxed text-[var(--fg-muted)]">
                        {descriptionPreview(matchedField, lang)}
                      </p>
                    )}
                    {matchedField.values && matchedField.values.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {matchedField.values.slice(0, 4).map((v) => (
                          <span
                            key={v.value}
                            className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--fg-muted)]"
                          >
                            {v.value}
                            {v.name ? `=${v.name}` : ""}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {csrsQuery.isPending ? (
                  <p className="text-[12px] text-[var(--fg-faint)]">{t.quickCard.loadingCsrDetail}</p>
                ) : csrDetail ? (
                  <>
                    {(csrDetail.description || csrDetail.description_zh) && !matchedField && (
                      <p className="line-clamp-3 leading-relaxed text-[var(--fg-muted)]">
                        {descriptionPreview(csrDetail, lang)}
                      </p>
                    )}
                    {previewFields.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-[var(--fg-faint)]">
                          {t.quickCard.fieldsOverview(previewFields.length)}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {previewFields.slice(0, 8).map((f) => {
                            const active = matchedField?.name === f.name;
                            return (
                              <span
                                key={f.name}
                                className={cx(
                                  "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px]",
                                  active
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-fg)]"
                                    : "border-[var(--line)] bg-[var(--bg-subtle)]/70 text-[var(--fg-muted)]",
                                )}
                              >
                                <span className="font-medium text-[var(--fg)]">{f.name}</span>
                                <span className="text-[10px] opacity-75">
                                  {f.location_rv64 ?? f.location_rv32 ?? ""}
                                </span>
                              </span>
                            );
                          })}
                          {previewFields.length > 8 && (
                            <span className="px-1 py-0.5 text-[11px] text-[var(--fg-faint)]">
                              +{previewFields.length - 8}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                ) : null}
              </>
            ) : (
              <>
                <div className="rounded-lg bg-[var(--bg-code)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--fg)]">
                  <ShikiCode language="riscv">{[match.inst.name, match.inst.assembly].filter(Boolean).join(" ")}</ShikiCode>
                </div>
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--fg-faint)]">{t.quickCard.encodingPattern}</div>
                  <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--bg-subtle)]/50 px-2 py-1 font-mono text-[11px] tracking-wider text-[var(--fg-muted)]">
                    {match.inst.pattern}
                  </div>
                </div>
                {instDetailsQuery.isPending ? (
                  <p className="text-[12px] text-[var(--fg-faint)]">{t.quickCard.loadingInstDetail}</p>
                ) : instDetail ? (
                  <>
                    {instDetail.variables.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {instDetail.variables.map((v) => (
                          <span
                            key={v.name}
                            className="rounded border border-[var(--line)] bg-[var(--bg-subtle)]/60 px-1.5 py-0.5 font-mono text-[11px] text-[var(--fg-muted)]"
                          >
                            <span className="font-medium text-[var(--fg)]">{v.name}</span>
                            <span className="ml-1 text-[10px] opacity-80">[{v.location}]</span>
                          </span>
                        ))}
                      </div>
                    )}
                    {(instDetail.description || instDetail.description_zh) && (
                      <p className="line-clamp-3 leading-relaxed text-[var(--fg-muted)]">
                        {descriptionPreview(instDetail, lang)}
                      </p>
                    )}
                  </>
                ) : null}
              </>
            )}
          </div>

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] bg-[var(--bg-subtle)]/40 px-3.5 py-2 text-[12px]">
            <a
              href={referenceHref}
              onClick={onClose}
              className="inline-flex items-center gap-1 font-medium text-[var(--accent-fg)] hover:underline"
            >
              <span>{match.kind === "csr" ? t.quickCard.viewRegisterDef : t.quickCard.viewInstDef}</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
            {anchorHref && (
              <a
                href={anchorHref}
                onClick={onClose}
                className="inline-flex items-center gap-1 text-[var(--fg-muted)] hover:text-[var(--fg)]"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>{t.quickCard.manualLabel(targetManualVersion)}</span>
              </a>
            )}
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
};
