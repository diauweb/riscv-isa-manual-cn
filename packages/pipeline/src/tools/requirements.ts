import type { ToolsRequirementExpr } from "@riscv-cn/schema";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeVersion(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const parts = value
      .map((v) => normalizeVersion(v))
      .filter((v): v is string => Boolean(v));
    return parts.length > 0 ? parts.join(", ") : undefined;
  }
  return undefined;
}

function parseExtAtom(raw: unknown): ToolsRequirementExpr | undefined {
  if (typeof raw === "string") {
    const name = raw.trim();
    return name ? { kind: "ext", name } : undefined;
  }
  if (!isRecord(raw)) return undefined;

  if (typeof raw.name === "string" && raw.name.trim()) {
    const version = normalizeVersion(raw.version);
    return {
      kind: "ext",
      name: raw.name.trim(),
      ...(version ? { version } : {}),
    };
  }

  for (const op of ["allOf", "anyOf", "oneOf"] as const) {
    if (Array.isArray(raw[op])) {
      const items = (raw[op] as unknown[])
        .map((child) => parseExtAtom(child) ?? parseUdbRequirement(child))
        .filter((x): x is ToolsRequirementExpr => Boolean(x));
      if (items.length === 1) return items[0];
      if (items.length > 1) return { kind: op, items };
    }
  }

  if (raw.not !== undefined) {
    const inner = parseExtAtom(raw.not) ?? parseUdbRequirement(raw.not);
    if (inner) return { kind: "not", item: inner };
  }

  return parseUdbRequirement(raw);
}

/**
 * Normalizes any UDB `definedBy` or `requirements` YAML node into `ToolsRequirementExpr`.
 */
export function parseUdbRequirement(raw: unknown): ToolsRequirementExpr | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? { kind: "ext", name: trimmed } : undefined;
  }
  if (!isRecord(raw)) return undefined;

  const parts: ToolsRequirementExpr[] = [];

  if (raw.xlen === 32 || raw.xlen === 64) {
    parts.push({ kind: "xlen", xlen: raw.xlen });
  }

  if (raw.extension !== undefined) {
    const extExpr = parseExtAtom(raw.extension);
    if (extExpr) parts.push(extExpr);
  }

  if (typeof raw.name === "string" && raw.name.trim() && raw.extension === undefined) {
    const version = normalizeVersion(raw.version);
    parts.push({
      kind: "ext",
      name: raw.name.trim(),
      ...(version ? { version } : {}),
    });
  }

  for (const op of ["allOf", "anyOf", "oneOf"] as const) {
    if (Array.isArray(raw[op])) {
      const items = (raw[op] as unknown[])
        .map((child) => parseUdbRequirement(child))
        .filter((x): x is ToolsRequirementExpr => Boolean(x));
      if (items.length === 1) parts.push(items[0]);
      else if (items.length > 1) parts.push({ kind: op, items });
    }
  }

  if (raw.not !== undefined) {
    const inner = parseUdbRequirement(raw.not);
    if (inner) parts.push({ kind: "not", item: inner });
  }

  if (typeof raw["idl()"] === "string" && raw["idl()"].trim()) {
    const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : undefined;
    parts.push({
      kind: "idl",
      expr: raw["idl()"].trim(),
      ...(reason ? { reason } : {}),
    });
  }

  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  return { kind: "allOf", items: parts };
}

/** Combines multiple optional requirement expressions with `allOf`, flattening nested `allOf`s. */
export function combineRequirements(
  exprs: Array<ToolsRequirementExpr | undefined>,
): ToolsRequirementExpr | undefined {
  const flat: ToolsRequirementExpr[] = [];
  const seen = new Set<string>();
  const push = (expr: ToolsRequirementExpr) => {
    if (expr.kind === "allOf") {
      for (const child of expr.items) push(child);
      return;
    }
    const key = JSON.stringify(expr);
    if (seen.has(key)) return;
    seen.add(key);
    flat.push(expr);
  };
  for (const expr of exprs) {
    if (expr) push(expr);
  }
  if (flat.length === 0) return undefined;
  if (flat.length === 1) return flat[0];
  return { kind: "allOf", items: flat };
}

/** Extracts all positively referenced extension names from a requirement AST (ignoring `not`). */
export function extractRequirementExts(expr: ToolsRequirementExpr | undefined): string[] {
  if (!expr) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (node: ToolsRequirementExpr) => {
    switch (node.kind) {
      case "ext":
        if (!seen.has(node.name)) {
          seen.add(node.name);
          out.push(node.name);
        }
        return;
      case "allOf":
      case "anyOf":
      case "oneOf":
        for (const item of node.items) visit(item);
        return;
      case "not":
      case "xlen":
      case "idl":
        return;
    }
  };
  visit(expr);
  return out;
}

/** Extracts direct unconditional `implies` and `conflicts` (`not`) extension names from top-level/allOf clauses. */
export function extractDirectImpliesAndConflicts(expr: ToolsRequirementExpr | undefined): {
  implies: string[];
  conflicts: string[];
} {
  const implies: string[] = [];
  const conflicts: string[] = [];
  const seenImplies = new Set<string>();
  const seenConflicts = new Set<string>();

  const addImply = (name: string) => {
    if (!seenImplies.has(name)) {
      seenImplies.add(name);
      implies.push(name);
    }
  };
  const addConflict = (name: string) => {
    if (!seenConflicts.has(name)) {
      seenConflicts.add(name);
      conflicts.push(name);
    }
  };

  const visitNot = (node: ToolsRequirementExpr) => {
    if (node.kind === "ext") {
      addConflict(node.name);
    } else if (node.kind === "anyOf" || node.kind === "oneOf") {
      for (const child of node.items) visitNot(child);
    }
  };

  const visit = (node: ToolsRequirementExpr | undefined) => {
    if (!node) return;
    if (node.kind === "ext") {
      addImply(node.name);
    } else if (node.kind === "allOf") {
      for (const child of node.items) visit(child);
    } else if (node.kind === "not") {
      visitNot(node.item);
    }
  };

  visit(expr);
  return { implies, conflicts };
}

/**
 * Returns `32` or `64` if the requirement expression unconditionally pins XLEN to a single value.
 */
export function extractSingleXlen(expr: ToolsRequirementExpr | undefined): 32 | 64 | undefined {
  if (!expr) return undefined;
  if (expr.kind === "xlen") return expr.xlen;
  if (expr.kind === "allOf") {
    let found: 32 | 64 | undefined;
    for (const item of expr.items) {
      const sub = extractSingleXlen(item);
      if (sub !== undefined) {
        if (found !== undefined && found !== sub) return undefined;
        found = sub;
      }
    }
    return found;
  }
  return undefined;
}
