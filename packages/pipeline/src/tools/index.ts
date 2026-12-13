import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ToolsCatalogSchema,
  ToolsCsrsSchema,
  ToolsInstDetailsSchema,
  ToolsNormativeSchema,
  type AnchorTarget,
  type BlockKind,
  type ToolsCatalog,
  type ToolsCatalogCsr,
  type ToolsCsrDetail,
  type ToolsCsrs,
  type ToolsInstDetails,
  type ToolsNormative,
  type ToolsSourceMode,
  type UnitToml,
} from "@riscv-cn/schema";
import { TOOLS_SOURCE_FIXTURE } from "../config.ts";
import { vlog } from "../log.ts";
import type { HydratedSnapshot } from "../manifests/index.ts";
import { createAnchorMatcher } from "./anchors.ts";
import { parseDebugRegistersXml, type ParsedDebugRegisters } from "./debug-xml-parser.ts";
import { resolveDebugSpecSource, resolveUdbSource } from "./fetch.ts";
import { buildFixtureDebugRegisters, buildFixtureUdbSpec } from "./fixture.ts";
import { extractNormativeRules } from "./normative.ts";
import { parseUdbResolvedSpec } from "./udb-parser.ts";

export interface BuildToolsDataOptions {
  outDir: string;
  workDir?: string;
  udbSource?: string;
  debugSpecSource?: string;
  anchors: Record<string, AnchorTarget>;
  defaultSnap: HydratedSnapshot | null;
  defaultSha?: string | null;
  unitMap: Map<string, UnitToml>;
  getRenderedHtml: (text: string, kind: BlockKind) => string;
  upstreamDir?: string;
}

export interface BuildToolsDataResult {
  sourceMode: ToolsSourceMode;
  instructions: number;
  csrs: number;
  debugRegs: number;
  extensions: number;
  profiles: number;
  trapCauses: number;
  normativeRules: number;
  params: number;
}

function mergeDebugRegistersIntoCsrs(
  udbCsrs: ToolsCatalogCsr[],
  udbDetails: Record<string, ToolsCsrDetail>,
  debugRegs: ParsedDebugRegisters,
): { csrs: ToolsCatalogCsr[]; csrDetails: Record<string, ToolsCsrDetail> } {
  const byName = new Map<string, ToolsCatalogCsr>();
  const details: Record<string, ToolsCsrDetail> = { ...udbDetails };

  for (const csr of udbCsrs) {
    byName.set(csr.name, csr);
  }

  for (const reg of debugRegs.csrs) {
    const regDetail = debugRegs.csrDetails[reg.id];
    const existing = byName.get(reg.name);

    if (reg.kind === "debug_core" && existing) {
      // Merge Debug XML core CSR fields/enums cleanly over UDB's copy (preferring Debug XML values & kind)
      const mergedId = existing.id;
      const existingDetail = details[mergedId];
      const mergedFields = regDetail && regDetail.fields.length > 0
        ? regDetail.fields
        : existingDetail?.fields ?? [];
      byName.set(reg.name, {
        ...existing,
        kind: "debug_core",
        priv_mode: "D",
        length: reg.length,
        field_count: mergedFields.length,
      });
      if (regDetail) {
        details[mergedId] = {
          id: mergedId,
          name: reg.name,
          description: existingDetail?.description || regDetail.description,
          fields: mergedFields,
        };
      }
      continue;
    }

    const id = existing ? `${reg.kind}:${reg.name}` : reg.id;
    byName.set(id, { ...reg, id });
    if (regDetail) {
      details[id] = { ...regDetail, id };
    }
  }

  const csrs = [...byName.values()].sort(
    (a, b) =>
      (a.kind === "debug_dm" ? 1 : 0) - (b.kind === "debug_dm" ? 1 : 0) ||
      a.address - b.address ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );

  return { csrs, csrDetails: details };
}

/**
 * Generates static structured-data artifacts under `<outDir>/tools/`:
 * - `catalog.json` (`ToolsCatalog`)
 * - `inst-details.json` (`ToolsInstDetails`)
 * - `csrs.json` (`ToolsCsrs`)
 * - `normative.json` (`ToolsNormative`)
 */
export async function buildToolsData(options: BuildToolsDataOptions): Promise<BuildToolsDataResult> {
  const cacheDir = join(options.workDir ?? join(options.outDir, "..", ".tools-cache"), "tools-cache");
  const udbSourceStr = options.udbSource ?? TOOLS_SOURCE_FIXTURE;
  const debugSourceStr = options.debugSpecSource ?? TOOLS_SOURCE_FIXTURE;

  const [resolvedUdb, resolvedDebug] = await Promise.all([
    resolveUdbSource(udbSourceStr, cacheDir),
    resolveDebugSpecSource(debugSourceStr, cacheDir),
  ]);

  const udbSpec =
    resolvedUdb.mode === "live" && resolvedUdb.specDir
      ? parseUdbResolvedSpec(resolvedUdb.specDir)
      : buildFixtureUdbSpec();

  let debugRegs: ParsedDebugRegisters;
  if (resolvedDebug.mode === "live" && (resolvedDebug.coreXml || resolvedDebug.dmXml)) {
    const core = resolvedDebug.coreXml
      ? parseDebugRegistersXml(resolvedDebug.coreXml, "debug_core")
      : { csrs: [], csrDetails: {} };
    const dm = resolvedDebug.dmXml
      ? parseDebugRegistersXml(resolvedDebug.dmXml, "debug_dm")
      : { csrs: [], csrDetails: {} };
    debugRegs = {
      csrs: [...core.csrs, ...dm.csrs],
      csrDetails: { ...core.csrDetails, ...dm.csrDetails },
    };
  } else {
    debugRegs = buildFixtureDebugRegisters();
  }

  const { csrs: mergedCsrs, csrDetails: mergedCsrDetails } = mergeDebugRegistersIntoCsrs(
    udbSpec.csrs,
    udbSpec.csrDetails,
    debugRegs,
  );

  const matcher = createAnchorMatcher(options.anchors);

  const instructions = udbSpec.instructions.map((inst) => {
    const anchor = matcher.matchInstruction(inst.name, inst.exts);
    return anchor ? { ...inst, manual_anchor: anchor } : inst;
  });

  const csrs = mergedCsrs.map((csr) => {
    const anchor = matcher.matchCsr(csr.name, csr.kind);
    return anchor ? { ...csr, manual_anchor: anchor } : csr;
  });

  const extensions = udbSpec.extensions.map((ext) => {
    const anchor = matcher.matchExtension(ext.name);
    return anchor ? { ...ext, manual_anchor: anchor } : ext;
  });

  const profiles = udbSpec.profiles.map((prof) => {
    const anchor = matcher.matchProfile(prof.name);
    return anchor ? { ...prof, manual_anchor: anchor } : prof;
  });

  const params = udbSpec.params.map((param) => {
    const anchor = matcher.matchParam(param.name, param.exts);
    return anchor ? { ...param, manual_anchor: anchor } : param;
  });

  const normativeRules = extractNormativeRules({
    snapshot: options.defaultSnap,
    unitMap: options.unitMap,
    getRenderedHtml: options.getRenderedHtml,
    upstreamDir: options.upstreamDir,
    snapshotSha: options.defaultSha,
  });

  const debugRegCount = csrs.filter((c) => c.kind !== "csr").length;
  const regularCsrCount = csrs.length - debugRegCount;
  const sourceMode: ToolsSourceMode =
    resolvedUdb.mode === "live" || resolvedDebug.mode === "live" ? "live" : "fixture";

  const catalog: ToolsCatalog = ToolsCatalogSchema.parse({
    meta: {
      generated_at: new Date().toISOString(),
      source_mode: sourceMode,
      udb_ref: resolvedUdb.ref,
      debug_spec_ref: resolvedDebug.ref,
      counts: {
        instructions: instructions.length,
        csrs: regularCsrCount,
        debug_regs: debugRegCount,
        extensions: extensions.length,
        profiles: profiles.length,
        trap_causes: udbSpec.trapCauses.length,
        normative_rules: normativeRules.length,
        params: params.length,
      },
    },
    instructions,
    csrs,
    extensions,
    profiles,
    trap_causes: udbSpec.trapCauses,
  });

  const instDetails: ToolsInstDetails = ToolsInstDetailsSchema.parse({
    instructions: udbSpec.instDetails,
  });

  const csrsPayload: ToolsCsrs = ToolsCsrsSchema.parse({
    csrs: mergedCsrDetails,
  });

  const normativePayload: ToolsNormative = ToolsNormativeSchema.parse({
    rules: normativeRules,
    params,
  });

  const toolsDir = join(options.outDir, "tools");
  mkdirSync(toolsDir, { recursive: true });
  writeFileSync(join(toolsDir, "catalog.json"), `${JSON.stringify(catalog)}\n`, "utf8");
  writeFileSync(join(toolsDir, "inst-details.json"), `${JSON.stringify(instDetails)}\n`, "utf8");
  writeFileSync(join(toolsDir, "csrs.json"), `${JSON.stringify(csrsPayload)}\n`, "utf8");
  writeFileSync(join(toolsDir, "normative.json"), `${JSON.stringify(normativePayload)}\n`, "utf8");

  vlog(
    1,
    `build-site: wrote tools/ (${sourceMode}: ${instructions.length} insts, ${regularCsrCount} CSRs, ${debugRegCount} debug regs, ${extensions.length} exts, ${profiles.length} profiles, ${normativeRules.length} normative rules, ${params.length} params)`,
  );

  return {
    sourceMode,
    instructions: instructions.length,
    csrs: regularCsrCount,
    debugRegs: debugRegCount,
    extensions: extensions.length,
    profiles: profiles.length,
    trapCauses: udbSpec.trapCauses.length,
    normativeRules: normativeRules.length,
    params: params.length,
  };
}

export { createAnchorMatcher } from "./anchors.ts";
export { parseDebugRegistersXml } from "./debug-xml-parser.ts";
export { resolveDebugSpecSource, resolveUdbSource } from "./fetch.ts";
export { buildFixtureDebugRegisters, buildFixtureUdbSpec } from "./fixture.ts";
export { extractNormativeDefsFromUpstream, extractNormativeRules } from "./normative.ts";
export {
  combineRequirements,
  extractDirectImpliesAndConflicts,
  extractRequirementExts,
  extractSingleXlen,
  parseUdbRequirement,
} from "./requirements.ts";
export { resolveTrapCauseZh } from "./trap-causes.ts";
export { compileBitPattern, parseUdbResolvedSpec } from "./udb-parser.ts";
