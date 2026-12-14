import type {
  ToolsCatalog,
  ToolsCatalogCsr,
  ToolsCatalogInst,
  ToolsInstDetail,
  ToolsInstDetails,
  ToolsInstVariable,
  ToolsXlen,
} from "@riscv-cn/schema";
import type { BitSegment, BitSegmentKind } from "../../components/tools/BitRuler";
import { getMessages, type UiLocale } from "../i18n";

// ============================================================================
// Register tables (Integer, Floating-Point, Vector)
// ============================================================================

export const INT_ABI_NAMES = [
  "zero", "ra", "sp", "gp", "tp",
  "t0", "t1", "t2",
  "s0", "s1",
  "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7",
  "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10", "s11",
  "t3", "t4", "t5", "t6",
] as const;

export const FP_ABI_NAMES = [
  "ft0", "ft1", "ft2", "ft3", "ft4", "ft5", "ft6", "ft7",
  "fs0", "fs1",
  "fa0", "fa1", "fa2", "fa3", "fa4", "fa5", "fa6", "fa7",
  "fs2", "fs3", "fs4", "fs5", "fs6", "fs7", "fs8", "fs9", "fs10", "fs11",
  "ft8", "ft9", "ft10", "ft11",
] as const;

const INT_REG_MAP = new Map<string, number>();
for (let i = 0; i < 32; i++) {
  INT_REG_MAP.set(`x${i}`, i);
  INT_REG_MAP.set(INT_ABI_NAMES[i], i);
}
INT_REG_MAP.set("fp", 8);

const FP_REG_MAP = new Map<string, number>();
for (let i = 0; i < 32; i++) {
  FP_REG_MAP.set(`f${i}`, i);
  FP_REG_MAP.set(FP_ABI_NAMES[i], i);
}

const VEC_REG_MAP = new Map<string, number>();
for (let i = 0; i < 32; i++) {
  VEC_REG_MAP.set(`v${i}`, i);
}

const RM_MAP = new Map<string, number>([
  ["rne", 0],
  ["rtz", 1],
  ["rdn", 2],
  ["rup", 3],
  ["rmm", 4],
  ["dyn", 7],
]);
const RM_NAMES: Record<number, string> = {
  0: "rne",
  1: "rtz",
  2: "rdn",
  3: "rup",
  4: "rmm",
  7: "dyn",
};

export type RegisterFile = "x" | "f" | "v";

export interface RegisterInfo {
  regFile: RegisterFile;
  index: number;
  canonical: string;
  abi: string;
}

export function formatRegister(regFile: RegisterFile, index: number): RegisterInfo {
  const idx = index & 0x1f;
  if (regFile === "f") {
    return {
      regFile: "f",
      index: idx,
      canonical: `f${idx}`,
      abi: FP_ABI_NAMES[idx] ?? `f${idx}`,
    };
  }
  if (regFile === "v") {
    return {
      regFile: "v",
      index: idx,
      canonical: `v${idx}`,
      abi: `v${idx}`,
    };
  }
  return {
    regFile: "x",
    index: idx,
    canonical: `x${idx}`,
    abi: INT_ABI_NAMES[idx] ?? `x${idx}`,
  };
}

export function parseRegister(token: string, expectedFile?: RegisterFile): RegisterInfo | null {
  const norm = token.trim().toLowerCase();
  if (!norm) return null;
  if (!expectedFile || expectedFile === "x") {
    const idx = INT_REG_MAP.get(norm);
    if (idx !== undefined) return formatRegister("x", idx);
  }
  if (!expectedFile || expectedFile === "f") {
    const idx = FP_REG_MAP.get(norm);
    if (idx !== undefined) return formatRegister("f", idx);
  }
  if (!expectedFile || expectedFile === "v") {
    const idx = VEC_REG_MAP.get(norm);
    if (idx !== undefined) return formatRegister("v", idx);
  }
  return null;
}

// ============================================================================
// Bit-location parsing
// ============================================================================

export interface BitLocationSlice {
  msb: number;
  lsb: number;
  width: number;
  /** Logical MSB in the reconstructed value (includes `left_shift`) */
  destMsb: number;
  /** Logical LSB in the reconstructed value (includes `left_shift`) */
  destLsb: number;
}

/**
 * Parse a UDB bit location spec (e.g. `"31-20"`, `"12|6-2"`, `"31|7|30-25|11-8"`).
 * Slices are ordered MSB-to-LSB of the logical field value.
 */
export function parseBitLocation(location: string, leftShift = 0): BitLocationSlice[] {
  const parts = location
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean);

  const rawSlices: Array<{ msb: number; lsb: number; width: number }> = [];
  for (const part of parts) {
    const m = /^(\d+)\s*[-:]\s*(\d+)$/.exec(part);
    if (m) {
      const a = Number.parseInt(m[1], 10);
      const b = Number.parseInt(m[2], 10);
      const msb = Math.max(a, b);
      const lsb = Math.min(a, b);
      rawSlices.push({ msb, lsb, width: msb - lsb + 1 });
    } else if (/^\d+$/.test(part)) {
      const bit = Number.parseInt(part, 10);
      rawSlices.push({ msb: bit, lsb: bit, width: 1 });
    }
  }

  const totalRawWidth = rawSlices.reduce((acc, s) => acc + s.width, 0);
  let destCursor = totalRawWidth + leftShift - 1;

  return rawSlices.map((s) => {
    const destMsb = destCursor;
    const destLsb = destCursor - s.width + 1;
    destCursor = destLsb - 1;
    return { ...s, destMsb, destLsb };
  });
}

// ============================================================================
// Smart input detection
// ============================================================================

export type InstInputDetection =
  | { kind: "empty" }
  | {
      kind: "word";
      word: number;
      width: 16 | 32;
      format: "hex" | "bin";
      normalized: string;
    }
  | {
      kind: "assembly";
      mnemonic: string;
      operandsRaw: string;
      normalized: string;
    }
  | { kind: "search"; query: string };

/** Infer 16-bit compressed vs 32-bit standard width from a RISC-V machine word. */
export function inferWordWidth(word: number, explicitBitLength?: number): 16 | 32 {
  const u = word >>> 0;
  if (explicitBitLength !== undefined && explicitBitLength <= 16) {
    return (u & 0b11) === 0b11 ? 32 : 16;
  }
  if (u <= 0xffff && (u & 0b11) !== 0b11) {
    return 16;
  }
  return 32;
}

export function parseMachineWord(
  raw: string,
): { word: number; width: 16 | 32; format: "hex" | "bin"; normalized: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Explicit 0b... binary
  if (/^0[bB][01_\s]+$/.test(trimmed)) {
    const digits = trimmed.slice(2).replace(/[_\s]/g, "");
    if (digits.length === 0 || digits.length > 32) return null;
    const word = Number.parseInt(digits, 2) >>> 0;
    const width = inferWordWidth(word, digits.length);
    return {
      word,
      width,
      format: "bin",
      normalized: `0x${word.toString(16).padStart(width === 16 ? 4 : 8, "0")}`,
    };
  }

  // Explicit 0x... hex
  if (/^0[xX][0-9a-fA-F_\s]+$/.test(trimmed)) {
    const digits = trimmed.slice(2).replace(/[_\s]/g, "");
    if (digits.length === 0 || digits.length > 8) return null;
    const word = Number.parseInt(digits, 16) >>> 0;
    const width = inferWordWidth(word, digits.length * 4);
    return {
      word,
      width,
      format: "hex",
      normalized: `0x${word.toString(16).padStart(width === 16 ? 4 : 8, "0")}`,
    };
  }

  // Bare 8-hex-digit or 4-hex-digit machine word (must contain at least one decimal digit 0-9
  // so alphabetic mnemonics like `fadd` or `beef` don't get misclassified unless prefixed with 0x)
  const compact = trimmed.replace(/[_\s]/g, "");
  if (/^[0-9a-fA-F]{8}$/.test(compact) && /\d/.test(compact)) {
    const word = Number.parseInt(compact, 16) >>> 0;
    const width = inferWordWidth(word, 32);
    return {
      word,
      width,
      format: "hex",
      normalized: `0x${word.toString(16).padStart(width === 16 ? 4 : 8, "0")}`,
    };
  }
  if (/^[0-9a-fA-F]{4}$/.test(compact) && /\d/.test(compact)) {
    const word = Number.parseInt(compact, 16) >>> 0;
    if ((word & 0b11) !== 0b11) {
      return {
        word,
        width: 16,
        format: "hex",
        normalized: `0x${word.toString(16).padStart(4, "0")}`,
      };
    }
  }

  return null;
}

export function detectInstInput(raw: string): InstInputDetection {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty" };

  const parsedWord = parseMachineWord(trimmed);
  if (parsedWord) {
    return { kind: "word", ...parsedWord };
  }

  // Assembly statement: mnemonic followed by whitespace and operands
  const asmMatch = /^([a-zA-Z][a-zA-Z0-9._]*)\s+(.+)$/.exec(trimmed);
  if (asmMatch) {
    const mnemonic = asmMatch[1].toLowerCase();
    const operandsRaw = asmMatch[2].trim();
    // Avoid misclassifying Chinese or English multi-word search queries as assembly:
    // assembly operands contain commas, parens, registers, or numeric literals.
    const looksLikeOperands =
      /^[a-zA-Z0-9_.,()+\-\s]+$/.test(operandsRaw) &&
      (operandsRaw.includes(",") ||
        operandsRaw.includes("(") ||
        /^[-+]?(0x[0-9a-f]+|0b[01]+|\d+)$/i.test(operandsRaw) ||
        parseRegister(operandsRaw) !== null);
    if (looksLikeOperands) {
      return {
        kind: "assembly",
        mnemonic,
        operandsRaw,
        normalized: `${mnemonic} ${operandsRaw}`,
      };
    }
  }

  return { kind: "search", query: trimmed };
}

// ============================================================================
// Variable classification helpers
// ============================================================================

interface VariableRole {
  kind: "reg" | "csr" | "rm" | "imm";
  regFile?: RegisterFile;
  prime?: boolean;
  segmentKind: BitSegmentKind;
}

function classifyVariable(name: string): VariableRole {
  const lower = name.toLowerCase();

  // Compressed prime (3-bit x8..x15 / f8..f15)
  if (/^(xd|rd|xs1|rs1|xs2|rs2)(_p|p|')$/.test(lower)) {
    const segKind: BitSegmentKind =
      lower.startsWith("xd") || lower.startsWith("rd")
        ? "rd"
        : lower.startsWith("xs1") || lower.startsWith("rs1")
          ? "rs1"
          : "rs2";
    return { kind: "reg", regFile: "x", prime: true, segmentKind: segKind };
  }
  if (/^(fd|fs1|fs2)(_p|p|')$/.test(lower)) {
    const segKind: BitSegmentKind = lower.startsWith("fd")
      ? "rd"
      : lower.startsWith("fs1")
        ? "rs1"
        : "rs2";
    return { kind: "reg", regFile: "f", prime: true, segmentKind: segKind };
  }

  // Standard integer registers
  if (lower === "xd" || lower === "rd") {
    return { kind: "reg", regFile: "x", segmentKind: "rd" };
  }
  if (lower === "xs1" || lower === "rs1" || lower === "xd_rs1" || lower === "rd_rs1") {
    return { kind: "reg", regFile: "x", segmentKind: "rs1" };
  }
  if (lower === "xs2" || lower === "rs2") {
    return { kind: "reg", regFile: "x", segmentKind: "rs2" };
  }
  if (lower === "xs3" || lower === "rs3") {
    return { kind: "reg", regFile: "x", segmentKind: "rs3" };
  }

  // Floating-point registers
  if (lower === "fd") return { kind: "reg", regFile: "f", segmentKind: "rd" };
  if (lower === "fs1") return { kind: "reg", regFile: "f", segmentKind: "rs1" };
  if (lower === "fs2") return { kind: "reg", regFile: "f", segmentKind: "rs2" };
  if (lower === "fs3") return { kind: "reg", regFile: "f", segmentKind: "rs3" };

  // Vector registers
  if (lower === "vd" || lower === "vd_vs3") return { kind: "reg", regFile: "v", segmentKind: "rd" };
  if (lower === "vs1") return { kind: "reg", regFile: "v", segmentKind: "rs1" };
  if (lower === "vs2") return { kind: "reg", regFile: "v", segmentKind: "rs2" };
  if (lower === "vs3") return { kind: "reg", regFile: "v", segmentKind: "rs3" };

  if (lower === "csr") {
    return { kind: "csr", segmentKind: "csr" };
  }
  if (lower === "rm") {
    return { kind: "rm", segmentKind: "funct" };
  }

  return { kind: "imm", segmentKind: "imm" };
}

function popcount32(n: number): number {
  let x = n >>> 0;
  let c = 0;
  while (x !== 0) {
    x &= x - 1;
    c++;
  }
  return c;
}

function signExtend32(val: number, bitWidth: number): number {
  if (bitWidth <= 0 || bitWidth >= 32) return val | 0;
  const shift = 32 - bitWidth;
  return (val << shift) >> shift;
}

// ============================================================================
// Instruction Decoding
// ============================================================================

export interface DecodedSlice {
  msb: number;
  lsb: number;
  width: number;
  destMsb: number;
  destLsb: number;
  rawBits: string;
  rawValue: number;
}

export interface ImmDerivationStep {
  title: string;
  detail: string;
}

export interface DecodedVariable {
  name: string;
  location: string;
  kind: "reg" | "csr" | "rm" | "imm";
  bitWidth: number;
  effectiveWidth: number;
  leftShift: number;
  signExtend: boolean;
  rawValue: number;
  value: number;
  slices: DecodedSlice[];
  displayValue: string;
  canonicalValue: string;
  regInfo?: RegisterInfo;
  csrMatch?: ToolsCatalogCsr;
  immSteps?: ImmDerivationStep[];
  violatedNot?: boolean;
}

export interface DecodedInstruction {
  word: number;
  width: 16 | 32;
  hex: string;
  binary: string;
  inst: ToolsCatalogInst;
  detail?: ToolsInstDetail;
  variables: DecodedVariable[];
  disassembly: string;
  disassemblyCanonical: string;
  segments: BitSegment[];
  warnings: string[];
  alternatives: ToolsCatalogInst[];
}

export type DecodeInstructionResult =
  | { ok: true; decoded: DecodedInstruction }
  | { ok: false; word: number; width: 16 | 32; hex: string; binary: string; error: string };

function extractVariableFromWord(
  word: number,
  variable: ToolsInstVariable,
  csrs: ToolsCatalogCsr[],
  locale: UiLocale = "zh",
): DecodedVariable {
  const m = getMessages(locale).codecs.inst;
  const leftShift = variable.left_shift ?? 0;
  const signExtend = Boolean(variable.sign_extend);
  const role = classifyVariable(variable.name);
  const locSlices = parseBitLocation(variable.location, leftShift);

  let rawValue = 0;
  let bitWidth = 0;
  const slices: DecodedSlice[] = [];

  for (const slice of locSlices) {
    const mask = slice.width === 32 ? 0xffffffff : ((1 << slice.width) - 1) >>> 0;
    const partVal = ((word >>> slice.lsb) & mask) >>> 0;
    const rawBits = partVal.toString(2).padStart(slice.width, "0");
    rawValue = ((rawValue << slice.width) | partVal) >>> 0;
    bitWidth += slice.width;
    slices.push({
      ...slice,
      rawBits,
      rawValue: partVal,
    });
  }

  const effectiveWidth = bitWidth + leftShift;
  const shiftedUnsigned = (rawValue << leftShift) >>> 0;
  const violatedNot = Boolean(variable.not && variable.not.includes(rawValue));

  if (role.kind === "reg" && role.regFile) {
    const regIdx = role.prime ? rawValue + 8 : rawValue;
    const regInfo = formatRegister(role.regFile, regIdx);
    return {
      name: variable.name,
      location: variable.location,
      kind: "reg",
      bitWidth,
      effectiveWidth,
      leftShift,
      signExtend: false,
      rawValue,
      value: regIdx,
      slices,
      displayValue: regInfo.abi === regInfo.canonical ? regInfo.canonical : `${regInfo.abi} (${regInfo.canonical})`,
      canonicalValue: regInfo.canonical,
      regInfo,
      violatedNot,
    };
  }

  if (role.kind === "csr") {
    const csrMatch = csrs.find((c) => c.kind === "csr" && c.address === rawValue);
    const hexAddr = `0x${rawValue.toString(16).padStart(3, "0")}`;
    return {
      name: variable.name,
      location: variable.location,
      kind: "csr",
      bitWidth,
      effectiveWidth,
      leftShift: 0,
      signExtend: false,
      rawValue,
      value: rawValue,
      slices,
      displayValue: csrMatch ? `${csrMatch.name} (${hexAddr})` : hexAddr,
      canonicalValue: csrMatch ? csrMatch.name : hexAddr,
      csrMatch,
      violatedNot,
    };
  }

  if (role.kind === "rm") {
    const rmName = RM_NAMES[rawValue] ?? `reserved(${rawValue})`;
    return {
      name: variable.name,
      location: variable.location,
      kind: "rm",
      bitWidth,
      effectiveWidth,
      leftShift: 0,
      signExtend: false,
      rawValue,
      value: rawValue,
      slices,
      displayValue: rmName,
      canonicalValue: rmName,
      violatedNot,
    };
  }

  // Immediate / shift amount / numeric field
  const finalValue = signExtend ? signExtend32(shiftedUnsigned, effectiveWidth) : shiftedUnsigned;
  const immSteps: ImmDerivationStep[] = [];
  const rawBin = rawValue.toString(2).padStart(bitWidth, "0");

  if (slices.length > 1) {
    const partsDesc = slices
      .map((s) =>
        s.msb === s.lsb
          ? `bit[${s.msb}]=${s.rawBits}`
          : `bits[${s.msb}:${s.lsb}]=${s.rawBits}`,
      )
      .join(" | ");
    immSteps.push({
      title: m.immScatterTitle,
      detail: m.immScatterDetail(partsDesc, rawBin, bitWidth),
    });
  } else if (slices.length === 1) {
    const s = slices[0];
    const range = s.msb === s.lsb ? `bit[${s.msb}]` : `bits[${s.msb}:${s.lsb}]`;
    immSteps.push({
      title: m.immExtractTitle,
      detail: m.immExtractDetail(range, rawBin, bitWidth, rawValue),
    });
  }

  let stepIdx = 2;
  if (leftShift > 0) {
    const shiftedBin = rawBin + "0".repeat(leftShift);
    immSteps.push({
      title: m.immShiftTitle(stepIdx, leftShift),
      detail: m.immShiftDetail(rawBin, leftShift, shiftedBin, effectiveWidth),
    });
    stepIdx++;
  }

  if (signExtend) {
    const signBit = (rawValue >>> (bitWidth - 1)) & 1;
    const hex32 = `0x${(finalValue >>> 0).toString(16).padStart(8, "0")}`;
    immSteps.push({
      title: m.immSignExtTitle(stepIdx, signBit),
      detail:
        signBit === 1
          ? m.immSignExtOne(finalValue, hex32)
          : m.immSignExtZero(finalValue, `0x${finalValue.toString(16)}`),
    });
  } else {
    immSteps.push({
      title: m.immZeroExtTitle(stepIdx),
      detail: `${finalValue} (0x${finalValue.toString(16)})`,
    });
  }

  const hexDisplay =
    finalValue < 0
      ? `0x${(finalValue >>> 0).toString(16).padStart(8, "0")}`
      : `0x${finalValue.toString(16)}`;

  return {
    name: variable.name,
    location: variable.location,
    kind: "imm",
    bitWidth,
    effectiveWidth,
    leftShift,
    signExtend,
    rawValue,
    value: finalValue,
    slices,
    displayValue: `${finalValue} (${hexDisplay})`,
    canonicalValue: String(finalValue),
    immSteps,
    violatedNot,
  };
}

function formatDisassembly(
  inst: ToolsCatalogInst,
  vars: DecodedVariable[],
  useAbi: boolean,
): string {
  const tmpl = inst.assembly.trim();
  if (!tmpl) return inst.name;

  const varMap = new Map<string, DecodedVariable>();
  for (const v of vars) {
    varMap.set(v.name.toLowerCase(), v);
    // Support common template aliases (e.g. assembly says "rd" while variable is "xd")
    if (v.name === "xd") varMap.set("rd", v);
    if (v.name === "xs1") varMap.set("rs1", v);
    if (v.name === "xs2") varMap.set("rs2", v);
    if (v.name === "xs3") varMap.set("rs3", v);
    if (v.name === "xd_p") {
      varMap.set("rd'", v);
      varMap.set("rdp", v);
      varMap.set("xd'", v);
    }
    if (v.name === "xs1_p") {
      varMap.set("rs1'", v);
      varMap.set("rs1p", v);
      varMap.set("xs1'", v);
    }
    if (v.name === "xs2_p") {
      varMap.set("rs2'", v);
      varMap.set("rs2p", v);
      varMap.set("xs2'", v);
    }
  }

  const formattedOperands = tmpl.replace(/\b([a-zA-Z_][a-zA-Z0-9_']*)/g, (match) => {
    const v = varMap.get(match.toLowerCase());
    if (!v) return match;
    if (v.regInfo) {
      return useAbi ? v.regInfo.abi : v.regInfo.canonical;
    }
    if (v.kind === "csr") {
      return v.canonicalValue;
    }
    if (v.kind === "rm") {
      return v.canonicalValue;
    }
    if (v.leftShift === 12) {
      return `0x${v.rawValue.toString(16)}`;
    }
    return String(v.value);
  });

  return `${inst.name} ${formattedOperands}`.trim();
}

function buildInstructionBitSegments(
  inst: ToolsCatalogInst,
  word: number,
  vars: DecodedVariable[],
  locale: UiLocale = "zh",
): BitSegment[] {
  const m = getMessages(locale).codecs.inst;
  const width = inst.length;
  const segments: BitSegment[] = [];
  const occupied = new Uint8Array(width);

  // 1. Add variable slices
  for (const v of vars) {
    const role = classifyVariable(v.name);
    const isScattered = v.slices.length > 1 || v.leftShift > 0;
    for (let idx = 0; idx < v.slices.length; idx++) {
      const s = v.slices[idx];
      for (let b = s.lsb; b <= s.msb && b < width; b++) {
        occupied[b] = 1;
      }

      let label = v.name;
      if (v.kind === "imm" && isScattered) {
        label =
          s.destMsb === s.destLsb
            ? `${v.name}[${s.destMsb}]`
            : `${v.name}[${s.destMsb}:${s.destLsb}]`;
      } else if (v.kind === "imm" && s.width > 1) {
        label = `${v.name}[${s.destMsb}:${s.destLsb}]`;
      }

      const sublabel = v.regInfo
        ? v.regInfo.abi
        : v.kind === "csr"
          ? v.canonicalValue
          : v.kind === "rm"
            ? v.canonicalValue
            : `0b${s.rawBits}`;

      segments.push({
        id: `var-${v.name}-${idx}`,
        groupId: v.name,
        msb: s.msb,
        lsb: s.lsb,
        label,
        sublabel,
        bits: s.rawBits,
        kind: role.segmentKind,
        description: `${v.name} = ${v.displayValue}`,
      });
    }
  }

  // 2. Fill remaining fixed bit runs from pattern (opcode / funct / fixed)
  let bit = width - 1;
  while (bit >= 0) {
    if (occupied[bit]) {
      bit--;
      continue;
    }
    const msb = bit;
    while (bit >= 0 && !occupied[bit]) {
      // Split opcode boundary cleanly at bit 6..0 (32-bit) or bit 1..0 (16-bit)
      const opcodeHi = width === 32 ? 6 : 1;
      if (bit === opcodeHi + 1 && msb > opcodeHi) {
        bit--;
        break;
      }
      bit--;
    }
    const lsb = bit + 1;
    const span = msb - lsb + 1;
    let bitsStr = "";
    for (let b = msb; b >= lsb; b--) {
      bitsStr += ((word >>> b) & 1) === 1 ? "1" : "0";
    }

    let label = "fixed";
    let kind: BitSegmentKind = "fixed";
    if (width === 32 && msb === 6 && lsb === 0) {
      label = "opcode";
      kind = "opcode";
    } else if (width === 16 && msb === 1 && lsb === 0) {
      label = "op";
      kind = "opcode";
    } else if (width === 32 && msb === 14 && lsb === 12) {
      label = "funct3";
      kind = "funct";
    } else if (width === 32 && msb === 31 && lsb === 25) {
      label = "funct7";
      kind = "funct";
    } else if (width === 16 && msb === 15 && lsb === 13) {
      label = "funct3";
      kind = "funct";
    } else if (span <= 6) {
      label = `funct`;
      kind = "funct";
    }

    segments.push({
      id: `fixed-${msb}-${lsb}`,
      msb,
      lsb,
      label,
      sublabel: bitsStr,
      bits: bitsStr,
      kind,
      description: m.fixedBitDesc(msb, lsb, bitsStr),
    });
  }

  segments.sort((a, b) => b.msb - a.msb);
  return segments;
}

function inferFallbackVariablesFromPattern(inst: ToolsCatalogInst): ToolsInstVariable[] {
  const vars: ToolsInstVariable[] = [];
  const p = inst.pattern;
  const len = p.length;
  let i = 0;
  let varIdx = 0;
  while (i < len) {
    if (p[i] !== "-") {
      i++;
      continue;
    }
    const start = i;
    while (i < len && p[i] === "-") i++;
    const msb = len - 1 - start;
    const lsb = len - i;
    const name = inst.variables[varIdx] ?? `field_${varIdx}`;
    varIdx++;
    vars.push({
      name,
      location: msb === lsb ? `${msb}` : `${msb}-${lsb}`,
    });
  }
  return vars;
}

/**
 * Decode a 16-bit or 32-bit RISC-V instruction machine word using the UDB catalog & details.
 */
export function decodeInstruction(
  wordInput: number,
  catalog: ToolsCatalog,
  details?: ToolsInstDetails | null,
  options?: { xlen?: ToolsXlen; width?: 16 | 32; preferId?: string; locale?: UiLocale },
): DecodeInstructionResult {
  const locale = options?.locale ?? "zh";
  const m = getMessages(locale).codecs.inst;
  const word = wordInput >>> 0;
  const width = options?.width ?? inferWordWidth(word);
  const maskedWord = width === 16 ? word & 0xffff : word;
  const hex = `0x${maskedWord.toString(16).padStart(width === 16 ? 4 : 8, "0")}`;
  const binary = maskedWord.toString(2).padStart(width, "0");

  const candidates = catalog.instructions.filter(
    (inst) => inst.length === width && ((maskedWord & inst.mask) >>> 0) === (inst.match >>> 0),
  );

  if (candidates.length === 0) {
    return {
      ok: false,
      word: maskedWord,
      width,
      hex,
      binary,
      error: m.decodeNoMatch(hex, width),
    };
  }

  const preferredXlen = options?.xlen ?? 64;

  const evaluated = candidates.map((inst) => {
    const detail = details?.instructions[inst.id];
    const varDefs = detail?.variables ?? inferFallbackVariablesFromPattern(inst);
    const decodedVars = varDefs.map((v) =>
      extractVariableFromWord(maskedWord, v, catalog.csrs, locale),
    );
    const hasNotViolation = decodedVars.some((v) => v.violatedNot);
    const xlenMatch = inst.xlen === undefined || inst.xlen === preferredXlen ? 1 : 0;
    const xlenExact = inst.xlen === preferredXlen ? 1 : 0;
    const specificity = popcount32(inst.mask);

    return {
      inst,
      detail,
      decodedVars,
      hasNotViolation,
      xlenMatch,
      xlenExact,
      specificity,
    };
  });

  evaluated.sort((a, b) => {
    // 1. Valid (no `not` constraint violation) before violating
    if (a.hasNotViolation !== b.hasNotViolation) return a.hasNotViolation ? 1 : -1;
    // 2. Compatible with requested XLEN
    if (a.xlenMatch !== b.xlenMatch) return b.xlenMatch - a.xlenMatch;
    // 3. Higher fixed-bit specificity (e.g. `c.nop` beats `c.addi`, `ebreak` beats generic)
    if (a.specificity !== b.specificity) return b.specificity - a.specificity;
    // 4. Exact XLEN match over generic
    if (a.xlenExact !== b.xlenExact) return b.xlenExact - a.xlenExact;
    // 5. Deterministic alphabetical fallback
    return a.inst.name.localeCompare(b.inst.name);
  });

  // An instruction document can explicitly select one of several overlapping encodings.
  const best = evaluated.find((e) => e.inst.id === options?.preferId) ?? evaluated[0];
  const warnings: string[] = [];
  if (best.hasNotViolation) {
    warnings.push(m.decodeWarnNot);
  }
  if (options?.xlen && best.inst.xlen && best.inst.xlen !== options.xlen) {
    warnings.push(m.decodeWarnXlen(best.inst.xlen, options.xlen));
  }

  const disassembly = formatDisassembly(best.inst, best.decodedVars, true);
  const disassemblyCanonical = formatDisassembly(best.inst, best.decodedVars, false);
  const segments = buildInstructionBitSegments(best.inst, maskedWord, best.decodedVars, locale);

  return {
    ok: true,
    decoded: {
      word: maskedWord,
      width,
      hex,
      binary,
      inst: best.inst,
      detail: best.detail,
      variables: best.decodedVars,
      disassembly,
      disassemblyCanonical,
      segments,
      warnings,
      alternatives: evaluated.filter((e) => e !== best).map((e) => e.inst),
    },
  };
}

// ============================================================================
// Assembly Encoding
// ============================================================================

export type EncodeAssemblyResult =
  | {
      ok: true;
      word: number;
      width: 16 | 32;
      hex: string;
      binary: string;
      decoded: DecodedInstruction;
      pseudoExpanded?: string;
    }
  | {
      ok: false;
      error: string;
    };

function parseImmediateLiteral(token: string): number | null {
  const s = token.trim().replace(/_/g, "");
  if (!s) return null;
  if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(s)) {
    const neg = s.startsWith("-");
    const digits = s.replace(/^[+-]?0[xX]/, "");
    const n = Number.parseInt(digits, 16);
    if (!Number.isFinite(n)) return null;
    return neg ? -n : n;
  }
  if (/^[+-]?0[bB][01]+$/.test(s)) {
    const neg = s.startsWith("-");
    const digits = s.replace(/^[+-]?0[bB]/, "");
    const n = Number.parseInt(digits, 2);
    if (!Number.isFinite(n)) return null;
    return neg ? -n : n;
  }
  if (/^[+-]?\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** Expand common RISC-V pseudoinstructions into base instructions when not directly in catalog. */
function tryExpandPseudo(
  mnemonic: string,
  operands: string[],
  catalogNames: Set<string>,
): { mnemonic: string; operands: string[]; note: string } | null {
  if (catalogNames.has(mnemonic)) return null;

  switch (mnemonic) {
    case "nop":
      if (operands.length === 0) {
        return { mnemonic: "addi", operands: ["x0", "x0", "0"], note: "nop → addi zero, zero, 0" };
      }
      return null;
    case "mv":
      if (operands.length === 2) {
        return {
          mnemonic: "addi",
          operands: [operands[0], operands[1], "0"],
          note: `mv ${operands[0]}, ${operands[1]} → addi ${operands[0]}, ${operands[1]}, 0`,
        };
      }
      return null;
    case "li":
      if (operands.length === 2) {
        return {
          mnemonic: "addi",
          operands: [operands[0], "x0", operands[1]],
          note: `li ${operands[0]}, ${operands[1]} → addi ${operands[0]}, zero, ${operands[1]}`,
        };
      }
      return null;
    case "ret":
      if (operands.length === 0) {
        return { mnemonic: "jalr", operands: ["x0", "0(x1)"], note: "ret → jalr zero, 0(ra)" };
      }
      return null;
    case "j":
      if (operands.length === 1) {
        return { mnemonic: "jal", operands: ["x0", operands[0]], note: `j ${operands[0]} → jal zero, ${operands[0]}` };
      }
      return null;
    case "jr":
      if (operands.length === 1) {
        return { mnemonic: "jalr", operands: ["x0", `0(${operands[0]})`], note: `jr ${operands[0]} → jalr zero, 0(${operands[0]})` };
      }
      return null;
    case "not":
      if (operands.length === 2) {
        return { mnemonic: "xori", operands: [operands[0], operands[1], "-1"], note: `not → xori ${operands[0]}, ${operands[1]}, -1` };
      }
      return null;
    case "neg":
      if (operands.length === 2) {
        return { mnemonic: "sub", operands: [operands[0], "x0", operands[1]], note: `neg → sub ${operands[0]}, zero, ${operands[1]}` };
      }
      return null;
    case "seqz":
      if (operands.length === 2) {
        return { mnemonic: "sltiu", operands: [operands[0], operands[1], "1"], note: `seqz → sltiu ${operands[0]}, ${operands[1]}, 1` };
      }
      return null;
    case "beqz":
      if (operands.length === 2) {
        return { mnemonic: "beq", operands: [operands[0], "x0", operands[1]], note: `beqz → beq ${operands[0]}, zero, ${operands[1]}` };
      }
      return null;
    case "bnez":
      if (operands.length === 2) {
        return { mnemonic: "bne", operands: [operands[0], "x0", operands[1]], note: `bnez → bne ${operands[0]}, zero, ${operands[1]}` };
      }
      return null;
    case "csrr":
      if (operands.length === 2) {
        return { mnemonic: "csrrs", operands: [operands[0], operands[1], "x0"], note: `csrr → csrrs ${operands[0]}, ${operands[1]}, zero` };
      }
      return null;
    case "csrw":
      if (operands.length === 2) {
        return { mnemonic: "csrrw", operands: ["x0", operands[0], operands[1]], note: `csrw → csrrw zero, ${operands[0]}, ${operands[1]}` };
      }
      return null;
    case "csrs":
      if (operands.length === 2) {
        return { mnemonic: "csrrs", operands: ["x0", operands[0], operands[1]], note: `csrs → csrrs zero, ${operands[0]}, ${operands[1]}` };
      }
      return null;
    case "csrc":
      if (operands.length === 2) {
        return { mnemonic: "csrrc", operands: ["x0", operands[0], operands[1]], note: `csrc → csrrc zero, ${operands[0]}, ${operands[1]}` };
      }
      return null;
    default:
      return null;
  }
}

interface ParsedTemplateSlot {
  kind: "single" | "mem";
  varName?: string;
  immName?: string;
  baseName?: string;
}

function parseAssemblyTemplate(template: string): ParsedTemplateSlot[] {
  const trimmed = template.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.map((part) => {
    const memMatch = /^([a-zA-Z0-9_']*)\s*\(\s*([a-zA-Z0-9_']+)\s*\)$/.exec(part);
    if (memMatch) {
      return {
        kind: "mem",
        immName: memMatch[1] || undefined,
        baseName: memMatch[2],
      };
    }
    return { kind: "single", varName: part };
  });
}

function normalizeVarAlias(templateName: string, varMap: Map<string, ToolsInstVariable>): ToolsInstVariable | undefined {
  const lower = templateName.toLowerCase();
  const direct = varMap.get(lower);
  if (direct) return direct;

  const aliases: Record<string, string[]> = {
    rd: ["xd"],
    rs1: ["xs1"],
    rs2: ["xs2"],
    rs3: ["xs3"],
    "rd'": ["xd_p", "rd_p", "rdp", "xdp"],
    "rs1'": ["xs1_p", "rs1_p", "rs1p", "xs1p"],
    "rs2'": ["xs2_p", "rs2_p", "rs2p", "xs2p"],
    "xd'": ["xd_p", "rd_p"],
    "xs1'": ["xs1_p", "rs1_p"],
    "xs2'": ["xs2_p", "rs2_p"],
    "fd'": ["fd_p", "fdp"],
    "fs2'": ["fs2_p", "fs2p"],
    offset: ["imm"],
    nzimm: ["imm"],
    uimm: ["imm"],
    nzuimm: ["imm"],
    shamt: ["shamt", "imm"],
  };
  for (const cand of aliases[lower] ?? []) {
    const found = varMap.get(cand);
    if (found) return found;
  }
  return undefined;
}

export function packVariableIntoWord(
  word: number,
  variable: ToolsInstVariable,
  rawFieldVal: number,
): number {
  const slices = parseBitLocation(variable.location, variable.left_shift ?? 0);
  const totalRawWidth = slices.reduce((acc, s) => acc + s.width, 0);
  let remaining = totalRawWidth;
  let out = word >>> 0;

  for (const slice of slices) {
    remaining -= slice.width;
    const mask = slice.width === 32 ? 0xffffffff : ((1 << slice.width) - 1) >>> 0;
    const sliceBits = ((rawFieldVal >>> remaining) & mask) >>> 0;
    // Clear target bits first, then OR in sliceBits
    const clearMask = ~((mask << slice.lsb) >>> 0) >>> 0;
    out = ((out & clearMask) | ((sliceBits << slice.lsb) >>> 0)) >>> 0;
  }
  return out;
}

/**
 * Assemble a single RISC-V assembly statement into a 16-bit or 32-bit machine word.
 */
export function encodeAssembly(
  asm: string,
  catalog: ToolsCatalog,
  details?: ToolsInstDetails | null,
  options?: { xlen?: ToolsXlen; locale?: UiLocale },
): EncodeAssemblyResult {
  const locale = options?.locale ?? "zh";
  const m = getMessages(locale).codecs.inst;
  // Strip inline comments
  const cleaned = asm.replace(/(#|\/\/).*$/, "").trim();
  if (!cleaned) {
    return { ok: false, error: m.encodeEmpty };
  }

  const firstSpace = cleaned.search(/\s/);
  let mnemonic = (firstSpace === -1 ? cleaned : cleaned.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? "" : cleaned.slice(firstSpace + 1).trim();
  let operands = rest ? rest.split(",").map((s) => s.trim()).filter(Boolean) : [];

  const catalogNames = new Set(catalog.instructions.map((i) => i.name.toLowerCase()));
  let pseudoExpanded: string | undefined;

  const pseudo = tryExpandPseudo(mnemonic, operands, catalogNames);
  if (pseudo) {
    mnemonic = pseudo.mnemonic;
    operands = pseudo.operands;
    pseudoExpanded = pseudo.note;
  }

  const preferredXlen = options?.xlen ?? 64;
  const matchingInsts = catalog.instructions
    .filter((i) => i.name.toLowerCase() === mnemonic)
    .sort((a, b) => {
      const aMatch = a.xlen === preferredXlen ? 2 : a.xlen === undefined ? 1 : 0;
      const bMatch = b.xlen === preferredXlen ? 2 : b.xlen === undefined ? 1 : 0;
      return bMatch - aMatch;
    });

  if (matchingInsts.length === 0) {
    return {
      ok: false,
      error: m.encodeUnknownMnemonic(mnemonic),
    };
  }

  const inst = matchingInsts[0];
  const detail = details?.instructions[inst.id];
  if (!detail) {
    return {
      ok: false,
      error: m.encodeMissingDetail(inst.name),
    };
  }

  const varMap = new Map<string, ToolsInstVariable>();
  for (const v of detail.variables) {
    varMap.set(v.name.toLowerCase(), v);
  }

  const slots = parseAssemblyTemplate(inst.assembly);

  // Special ergonomic tolerance: `jalr rd, rs1, imm` in addition to `jalr rd, imm(rs1)`
  let normalizedOperands = [...operands];
  if (
    slots.length === 2 &&
    slots[1].kind === "mem" &&
    slots[1].immName &&
    normalizedOperands.length === 3 &&
    !normalizedOperands[1].includes("(")
  ) {
    normalizedOperands = [
      normalizedOperands[0],
      `${normalizedOperands[2]}(${normalizedOperands[1]})`,
    ];
  }

  // Handle implicit fixed registers in compressed templates (e.g. `c.addi16sp sp, imm` -> `sp` is fixed, not a variable)
  const bindings = new Map<string, string>();
  if (normalizedOperands.length !== slots.length) {
    return {
      ok: false,
      error: m.encodeOperandCount(inst.name, inst.assembly, slots.length, normalizedOperands.length),
    };
  }

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const token = normalizedOperands[i];
    if (slot.kind === "mem") {
      const memMatch = /^([^()]*)\(\s*([^()]+)\s*\)$/.exec(token);
      if (!memMatch) {
        return {
          ok: false,
          error: m.encodeMemFormat(i + 1, token),
        };
      }
      const immTok = memMatch[1].trim() || "0";
      const baseTok = memMatch[2].trim();
      if (slot.immName) bindings.set(slot.immName, immTok);
      if (slot.baseName) bindings.set(slot.baseName, baseTok);
    } else if (slot.varName) {
      bindings.set(slot.varName, token);
    }
  }

  let word = inst.match >>> 0;
  const boundVars = new Set<string>();

  for (const [slotName, rawTok] of bindings.entries()) {
    // Fixed literal register in template (e.g. `sp` in `c.addi16sp sp, imm` or `c.lwsp xd, imm(sp)`)
    const slotLower = slotName.toLowerCase();
    const variable = normalizeVarAlias(slotName, varMap);
    if (!variable) {
      if (slotLower === "sp" || slotLower === "x2") {
        const reg = parseRegister(rawTok, "x");
        if (!reg || reg.index !== 2) {
          return { ok: false, error: m.encodeSpRequired(rawTok) };
        }
        continue;
      }
      continue;
    }

    boundVars.add(variable.name);
    const role = classifyVariable(variable.name);
    const slices = parseBitLocation(variable.location, variable.left_shift ?? 0);
    const bitWidth = slices.reduce((acc, s) => acc + s.width, 0);
    const leftShift = variable.left_shift ?? 0;

    let rawFieldVal: number;

    if (role.kind === "reg" && role.regFile) {
      const reg = parseRegister(rawTok, role.regFile);
      if (!reg) {
        const regKindLabel =
          role.regFile === "f" ? m.regFpLabel : role.regFile === "v" ? m.regVecLabel : m.regIntLabel;
        return {
          ok: false,
          error: m.encodeInvalidReg(variable.name, rawTok, regKindLabel),
        };
      }
      if (role.prime) {
        if (reg.index < 8 || reg.index > 15) {
          return {
            ok: false,
            error: m.encodePrimeRegRange(variable.name, role.regFile, reg.abi, reg.canonical),
          };
        }
        rawFieldVal = reg.index - 8;
      } else {
        rawFieldVal = reg.index;
      }
    } else if (role.kind === "csr") {
      const csrByName = catalog.csrs.find(
        (c) => c.kind === "csr" && c.name.toLowerCase() === rawTok.toLowerCase(),
      );
      if (csrByName) {
        rawFieldVal = csrByName.address;
      } else {
        const num = parseImmediateLiteral(rawTok);
        if (num === null || num < 0 || num > 0xfff) {
          return {
            ok: false,
            error: m.encodeInvalidCsr(rawTok),
          };
        }
        rawFieldVal = num;
      }
    } else if (role.kind === "rm") {
      const rm = RM_MAP.get(rawTok.toLowerCase());
      if (rm === undefined) {
        return {
          ok: false,
          error: m.encodeInvalidRm(rawTok),
        };
      }
      rawFieldVal = rm;
    } else {
      const imm = parseImmediateLiteral(rawTok);
      if (imm === null) {
        return {
          ok: false,
          error: m.encodeInvalidImm(variable.name, rawTok),
        };
      }

      const align = 1 << leftShift;
      let unshifted: number;

      if (leftShift === 12) {
        // U-type / c.lui: standard RISC-V assembly accepts the unshifted upper immediate (e.g. `lui a0, 0x12345`),
        // while also tolerating a pre-shifted 4096-aligned value (e.g. `0x12345000`).
        const maxUnsigned = (1 << bitWidth) - 1;
        const minSigned = -(1 << (bitWidth - 1));
        if (imm >= minSigned && imm <= maxUnsigned) {
          unshifted = imm;
        } else if (imm % align === 0) {
          unshifted = Math.trunc(imm / align);
        } else {
          return {
            ok: false,
            error: m.encodeUpperImmRange(variable.name, imm, bitWidth, maxUnsigned.toString(16)),
          };
        }
        const mask = ((1 << bitWidth) - 1) >>> 0;
        if (unshifted < minSigned || unshifted > maxUnsigned) {
          return {
            ok: false,
            error: m.encodeUpperImmRangeSimple(variable.name, imm, bitWidth),
          };
        }
        rawFieldVal = (unshifted & mask) >>> 0;
      } else {
        if (leftShift > 0 && imm % align !== 0) {
          return {
            ok: false,
            error: m.encodeUnalignedImm(variable.name, imm, align),
          };
        }

        unshifted = Math.trunc(imm / align);
        if (variable.sign_extend) {
          const minUnshifted = -(1 << (bitWidth - 1));
          const maxUnshifted = (1 << (bitWidth - 1)) - 1;
          if (unshifted < minUnshifted || unshifted > maxUnshifted) {
            return {
              ok: false,
              error: m.encodeSignedRange(
                variable.name,
                imm,
                bitWidth + leftShift,
                minUnshifted * align,
                maxUnshifted * align,
              ),
            };
          }
          const mask = bitWidth === 32 ? 0xffffffff : ((1 << bitWidth) - 1) >>> 0;
          rawFieldVal = (unshifted & mask) >>> 0;
        } else {
          const maxUnshifted = bitWidth >= 32 ? 0xffffffff : ((1 << bitWidth) - 1) >>> 0;
          if (unshifted < 0 || unshifted > maxUnshifted) {
            return {
              ok: false,
              error: m.encodeUnsignedRange(
                variable.name,
                imm,
                bitWidth + leftShift,
                maxUnshifted * align,
              ),
            };
          }
          rawFieldVal = unshifted >>> 0;
        }
      }
    }

    if (variable.not && variable.not.includes(rawFieldVal)) {
      return {
        ok: false,
        error: m.encodeNotConstraint(inst.name, variable.name, rawFieldVal),
      };
    }

    word = packVariableIntoWord(word, variable, rawFieldVal);
  }

  // Check if any required variables were unbound (e.g. `rm` defaults to `dyn` = 7 if omitted)
  for (const v of detail.variables) {
    if (boundVars.has(v.name)) continue;
    if (v.name.toLowerCase() === "rm") {
      word = packVariableIntoWord(word, v, 7);
    }
  }

  const width = inst.length;
  const maskedWord = width === 16 ? word & 0xffff : word >>> 0;
  const decodedRes = decodeInstruction(maskedWord, catalog, details, {
    xlen: inst.xlen ?? preferredXlen,
    width,
    locale,
  });

  if (!decodedRes.ok) {
    return { ok: false, error: m.encodeVerifyFailed(decodedRes.error) };
  }

  return {
    ok: true,
    word: maskedWord,
    width,
    hex: decodedRes.decoded.hex,
    binary: decodedRes.decoded.binary,
    decoded: decodedRes.decoded,
    pseudoExpanded,
  };
}

/** A reproducible example for an entry. Only change fields described by this encoding. */
export function instructionExample(inst: ToolsCatalogInst, detail: ToolsInstDetail): number {
  let word = inst.match;
  for (const variable of detail.variables) {
    const role = classifyVariable(variable.name);
    const width = parseBitLocation(variable.location).reduce((n, slice) => n + slice.width, 0);
    const count = 2 ** width;
    const suggested = role.kind === "reg" ? (role.segmentKind === "rd" ? 10 : role.segmentKind === "rs1" ? 11 : 12)
      : role.kind === "csr" ? 0x300
      : role.kind === "rm" ? 7
      : inst.name === "addi" ? -16
      : Math.max(1, 16 >> (variable.left_shift ?? 0));
    let raw = (suggested + count) % count;
    for (let n = 0; n < count && variable.not?.includes(raw); n++) raw = (raw + 1) % count;
    word = packVariableIntoWord(word, variable, raw);
  }
  return ((word & ~inst.mask) | inst.match) >>> 0;
}
