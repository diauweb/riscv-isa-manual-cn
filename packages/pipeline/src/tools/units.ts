import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DataRepoDebugSnapshotSchema,
  DataRepoUdbSnapshotSchema,
  type BlockRef,
  type ChapterNode,
  type DataRepoCsr,
  type DataRepoDebugSnapshot,
  type DataRepoUdbExt,
  type DataRepoUdbInst,
  type DataRepoUdbParam,
  type DataRepoUdbProfile,
  type DataRepoUdbSnapshot,
  type SectionNode,
  type ToolsCatalogCsr,
  type ToolsCatalogExt,
  type ToolsCatalogInst,
  type ToolsCatalogProfile,
  type ToolsCsrDetail,
  type ToolsInstDetail,
  type ToolsParam,
  type ToolsRequirementExpr,
  type ToolsTrapCause,
  type UnitToml,
} from "@riscv-cn/schema";
import { computeUnitId, stripHeadingMarkers, type ExtractedUnit } from "../parser/index.ts";
import { estimateTargetOutputTokens } from "../translate/index.ts";
import type { ParsedDebugRegisters } from "./debug-xml-parser.ts";
import type { ParsedUdbSpec } from "./udb-parser.ts";

export type ToolsUnitKind = "heading" | "paragraph";

export type ToolsUdbSourceData =
  | Pick<
      ParsedUdbSpec,
      "instructions" | "instDetails" | "csrs" | "csrDetails" | "extensions" | "profiles" | "trapCauses" | "params"
    >
  | DataRepoUdbSnapshot;

export type ToolsDebugSourceData = ParsedDebugRegisters | DataRepoDebugSnapshot;

interface NormalizedToolsSource {
  instructions: Array<ToolsCatalogInst | DataRepoUdbInst>;
  instDetails: Record<string, ToolsInstDetail>;
  csrs: Array<ToolsCatalogCsr | DataRepoCsr>;
  csrDetails: Record<string, ToolsCsrDetail>;
  extensions: Array<ToolsCatalogExt | DataRepoUdbExt>;
  profiles: Array<ToolsCatalogProfile | DataRepoUdbProfile>;
  trapCauses: ToolsTrapCause[];
  params: Array<ToolsParam | DataRepoUdbParam>;
}

const SINGLE_CHAPTER_MAX_UNITS = 24;
const SINGLE_CHAPTER_MAX_WEIGHT = 4_000;
const PAGE_TARGET_MAX_UNITS = 20;
const PAGE_TARGET_MAX_WEIGHT = 3_600;
const STANDALONE_CSR_MIN_UNITS = 8;
const STANDALONE_CSR_MIN_WEIGHT = 1_200;

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeToolsSource(
  udb: ToolsUdbSourceData,
  debug?: ToolsDebugSourceData | null,
): { udb: NormalizedToolsSource; debugCsrs: Array<ToolsCatalogCsr | DataRepoCsr>; debugDetails: Record<string, ToolsCsrDetail> } {
  const normalizedUdb: NormalizedToolsSource =
    "version" in udb
      ? {
          instructions: udb.instructions,
          instDetails: udb.inst_details,
          csrs: udb.csrs,
          csrDetails: udb.csr_details,
          extensions: udb.extensions,
          profiles: udb.profiles,
          trapCauses: udb.trap_causes,
          params: udb.params,
        }
      : udb;

  const debugCsrs = debug ? debug.csrs : [];
  const debugDetails = debug
    ? "version" in debug
      ? debug.csr_details
      : debug.csrDetails
    : {};

  return { udb: normalizedUdb, debugCsrs, debugDetails };
}

/**
 * Normalizes a UDB / Debug natural-language field for content-addressed unit hashing.
 * Preserves leading `[when="..."]` / `[%autowidth,...]` / `[NOTE]` attribute lines intact.
 */
export function normalizeToolsText(
  raw: string | undefined,
  kind: ToolsUnitKind,
  identifierName?: string,
): string {
  if (!raw) return "";
  let cleaned = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\s*(?:--\s*)?TODO\s*$/i, "")
    .trim();

  if (!cleaned) return "";

  if (kind === "heading") {
    cleaned = stripHeadingMarkers(cleaned.replace(/\s+/g, " ").trim());
  }

  if (!cleaned || !/[A-Za-z]/.test(cleaned)) {
    return "";
  }
  if (identifierName && cleaned.toLowerCase() === identifierName.trim().toLowerCase()) {
    return "";
  }
  return cleaned;
}

/**
 * Resolves a single UDB / Debug string into an `ExtractedUnit`, or `null` if non-translatable/empty.
 */
export function resolveToolsUnitRef(
  raw: string | undefined,
  kind: ToolsUnitKind,
  identifierName?: string,
): ExtractedUnit | null {
  const normalized = normalizeToolsText(raw, kind, identifierName);
  if (!normalized) return null;
  return {
    unit_id: computeUnitId(kind, normalized),
    kind,
    translatable: true,
    en: normalized,
  };
}

/**
 * Looks up a translated Chinese string in `unitMap` for a UDB / Debug source string.
 */
export function lookupToolsTranslation(
  unitMap: ReadonlyMap<string, UnitToml>,
  raw: string | undefined,
  kind: ToolsUnitKind,
  identifierName?: string,
): string | undefined {
  const ref = resolveToolsUnitRef(raw, kind, identifierName);
  if (!ref) return undefined;
  const unit = unitMap.get(ref.unit_id);
  if (!unit || !unit.translatable || unit.status === "untranslated") {
    return undefined;
  }
  const zh = unit.zh.trim();
  return zh.length > 0 ? zh : undefined;
}

function collectIdlReasons(expr: ToolsRequirementExpr | undefined, out: string[] = []): string[] {
  if (!expr) return out;
  switch (expr.kind) {
    case "idl":
      if (expr.reason) out.push(expr.reason);
      return out;
    case "not":
      return collectIdlReasons(expr.item, out);
    case "allOf":
    case "anyOf":
    case "oneOf":
      for (const item of expr.items) collectIdlReasons(item, out);
      return out;
    default:
      return out;
  }
}

/**
 * Clones a `ToolsRequirementExpr` AST while populating `reason_zh` on `idl` nodes from `unitMap`.
 */
export function translateRequirementExpr(
  expr: ToolsRequirementExpr | undefined,
  unitMap: ReadonlyMap<string, UnitToml>,
): ToolsRequirementExpr | undefined {
  if (!expr) return undefined;
  switch (expr.kind) {
    case "ext":
    case "xlen":
      return { ...expr };
    case "not":
      return { kind: "not", item: translateRequirementExpr(expr.item, unitMap)! };
    case "allOf":
    case "anyOf":
    case "oneOf":
      return {
        kind: expr.kind,
        items: expr.items.map((item) => translateRequirementExpr(item, unitMap)!),
      };
    case "idl": {
      const reasonZh = lookupToolsTranslation(unitMap, expr.reason, "paragraph");
      return {
        kind: "idl",
        expr: expr.expr,
        ...(expr.reason !== undefined ? { reason: expr.reason } : {}),
        ...(reasonZh ? { reason_zh: reasonZh } : {}),
      };
    }
  }
}

export interface ToolsTranslationPlan {
  units: Map<string, ExtractedUnit>;
  originHints: Map<string, string>;
  chapters: ChapterNode[];
}

interface SectionCard {
  sections: SectionNode[];
  unitIds: string[];
  weight: number;
}

function collectSectionUnitIds(sections: readonly SectionNode[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const sec of sections) {
    if (sec.heading_unit_id && !seen.has(sec.heading_unit_id)) {
      seen.add(sec.heading_unit_id);
      ids.push(sec.heading_unit_id);
    }
    for (const ref of sec.blocks) {
      if (!seen.has(ref.unit_id)) {
        seen.add(ref.unit_id);
        ids.push(ref.unit_id);
      }
    }
  }
  return ids;
}

function measureSections(
  sections: SectionNode[],
  units: ReadonlyMap<string, ExtractedUnit>,
  unitWeights: Map<string, number>,
): SectionCard {
  const unitIds = collectSectionUnitIds(sections);
  let weight = 0;
  for (const id of unitIds) {
    let w = unitWeights.get(id);
    if (w === undefined) {
      const unit = units.get(id);
      w = unit ? estimateTargetOutputTokens(unit) : 0;
      unitWeights.set(id, w);
    }
    weight += w;
  }
  return { sections, unitIds, weight };
}

function packCardsIntoPages(
  cards: readonly SectionCard[],
  unitWeights: ReadonlyMap<string, number>,
  options: {
    maxUnits?: number;
    maxWeight?: number;
    headerSection?: SectionNode;
  } = {},
): SectionNode[][] {
  if (cards.length === 0) return [];
  const maxUnits = options.maxUnits ?? PAGE_TARGET_MAX_UNITS;
  const maxWeight = options.maxWeight ?? PAGE_TARGET_MAX_WEIGHT;
  const header = options.headerSection;
  const headerId = header?.heading_unit_id;
  const headerWeight = headerId ? (unitWeights.get(headerId) ?? 0) : 0;

  const pages: SectionNode[][] = [];
  let pageSections: SectionNode[] = header ? [header] : [];
  let pageUnitIds = new Set<string>(headerId ? [headerId] : []);
  let pageWeight = headerWeight;
  let cardCount = 0;

  const flush = () => {
    if (cardCount === 0) return;
    pages.push(pageSections);
    pageSections = header ? [header] : [];
    pageUnitIds = new Set<string>(headerId ? [headerId] : []);
    pageWeight = headerWeight;
    cardCount = 0;
  };

  for (const card of cards) {
    let projectedUnits = pageUnitIds.size;
    let projectedWeight = pageWeight;
    for (const id of card.unitIds) {
      if (!pageUnitIds.has(id)) {
        projectedUnits++;
        projectedWeight += unitWeights.get(id) ?? 0;
      }
    }
    if (cardCount > 0 && (projectedUnits > maxUnits || projectedWeight > maxWeight)) {
      flush();
    }
    pageSections.push(...card.sections);
    for (const id of card.unitIds) {
      if (!pageUnitIds.has(id)) {
        pageUnitIds.add(id);
        pageWeight += unitWeights.get(id) ?? 0;
      }
    }
    cardCount++;
  }
  flush();
  return pages;
}

/**
 * Extracts all translatable natural-language strings from UDB and Debug registers
 * into content-addressed `ExtractedUnit`s and groups them into bounded, single-pass
 * semantic `ChapterNode`s (without cross-extension or cross-profile merging) for
 * high-reliability LLM translation and review.
 */
export function buildToolsTranslationPlan(
  rawUdb: ToolsUdbSourceData,
  rawDebug?: ToolsDebugSourceData | null,
): ToolsTranslationPlan {
  const { udb, debugCsrs, debugDetails } = normalizeToolsSource(rawUdb, rawDebug);
  const units = new Map<string, ExtractedUnit>();
  const originHints = new Map<string, string>();
  const unitWeights = new Map<string, number>();

  const registerUnit = (
    raw: string | undefined,
    kind: ToolsUnitKind,
    hint: string,
    identifierName?: string,
  ): ExtractedUnit | null => {
    const unit = resolveToolsUnitRef(raw, kind, identifierName);
    if (!unit) return null;
    if (!units.has(unit.unit_id)) {
      units.set(unit.unit_id, unit);
      unitWeights.set(unit.unit_id, estimateTargetOutputTokens(unit));
    }
    if (!originHints.has(unit.unit_id)) {
      originHints.set(unit.unit_id, hint);
    }
    return unit;
  };

  const pushRef = (refs: BlockRef[], unit: ExtractedUnit | null): void => {
    if (unit) refs.push({ unit_id: unit.unit_id });
  };

  const cardOf = (sections: SectionNode[]): SectionCard =>
    measureSections(sections, units, unitWeights);

  const buildInstCard = (
    inst: ToolsCatalogInst | DataRepoUdbInst,
    level: number,
  ): SectionCard | null => {
    const hint = `udb:inst/${inst.id}`;
    const detail = udb.instDetails[inst.id];
    const longUnit = registerUnit(inst.long_name, "heading", hint, inst.name);
    const blocks: BlockRef[] = [];
    for (const reason of collectIdlReasons(inst.defined_by)) {
      pushRef(blocks, registerUnit(reason, "paragraph", hint));
    }
    pushRef(blocks, registerUnit(detail?.description, "paragraph", hint));
    if (!longUnit && blocks.length === 0) return null;
    return cardOf([
      {
        id: `udb-inst-${inst.id}`,
        level,
        sectnum: null,
        title: inst.name,
        ...(longUnit ? { heading_unit_id: longUnit.unit_id } : {}),
        blocks,
      },
    ]);
  };

  const buildParamCard = (
    param: ToolsParam | DataRepoUdbParam,
    level: number,
  ): SectionCard | null => {
    const hint = `udb:param/${param.name}`;
    const longUnit = registerUnit(param.long_name, "heading", hint, param.name);
    const blocks: BlockRef[] = [];
    for (const reason of collectIdlReasons(param.defined_by)) {
      pushRef(blocks, registerUnit(reason, "paragraph", hint));
    }
    pushRef(blocks, registerUnit(param.description, "paragraph", hint, param.name));
    if (!longUnit && blocks.length === 0) return null;
    return cardOf([
      {
        id: `udb-param-${param.name}`,
        level,
        sectnum: null,
        title: param.name,
        ...(longUnit ? { heading_unit_id: longUnit.unit_id } : {}),
        blocks,
      },
    ]);
  };

  const buildCsrParts = (
    csr: ToolsCatalogCsr | DataRepoCsr,
    detail: ToolsCsrDetail | undefined,
    prefix: "udb" | "debug",
    rootLevel: number,
  ): {
    longUnit: ExtractedUnit | null;
    rootSection: SectionNode | null;
    fieldCards: SectionCard[];
    combinedCard: SectionCard | null;
  } => {
    const hintPrefix = `${prefix}:csr/${csr.id}`;
    const longUnit = registerUnit(csr.long_name, "heading", hintPrefix, csr.name);
    const rootBlocks: BlockRef[] = [];
    for (const reason of collectIdlReasons(csr.defined_by)) {
      pushRef(rootBlocks, registerUnit(reason, "paragraph", hintPrefix));
    }
    pushRef(rootBlocks, registerUnit(detail?.description, "paragraph", hintPrefix, csr.name));

    const fieldCards: SectionCard[] = [];
    for (const field of detail?.fields ?? []) {
      const fHint = `${hintPrefix}#${field.name}`;
      const fLong = registerUnit(field.long_name, "heading", fHint, field.name);
      const fBlocks: BlockRef[] = [];
      pushRef(fBlocks, registerUnit(field.description, "paragraph", fHint, field.name));
      for (const val of field.values ?? []) {
        pushRef(
          fBlocks,
          registerUnit(val.description, "paragraph", `${fHint}=${val.value}`, val.name),
        );
      }
      if (fLong || fBlocks.length > 0) {
        fieldCards.push(
          cardOf([
            {
              id: `${prefix}-csr-${csr.id}-field-${field.name}`,
              level: rootLevel + 1,
              sectnum: null,
              title: `${csr.name}.${field.name}`,
              ...(fLong ? { heading_unit_id: fLong.unit_id } : {}),
              blocks: fBlocks,
            },
          ]),
        );
      }
    }

    if (!longUnit && rootBlocks.length === 0 && fieldCards.length === 0) {
      return { longUnit: null, rootSection: null, fieldCards: [], combinedCard: null };
    }

    const rootSection: SectionNode = {
      id: `${prefix}-csr-${csr.id}`,
      level: rootLevel,
      sectnum: null,
      title: csr.name,
      ...(longUnit ? { heading_unit_id: longUnit.unit_id } : {}),
      blocks: rootBlocks,
    };
    const combinedCard = cardOf([rootSection, ...fieldCards.flatMap((c) => c.sections)]);
    return { longUnit, rootSection, fieldCards, combinedCard };
  };

  const planCsrEntities = (
    csrs: ReadonlyArray<ToolsCatalogCsr | DataRepoCsr>,
    detailsMap: Readonly<Record<string, ToolsCsrDetail>>,
    prefix: "udb" | "debug",
    contextLabel: string,
    smallBaseLevel: number,
  ): { smallCards: SectionCard[]; dedicatedChapters: ChapterNode[] } => {
    const smallCards: SectionCard[] = [];
    const dedicatedChapters: ChapterNode[] = [];

    for (const csr of csrs) {
      const detail = detailsMap[csr.id];
      const parts = buildCsrParts(csr, detail, prefix, smallBaseLevel);
      if (!parts.combinedCard) continue;

      const totalUnits = parts.combinedCard.unitIds.length;
      const totalWeight = parts.combinedCard.weight;

      if (totalUnits > SINGLE_CHAPTER_MAX_UNITS || totalWeight > SINGLE_CHAPTER_MAX_WEIGHT) {
        // Re-anchor standalone CSR chapter at level 1 -> fields at level 2
        const standalone = buildCsrParts(csr, detail, prefix, 1);
        const rootCard = standalone.rootSection ? cardOf([standalone.rootSection]) : null;
        const pageSectionsList: SectionNode[][] = [];

        if (rootCard && standalone.fieldCards.length > 0) {
          const firstField = standalone.fieldCards[0];
          const rootSet = new Set(rootCard.unitIds);
          let combinedUnits = rootSet.size;
          let combinedWeight = rootCard.weight;
          for (const id of firstField.unitIds) {
            if (!rootSet.has(id)) {
              combinedUnits++;
              combinedWeight += unitWeights.get(id) ?? 0;
            }
          }
          if (combinedUnits <= PAGE_TARGET_MAX_UNITS && combinedWeight <= PAGE_TARGET_MAX_WEIGHT) {
            // Seed page 1 with rootSection + as many fields as fit cleanly
            const page1Units = new Set(rootCard.unitIds);
            let page1Weight = rootCard.weight;
            const page1Sections: SectionNode[] = [standalone.rootSection!];
            let splitAt = 0;
            for (const fc of standalone.fieldCards) {
              let nextUnits = page1Units.size;
              let nextWeight = page1Weight;
              for (const id of fc.unitIds) {
                if (!page1Units.has(id)) {
                  nextUnits++;
                  nextWeight += unitWeights.get(id) ?? 0;
                }
              }
              if (nextUnits > PAGE_TARGET_MAX_UNITS || nextWeight > PAGE_TARGET_MAX_WEIGHT) {
                break;
              }
              page1Sections.push(...fc.sections);
              for (const id of fc.unitIds) {
                if (!page1Units.has(id)) {
                  page1Units.add(id);
                  page1Weight += unitWeights.get(id) ?? 0;
                }
              }
              splitAt++;
            }
            pageSectionsList.push(page1Sections);
            const rest = standalone.fieldCards.slice(splitAt);
            if (rest.length > 0) {
              const csrHeader: SectionNode | undefined = standalone.longUnit
                ? {
                    id: `${prefix}-csr-${csr.id}-ctx`,
                    level: 1,
                    sectnum: null,
                    title: csr.name,
                    heading_unit_id: standalone.longUnit.unit_id,
                    blocks: [],
                  }
                : undefined;
              pageSectionsList.push(
                ...packCardsIntoPages(rest, unitWeights, { headerSection: csrHeader }),
              );
            }
          } else {
            pageSectionsList.push([standalone.rootSection!]);
            const csrHeader: SectionNode | undefined = standalone.longUnit
              ? {
                  id: `${prefix}-csr-${csr.id}-ctx`,
                  level: 1,
                  sectnum: null,
                  title: csr.name,
                  heading_unit_id: standalone.longUnit.unit_id,
                  blocks: [],
                }
              : undefined;
            pageSectionsList.push(
              ...packCardsIntoPages(standalone.fieldCards, unitWeights, { headerSection: csrHeader }),
            );
          }
        } else if (rootCard) {
          pageSectionsList.push([standalone.rootSection!]);
        } else {
          pageSectionsList.push(...packCardsIntoPages(standalone.fieldCards, unitWeights));
        }

        const totalPages = pageSectionsList.length;
        for (const [idx, sections] of pageSectionsList.entries()) {
          const suffix = totalPages > 1 ? ` (${idx + 1}/${totalPages})` : "";
          dedicatedChapters.push({
            id: totalPages > 1 ? `${prefix}-csr-${csr.id}-${idx + 1}` : `${prefix}-csr-${csr.id}`,
            sectname: prefix,
            sectnum: null,
            title_en: `${contextLabel} · CSR ${csr.name}${suffix}`,
            source_path: totalPages > 1 ? `${prefix}/csr/${csr.id}/${idx + 1}` : `${prefix}/csr/${csr.id}`,
            sections,
          });
        }
        continue;
      }

      if (totalUnits >= STANDALONE_CSR_MIN_UNITS || totalWeight >= STANDALONE_CSR_MIN_WEIGHT) {
        const standalone = smallBaseLevel === 1 ? parts : buildCsrParts(csr, detail, prefix, 1);
        if (standalone.combinedCard) {
          dedicatedChapters.push({
            id: `${prefix}-csr-${csr.id}`,
            sectname: prefix,
            sectnum: null,
            title_en: `${contextLabel} · CSR ${csr.name}`,
            source_path: `${prefix}/csr/${csr.id}`,
            sections: standalone.combinedCard.sections,
          });
          continue;
        }
      }

      smallCards.push(parts.combinedCard);
    }

    return { smallCards, dedicatedChapters };
  };

  const emitPagedChapters = (
    chaptersOut: ChapterNode[],
    pages: readonly SectionNode[][],
    opts: {
      baseId: string;
      sectname: string;
      titleBase: string;
      sourceBase: string;
    },
  ) => {
    const total = pages.length;
    for (const [idx, sections] of pages.entries()) {
      const paged = total > 1;
      chaptersOut.push({
        id: paged ? `${opts.baseId}-${idx + 1}` : opts.baseId,
        sectname: opts.sectname,
        sectnum: null,
        title_en: paged ? `${opts.titleBase} (${idx + 1}/${total})` : opts.titleBase,
        source_path: paged ? `${opts.sourceBase}/${idx + 1}` : opts.sourceBase,
        sections,
      });
    }
  };

  interface ExtensionBucket {
    key: string;
    title: string;
    ext?: ToolsCatalogExt | DataRepoUdbExt;
    instructions: Array<ToolsCatalogInst | DataRepoUdbInst>;
    csrs: Array<ToolsCatalogCsr | DataRepoCsr>;
    params: Array<ToolsParam | DataRepoUdbParam>;
  }

  const extBuckets = new Map<string, ExtensionBucket>();
  for (const ext of [...udb.extensions].sort((a, b) => cmpStr(a.name, b.name))) {
    extBuckets.set(ext.name, {
      key: ext.name,
      title: ext.long_name && ext.long_name !== ext.name ? `${ext.name}: ${ext.long_name}` : ext.name,
      ext,
      instructions: [],
      csrs: [],
      params: [],
    });
  }

  const baseInstructions: Array<ToolsCatalogInst | DataRepoUdbInst> = [];
  const baseCsrs: Array<ToolsCatalogCsr | DataRepoCsr> = [];
  const baseParams: Array<ToolsParam | DataRepoUdbParam> = [];

  for (const inst of [...udb.instructions].sort((a, b) => cmpStr(a.id, b.id))) {
    const primary = inst.exts[0];
    const bucket = primary ? extBuckets.get(primary) : undefined;
    if (bucket) bucket.instructions.push(inst);
    else baseInstructions.push(inst);
  }
  for (const csr of [...udb.csrs].sort((a, b) => a.address - b.address || cmpStr(a.id, b.id))) {
    const primary = csr.exts[0];
    const bucket = primary ? extBuckets.get(primary) : undefined;
    if (bucket) bucket.csrs.push(csr);
    else baseCsrs.push(csr);
  }
  for (const param of [...udb.params].sort((a, b) => cmpStr(a.name, b.name))) {
    const primary = param.exts[0];
    const bucket = primary ? extBuckets.get(primary) : undefined;
    if (bucket) bucket.params.push(param);
    else baseParams.push(param);
  }

  const chapters: ChapterNode[] = [];

  // 1. Per-extension chapters (never merging different extensions together)
  for (const bucket of extBuckets.values()) {
    const ext = bucket.ext!;
    const extHint = `udb:ext/${ext.name}`;
    const extLong = registerUnit(ext.long_name, "heading", extHint, ext.name);
    const extBlocks: BlockRef[] = [];
    pushRef(extBlocks, registerUnit(ext.description, "paragraph", extHint));
    for (const reason of collectIdlReasons(ext.requirements)) {
      pushRef(extBlocks, registerUnit(reason, "paragraph", extHint));
    }
    const extSection: SectionNode | null =
      extLong || extBlocks.length > 0
        ? {
            id: `udb-ext-${ext.name}`,
            level: 1,
            sectnum: null,
            title: ext.name,
            ...(extLong ? { heading_unit_id: extLong.unit_id } : {}),
            blocks: extBlocks,
          }
        : null;

    const instCards = bucket.instructions
      .map((inst) => buildInstCard(inst, 2))
      .filter((c): c is SectionCard => c !== null);
    const paramCards = bucket.params
      .map((param) => buildParamCard(param, 2))
      .filter((c): c is SectionCard => c !== null);
    const csrResult = planCsrEntities(
      bucket.csrs,
      udb.csrDetails,
      "udb",
      `RISC-V Unified DB — Extension ${bucket.title}`,
      2,
    );

    const hasCombinedCandidateSections =
      extSection !== null ||
      instCards.length > 0 ||
      csrResult.smallCards.length > 0 ||
      paramCards.length > 0;

    if (csrResult.dedicatedChapters.length === 0 && hasCombinedCandidateSections) {
      const combinedSections: SectionNode[] = [
        ...(extSection ? [extSection] : []),
        ...instCards.flatMap((c) => c.sections),
        ...csrResult.smallCards.flatMap((c) => c.sections),
        ...paramCards.flatMap((c) => c.sections),
      ];
      const measured = cardOf(combinedSections);
      if (
        measured.unitIds.length <= SINGLE_CHAPTER_MAX_UNITS &&
        measured.weight <= SINGLE_CHAPTER_MAX_WEIGHT
      ) {
        chapters.push({
          id: `udb-ext-${ext.name}`,
          sectname: "udb",
          sectnum: null,
          title_en: `RISC-V Unified DB — Extension ${bucket.title}`,
          source_path: `udb/ext/${ext.name}`,
          sections: combinedSections,
        });
        continue;
      }
    }

    const extHeader: SectionNode | undefined = extLong
      ? {
          id: `udb-ext-${ext.name}-ctx`,
          level: 1,
          sectnum: null,
          title: ext.name,
          heading_unit_id: extLong.unit_id,
          blocks: [],
        }
      : undefined;

    if (extSection) {
      chapters.push({
        id: `udb-ext-${ext.name}`,
        sectname: "udb",
        sectnum: null,
        title_en: `RISC-V Unified DB — Extension ${bucket.title}`,
        source_path: `udb/ext/${ext.name}`,
        sections: [extSection],
      });
    }

    if (instCards.length > 0) {
      emitPagedChapters(
        chapters,
        packCardsIntoPages(instCards, unitWeights, { headerSection: extHeader }),
        {
          baseId: `udb-ext-${ext.name}-inst`,
          sectname: "udb",
          titleBase: `RISC-V Unified DB — Extension ${bucket.title} · Instructions`,
          sourceBase: `udb/ext/${ext.name}/inst`,
        },
      );
    }

    chapters.push(...csrResult.dedicatedChapters);

    if (csrResult.smallCards.length > 0) {
      emitPagedChapters(
        chapters,
        packCardsIntoPages(csrResult.smallCards, unitWeights, { headerSection: extHeader }),
        {
          baseId: `udb-ext-${ext.name}-csr`,
          sectname: "udb",
          titleBase: `RISC-V Unified DB — Extension ${bucket.title} · CSRs`,
          sourceBase: `udb/ext/${ext.name}/csr`,
        },
      );
    }

    if (paramCards.length > 0) {
      emitPagedChapters(
        chapters,
        packCardsIntoPages(paramCards, unitWeights, { headerSection: extHeader }),
        {
          baseId: `udb-ext-${ext.name}-param`,
          sectname: "udb",
          titleBase: `RISC-V Unified DB — Extension ${bucket.title} · Parameters`,
          sourceBase: `udb/ext/${ext.name}/param`,
        },
      );
    }
  }

  // 2. Unscoped base entities
  const baseInstCards = baseInstructions
    .map((inst) => buildInstCard(inst, 1))
    .filter((c): c is SectionCard => c !== null);
  if (baseInstCards.length > 0) {
    emitPagedChapters(chapters, packCardsIntoPages(baseInstCards, unitWeights), {
      baseId: "udb-base-inst",
      sectname: "udb",
      titleBase: "RISC-V Unified DB — Base Instructions",
      sourceBase: "udb/base/inst",
    });
  }

  const baseCsrResult = planCsrEntities(
    baseCsrs,
    udb.csrDetails,
    "udb",
    "RISC-V Unified DB — Base",
    1,
  );
  chapters.push(...baseCsrResult.dedicatedChapters);
  if (baseCsrResult.smallCards.length > 0) {
    emitPagedChapters(chapters, packCardsIntoPages(baseCsrResult.smallCards, unitWeights), {
      baseId: "udb-base-csr",
      sectname: "udb",
      titleBase: "RISC-V Unified DB — Base CSRs",
      sourceBase: "udb/base/csr",
    });
  }

  const baseParamCards = baseParams
    .map((param) => buildParamCard(param, 1))
    .filter((c): c is SectionCard => c !== null);
  if (baseParamCards.length > 0) {
    emitPagedChapters(chapters, packCardsIntoPages(baseParamCards, unitWeights), {
      baseId: "udb-base-param",
      sectname: "udb",
      titleBase: "RISC-V Unified DB — Base Parameters",
      sourceBase: "udb/base/param",
    });
  }

  const trapCauseCards: SectionCard[] = [];
  for (const cause of [...udb.trapCauses].sort(
    (a, b) => Number(a.interrupt) - Number(b.interrupt) || a.code - b.code || cmpStr(a.name, b.name),
  )) {
    if (cause.label_zh !== cause.label_en) continue;
    const unit = registerUnit(cause.label_en, "heading", `udb:trap/${cause.name}`, cause.name);
    if (!unit) continue;
    trapCauseCards.push(
      cardOf([
        {
          id: `udb-trap-${cause.name}`,
          level: 1,
          sectnum: null,
          title: cause.name,
          blocks: [{ unit_id: unit.unit_id }],
        },
      ]),
    );
  }
  if (trapCauseCards.length > 0) {
    emitPagedChapters(chapters, packCardsIntoPages(trapCauseCards, unitWeights), {
      baseId: "udb-trap-causes",
      sectname: "udb",
      titleBase: "RISC-V Unified DB — Trap Causes",
      sourceBase: "udb/trap-causes",
    });
  }

  // 3. Per-profile chapters (never merging different profiles together)
  for (const profile of [...udb.profiles].sort((a, b) => cmpStr(a.name, b.name))) {
    const profHint = `udb:profile/${profile.name}`;
    const longUnit = registerUnit(profile.long_name, "heading", profHint, profile.name);
    const noteCards: SectionCard[] = [];
    for (const entry of [...profile.extensions].sort((a, b) => cmpStr(a.name, b.name))) {
      const noteUnit = registerUnit(entry.note, "paragraph", `${profHint}#${entry.name}`);
      if (!noteUnit) continue;
      noteCards.push(
        cardOf([
          {
            id: `udb-profile-${profile.name}-ext-${entry.name}`,
            level: 2,
            sectnum: null,
            title: `${profile.name} · ${entry.name}`,
            blocks: [{ unit_id: noteUnit.unit_id }],
          },
        ]),
      );
    }

    if (!longUnit && noteCards.length === 0) continue;

    const rootSection: SectionNode | null = longUnit
      ? {
          id: `udb-profile-${profile.name}`,
          level: 1,
          sectnum: null,
          title: profile.name,
          heading_unit_id: longUnit.unit_id,
          blocks: [],
        }
      : null;

    const allSections: SectionNode[] = [
      ...(rootSection ? [rootSection] : []),
      ...noteCards.flatMap((c) => c.sections),
    ];
    const measured = cardOf(allSections);
    if (
      measured.unitIds.length <= SINGLE_CHAPTER_MAX_UNITS &&
      measured.weight <= SINGLE_CHAPTER_MAX_WEIGHT
    ) {
      chapters.push({
        id: `udb-profile-${profile.name}`,
        sectname: "udb",
        sectnum: null,
        title_en: `RISC-V Unified DB — Profile ${profile.name}`,
        source_path: `udb/profiles/${profile.name}`,
        sections: allSections,
      });
    } else {
      emitPagedChapters(
        chapters,
        packCardsIntoPages(noteCards, unitWeights, { headerSection: rootSection ?? undefined }),
        {
          baseId: `udb-profile-${profile.name}`,
          sectname: "udb",
          titleBase: `RISC-V Unified DB — Profile ${profile.name}`,
          sourceBase: `udb/profiles/${profile.name}`,
        },
      );
    }
  }

  // 4. Debug specification registers (grouped by core vs dm, sized cleanly per request)
  const debugSort = (a: ToolsCatalogCsr | DataRepoCsr, b: ToolsCatalogCsr | DataRepoCsr) =>
    a.address - b.address || cmpStr(a.id, b.id);
  for (const kind of ["debug_core", "debug_dm"] as const) {
    const label = kind === "debug_core" ? "Core Registers" : "DM Registers";
    const baseId = kind === "debug_core" ? "debug-core-registers" : "debug-dm-registers";
    const sourceBase = kind === "debug_core" ? "debug/core" : "debug/dm";
    const groupRegs = debugCsrs.filter((r) => r.kind === kind).sort(debugSort);
    if (groupRegs.length === 0) continue;

    const debugResult = planCsrEntities(
      groupRegs,
      debugDetails,
      "debug",
      `RISC-V Debug Specification — ${label}`,
      1,
    );
    chapters.push(...debugResult.dedicatedChapters);
    if (debugResult.smallCards.length > 0) {
      emitPagedChapters(chapters, packCardsIntoPages(debugResult.smallCards, unitWeights), {
        baseId,
        sectname: "debug",
        titleBase: `RISC-V Debug Specification — ${label}`,
        sourceBase,
      });
    }
  }

  return { units, originHints, chapters };
}

/**
 * Loads `<dataDir>/tools/udb.json` (and optional `debug.json`) for translation planning
 * and `origin_hint` attribution. Returns `null` when `tools/udb.json` is absent.
 */
export function loadToolsSnapshotFromDataDir(dataDir: string): {
  udb: DataRepoUdbSnapshot;
  debug: DataRepoDebugSnapshot | null;
} | null {
  const toolsDir = join(dataDir, "tools");
  const udbPath = join(toolsDir, "udb.json");
  if (!existsSync(udbPath)) return null;
  const udb = DataRepoUdbSnapshotSchema.parse(JSON.parse(readFileSync(udbPath, "utf8")));
  const debugPath = join(toolsDir, "debug.json");
  const debug = existsSync(debugPath)
    ? DataRepoDebugSnapshotSchema.parse(JSON.parse(readFileSync(debugPath, "utf8")))
    : null;
  return { udb, debug };
}
