import type { ToolsCatalog, ToolsCatalogCsr, ToolsCatalogInst, ToolsXlen } from "../types";
import { referenceRoute, type Route } from "./route";

export type InlineSymbolMatch =
  | { kind: "csr"; csr: ToolsCatalogCsr; fieldName?: string }
  | { kind: "inst"; inst: ToolsCatalogInst };

export interface SymbolIndex {
  csrs: Map<string, ToolsCatalogCsr>;
  insts: Map<string, ToolsCatalogInst>;
}

const AMBIGUOUS_LOWERCASE_INSTS = new Set(["or", "and"]);
const SYMBOL_RE = /^[A-Za-z][A-Za-z0-9._-]{1,28}$/;
const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

export function buildSymbolIndex(catalog: ToolsCatalog, width: ToolsXlen = 64): SymbolIndex {
  const csrs = new Map<string, ToolsCatalogCsr>();
  for (const csr of catalog.csrs) {
    const key = csr.name.toLowerCase();
    // Prefer standard CSRs over debug DM collisions when looking up bare names.
    if (!csrs.has(key) || csr.kind === "csr") {
      csrs.set(key, csr);
    }
  }

  const insts = new Map<string, ToolsCatalogInst>();
  for (const inst of catalog.instructions) {
    const key = inst.name.toLowerCase();
    const prev = insts.get(key);
    if (!prev || (!inst.xlen && prev.xlen) || (inst.xlen === width && prev.xlen && prev.xlen !== width)) {
      insts.set(key, inst);
    }
  }

  return { csrs, insts };
}

export function resolveInlineSymbol(
  rawText: string,
  index: SymbolIndex,
): InlineSymbolMatch | null {
  const text = rawText.trim();
  if (!text || !SYMBOL_RE.test(text)) return null;

  const dotIdx = text.indexOf(".");
  if (dotIdx > 0) {
    const left = text.slice(0, dotIdx);
    const right = text.slice(dotIdx + 1);
    const csr = index.csrs.get(left.toLowerCase());
    if (csr && FIELD_RE.test(right)) {
      return { kind: "csr", csr, fieldName: right };
    }
  }

  const lower = text.toLowerCase();
  const csr = index.csrs.get(lower);
  if (csr) {
    return { kind: "csr", csr };
  }

  const inst = index.insts.get(lower);
  if (inst) {
    if (AMBIGUOUS_LOWERCASE_INSTS.has(lower) && text === lower) {
      return null;
    }
    return { kind: "inst", inst };
  }

  return null;
}

export function symbolRoute(from: Partial<Route>, match: InlineSymbolMatch): Route {
  if (match.kind === "inst") return referenceRoute(from, "instructions", match.inst.id);
  const target = referenceRoute(from, "registers", match.csr.id);
  if (match.fieldName) target.at = "field-" + match.fieldName.toLowerCase();
  if (from.section === "registers" && from.entry === match.csr.id) target.val = from.val;
  return target;
}
