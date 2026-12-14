import type { ToolsCatalog, ToolsCatalogCsr, ToolsCatalogInst, ToolsInstDetails, ToolsXlen } from "../types";
import { getMessages, type UiLocale } from "./i18n";
import { primaryText } from "./reference";
import { referenceRoute, type Route } from "./route";
import type { ReadingLang } from "./settings";
import { symbolRoute } from "./referenceSymbols";
import { decodeInstruction, detectInstInput, encodeAssembly, type DecodedInstruction, type EncodeAssemblyResult } from "./tools/instCodec";

export type SearchInstantMatch =
  | { kind: "csr"; csr: ToolsCatalogCsr; fieldName?: string; matchedBy: "address" | "name" }
  | { kind: "decoded_inst"; decoded: DecodedInstruction }
  | { kind: "encoded_inst"; encoded: Extract<EncodeAssemblyResult, { ok: true }> }
  | { kind: "inst"; inst: ToolsCatalogInst };

export function resolveSearchInstantMatch(
  rawQuery: string,
  catalog: ToolsCatalog,
  instDetails?: ToolsInstDetails | null,
  xlen: ToolsXlen = 64,
): SearchInstantMatch | null {
  const q = rawQuery.trim();
  if (!q) return null;

  // 1. Hex CSR / Debug register address (e.g. 0x300, 0x180, 0x7b0, 0x10)
  const hexAddrMatch = /^0[xX]([0-9a-fA-F]{1,3})$/.exec(q);
  if (hexAddrMatch) {
    const addr = Number.parseInt(hexAddrMatch[1], 16);
    const hits = catalog.csrs.filter((c) => c.address === addr);
    if (hits.length > 0) {
      const preferred =
        hits.find((c) => c.kind === "csr") ??
        hits.find((c) => c.kind === "debug_core") ??
        hits[0];
      return { kind: "csr", csr: preferred, matchedBy: "address" };
    }
  }

  // 2. Machine word decode or assembly encode
  const detection = detectInstInput(q);
  if (detection.kind === "word") {
    const res = decodeInstruction(detection.word, catalog, instDetails, {
      width: detection.width, xlen,
    });
    if (res.ok) {
      return { kind: "decoded_inst", decoded: res.decoded };
    }
  } else if (detection.kind === "assembly") {
    const res = encodeAssembly(q, catalog, instDetails, { xlen });
    if (res.ok) {
      return { kind: "encoded_inst", encoded: res };
    }
  }

  // 3. Exact CSR name or csr.field (e.g. mstatus, mstatus.TSR, dmcontrol)
  const clean = q.replace(/^#+/, "");
  const dotIdx = clean.indexOf(".");
  if (dotIdx > 0 && !/\s/.test(clean)) {
    const left = clean.slice(0, dotIdx).toLowerCase();
    const right = clean.slice(dotIdx + 1);
    const csr =
      catalog.csrs.find((c) => c.name.toLowerCase() === left && c.kind === "csr") ??
      catalog.csrs.find((c) => c.name.toLowerCase() === left);
    if (csr && /^[A-Za-z][A-Za-z0-9_]*$/.test(right)) {
      return { kind: "csr", csr, fieldName: right, matchedBy: "name" };
    }
  }

  const lower = clean.toLowerCase();
  if (!/\s/.test(lower)) {
    const csr =
      catalog.csrs.find((c) => c.name.toLowerCase() === lower && c.kind === "csr") ??
      catalog.csrs.find((c) => c.name.toLowerCase() === lower);
    if (csr) {
      return { kind: "csr", csr, matchedBy: "name" };
    }

    // 4. Exact instruction mnemonic (e.g. addi, beq, c.addi, mret)
    const instMatches = catalog.instructions.filter((i) => i.name.toLowerCase() === lower);
    if (instMatches.length > 0) {
      const inst =
        instMatches.find((i) => i.xlen === undefined) ??
        instMatches.find((i) => i.xlen === xlen) ??
        instMatches[0];
      return { kind: "inst", inst };
    }
  }

  return null;
}

export interface ReferenceHit {
  name: string;
  type: string;
  summary: string;
  route: Route;
}

/** Exact lookups share the installed decoder. Prefix hits open entries, never the editor's last draft. */
export function referenceMatches(
  input: string,
  catalog: ToolsCatalog,
  from: Partial<Route>,
  details?: ToolsInstDetails,
  xlen: ToolsXlen = 64,
  lang: ReadingLang = "zh",
  locale: UiLocale = "zh",
): ReferenceHit[] {
  const t = getMessages(locale);
  const query = input.trim();
  if (!query) return [];
  const match = resolveSearchInstantMatch(query, catalog, details, xlen);
  if (match?.kind === "decoded_inst" || match?.kind === "encoded_inst") {
    const decoded = match.kind === "decoded_inst" ? match.decoded : match.encoded.decoded;
    return [{
      name: decoded.disassembly,
      summary: decoded.hex + " · " + (primaryText(decoded.inst.long_name, decoded.inst.long_name_zh, lang) ?? decoded.inst.long_name),
      type: t.reference.hitTypeInstWidth(decoded.width),
      route: { ...referenceRoute(from, "instructions", decoded.inst.id), q: query },
    }];
  }
  const hits: ReferenceHit[] = [];
  if (match?.kind === "csr") {
    const { csr, fieldName } = match;
    hits.push({
      name: fieldName ? csr.name + "." + fieldName : csr.name, type: t.reference.hitTypeRegister,
      summary: csr.address_hex + " · " + (primaryText(csr.long_name, csr.long_name_zh, lang) ?? csr.long_name),
      route: symbolRoute(from, match),
    });
  } else if (match?.kind === "inst") {
    hits.push({
      name: match.inst.name, type: t.reference.hitTypeInst,
      summary: primaryText(match.inst.long_name, match.inst.long_name_zh, lang) ?? match.inst.long_name,
      route: symbolRoute(from, match),
    });
  }
  const lower = query.toLowerCase();
  const exact = hits.length > 0;
  const titleHits: ReferenceHit[] = [];
  for (const [section, type, objects] of [
    ["extensions", t.reference.hitTypeExt, catalog.extensions],
    ["profiles", t.reference.hitTypeProfile, catalog.profiles],
    ["instructions", t.reference.hitTypeInst, catalog.instructions],
    ["registers", t.reference.hitTypeRegister, catalog.csrs],
  ] as const) {
    for (const item of objects) {
      const name = item.name.toLowerCase();
      const isPrefix = name === lower || (!exact && lower.length >= 2 && name.startsWith(lower));
      const isTitleMatch = !isPrefix && !exact && lower.length >= 2 && (
        Boolean(item.long_name_zh?.toLowerCase().includes(lower))
        || item.long_name.toLowerCase().includes(lower)
      );
      if (!isPrefix && !isTitleMatch) continue;
      if (hits.some((h) => h.route.section === section && h.name === item.name)) continue;
      const hit = {
        name: item.name,
        type,
        summary: primaryText(item.long_name, item.long_name_zh, lang) ?? item.long_name,
        route: referenceRoute(from, section, "id" in item ? item.id : item.name),
      };
      if (name === lower) hits.unshift(hit);
      else if (isPrefix && hits.length < 6) hits.push(hit);
      else if (isTitleMatch && titleHits.length < 6) titleHits.push(hit);
    }
  }
  for (const hit of titleHits) {
    if (hits.length >= 6) break;
    hits.push(hit);
  }
  return hits.slice(0, 6);
}
