import React, { useMemo, useState } from "react";
import { useI18n } from "../../lib/i18n";
import { useMediaQuery } from "../../lib/scroll";
import { cx } from "../ui";

export type BitSegmentKind =
  | "opcode"
  | "funct"
  | "rd"
  | "rs1"
  | "rs2"
  | "rs3"
  | "imm"
  | "csr"
  | "fixed"
  | "rw"
  | "ro"
  | "warl"
  | "wlrl"
  | "wpri"
  | "reserved"
  | "custom";

export interface BitSegment {
  /** Unique identifier for this segment */
  id: string;
  /** Optional logical group id (e.g. scattered immediate pieces share "imm") */
  groupId?: string;
  /** Most significant bit index (inclusive, 0-based) */
  msb: number;
  /** Least significant bit index (inclusive, 0-based) */
  lsb: number;
  /** Primary field label (e.g. "imm[11:0]", "rs1", "MPP") */
  label: string;
  /** Secondary short value or register alias (e.g. "a0", "WARL", "0x3") */
  sublabel?: string;
  /** Explicit binary bit string MSB->LSB; auto-derived from `value` if omitted */
  bits?: string;
  /** Visual category controlling color coding */
  kind?: BitSegmentKind;
  /** Optional description shown on hover tooltip */
  description?: string;
  /** Whether clicking this segment triggers selection/interaction */
  clickable?: boolean;
}

export interface BitRulerProps {
  width: 16 | 32 | 64;
  segments: BitSegment[];
  /** Current numeric value (number or BigInt) used to render per-bit 0/1 values */
  value?: bigint | number;
  /** Active selected segment id or groupId */
  selectedId?: string | null;
  /** Controlled hover id or groupId */
  hoveredId?: string | null;
  onHoverChange?: (id: string | null) => void;
  onSelectSegment?: (segment: BitSegment) => void;
  /** Optional individual bit click handler (e.g. toggle a bit in CSR Calculator) */
  onToggleBit?: (bitIndex: number) => void;
  /** Show individual 0/1 bit row below the named segments (default true) */
  showBitRow?: boolean;
  /** Compact density for popovers / quick cards */
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

export interface RowSlice {
  key: string;
  segment: BitSegment | null;
  msb: number;
  lsb: number;
  span: number;
  isGap: boolean;
  /** Slice of `segment.bits` corresponding to [msb..lsb] if provided */
  bits?: string;
}

const KIND_STYLES: Record<BitSegmentKind, { base: string; active: string; dot: string }> = {
  opcode: {
    base: "border-[var(--line-strong)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]",
    active: "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-fg)]",
    dot: "bg-[var(--fg-faint)]",
  },
  funct: {
    base: "border-slate-400/40 bg-slate-500/10 text-slate-700 dark:border-slate-500/40 dark:bg-slate-400/12 dark:text-slate-300",
    active: "border-slate-500 bg-slate-500/20 text-slate-900 dark:border-slate-300 dark:text-slate-100",
    dot: "bg-slate-500",
  },
  rd: {
    base: "border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/35 dark:bg-emerald-400/12 dark:text-emerald-300",
    active: "border-emerald-600 bg-emerald-500/22 text-emerald-950 dark:border-emerald-300 dark:text-emerald-100",
    dot: "bg-emerald-500",
  },
  rs1: {
    base: "border-blue-500/35 bg-blue-500/10 text-blue-800 dark:border-blue-400/35 dark:bg-blue-400/12 dark:text-blue-300",
    active: "border-blue-600 bg-blue-500/22 text-blue-950 dark:border-blue-300 dark:text-blue-100",
    dot: "bg-blue-500",
  },
  rs2: {
    base: "border-sky-500/35 bg-sky-500/10 text-sky-800 dark:border-sky-400/35 dark:bg-sky-400/12 dark:text-sky-300",
    active: "border-sky-600 bg-sky-500/22 text-sky-950 dark:border-sky-300 dark:text-sky-100",
    dot: "bg-sky-500",
  },
  rs3: {
    base: "border-teal-500/35 bg-teal-500/10 text-teal-800 dark:border-teal-400/35 dark:bg-teal-400/12 dark:text-teal-300",
    active: "border-teal-600 bg-teal-500/22 text-teal-950 dark:border-teal-300 dark:text-teal-100",
    dot: "bg-teal-500",
  },
  imm: {
    base: "border-amber-500/40 bg-amber-500/12 text-amber-900 dark:border-amber-400/35 dark:bg-amber-400/14 dark:text-amber-200",
    active: "border-amber-600 bg-amber-500/25 text-amber-950 dark:border-amber-300 dark:text-amber-100",
    dot: "bg-amber-500",
  },
  csr: {
    base: "border-indigo-500/35 bg-indigo-500/10 text-indigo-800 dark:border-indigo-400/35 dark:bg-indigo-400/12 dark:text-indigo-300",
    active: "border-indigo-600 bg-indigo-500/22 text-indigo-950 dark:border-indigo-300 dark:text-indigo-100",
    dot: "bg-indigo-500",
  },
  fixed: {
    base: "border-[var(--line)] bg-[var(--bg-subtle)]/80 text-[var(--fg-muted)]",
    active: "border-[var(--line-strong)] bg-[var(--bg-subtle)] text-[var(--fg)]",
    dot: "bg-[var(--fg-faint)]",
  },
  rw: {
    base: "border-indigo-500/35 bg-indigo-500/10 text-indigo-800 dark:border-indigo-400/35 dark:bg-indigo-400/12 dark:text-indigo-300",
    active: "border-indigo-600 bg-indigo-500/22 text-indigo-950 dark:border-indigo-300 dark:text-indigo-100",
    dot: "bg-indigo-500",
  },
  warl: {
    base: "border-violet-500/35 bg-violet-500/10 text-violet-800 dark:border-violet-400/35 dark:bg-violet-400/12 dark:text-violet-300",
    active: "border-violet-600 bg-violet-500/22 text-violet-950 dark:border-violet-300 dark:text-violet-100",
    dot: "bg-violet-500",
  },
  wlrl: {
    base: "border-fuchsia-500/35 bg-fuchsia-500/10 text-fuchsia-800 dark:border-fuchsia-400/35 dark:bg-fuchsia-400/12 dark:text-fuchsia-300",
    active: "border-fuchsia-600 bg-fuchsia-500/22 text-fuchsia-950 dark:border-fuchsia-300 dark:text-fuchsia-100",
    dot: "bg-fuchsia-500",
  },
  ro: {
    base: "border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:border-cyan-400/35 dark:bg-cyan-400/12 dark:text-cyan-300",
    active: "border-cyan-600 bg-cyan-500/22 text-cyan-950 dark:border-cyan-300 dark:text-cyan-100",
    dot: "bg-cyan-500",
  },
  wpri: {
    base: "border-[var(--line)] bg-[var(--bg-subtle)]/45 text-[var(--fg-faint)]",
    active: "border-[var(--line-strong)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]",
    dot: "bg-[var(--line-strong)]",
  },
  reserved: {
    base: "border-[var(--line)] bg-[var(--bg-subtle)]/45 text-[var(--fg-faint)]",
    active: "border-[var(--line-strong)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]",
    dot: "bg-[var(--line-strong)]",
  },
  custom: {
    base: "border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent-fg)]",
    active: "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-fg)]",
    dot: "bg-[var(--accent)]",
  },
};

/** Extract MSB-first binary string for bit range `[msb..lsb]` from a BigInt value. */
export function extractBitsString(value: bigint, msb: number, lsb: number): string {
  const width = msb - lsb + 1;
  if (width <= 0) return "";
  let out = "";
  for (let bit = msb; bit >= lsb; bit--) {
    out += ((value >> BigInt(bit)) & 1n) === 1n ? "1" : "0";
  }
  return out;
}

/**
 * Partition a row `[rowMsb..rowLsb]` (from MSB down to LSB) into non-overlapping
 * slices matching the provided segments, inserting gap slices for uncovered bits.
 */
export function sliceSegmentsForRow(
  segments: BitSegment[],
  rowMsb: number,
  rowLsb: number,
): RowSlice[] {
  const clamped = segments
    .filter((seg) => seg.msb >= rowLsb && seg.lsb <= rowMsb && seg.msb >= seg.lsb)
    .map((seg) => {
      const msb = Math.min(seg.msb, rowMsb);
      const lsb = Math.max(seg.lsb, rowLsb);
      let bits: string | undefined;
      if (seg.bits !== undefined) {
        const segWidth = seg.msb - seg.lsb + 1;
        if (seg.bits.length === segWidth) {
          const start = seg.msb - msb;
          const end = seg.msb - lsb + 1;
          bits = seg.bits.slice(start, end);
        }
      }
      return { seg, msb, lsb, bits };
    })
    .sort((a, b) => b.msb - a.msb || a.lsb - b.lsb);

  const slices: RowSlice[] = [];
  let cursor = rowMsb;

  for (const item of clamped) {
    if (item.msb < rowLsb || cursor < rowLsb) break;
    // Skip or trim overlaps against already-placed higher bits
    const effectiveMsb = Math.min(item.msb, cursor);
    if (effectiveMsb < item.lsb) continue;

    if (effectiveMsb < cursor) {
      slices.push({
        key: `gap-${cursor}-${effectiveMsb + 1}`,
        segment: null,
        msb: cursor,
        lsb: effectiveMsb + 1,
        span: cursor - effectiveMsb,
        isGap: true,
      });
    }

    let trimmedBits = item.bits;
    if (trimmedBits !== undefined && effectiveMsb < item.msb) {
      trimmedBits = trimmedBits.slice(item.msb - effectiveMsb);
    }

    slices.push({
      key: `${item.seg.id}-${effectiveMsb}-${item.lsb}`,
      segment: item.seg,
      msb: effectiveMsb,
      lsb: item.lsb,
      span: effectiveMsb - item.lsb + 1,
      isGap: false,
      bits: trimmedBits,
    });
    cursor = item.lsb - 1;
  }

  if (cursor >= rowLsb) {
    slices.push({
      key: `gap-${cursor}-${rowLsb}`,
      segment: null,
      msb: cursor,
      lsb: rowLsb,
      span: cursor - rowLsb + 1,
      isGap: true,
    });
  }

  return slices;
}

function segmentMatchKey(segment: BitSegment): string {
  return segment.groupId ?? segment.id;
}

function isSegmentHighlighted(segment: BitSegment | null, targetId: string | null | undefined): boolean {
  if (!segment || !targetId) return false;
  return segment.id === targetId || segment.groupId === targetId;
}

export const BitRuler: React.FC<BitRulerProps> = ({
  width,
  segments,
  value,
  selectedId = null,
  hoveredId,
  onHoverChange,
  onSelectSegment,
  onToggleBit,
  showBitRow = true,
  compact = false,
  className,
  ariaLabel,
}) => {
  const { t } = useI18n();
  const [internalHover, setInternalHover] = useState<string | null>(null);
  const activeHover = hoveredId !== undefined ? hoveredId : internalHover;

  const setHover = (id: string | null) => {
    if (hoveredId === undefined) {
      setInternalHover(id);
    }
    onHoverChange?.(id);
  };

  const valueBigInt = useMemo<bigint | undefined>(() => {
    if (value === undefined) return undefined;
    if (typeof value === "bigint") return value;
    // Treat JS number as unsigned 32-bit or safe integer
    return BigInt(value >>> 0);
  }, [value]);

  const narrow = useMediaQuery("(max-width: 767px)");
  const rowWidth = narrow || width === 16 ? 16 : 32;
  const rows = useMemo(() => Array.from({ length: width / rowWidth }, (_, index) => {
    const msb = width - 1 - index * rowWidth;
    const lsb = msb + 1 - rowWidth;
    return { msb, lsb, label: width > rowWidth ? t.bitRuler.rowBitsLabel(msb, lsb) : undefined };
  }), [rowWidth, width, t]);

  return (
    <div
      role="region"
      aria-label={ariaLabel ?? t.bitRuler.defaultAriaLabel}
      className={cx("w-full space-y-3", className)}
    >
      {rows.map((row) => {
        const rowCols = row.msb - row.lsb + 1;
        const slices = sliceSegmentsForRow(segments, row.msb, row.lsb);
        const bitIndices = Array.from({ length: rowCols }, (_, idx) => row.msb - idx);
        const bitToSegment = new Map<number, BitSegment>();
        for (const s of slices) {
          if (!s.segment) continue;
          for (let b = s.msb; b >= s.lsb; b--) {
            bitToSegment.set(b, s.segment);
          }
        }

        const minWidthClass = rowCols === 16 ? "min-w-[248px]" : "min-w-[520px]";

        return (
          <div key={`${row.msb}-${row.lsb}`} className="space-y-1">
            {row.label && (
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--fg-faint)]">
                <span>{row.label}</span>
                {valueBigInt !== undefined && (
                  <span className="font-mono tabular-nums">
                    0x
                    {((valueBigInt >> BigInt(row.lsb)) & ((1n << BigInt(rowWidth)) - 1n))
                      .toString(16)
                      .padStart(rowWidth / 4, "0")}
                  </span>
                )}
              </div>
            )}

            <div className="scroll-quiet overflow-x-auto pb-1">
              <div className={cx("w-full select-none", minWidthClass)}>
                {/* Top bit-index ruler */}
                <div
                  className="mb-1 grid gap-px font-mono text-[10px] leading-none tabular-nums text-[var(--fg-faint)]"
                  style={{ gridTemplateColumns: `repeat(${rowCols}, minmax(0, 1fr))` }}
                >
                  {slices.map((slice) => (
                    <div
                      key={`idx-${slice.key}`}
                      style={{ gridColumn: `span ${slice.span} / span ${slice.span}` }}
                      className={cx(
                        "flex items-center px-0.5",
                        slice.span === 1 ? "justify-center" : "justify-between",
                      )}
                    >
                      <span>{slice.msb}</span>
                      {slice.span > 1 && <span>{slice.lsb}</span>}
                    </div>
                  ))}
                </div>

                {/* Named field segments */}
                <div
                  className="grid gap-0.5 sm:gap-1"
                  style={{ gridTemplateColumns: `repeat(${rowCols}, minmax(0, 1fr))` }}
                >
                  {slices.map((slice) => {
                    const seg = slice.segment;
                    const kind: BitSegmentKind = seg?.kind ?? (slice.isGap ? "reserved" : "custom");
                    const palette = KIND_STYLES[kind] ?? KIND_STYLES.custom;
                    const selected = isSegmentHighlighted(seg, selectedId);
                    const hovered = isSegmentHighlighted(seg, activeHover);
                    const highlighted = selected || hovered;
                    const vertical = !compact && slice.span === 1 && (seg?.label.length ?? 0) > 2;
                    const interactive = Boolean(
                      seg && (seg.clickable !== false) && (onSelectSegment || onToggleBit),
                    );

                    const sliceBits =
                      slice.bits ??
                      (valueBigInt !== undefined
                        ? extractBitsString(valueBigInt, slice.msb, slice.lsb)
                        : undefined);

                    const rangeText =
                      slice.msb === slice.lsb ? t.bitRuler.bitSingle(slice.msb) : t.bitRuler.bitRange(slice.msb, slice.lsb);
                    const tooltip = seg
                      ? [
                          `${seg.label} (${rangeText})`,
                          seg.sublabel ? t.bitRuler.valueTypeTooltip(seg.sublabel) : undefined,
                          sliceBits ? t.bitRuler.binaryTooltip(sliceBits) : undefined,
                          seg.description,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : t.bitRuler.reservedTooltip(rangeText);

                    const handleClick = () => {
                      if (!seg) return;
                      if (onSelectSegment) {
                        onSelectSegment(seg);
                      } else if (onToggleBit && slice.span === 1) {
                        onToggleBit(slice.lsb);
                      }
                    };

                    const Tag = interactive ? "button" : "div";

                    return (
                      <Tag
                        key={slice.key}
                        type={interactive ? "button" : undefined}
                        style={{ gridColumn: `span ${slice.span} / span ${slice.span}` }}
                        title={tooltip}
                        aria-label={interactive ? tooltip : undefined}
                        onMouseEnter={seg ? () => setHover(segmentMatchKey(seg)) : undefined}
                        onMouseLeave={seg ? () => setHover(null) : undefined}
                        onClick={interactive ? handleClick : undefined}
                        data-segment-id={seg?.id}
                        data-segment-group={seg?.groupId}
                        data-active={highlighted ? "true" : undefined}
                        className={cx(
                          "group flex min-w-0 flex-col items-center justify-center overflow-hidden rounded-md border text-center transition-colors",
                          slice.span === 1 ? "px-0" : "px-0.5",
                          compact ? "min-h-10 py-1" : "min-h-12 py-1.5",
                          highlighted ? palette.active : palette.base,
                          selected && "ring-2 ring-[var(--accent)]/45 ring-offset-1 ring-offset-[var(--bg)]",
                          interactive && "cursor-pointer hover:brightness-95 dark:hover:brightness-110",
                          slice.isGap && "border-dashed opacity-70",
                        )}
                      >
                        <span
                          className={cx(
                            "max-w-full truncate font-mono font-semibold leading-tight",
                            vertical && "max-h-16 rotate-180 [writing-mode:vertical-rl]",
                            compact ? "text-[10.5px]" : slice.span <= 1 ? "text-[10px]" : "text-[11.5px]",
                          )}
                        >
                          {seg ? seg.label : "0"}
                        </span>
                        {!compact && seg?.sublabel && slice.span >= 2 && (
                          <span className="mt-0.5 max-w-full truncate font-mono text-[10px] leading-tight opacity-80">
                            {seg.sublabel}
                          </span>
                        )}
                        {!showBitRow && sliceBits && slice.span >= 2 && (
                          <span className="mt-0.5 max-w-full truncate font-mono text-[9.5px] leading-tight opacity-70">
                            {sliceBits}
                          </span>
                        )}
                      </Tag>
                    );
                  })}
                </div>

                {/* Per-bit 0/1 strip */}
                {showBitRow && valueBigInt !== undefined && (
                  <div
                    className="mt-1 grid gap-px"
                    style={{ gridTemplateColumns: `repeat(${rowCols}, minmax(0, 1fr))` }}
                  >
                    {bitIndices.map((bitIdx) => {
                      const bitVal = ((valueBigInt >> BigInt(bitIdx)) & 1n) === 1n ? 1 : 0;
                      const owner = bitToSegment.get(bitIdx) ?? null;
                      const highlighted =
                        isSegmentHighlighted(owner, selectedId) ||
                        isSegmentHighlighted(owner, activeHover);
                      const canToggle = Boolean(onToggleBit);

                      if (canToggle) {
                        return (
                          <button
                            key={`bit-${bitIdx}`}
                            type="button"
                            onClick={() => onToggleBit?.(bitIdx)}
                            onMouseEnter={owner ? () => setHover(segmentMatchKey(owner)) : undefined}
                            onMouseLeave={owner ? () => setHover(null) : undefined}
                            title={t.bitRuler.toggleBitTitle(bitIdx, owner?.label, bitVal)}
                            aria-label={t.bitRuler.toggleBitAria(bitIdx, bitVal)}
                            aria-pressed={bitVal === 1}
                            className={cx(
                              "flex h-6 cursor-pointer items-center justify-center rounded-[3px] border font-mono text-[11px] leading-none tabular-nums transition-colors",
                              bitVal === 1
                                ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] font-semibold text-[var(--accent-fg)]"
                                : "border-[var(--line)] bg-[var(--bg-elevated)] text-[var(--fg-faint)] hover:border-[var(--line-strong)] hover:text-[var(--fg)]",
                              highlighted && "ring-1 ring-[var(--accent)]/60",
                            )}
                          >
                            {bitVal}
                          </button>
                        );
                      }

                      return (
                        <div
                          key={`bit-${bitIdx}`}
                          onMouseEnter={owner ? () => setHover(segmentMatchKey(owner)) : undefined}
                          onMouseLeave={owner ? () => setHover(null) : undefined}
                          title={`bit ${bitIdx}${owner ? ` (${owner.label})` : ""}: ${bitVal}`}
                          className={cx(
                            "flex h-5 items-center justify-center rounded-[3px] border font-mono text-[10.5px] leading-none tabular-nums transition-colors",
                            bitVal === 1
                              ? "border-[var(--line-strong)] bg-[var(--bg-subtle)] font-semibold text-[var(--fg)]"
                              : "border-transparent bg-[var(--bg-subtle)]/40 text-[var(--fg-faint)]",
                            highlighted && "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent-fg)]",
                          )}
                        >
                          {bitVal}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
