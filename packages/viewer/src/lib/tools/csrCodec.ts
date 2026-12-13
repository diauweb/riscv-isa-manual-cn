import type {
  ToolsCatalogCsr,
  ToolsCsrDetail,
  ToolsCsrField,
  ToolsCsrFieldValue,
  ToolsTrapCause,
  ToolsXlen,
} from "@riscv-cn/schema";
import type { BitSegment, BitSegmentKind } from "../../components/tools/BitRuler";
import { parseBitLocation, type BitLocationSlice } from "./instCodec";

// ============================================================================
// BigInt-safe 32/64-bit Parsing & Formatting
// ============================================================================

export type ParseBigIntResult =
  | { ok: true; value: bigint; clamped: boolean }
  | { ok: false; error: string };

export function widthMask(width: 32 | 64): bigint {
  return width === 32 ? 0xffffffffn : 0xffffffffffffffffn;
}

/**
 * Parse a hex (`0x...`), binary (`0b...`), or decimal unsigned integer into a BigInt,
 * checking against the target 32-bit or 64-bit register width.
 */
export function parseHexBigInt(raw: string, width: 32 | 64 = 64): ParseBigIntResult {
  const cleaned = raw.trim().replace(/[_\s]/g, "");
  if (!cleaned) {
    return { ok: true, value: 0n, clamped: false };
  }

  if (cleaned.startsWith("-")) {
    return { ok: false, error: "寄存器数值不能为负数，请输入非负十六进制、二进制或十进制值" };
  }

  let parsed: bigint;
  try {
    if (/^0[xX][0-9a-fA-F]+$/.test(cleaned)) {
      parsed = BigInt(cleaned);
    } else if (/^0[bB][01]+$/.test(cleaned)) {
      parsed = BigInt(cleaned);
    } else if (/^\d+$/.test(cleaned)) {
      parsed = BigInt(cleaned);
    } else if (/^[0-9a-fA-F]+$/.test(cleaned)) {
      // Bare hex containing a-f
      parsed = BigInt(`0x${cleaned}`);
    } else {
      return { ok: false, error: `无法解析寄存器数值 "${raw.trim()}"，支持 0x 十六进制、0b 二进制或十进制` };
    }
  } catch {
    return { ok: false, error: `无效的数值格式 "${raw.trim()}"` };
  }

  const max = widthMask(width);
  if (parsed > max) {
    return { ok: true, value: parsed & max, clamped: true };
  }
  return { ok: true, value: parsed, clamped: false };
}

export function formatHexBigInt(
  value: bigint,
  width: 32 | 64 = 64,
  options?: { pad?: boolean; uppercase?: boolean },
): string {
  const masked = value & widthMask(width);
  let hex = masked.toString(16);
  if (options?.pad) {
    hex = hex.padStart(width / 4, "0");
  }
  if (options?.uppercase) {
    hex = hex.toUpperCase();
  }
  return `0x${hex}`;
}

export function resolveCsrWidth(
  csr: Pick<ToolsCatalogCsr, "length">,
  xlen: ToolsXlen,
): 32 | 64 {
  if (csr.length === 32) return 32;
  if (csr.length === 64) return 64;
  return xlen;
}

// ============================================================================
// CSR Field Access Styling & Extraction / Packing
// ============================================================================

export function csrAccessSegmentKind(type: string, reserved?: boolean): BitSegmentKind {
  if (reserved) return "reserved";
  const upper = type.toUpperCase();
  if (upper.includes("WPRI")) return "wpri";
  if (upper.includes("WARL")) return "warl";
  if (upper.includes("WLRL")) return "wlrl";
  if (upper === "RO" || upper === "R" || upper.startsWith("RO-")) return "ro";
  if (upper.includes("RW") || upper.includes("R/W") || upper === "W1" || upper === "WARZ") {
    return "rw";
  }
  return "csr";
}

export function csrAccessLabelZh(type: string, reserved?: boolean): string {
  if (reserved) return "保留位";
  const upper = type.toUpperCase();
  switch (upper) {
    case "RW":
    case "R/W":
      return "可读可写 (RW)";
    case "RO":
    case "R":
      return "只读 (RO)";
    case "RO-H":
      return "只读（硬件更新）";
    case "RW-H":
      return "可读可写（硬件更新）";
    case "RW-R":
      return "可读可写（范围受限）";
    case "RW-RH":
      return "可读可写（受限/硬件更新）";
    case "WARL":
      return "WARL（写任意值读合法值）";
    case "WLRL":
      return "WLRL（写合法值读合法值）";
    case "WPRI":
      return "WPRI（保留：写保读忽）";
    case "WARZ":
      return "WARZ（写任意值读 0）";
    case "W1":
      return "写 1 触发 (W1)";
    case "R/W1C":
      return "读/写 1 清零 (R/W1C)";
    case "DYNAMIC":
      return "动态权限（视配置/特权级）";
    default:
      return type;
  }
}

export interface ExtractedCsrField {
  field: ToolsCsrField;
  location: string;
  slices: BitLocationSlice[];
  msb: number;
  lsb: number;
  bitWidth: number;
  value: bigint;
  maxValue: bigint;
  hexValue: string;
  binValue: string;
  matchedEnum?: ToolsCsrFieldValue;
  accessKind: BitSegmentKind;
  accessLabelZh: string;
  readOnly: boolean;
}

export interface ExtractedCsrState {
  width: 32 | 64;
  value: bigint;
  hex: string;
  hexPadded: string;
  fields: ExtractedCsrField[];
  segments: BitSegment[];
}

function parseEnumBigInt(v: string): bigint | null {
  const res = parseHexBigInt(v, 64);
  return res.ok ? res.value : null;
}

/**
 * Extract all active bitfields for a CSR / Debug register at the given XLEN (32 or 64)
 * using BigInt arithmetic (safe for bits 32..63).
 */
export function extractCsrFields(
  rawValue: bigint,
  xlen: ToolsXlen,
  detail: ToolsCsrDetail,
  csr?: Pick<ToolsCatalogCsr, "length" | "writable">,
): ExtractedCsrState {
  const width: 32 | 64 = csr ? resolveCsrWidth(csr, xlen) : xlen;
  const value = rawValue & widthMask(width);
  const fields: ExtractedCsrField[] = [];
  const segments: BitSegment[] = [];

  for (const field of detail.fields) {
    const location = width === 32 ? field.location_rv32 : field.location_rv64;
    if (!location) continue;

    const slices = parseBitLocation(location, 0);
    if (slices.length === 0) continue;

    let fieldVal = 0n;
    let totalWidth = 0;
    let highestMsb = -1;
    let lowestLsb: number = width;

    for (const s of slices) {
      if (s.msb >= width) continue;
      const mask = (1n << BigInt(s.width)) - 1n;
      const part = (value >> BigInt(s.lsb)) & mask;
      fieldVal = (fieldVal << BigInt(s.width)) | part;
      totalWidth += s.width;
      if (s.msb > highestMsb) highestMsb = s.msb;
      if (s.lsb < lowestLsb) lowestLsb = s.lsb;
    }

    if (totalWidth === 0) continue;

    const maxValue = (1n << BigInt(totalWidth)) - 1n;
    const hexValue = `0x${fieldVal.toString(16)}`;
    const binValue = fieldVal.toString(2).padStart(totalWidth, "0");
    const matchedEnum = field.values?.find((ev) => {
      const parsed = parseEnumBigInt(ev.value);
      return parsed !== null && parsed === fieldVal;
    });
    const accessKind = csrAccessSegmentKind(field.type, field.reserved);
    const accessLabelZh = csrAccessLabelZh(field.type, field.reserved);
    const upperType = field.type.toUpperCase();
    const readOnly =
      Boolean(field.reserved) ||
      csr?.writable === false ||
      upperType === "RO" ||
      upperType === "R" ||
      upperType === "RO-H" ||
      upperType === "WPRI";

    fields.push({
      field,
      location,
      slices,
      msb: highestMsb,
      lsb: lowestLsb,
      bitWidth: totalWidth,
      value: fieldVal,
      maxValue,
      hexValue,
      binValue,
      matchedEnum,
      accessKind,
      accessLabelZh,
      readOnly,
    });

    for (let idx = 0; idx < slices.length; idx++) {
      const s = slices[idx];
      if (s.msb >= width) continue;
      const sliceMask = (1n << BigInt(s.width)) - 1n;
      const sliceVal = (value >> BigInt(s.lsb)) & sliceMask;
      const sliceBits = sliceVal.toString(2).padStart(s.width, "0");
      segments.push({
        id: `csr-${field.name}-${idx}`,
        groupId: field.name,
        msb: s.msb,
        lsb: s.lsb,
        label: field.reserved ? "WPRI" : field.name,
        sublabel: matchedEnum?.name
          ? `${matchedEnum.name}`
          : s.width === 1
            ? sliceBits
            : hexValue,
        bits: sliceBits,
        kind: accessKind,
        description: [
          field.long_name,
          accessLabelZh,
          matchedEnum?.description ?? field.description,
        ]
          .filter(Boolean)
          .join(" — "),
        clickable: !field.reserved,
      });
    }
  }

  fields.sort((a, b) => b.msb - a.msb || a.lsb - b.lsb);
  segments.sort((a, b) => b.msb - a.msb);

  return {
    width,
    value,
    hex: formatHexBigInt(value, width, { pad: false }),
    hexPadded: formatHexBigInt(value, width, { pad: true }),
    fields,
    segments,
  };
}

/**
 * Update a single CSR field inside a 32-bit or 64-bit register value using BigInt.
 */
export function setCsrFieldValue(
  currentValue: bigint,
  target: Pick<ExtractedCsrField, "location"> | { slices: BitLocationSlice[] },
  newFieldValue: bigint,
  width: 32 | 64 = 64,
): bigint {
  const slices =
    "slices" in target ? target.slices : parseBitLocation(target.location, 0);
  const totalWidth = slices.reduce((acc, s) => acc + s.width, 0);
  if (totalWidth === 0) return currentValue & widthMask(width);

  let remaining = totalWidth;
  let result = currentValue & widthMask(width);

  for (const s of slices) {
    remaining -= s.width;
    if (s.msb >= width) continue;
    const sliceMask = (1n << BigInt(s.width)) - 1n;
    const part = (newFieldValue >> BigInt(remaining)) & sliceMask;
    const positionedMask = sliceMask << BigInt(s.lsb);
    result = (result & ~positionedMask) | (part << BigInt(s.lsb));
  }

  return result & widthMask(width);
}

/** Toggle a single bit `bitIndex` in a 32-bit or 64-bit BigInt register value. */
export function toggleCsrBit(
  currentValue: bigint,
  bitIndex: number,
  width: 32 | 64 = 64,
): bigint {
  if (bitIndex < 0 || bitIndex >= width) return currentValue & widthMask(width);
  return (currentValue ^ (1n << BigInt(bitIndex))) & widthMask(width);
}

// ============================================================================
// C Macros & RISC-V Assembly Snippet Generator
// ============================================================================

export interface CsrCodeSnippets {
  cMacros: string;
  asmSnippet: string;
}

function sanitizeCIdent(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_").toUpperCase();
}

export function generateCsrSnippets(
  csr: ToolsCatalogCsr,
  detail: ToolsCsrDetail | undefined,
  value: bigint,
  xlen: ToolsXlen,
  baseValue = 0n,
): CsrCodeSnippets {
  const width = resolveCsrWidth(csr, xlen);
  const mask = widthMask(width);
  const val = value & mask;
  const base = baseValue & mask;
  const litSuffix = width === 64 ? "ULL" : "UL";
  const prefix = sanitizeCIdent(csr.name);

  // 1. C bitmask macros
  const cLines: string[] = [
    `/* ${csr.name} (${csr.address_hex}) — ${csr.long_name || csr.name} [RV${width}] */`,
    `#define CSR_${prefix} ${csr.address_hex}`,
  ];

  const extracted = detail ? extractCsrFields(val, xlen, detail, csr) : null;
  if (extracted) {
    for (const ef of extracted.fields) {
      if (ef.field.reserved) continue;
      const fIdent = sanitizeCIdent(ef.field.name);
      let fieldMask = 0n;
      for (const s of ef.slices) {
        fieldMask |= ((1n << BigInt(s.width)) - 1n) << BigInt(s.lsb);
      }
      cLines.push(
        `#define ${prefix}_${fIdent}_SHIFT ${ef.lsb}U`,
        `#define ${prefix}_${fIdent}_MASK  (${formatHexBigInt(fieldMask, width)}${litSuffix})`,
      );
    }
  }

  cLines.push(
    `#define ${prefix}_VALUE (${formatHexBigInt(val, width)}${litSuffix})`,
  );

  // 2. RISC-V assembly snippet
  const asmLines: string[] = [];
  if (csr.kind === "debug_dm") {
    asmLines.push(
      `# Debug Module 寄存器 ${csr.name} (DMI 地址 ${csr.address_hex})`,
      `# 需通过 JTAG/DMI 访问（不可直接使用 csrr/csrw 指令）`,
      `# 目标值: ${formatHexBigInt(val, width, { pad: true })}`,
    );
  } else {
    const setBits = val & ~base;
    const clearBits = base & ~val;
    asmLines.push(
      `# 读取当前 ${csr.name} (${csr.address_hex})`,
      `csrr  t0, ${csr.name}`,
      ``,
      `# 直接写入目标值 ${formatHexBigInt(val, width)}`,
      `li    t1, ${formatHexBigInt(val, width)}`,
      `csrw  ${csr.name}, t1`,
    );

    if (setBits !== 0n || clearBits !== 0n) {
      asmLines.push(``, `# 按位增量修改（相对于 ${formatHexBigInt(base, width)}）`);
      if (setBits !== 0n) {
        if (setBits < 32n) {
          asmLines.push(`csrrsi x0, ${csr.name}, ${setBits.toString(10)}   # 置位 ${formatHexBigInt(setBits, width)}`);
        } else {
          asmLines.push(
            `li    t1, ${formatHexBigInt(setBits, width)}`,
            `csrrs x0, ${csr.name}, t1        # 置位指定位域`,
          );
        }
      }
      if (clearBits !== 0n) {
        if (clearBits < 32n) {
          asmLines.push(`csrrci x0, ${csr.name}, ${clearBits.toString(10)}   # 清零 ${formatHexBigInt(clearBits, width)}`);
        } else {
          asmLines.push(
            `li    t1, ${formatHexBigInt(clearBits, width)}`,
            `csrrc x0, ${csr.name}, t1        # 清零指定位域`,
          );
        }
      }
    }
  }

  return {
    cMacros: cLines.join("\n"),
    asmSnippet: asmLines.join("\n"),
  };
}

// ============================================================================
// Trap Cause Decoder (`mcause` / `scause` / `vscause`)
// ============================================================================

const STANDARD_FALLBACK_CAUSES: ToolsTrapCause[] = [
  // Interrupts
  { code: 1, interrupt: true, name: "Supervisor software interrupt", label_en: "Supervisor software interrupt", label_zh: "监管者软件中断 (SSI)", exts: ["S"] },
  { code: 2, interrupt: true, name: "Virtual supervisor software interrupt", label_en: "Virtual supervisor software interrupt", label_zh: "虚拟监管者软件中断 (VSSI)", exts: ["H"] },
  { code: 3, interrupt: true, name: "Machine software interrupt", label_en: "Machine software interrupt", label_zh: "机器模式软件中断 (MSI)", exts: ["I"] },
  { code: 5, interrupt: true, name: "Supervisor timer interrupt", label_en: "Supervisor timer interrupt", label_zh: "监管者定时器中断 (STI)", exts: ["S"] },
  { code: 6, interrupt: true, name: "Virtual supervisor timer interrupt", label_en: "Virtual supervisor timer interrupt", label_zh: "虚拟监管者定时器中断 (VSTI)", exts: ["H"] },
  { code: 7, interrupt: true, name: "Machine timer interrupt", label_en: "Machine timer interrupt", label_zh: "机器模式定时器中断 (MTI)", exts: ["I"] },
  { code: 9, interrupt: true, name: "Supervisor external interrupt", label_en: "Supervisor external interrupt", label_zh: "监管者外部中断 (SEI)", exts: ["S"] },
  { code: 10, interrupt: true, name: "Virtual supervisor external interrupt", label_en: "Virtual supervisor external interrupt", label_zh: "虚拟监管者外部中断 (VSEI)", exts: ["H"] },
  { code: 11, interrupt: true, name: "Machine external interrupt", label_en: "Machine external interrupt", label_zh: "机器模式外部中断 (MEI)", exts: ["I"] },
  { code: 12, interrupt: true, name: "Supervisor guest external interrupt", label_en: "Supervisor guest external interrupt", label_zh: "监管者客户外部中断 (SGEI)", exts: ["H"] },
  { code: 13, interrupt: true, name: "Counter-overflow interrupt", label_en: "Counter-overflow interrupt", label_zh: "性能计数器溢出中断 (LCOFI)", exts: ["Sscofpmf"] },
  // Synchronous Exceptions
  { code: 0, interrupt: false, name: "Instruction address misaligned", label_en: "Instruction address misaligned", label_zh: "指令地址非对齐", exts: ["I"] },
  { code: 1, interrupt: false, name: "Instruction access fault", label_en: "Instruction access fault", label_zh: "指令访问故障", exts: ["I"] },
  { code: 2, interrupt: false, name: "Illegal instruction", label_en: "Illegal instruction", label_zh: "非法指令", exts: ["I"] },
  { code: 3, interrupt: false, name: "Breakpoint", label_en: "Breakpoint", label_zh: "断点异常", exts: ["I"] },
  { code: 4, interrupt: false, name: "Load address misaligned", label_en: "Load address misaligned", label_zh: "加载地址非对齐", exts: ["I"] },
  { code: 5, interrupt: false, name: "Load access fault", label_en: "Load access fault", label_zh: "加载访问故障", exts: ["I"] },
  { code: 6, interrupt: false, name: "Store/AMO address misaligned", label_en: "Store/AMO address misaligned", label_zh: "存储/原子操作地址非对齐", exts: ["I"] },
  { code: 7, interrupt: false, name: "Store/AMO access fault", label_en: "Store/AMO access fault", label_zh: "存储/原子操作访问故障", exts: ["I"] },
  { code: 8, interrupt: false, name: "Environment call from U-mode", label_en: "Environment call from U-mode", label_zh: "用户态环境调用 (U-mode ECALL)", exts: ["I"] },
  { code: 9, interrupt: false, name: "Environment call from S-mode", label_en: "Environment call from S-mode", label_zh: "监管者态环境调用 (S-mode ECALL)", exts: ["S"] },
  { code: 10, interrupt: false, name: "Environment call from VS-mode", label_en: "Environment call from VS-mode", label_zh: "虚拟监管者态环境调用 (VS-mode ECALL)", exts: ["H"] },
  { code: 11, interrupt: false, name: "Environment call from M-mode", label_en: "Environment call from M-mode", label_zh: "机器态环境调用 (M-mode ECALL)", exts: ["I"] },
  { code: 12, interrupt: false, name: "Instruction page fault", label_en: "Instruction page fault", label_zh: "指令缺页异常", exts: ["S"] },
  { code: 13, interrupt: false, name: "Load page fault", label_en: "Load page fault", label_zh: "加载缺页异常", exts: ["S"] },
  { code: 15, interrupt: false, name: "Store/AMO page fault", label_en: "Store/AMO page fault", label_zh: "存储/原子操作缺页异常", exts: ["S"] },
  { code: 18, interrupt: false, name: "Software check", label_en: "Software check", label_zh: "软件检查异常", exts: ["Zicfilp", "Zicfiss"] },
  { code: 19, interrupt: false, name: "Hardware error", label_en: "Hardware error", label_zh: "硬件错误异常", exts: ["I"] },
  { code: 20, interrupt: false, name: "Instruction guest-page fault", label_en: "Instruction guest-page fault", label_zh: "指令客户缺页异常", exts: ["H"] },
  { code: 21, interrupt: false, name: "Load guest-page fault", label_en: "Load guest-page fault", label_zh: "加载客户缺页异常", exts: ["H"] },
  { code: 22, interrupt: false, name: "Virtual instruction", label_en: "Virtual instruction", label_zh: "虚拟指令异常", exts: ["H"] },
  { code: 23, interrupt: false, name: "Store/AMO guest-page fault", label_en: "Store/AMO guest-page fault", label_zh: "存储/原子操作客户缺页异常", exts: ["H"] },
];

export interface DecodedTrapCause {
  xlen: ToolsXlen;
  value: bigint;
  hex: string;
  interrupt: boolean;
  code: bigint;
  codeHex: string;
  cause?: ToolsTrapCause;
  titleZh: string;
  titleEn: string;
  categoryZh: string;
  isCustom: boolean;
  isReserved: boolean;
  segments: BitSegment[];
}

/**
 * Decode a `mcause` / `scause` / `vscause` register value into Interrupt bit + Exception Code,
 * returning bilingual (Chinese + English) descriptions and `BitRuler` segments.
 */
export function decodeTrapCause(
  rawValue: bigint,
  xlen: ToolsXlen,
  causes: ToolsTrapCause[] = [],
): DecodedTrapCause {
  const value = rawValue & widthMask(xlen);
  const topBitPos = BigInt(xlen - 1);
  const interrupt = ((value >> topBitPos) & 1n) === 1n;
  const codeMask = (1n << topBitPos) - 1n;
  const code = value & codeMask;
  const codeHex = `0x${code.toString(16)}`;
  const hex = formatHexBigInt(value, xlen, { pad: true });

  const codeNum = code <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(code) : -1;
  const match =
    causes.find((c) => c.interrupt === interrupt && c.code === codeNum) ??
    STANDARD_FALLBACK_CAUSES.find((c) => c.interrupt === interrupt && c.code === codeNum);

  let isCustom = false;
  let isReserved = false;
  let titleZh: string;
  let titleEn: string;

  if (match) {
    titleZh = match.label_zh;
    titleEn = match.label_en;
  } else if (interrupt) {
    if (code >= 16n) {
      isCustom = true;
      titleZh = `平台 / 自定义中断 #${code.toString(10)}`;
      titleEn = `Platform / Custom interrupt #${code.toString(10)}`;
    } else {
      isReserved = true;
      titleZh = `标准保留中断码 #${code.toString(10)}`;
      titleEn = `Reserved standard interrupt #${code.toString(10)}`;
    }
  } else {
    if ((code >= 24n && code <= 31n) || (code >= 48n && code <= 63n)) {
      isCustom = true;
      titleZh = `自定义异常 #${code.toString(10)}`;
      titleEn = `Designated for custom use #${code.toString(10)}`;
    } else {
      isReserved = true;
      titleZh = `保留异常码 #${code.toString(10)}`;
      titleEn = `Reserved exception code #${code.toString(10)}`;
    }
  }

  const segments: BitSegment[] = [
    {
      id: "trap-interrupt",
      msb: xlen - 1,
      lsb: xlen - 1,
      label: "Interrupt",
      sublabel: interrupt ? "1 (中断)" : "0 (异常)",
      bits: interrupt ? "1" : "0",
      kind: interrupt ? "imm" : "rd",
      description: `最高位 bit[${xlen - 1}]：1 表示异步中断，0 表示同步异常`,
    },
    {
      id: "trap-code",
      msb: xlen - 2,
      lsb: 0,
      label: "Exception Code",
      sublabel: `${code.toString(10)} (${codeHex})`,
      kind: "csr",
      description: `${titleZh} / ${titleEn}`,
    },
  ];

  return {
    xlen,
    value,
    hex,
    interrupt,
    code,
    codeHex,
    cause: match,
    titleZh,
    titleEn,
    categoryZh: interrupt ? "异步中断 (Interrupt)" : "同步异常 (Exception)",
    isCustom,
    isReserved,
    segments,
  };
}
