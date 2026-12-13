import type {
  ToolsCatalog,
  ToolsCatalogExt,
  ToolsCatalogProfile,
  ToolsProfileExtEntry,
  ToolsProfileExtPresence,
  ToolsRequirementExpr,
  ToolsXlen,
} from "@riscv-cn/schema";

// ============================================================================
// Canonical RISC-V ISA Ordering & Macro Expansion
// ============================================================================

const SINGLE_LETTER_ORDER = "IEMAFDQLCBJTPVH";
const Z_SUBGROUP_ORDER = "imafdqcbkv";

const G_EXPANSION = ["I", "M", "A", "F", "D", "Zicsr", "Zifencei"] as const;

const BUILTIN_IMPLIES: Record<string, string[]> = {
  d: ["F"],
  q: ["D"],
  f: ["Zicsr"],
  b: ["Zba", "Zbb", "Zbs"],
  a: ["Zalrsc", "Zaamo"],
  m: ["Zmmul"],
  c: ["Zca"],
  v: ["Zvl128b", "Zve64d"],
  zve64d: ["Zve64f", "D"],
  zve64f: ["Zve64x", "Zve32f", "F"],
  zve64x: ["Zve32x", "Zvl64b"],
  zve32f: ["Zve32x", "F"],
  zve32x: ["Zvl32b"],
  zvl128b: ["Zvl64b"],
  zvl64b: ["Zvl32b"],
  zcf: ["Zca", "F"],
  zcd: ["Zca", "D"],
  zcb: ["Zca"],
  zcmp: ["Zca"],
  zcmt: ["Zca", "Zicsr"],
  zdinx: ["Zfinx"],
  zqinx: ["Zdinx"],
  zhinx: ["Zfinx"],
  zfh: ["F"],
  zfhmin: ["F"],
};

const BUILTIN_CONFLICTS: Array<[string, string, string]> = [
  ["i", "e", "基础整数集 I 与嵌入式基础整数集 E 互斥"],
  ["f", "zfinx", "浮点寄存器扩展 F 与整数寄存器浮点扩展 Zfinx 互斥"],
  ["d", "zdinx", "双精度浮点扩展 D 与 Zdinx 互斥"],
  ["zcd", "zcmp", "压缩双精度浮点加载/存储 Zcd 与 Zcmp 编码冲突"],
  ["zcd", "zcmt", "压缩双精度浮点加载/存储 Zcd 与 Zcmt 编码冲突"],
];

function singleLetterRank(ch: string): number {
  const idx = SINGLE_LETTER_ORDER.indexOf(ch.toUpperCase());
  return idx === -1 ? 999 : idx;
}

/**
 * Canonical sort comparator for RISC-V extension names:
 * single-letter (I/E, M, A, F, D, Q, L, C, B, J, T, P, V, H) -> Z* -> S* -> X*.
 */
export function compareCanonicalExtOrder(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la === lb) return 0;

  const groupOf = (s: string): number => {
    if (s.length === 1) return 0;
    if (s.startsWith("z")) return 1;
    if (s.startsWith("s")) return 2;
    if (s.startsWith("x")) return 3;
    return 4;
  };

  const ga = groupOf(la);
  const gb = groupOf(lb);
  if (ga !== gb) return ga - gb;

  if (ga === 0) {
    return singleLetterRank(la) - singleLetterRank(lb);
  }
  if (ga === 1) {
    const subA = la[1] ?? "";
    const subB = lb[1] ?? "";
    const ra = Z_SUBGROUP_ORDER.indexOf(subA);
    const rb = Z_SUBGROUP_ORDER.indexOf(subB);
    const normRa = ra === -1 ? 99 : ra;
    const normRb = rb === -1 ? 99 : rb;
    if (normRa !== normRb) return normRa - normRb;
  }
  return la.localeCompare(lb);
}

// ============================================================================
// Requirement Expression Evaluator
// ============================================================================

export interface RequirementEvalContext {
  xlen: ToolsXlen;
  activeExts: ReadonlySet<string>; // lowercased extension names
}

export interface RequirementEvalResult {
  satisfied: boolean;
  missingReasons: string[];
  conflictReasons: string[];
  notes: string[];
}

export function formatRequirementExpr(expr: ToolsRequirementExpr): string {
  switch (expr.kind) {
    case "ext":
      return expr.version ? `${expr.name} (${expr.version})` : expr.name;
    case "xlen":
      return `RV${expr.xlen}`;
    case "allOf":
      return `(${expr.items.map(formatRequirementExpr).join(" 且 ")})`;
    case "anyOf":
      return `(${expr.items.map(formatRequirementExpr).join(" 或 ")})`;
    case "oneOf":
      return `仅满足其一(${expr.items.map(formatRequirementExpr).join(" / ")})`;
    case "not":
      return `非 ${formatRequirementExpr(expr.item)}`;
    case "idl":
      return expr.reason ?? expr.expr;
  }
}

export function evaluateRequirementExpr(
  expr: ToolsRequirementExpr,
  ctx: RequirementEvalContext,
): RequirementEvalResult {
  switch (expr.kind) {
    case "ext": {
      const ok = ctx.activeExts.has(expr.name.toLowerCase());
      return {
        satisfied: ok,
        missingReasons: ok ? [] : [`缺少前置扩展 ${expr.name}`],
        conflictReasons: [],
        notes: [],
      };
    }
    case "xlen": {
      const ok = ctx.xlen === expr.xlen;
      return {
        satisfied: ok,
        missingReasons: ok ? [] : [`要求 XLEN = RV${expr.xlen}（当前为 RV${ctx.xlen}）`],
        conflictReasons: [],
        notes: [],
      };
    }
    case "allOf": {
      const results = expr.items.map((item) => evaluateRequirementExpr(item, ctx));
      return {
        satisfied: results.every((r) => r.satisfied),
        missingReasons: results.flatMap((r) => r.missingReasons),
        conflictReasons: results.flatMap((r) => r.conflictReasons),
        notes: results.flatMap((r) => r.notes),
      };
    }
    case "anyOf": {
      const results = expr.items.map((item) => evaluateRequirementExpr(item, ctx));
      const anySat = results.some((r) => r.satisfied);
      return {
        satisfied: anySat,
        missingReasons: anySat
          ? []
          : [`需满足以下至少一项：${expr.items.map(formatRequirementExpr).join(" 或 ")}`],
        conflictReasons: [],
        notes: results.flatMap((r) => r.notes),
      };
    }
    case "oneOf": {
      const results = expr.items.map((item) => evaluateRequirementExpr(item, ctx));
      const satCount = results.filter((r) => r.satisfied).length;
      if (satCount === 1) {
        return {
          satisfied: true,
          missingReasons: [],
          conflictReasons: [],
          notes: results.flatMap((r) => r.notes),
        };
      }
      if (satCount === 0) {
        return {
          satisfied: false,
          missingReasons: [
            `需恰好满足其一：${expr.items.map(formatRequirementExpr).join(" / ")}`,
          ],
          conflictReasons: [],
          notes: [],
        };
      }
      return {
        satisfied: false,
        missingReasons: [],
        conflictReasons: [
          `存在互斥项同时启用：${expr.items.map(formatRequirementExpr).join(" / ")}`,
        ],
        notes: [],
      };
    }
    case "not": {
      const inner = evaluateRequirementExpr(expr.item, ctx);
      if (inner.satisfied) {
        return {
          satisfied: false,
          missingReasons: [],
          conflictReasons: [`与 ${formatRequirementExpr(expr.item)} 冲突`],
          notes: [],
        };
      }
      return { satisfied: true, missingReasons: [], conflictReasons: [], notes: [] };
    }
    case "idl": {
      return {
        satisfied: true,
        missingReasons: [],
        conflictReasons: [],
        notes: [expr.reason ?? expr.expr],
      };
    }
  }
}

/** Extract unconditionally implied extension names from a requirement AST. */
function extractUnconditionalExtNames(expr: ToolsRequirementExpr): string[] {
  switch (expr.kind) {
    case "ext":
      return [expr.name];
    case "allOf":
      return expr.items.flatMap(extractUnconditionalExtNames);
    default:
      return [];
  }
}

// ============================================================================
// `-march` Tokenizer & Parser
// ============================================================================

export interface ParsedExtToken {
  raw: string;
  name: string;
  version?: string;
  fromMacro?: string;
}

export interface IsaDiagnostic {
  level: "error" | "warning" | "info";
  code:
    | "invalid_prefix"
    | "invalid_token"
    | "duplicate"
    | "non_canonical_order"
    | "unknown_ext"
    | "custom_ext"
    | "missing_dep"
    | "conflict"
    | "xlen_mismatch";
  ext?: string;
  message: string;
}

export interface ParsedIsaResult {
  ok: boolean;
  input: string;
  xlen: ToolsXlen;
  base: "I" | "E";
  usedGShortcut: boolean;
  /** Extensions explicitly specified by user (with G expanded) */
  explicitExts: string[];
  /** Extensions transitively implied by explicitExts */
  impliedExts: string[];
  /** Union of explicitExts + impliedExts, canonically ordered */
  effectiveExts: string[];
  /** Parsed token details including versions */
  tokens: ParsedExtToken[];
  /** Canonical normalized `-march` string */
  canonicalString: string;
  /** Non-fatal warnings + fatal errors */
  diagnostics: IsaDiagnostic[];
  missingDependencies: Array<{ ext: string; reason: string }>;
  conflicts: Array<{ ext: string; reason: string }>;
  unknownExts: string[];
  enabledInstructionIds: string[];
  enabledInstructionCount: number;
  enabledCsrIds: string[];
  enabledCsrCount: number;
}

function canonicalizeExtName(rawName: string, catalogExtByLower: Map<string, ToolsCatalogExt>): string {
  const lower = rawName.toLowerCase();
  const known = catalogExtByLower.get(lower);
  if (known) return known.name;
  if (lower.length === 1) return lower.toUpperCase();
  // Capitalize first letter of multi-letter extension (Zba, Sstc, Xcustom)
  return lower[0].toUpperCase() + lower.slice(1);
}

/**
 * Parse, validate, canonicalize, and analyze a RISC-V `-march` string against UDB catalog data.
 */
export function parseIsaString(input: string, catalog: ToolsCatalog): ParsedIsaResult {
  const trimmed = input.trim();
  const lowerInput = trimmed.toLowerCase();

  const catalogExtByLower = new Map<string, ToolsCatalogExt>();
  for (const ext of catalog.extensions) {
    catalogExtByLower.set(ext.name.toLowerCase(), ext);
  }

  const emptyFailure = (message: string): ParsedIsaResult => ({
    ok: false,
    input: trimmed,
    xlen: 64,
    base: "I",
    usedGShortcut: false,
    explicitExts: [],
    impliedExts: [],
    effectiveExts: [],
    tokens: [],
    canonicalString: "",
    diagnostics: [{ level: "error", code: "invalid_prefix", message }],
    missingDependencies: [],
    conflicts: [],
    unknownExts: [],
    enabledInstructionIds: [],
    enabledInstructionCount: 0,
    enabledCsrIds: [],
    enabledCsrCount: 0,
  });

  if (!trimmed) {
    return emptyFailure("请输入 RISC-V -march 架构字符串，例如 rv64gc 或 rv32imac_zba_zbb");
  }

  const prefixMatch = /^rv(32|64)(.*)$/.exec(lowerInput);
  if (!prefixMatch) {
    return emptyFailure(`无效的架构前缀 "${trimmed}"，必须以 rv32 或 rv64 开头`);
  }

  const xlen: ToolsXlen = prefixMatch[1] === "32" ? 32 : 64;
  const remainder = prefixMatch[2];
  if (!remainder) {
    return emptyFailure(`缺少基础整数指令集，请在 rv${xlen} 后指定 i、e 或 g（例如 rv${xlen}i 或 rv${xlen}gc）`);
  }

  const diagnostics: IsaDiagnostic[] = [];
  const rawTokens: ParsedExtToken[] = [];
  let usedGShortcut = false;

  // Split by `_` first; the first chunk may contain concatenated single-letter extensions (optionally with versions)
  // and even multi-letter extensions if separated by `_`.
  const chunks = remainder.split("_");
  let pos = 0;

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunk = chunks[chunkIdx];
    if (!chunk) {
      diagnostics.push({
        level: "warning",
        code: "invalid_token",
        message: "检测到多余的连续下划线或末尾下划线",
      });
      continue;
    }

    // Multi-letter extension starting with z, s, or x
    if (
      (chunk.startsWith("z") || chunk.startsWith("s") || chunk.startsWith("x")) &&
      chunk.length > 1
    ) {
      const m = /^([zsx][a-z0-9]*?)(?:(\d+)(?:p(\d+))?)?$/.exec(chunk);
      if (!m || !m[1]) {
        diagnostics.push({
          level: "error",
          code: "invalid_token",
          message: `无法解析多字母扩展 "${chunk}"`,
        });
        continue;
      }
      // Guard against digits that are part of the extension name itself (e.g. zve32x, zvl128b, zicbom, sv39, sv48)
      let extCore = chunk;
      let version: string | undefined;
      const verMatch = /^([zsx][a-z0-9]*?[a-z])(\d+p\d+)$/.exec(chunk);
      if (verMatch) {
        extCore = verMatch[1];
        version = verMatch[2];
      } else {
        const trailingNum = /^([zsx][a-z]+)(\d+)$/.exec(chunk);
        if (trailingNum && !catalogExtByLower.has(chunk) && catalogExtByLower.has(trailingNum[1])) {
          extCore = trailingNum[1];
          version = trailingNum[2];
        }
      }
      rawTokens.push({
        raw: chunk,
        name: canonicalizeExtName(extCore, catalogExtByLower),
        version,
      });
      pos++;
      continue;
    }

    // Single-letter sequence (e.g. "imafdc", "gc", "i2p1", "m2p0a2p1")
    let i = 0;
    while (i < chunk.length) {
      const ch = chunk[i];
      if (!/[a-z]/.test(ch)) {
        diagnostics.push({
          level: "error",
          code: "invalid_token",
          message: `在 "${chunk}" 中遇到无法识别的字符 "${ch}"`,
        });
        i++;
        continue;
      }

      // If `z`, `s`, or `x` starts a multi-letter extension without preceding `_` (e.g. `rv64imzba` or `rv64gc_zba`)
      if ((ch === "z" || ch === "s" || ch === "x") && i + 1 < chunk.length && /[a-z]/.test(chunk[i + 1])) {
        const rest = chunk.slice(i);
        const verMatch = /^([zsx][a-z0-9]*?[a-z])(\d+p\d+)$/.exec(rest);
        const extCore = verMatch ? verMatch[1] : rest;
        const version = verMatch ? verMatch[2] : undefined;
        diagnostics.push({
          level: "warning",
          code: "non_canonical_order",
          ext: extCore,
          message: `多字母扩展 "${extCore}" 应使用下划线 "_" 分隔`,
        });
        rawTokens.push({
          raw: rest,
          name: canonicalizeExtName(extCore, catalogExtByLower),
          version,
        });
        break;
      }

      // Parse optional version suffix like `2p1` or `2` right after single letter
      i++;
      let version: string | undefined;
      const verMatch = /^(\d+(?:p\d+)?)/.exec(chunk.slice(i));
      if (verMatch) {
        version = verMatch[1];
        i += verMatch[0].length;
      }

      if (ch === "g") {
        usedGShortcut = true;
        if (pos > 0) {
          diagnostics.push({
            level: "warning",
            code: "non_canonical_order",
            ext: "G",
            message: `简写扩展 G 应紧跟在 rv${xlen} 之后（如 rv${xlen}g...）`,
          });
        }
        for (const expanded of G_EXPANSION) {
          rawTokens.push({
            raw: "g",
            name: canonicalizeExtName(expanded, catalogExtByLower),
            fromMacro: "G",
          });
        }
      } else {
        rawTokens.push({
          raw: version ? `${ch}${version}` : ch,
          name: canonicalizeExtName(ch, catalogExtByLower),
          version,
        });
      }
      pos++;
    }
  }

  // Validate base integer ISA (I or E)
  const explicitLowerSet = new Set<string>();
  const explicitExts: string[] = [];
  const seenDuplicates = new Set<string>();

  for (const tok of rawTokens) {
    const key = tok.name.toLowerCase();
    if (explicitLowerSet.has(key)) {
      if (!tok.fromMacro && !seenDuplicates.has(key)) {
        seenDuplicates.add(key);
        diagnostics.push({
          level: "warning",
          code: "duplicate",
          ext: tok.name,
          message: `扩展 ${tok.name} 重复指定`,
        });
      }
      continue;
    }
    explicitLowerSet.add(key);
    explicitExts.push(tok.name);
  }

  const hasI = explicitLowerSet.has("i");
  const hasE = explicitLowerSet.has("e");
  if (!hasI && !hasE) {
    return emptyFailure(`架构字符串必须以基础整数指令集 I、E 或 G 开头（当前为 "${trimmed}"）`);
  }

  const base: "I" | "E" = hasE && !hasI ? "E" : "I";

  // Check canonical ordering of user-entered extensions (excluding G-expanded synthetic entries)
  const userOrderable = rawTokens.filter((t) => !t.fromMacro).map((t) => t.name);
  const seenForOrder = new Set<string>();
  const uniqueUserOrder = userOrderable.filter((name) => {
    const k = name.toLowerCase();
    if (seenForOrder.has(k)) return false;
    seenForOrder.add(k);
    return true;
  });
  const sortedUserOrder = [...uniqueUserOrder].sort(compareCanonicalExtOrder);
  const isCanonicalOrder = uniqueUserOrder.every(
    (name, idx) => name.toLowerCase() === sortedUserOrder[idx]?.toLowerCase(),
  );
  if (!isCanonicalOrder) {
    diagnostics.push({
      level: "warning",
      code: "non_canonical_order",
      message: `扩展排列未遵循 RISC-V 规范顺序（单字母按 I/E-M-A-F-D-Q-L-C-B-V-H，多字母按 Z → S → X 字典序）`,
    });
  }

  // Flag unknown vs custom X* extensions
  const unknownExts: string[] = [];
  for (const name of explicitExts) {
    const lower = name.toLowerCase();
    if (catalogExtByLower.has(lower)) continue;
    if (lower.startsWith("x") && lower.length > 1) {
      diagnostics.push({
        level: "info",
        code: "custom_ext",
        ext: name,
        message: `检测到非标准自定义扩展 ${name}（以 X 开头）`,
      });
    } else if (lower !== "i" && lower !== "e") {
      unknownExts.push(name);
      diagnostics.push({
        level: "warning",
        code: "unknown_ext",
        ext: name,
        message: `扩展 ${name} 未在当前 UDB 目录中收录`,
      });
    }
  }

  // Compute transitive closure of implied extensions
  const effectiveLower = new Set<string>(explicitLowerSet);
  const impliedLower = new Set<string>();

  const addImplied = (extName: string): boolean => {
    const key = extName.toLowerCase();
    if (effectiveLower.has(key)) return false;
    effectiveLower.add(key);
    impliedLower.add(key);
    return true;
  };

  for (let round = 0; round < 16; round++) {
    let changed = false;
    for (const activeKey of [...effectiveLower]) {
      // Conditional C sub-extension implications
      if (activeKey === "c") {
        if (addImplied("Zca")) changed = true;
        if (xlen === 32 && effectiveLower.has("f")) {
          if (addImplied("Zcf")) changed = true;
        }
        if (effectiveLower.has("d")) {
          if (addImplied("Zcd")) changed = true;
        }
      }

      for (const bi of BUILTIN_IMPLIES[activeKey] ?? []) {
        if (addImplied(bi)) changed = true;
      }

      const catExt = catalogExtByLower.get(activeKey);
      if (catExt) {
        for (const imp of catExt.implies) {
          if (addImplied(imp)) changed = true;
        }
        if (catExt.requirements) {
          for (const reqExt of extractUnconditionalExtNames(catExt.requirements)) {
            if (addImplied(reqExt)) changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  const impliedExts = [...impliedLower]
    .map((k) => canonicalizeExtName(k, catalogExtByLower))
    .sort(compareCanonicalExtOrder);
  const effectiveExts = [...effectiveLower]
    .map((k) => canonicalizeExtName(k, catalogExtByLower))
    .sort(compareCanonicalExtOrder);

  // Evaluate full UDB requirements and detect missing deps & conflicts
  const ctx: RequirementEvalContext = { xlen, activeExts: effectiveLower };
  const missingDependencies: Array<{ ext: string; reason: string }> = [];
  const conflicts: Array<{ ext: string; reason: string }> = [];
  const conflictDedup = new Set<string>();

  const pushConflict = (ext: string, reason: string) => {
    const sig = `${ext.toLowerCase()}::${reason}`;
    if (conflictDedup.has(sig)) return;
    conflictDedup.add(sig);
    conflicts.push({ ext, reason });
    diagnostics.push({ level: "error", code: "conflict", ext, message: `${ext}: ${reason}` });
  };

  // Built-in architectural conflicts
  for (const [a, b, reason] of BUILTIN_CONFLICTS) {
    if (effectiveLower.has(a) && effectiveLower.has(b)) {
      pushConflict(canonicalizeExtName(a, catalogExtByLower), reason);
    }
  }

  // Zcf is RV32-only (fallback when catalog Zcf entry doesn't declare an explicit xlen requirement)
  if (effectiveLower.has("zcf") && xlen === 64) {
    const zcfExt = catalogExtByLower.get("zcf");
    const hasCatalogXlenCheck = Boolean(
      zcfExt?.requirements &&
        !evaluateRequirementExpr(zcfExt.requirements, ctx).satisfied,
    );
    if (!hasCatalogXlenCheck) {
      missingDependencies.push({ ext: "Zcf", reason: "Zcf 仅支持 RV32（RV64 中不可用）" });
      diagnostics.push({
        level: "error",
        code: "xlen_mismatch",
        ext: "Zcf",
        message: "Zcf 仅支持 RV32，无法在 RV64 中启用",
      });
    }
  }

  // UDB requirements & explicit conflicts per active extension
  for (const extName of effectiveExts) {
    const catExt = catalogExtByLower.get(extName.toLowerCase());
    if (!catExt) continue;

    for (const conflictTarget of catExt.conflicts) {
      if (effectiveLower.has(conflictTarget.toLowerCase())) {
        pushConflict(catExt.name, `与扩展 ${conflictTarget} 冲突`);
      }
    }

    if (catExt.requirements) {
      const res = evaluateRequirementExpr(catExt.requirements, ctx);
      for (const reason of res.missingReasons) {
        missingDependencies.push({ ext: catExt.name, reason });
        diagnostics.push({
          level: "error",
          code: reason.includes("XLEN") ? "xlen_mismatch" : "missing_dep",
          ext: catExt.name,
          message: `${catExt.name}: ${reason}`,
        });
      }
      for (const reason of res.conflictReasons) {
        pushConflict(catExt.name, reason);
      }
    }
  }

  // Build canonical `-march` string
  const canonicalSingles: string[] = [];
  const canonicalMultis: string[] = [];
  for (const ext of [...explicitExts].sort(compareCanonicalExtOrder)) {
    if (ext.length === 1) {
      canonicalSingles.push(ext.toLowerCase());
    } else {
      canonicalMultis.push(ext.toLowerCase());
    }
  }
  const canonicalString =
    `rv${xlen}${canonicalSingles.join("")}` +
    (canonicalMultis.length > 0 ? `_${canonicalMultis.join("_")}` : "");

  // Count enabled instructions & CSRs
  const enabledInstructionIds: string[] = [];
  for (const inst of catalog.instructions) {
    if (inst.xlen !== undefined && inst.xlen !== xlen) continue;
    if (inst.defined_by) {
      if (evaluateRequirementExpr(inst.defined_by, ctx).satisfied) {
        enabledInstructionIds.push(inst.id);
      }
    } else if (inst.exts.length === 0 || inst.exts.some((e) => effectiveLower.has(e.toLowerCase()))) {
      enabledInstructionIds.push(inst.id);
    }
  }

  const enabledCsrIds: string[] = [];
  for (const csr of catalog.csrs) {
    if (csr.defined_by) {
      if (evaluateRequirementExpr(csr.defined_by, ctx).satisfied) {
        enabledCsrIds.push(csr.id);
      }
    } else if (csr.exts.length === 0 || csr.exts.some((e) => effectiveLower.has(e.toLowerCase()))) {
      enabledCsrIds.push(csr.id);
    }
  }

  const hasFatalError = diagnostics.some((d) => d.level === "error");

  return {
    ok: !hasFatalError,
    input: trimmed,
    xlen,
    base,
    usedGShortcut,
    explicitExts: [...explicitExts].sort(compareCanonicalExtOrder),
    impliedExts,
    effectiveExts,
    tokens: rawTokens,
    canonicalString,
    diagnostics,
    missingDependencies,
    conflicts,
    unknownExts,
    enabledInstructionIds,
    enabledInstructionCount: enabledInstructionIds.length,
    enabledCsrIds,
    enabledCsrCount: enabledCsrIds.length,
  };
}

// ============================================================================
// Profile Comparison & Matrix
// ============================================================================

export interface ProfileComparisonResult {
  profile: ToolsCatalogProfile;
  xlenMatches: boolean;
  compatible: boolean;
  satisfiedMandatory: ToolsProfileExtEntry[];
  missingMandatory: ToolsProfileExtEntry[];
  satisfiedOptional: ToolsProfileExtEntry[];
  missingOptional: ToolsProfileExtEntry[];
  mandatoryRatio: number;
}

export function compareIsaWithProfile(
  parsed: ParsedIsaResult,
  profile: ToolsCatalogProfile,
): ProfileComparisonResult {
  const active = new Set(parsed.effectiveExts.map((e) => e.toLowerCase()));
  const xlenMatches = parsed.xlen === profile.base;

  const satisfiedMandatory: ToolsProfileExtEntry[] = [];
  const missingMandatory: ToolsProfileExtEntry[] = [];
  const satisfiedOptional: ToolsProfileExtEntry[] = [];
  const missingOptional: ToolsProfileExtEntry[] = [];

  for (const entry of profile.extensions) {
    const present = active.has(entry.name.toLowerCase());
    if (entry.presence === "mandatory") {
      if (present) satisfiedMandatory.push(entry);
      else missingMandatory.push(entry);
    } else {
      if (present) satisfiedOptional.push(entry);
      else missingOptional.push(entry);
    }
  }

  const totalMandatory = satisfiedMandatory.length + missingMandatory.length;
  const mandatoryRatio = totalMandatory === 0 ? 1 : satisfiedMandatory.length / totalMandatory;

  return {
    profile,
    xlenMatches,
    compatible: xlenMatches && missingMandatory.length === 0,
    satisfiedMandatory,
    missingMandatory,
    satisfiedOptional,
    missingOptional,
    mandatoryRatio,
  };
}

export type ProfileMatrixCell = ToolsProfileExtPresence | "none";

export interface ProfileMatrixRow {
  extName: string;
  cells: Record<string, ProfileMatrixCell>;
  hasDiff: boolean;
}

/**
 * Build a side-by-side comparison matrix across multiple RISC-V Profiles
 * (e.g. RVA20U64, RVA22U64, RVA23U64, RVB23U64).
 */
export function buildProfileMatrix(
  profiles: ToolsCatalogProfile[],
  options?: { diffOnly?: boolean },
): ProfileMatrixRow[] {
  const allExtMap = new Map<string, string>();
  const lookup = new Map<string, Map<string, ToolsProfileExtPresence>>();

  for (const prof of profiles) {
    const extPresence = new Map<string, ToolsProfileExtPresence>();
    for (const entry of prof.extensions) {
      const key = entry.name.toLowerCase();
      if (!allExtMap.has(key)) allExtMap.set(key, entry.name);
      extPresence.set(key, entry.presence);
    }
    lookup.set(prof.name, extPresence);
  }

  const sortedExts = [...allExtMap.values()].sort(compareCanonicalExtOrder);
  const rows: ProfileMatrixRow[] = [];

  for (const extName of sortedExts) {
    const key = extName.toLowerCase();
    const cells: Record<string, ProfileMatrixCell> = {};
    const distinct = new Set<ProfileMatrixCell>();

    for (const prof of profiles) {
      const cell: ProfileMatrixCell = lookup.get(prof.name)?.get(key) ?? "none";
      cells[prof.name] = cell;
      distinct.add(cell);
    }

    const hasDiff = distinct.size > 1;
    if (options?.diffOnly && !hasDiff) continue;
    rows.push({ extName, cells, hasDiff });
  }

  return rows;
}
