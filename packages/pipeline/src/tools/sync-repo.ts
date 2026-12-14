import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DataRepoDebugSnapshotSchema,
  DataRepoToolsMetaSchema,
  DataRepoUdbSnapshotSchema,
  type DataRepoCsr,
  type DataRepoDebugSnapshot,
  type DataRepoToolsDebugMeta,
  type DataRepoToolsMeta,
  type DataRepoToolsUdbMeta,
  type DataRepoUdbExt,
  type DataRepoUdbInst,
  type DataRepoUdbParam,
  type DataRepoUdbProfile,
  type DataRepoUdbSnapshot,
  type ToolsCsrDetail,
  type ToolsInstDetail,
  type ToolsRequirementExpr,
  type ToolsSourceMode,
} from "@riscv-cn/schema";
import { DEFAULT_DEBUG_SPEC_SOURCE, DEFAULT_UDB_SOURCE } from "../config.ts";
import { runGit, runGitOrThrow } from "../git.ts";
import { info, vlog, warn, type Logger } from "../log.ts";
import { parseUnitToml, unitRelPath } from "../toml/index.ts";
import { ensureGitIdentity } from "../workspace/index.ts";
import { parseDebugRegistersXml, type ParsedDebugRegisters } from "./debug-xml-parser.ts";
import { syncFetchDebugSpec, syncFetchUdb } from "./fetch.ts";
import { buildFixtureDebugRegisters, buildFixtureUdbSpec } from "./fixture.ts";
import { maxBitInLocation, parseUdbResolvedSpec, type ParsedUdbSpec } from "./udb-parser.ts";
import { buildToolsTranslationPlan } from "./units.ts";

export const DATA_REPO_TOOLS_LICENSE_NOTE =
  "Derived from riscv/riscv-unified-db (Apache-2.0 / CC-BY-4.0) and riscv/riscv-debug-spec (CC-BY-4.0).";

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sha256HexString(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort(cmpStr)) {
      const val = rec[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeJsonValue(val);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Serializes a JSON value with deterministically sorted object keys at every depth,
 * 2-space indentation, and a trailing newline.
 */
export function serializeCanonicalToolsJson(value: unknown): string {
  return `${JSON.stringify(canonicalizeJsonValue(value), null, 2)}\n`;
}

function stripManualAnchor<T extends { manual_anchor?: unknown }>(
  item: T,
): Omit<T, "manual_anchor"> {
  const { manual_anchor: _ignored, ...rest } = item;
  return rest;
}

function stripRequirementZh(expr: ToolsRequirementExpr | undefined): ToolsRequirementExpr | undefined {
  if (!expr) return undefined;
  switch (expr.kind) {
    case "ext":
    case "xlen":
      return expr;
    case "not":
      return { kind: "not", item: stripRequirementZh(expr.item)! };
    case "allOf":
    case "anyOf":
    case "oneOf":
      return { kind: expr.kind, items: expr.items.map((item) => stripRequirementZh(item)!) };
    case "idl": {
      const { reason_zh: _ignored, ...rest } = expr;
      return rest;
    }
  }
}

function normalizeCsrDetail(detail: ToolsCsrDetail): ToolsCsrDetail {
  const { description_zh: _descZh, description_html: _descHtml, description_zh_html: _descZhHtml, ...detailRest } = detail;
  const fields = [...detail.fields]
    .map((f) => {
      const {
        long_name_zh: _flZh,
        description_zh: _fdZh,
        description_html: _fdHtml,
        description_zh_html: _fdZhHtml,
        values,
        ...fieldRest
      } = f;
      return {
        ...fieldRest,
        ...(values
          ? {
              values: values.map(({ description_zh: _vZh, ...valRest }) => valRest),
            }
          : {}),
      };
    })
    .sort((a, b) => {
      const aMax = maxBitInLocation(a.location_rv64 ?? a.location_rv32 ?? "0");
      const bMax = maxBitInLocation(b.location_rv64 ?? b.location_rv32 ?? "0");
      return bMax - aMax || cmpStr(a.name, b.name);
    });
  return {
    ...detailRest,
    fields,
  };
}

export function normalizeDataRepoUdbSnapshot(spec: ParsedUdbSpec): DataRepoUdbSnapshot {
  const instructions: DataRepoUdbInst[] = spec.instructions
    .map((inst) => {
      const { long_name_zh: _lZh, defined_by, ...rest } = stripManualAnchor(inst);
      const cleanDef = stripRequirementZh(defined_by);
      return { ...rest, ...(cleanDef ? { defined_by: cleanDef } : {}) };
    })
    .sort((a, b) => cmpStr(a.id, b.id));

  const inst_details: Record<string, ToolsInstDetail> = {};
  for (const key of Object.keys(spec.instDetails).sort(cmpStr)) {
    const { description_zh: _dZh, description_html: _dHtml, description_zh_html: _dZhHtml, ...rest } =
      spec.instDetails[key];
    inst_details[key] = rest;
  }

  const csrs: DataRepoCsr[] = spec.csrs
    .map((csr) => {
      const { long_name_zh: _lZh, defined_by, ...rest } = stripManualAnchor(csr);
      const cleanDef = stripRequirementZh(defined_by);
      return { ...rest, ...(cleanDef ? { defined_by: cleanDef } : {}) };
    })
    .sort((a, b) => a.address - b.address || cmpStr(a.kind, b.kind) || cmpStr(a.id, b.id));

  const csr_details: Record<string, ToolsCsrDetail> = {};
  for (const key of Object.keys(spec.csrDetails).sort(cmpStr)) {
    csr_details[key] = normalizeCsrDetail(spec.csrDetails[key]);
  }

  const extensions: DataRepoUdbExt[] = spec.extensions
    .map((ext) => {
      const {
        long_name_zh: _lZh,
        description_zh: _dZh,
        description_html: _dHtml,
        description_zh_html: _dZhHtml,
        requirements,
        ...rest
      } = stripManualAnchor(ext);
      const cleanReq = stripRequirementZh(requirements);
      return { ...rest, ...(cleanReq ? { requirements: cleanReq } : {}) };
    })
    .sort((a, b) => cmpStr(a.name, b.name));

  const profiles: DataRepoUdbProfile[] = spec.profiles
    .map((prof) => {
      const { long_name_zh: _lZh, ...rest } = stripManualAnchor(prof);
      return {
        ...rest,
        extensions: [...prof.extensions]
          .map(({ note_zh: _nZh, note_html: _nHtml, note_zh_html: _nZhHtml, ...extRest }) => extRest)
          .sort((a, b) => cmpStr(a.name, b.name)),
      };
    })
    .sort((a, b) => cmpStr(a.name, b.name));

  const trap_causes = [...spec.trapCauses].sort(
    (a, b) =>
      Number(a.interrupt) - Number(b.interrupt) || a.code - b.code || cmpStr(a.name, b.name),
  );

  const params: DataRepoUdbParam[] = spec.params
    .map((param) => {
      const {
        long_name_zh: _lZh,
        description_zh: _dZh,
        description_html: _dHtml,
        description_zh_html: _dZhHtml,
        defined_by,
        ...rest
      } = stripManualAnchor(param);
      const cleanDef = stripRequirementZh(defined_by);
      return { ...rest, ...(cleanDef ? { defined_by: cleanDef } : {}) };
    })
    .sort((a, b) => cmpStr(a.name, b.name));

  return DataRepoUdbSnapshotSchema.parse({
    version: 1,
    instructions,
    inst_details,
    csrs,
    csr_details,
    extensions,
    profiles,
    trap_causes,
    params,
  });
}

export function normalizeDataRepoDebugSnapshot(
  debugRegs: ParsedDebugRegisters,
): DataRepoDebugSnapshot {
  const csrs: DataRepoCsr[] = debugRegs.csrs
    .map((csr) => stripManualAnchor(csr))
    .sort(
      (a, b) =>
        (a.kind === "debug_dm" ? 1 : 0) - (b.kind === "debug_dm" ? 1 : 0) ||
        a.address - b.address ||
        cmpStr(a.id, b.id),
    );

  const csr_details: Record<string, ToolsCsrDetail> = {};
  for (const key of Object.keys(debugRegs.csrDetails).sort(cmpStr)) {
    csr_details[key] = normalizeCsrDetail(debugRegs.csrDetails[key]);
  }

  return DataRepoDebugSnapshotSchema.parse({
    version: 1,
    csrs,
    csr_details,
  });
}

export interface LoadedToolsDataRepoSnapshot {
  meta: DataRepoToolsMeta;
  udb: DataRepoUdbSnapshot;
  debug: DataRepoDebugSnapshot;
  udbRaw: string;
  debugRaw: string;
}

/**
 * Loads `<dataDir>/tools/{meta,udb,debug}.json` if all three files exist, pass Zod schema
 * validation, and match their recorded `content_sha256` digests. Returns `null` otherwise.
 */
export function loadValidToolsDataRepoSnapshot(
  dataDir: string,
): LoadedToolsDataRepoSnapshot | null {
  const toolsDir = join(dataDir, "tools");
  const metaPath = join(toolsDir, "meta.json");
  const udbPath = join(toolsDir, "udb.json");
  const debugPath = join(toolsDir, "debug.json");
  if (!existsSync(metaPath) || !existsSync(udbPath) || !existsSync(debugPath)) {
    return null;
  }
  try {
    const meta = DataRepoToolsMetaSchema.parse(JSON.parse(readFileSync(metaPath, "utf8")));
    const udbRaw = readFileSync(udbPath, "utf8");
    const debugRaw = readFileSync(debugPath, "utf8");
    if (sha256HexString(udbRaw) !== meta.udb.content_sha256) return null;
    if (sha256HexString(debugRaw) !== meta.debug_spec.content_sha256) return null;
    const udb = DataRepoUdbSnapshotSchema.parse(JSON.parse(udbRaw));
    const debug = DataRepoDebugSnapshotSchema.parse(JSON.parse(debugRaw));
    return { meta, udb, debug, udbRaw, debugRaw };
  } catch {
    return null;
  }
}

function isGitRepo(dir: string): boolean {
  const res = runGit(["rev-parse", "--is-inside-work-tree"], dir);
  return res.exitCode === 0 && res.stdout.trim() === "true";
}

function writeAtomicIfChanged(filePath: string, content: string): boolean {
  if (existsSync(filePath) && readFileSync(filePath, "utf8") === content) {
    return false;
  }
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
  return true;
}

function extractDebugHalfFromExisting(
  existing: DataRepoDebugSnapshot,
  kind: "debug_core" | "debug_dm",
): ParsedDebugRegisters {
  const csrs = existing.csrs.filter((c) => c.kind === kind);
  const csrDetails: Record<string, ToolsCsrDetail> = {};
  for (const csr of csrs) {
    const d = existing.csr_details[csr.id];
    if (d) csrDetails[csr.id] = d;
  }
  return { csrs, csrDetails };
}

export interface SyncToolsDataRepoOptions {
  dataDir: string;
  workDir?: string;
  udbSource?: string;
  debugSpecSource?: string;
  commitChanges?: boolean;
  skipCi?: boolean;
  skipCiIfUntranslated?: boolean;
  log?: Logger;
}

function hasUntranslatedToolsUnits(
  dataDir: string,
  udb: DataRepoUdbSnapshot,
  debug: DataRepoDebugSnapshot,
): boolean {
  const plan = buildToolsTranslationPlan(udb, debug);
  for (const unit of plan.units.values()) {
    if (!unit.translatable) continue;
    const p = join(dataDir, unitRelPath(unit.unit_id));
    if (!existsSync(p)) return true;
    try {
      const parsed = parseUnitToml(readFileSync(p, "utf8"));
      if (parsed.translatable && parsed.status === "untranslated") return true;
    } catch {
      return true;
    }
  }
  return false;
}

export interface SyncToolsDataRepoResult {
  updated: boolean;
  committed: boolean;
  sourceMode: ToolsSourceMode;
  udbRef: string;
  debugSpecRef: string;
}

/**
 * Synchronizes `<dataDir>/tools/{udb,debug,meta}.json` with upstream `riscv-unified-db`
 * and `riscv-debug-spec` (or deterministic fixture data when configured).
 *
 * - Zero wall-clock timestamps: files are written ONLY when canonical `content_sha256` changes.
 * - Preserves existing `<dataDir>/tools/` untouched on transient network errors.
 * - Optionally stages ONLY `tools/` (`git add -- tools`) and commits to the data repository.
 */
export async function syncToolsDataRepo(
  options: SyncToolsDataRepoOptions,
): Promise<SyncToolsDataRepoResult> {
  const toolsDir = join(options.dataDir, "tools");
  const cacheDir = join(
    options.workDir ?? join(options.dataDir, "..", ".tools-cache"),
    "tools-cache",
  );
  const udbSource = options.udbSource ?? DEFAULT_UDB_SOURCE;
  const debugSpecSource = options.debugSpecSource ?? DEFAULT_DEBUG_SPEC_SOURCE;

  const existing = loadValidToolsDataRepoSnapshot(options.dataDir);

  let [udbRes, debugRes] = await Promise.all([
    syncFetchUdb({
      source: udbSource,
      cacheDir,
      existingMeta: existing?.meta.udb,
      existingSourceMode: existing?.meta.source_mode,
    }),
    syncFetchDebugSpec({
      source: debugSpecSource,
      cacheDir,
      existingMeta: existing?.meta.debug_spec,
      existingSourceMode: existing?.meta.source_mode,
    }),
  ]);

  // Fast skip when both remote sources report unchanged via ETag / asset_digest
  if (existing && udbRes.status === "unchanged" && debugRes.status === "unchanged") {
    vlog(1, `tools: upstream tools unchanged (udb=${existing.meta.udb.ref}, debug=${existing.meta.debug_spec.ref})`);
    return {
      updated: false,
      committed: false,
      sourceMode: existing.meta.source_mode,
      udbRef: existing.meta.udb.ref,
      debugSpecRef: existing.meta.debug_spec.ref,
    };
  }

  // Handle offline / transient network errors
  if (udbRes.status === "error" || debugRes.status === "error") {
    const errs = [
      ...(udbRes.status === "error" ? [`UDB: ${udbRes.message}`] : []),
      ...(debugRes.status === "error" ? [`Debug Spec: ${debugRes.message}`] : []),
    ].join("; ");

    if (existing) {
      warn(
        `tools: transient error checking upstream tools (${errs}); preserving existing ${toolsDir} untouched`,
        options.log,
      );
      return {
        updated: false,
        committed: false,
        sourceMode: existing.meta.source_mode,
        udbRef: existing.meta.udb.ref,
        debugSpecRef: existing.meta.debug_spec.ref,
      };
    }

    const canRecoverUdb = udbRes.status !== "error" || Boolean(udbRes.fallback);
    const canRecoverDebug = debugRes.status !== "error" || Boolean(debugRes.fallback);
    if (!canRecoverUdb || !canRecoverDebug) {
      warn(
        `tools: unable to fetch upstream tools (${errs}) and no existing ${toolsDir} or cache found; skipping tools sync`,
        options.log,
      );
      return {
        updated: false,
        committed: false,
        sourceMode: "fixture",
        udbRef: "fixture",
        debugSpecRef: "fixture",
      };
    }

    warn(
      `tools: network unavailable (${errs}); seeding ${toolsDir} from local cache at ${cacheDir}`,
      options.log,
    );
    if (udbRes.status === "error" && udbRes.fallback) {
      udbRes = { status: "fetched", ...udbRes.fallback };
    }
    if (debugRes.status === "error" && debugRes.fallback) {
      debugRes = { status: "fetched", ...debugRes.fallback };
    }
  }

  let udbSnapshot: DataRepoUdbSnapshot;
  let udbJson: string;
  let udbSha: string;
  let udbMeta: DataRepoToolsUdbMeta;

  if (udbRes.status === "unchanged" && existing) {
    udbSnapshot = existing.udb;
    udbJson = existing.udbRaw;
    udbSha = existing.meta.udb.content_sha256;
    udbMeta = {
      ...existing.meta.udb,
      ...(udbRes.releaseTag ? { release_tag: udbRes.releaseTag } : {}),
      ...(udbRes.assetDigest ? { asset_digest: udbRes.assetDigest } : {}),
      ...(udbRes.etag ? { etag: udbRes.etag } : {}),
    };
  } else if (udbRes.status === "fixture") {
    udbSnapshot = normalizeDataRepoUdbSnapshot(buildFixtureUdbSpec());
    udbJson = serializeCanonicalToolsJson(udbSnapshot);
    udbSha = sha256HexString(udbJson);
    udbMeta = {
      ref: "fixture",
      source: "fixture",
      content_sha256: udbSha,
    };
  } else if (udbRes.status === "fetched") {
    udbSnapshot = normalizeDataRepoUdbSnapshot(parseUdbResolvedSpec(udbRes.specDir));
    udbJson = serializeCanonicalToolsJson(udbSnapshot);
    udbSha = sha256HexString(udbJson);
    udbMeta = {
      ref: udbRes.ref,
      source: udbRes.source,
      ...(udbRes.releaseTag ? { release_tag: udbRes.releaseTag } : {}),
      ...(udbRes.assetDigest ? { asset_digest: udbRes.assetDigest } : {}),
      ...(udbRes.etag ? { etag: udbRes.etag } : {}),
      content_sha256: udbSha,
    };
  } else {
    throw new Error("Unreachable UDB fetch status");
  }

  let debugSnapshot: DataRepoDebugSnapshot;
  let debugJson: string;
  let debugSha: string;
  let debugMeta: DataRepoToolsDebugMeta;

  if (debugRes.status === "unchanged" && existing) {
    debugSnapshot = existing.debug;
    debugJson = existing.debugRaw;
    debugSha = existing.meta.debug_spec.content_sha256;
    debugMeta = {
      ...existing.meta.debug_spec,
      ...(debugRes.coreEtag ? { core_etag: debugRes.coreEtag } : {}),
      ...(debugRes.dmEtag ? { dm_etag: debugRes.dmEtag } : {}),
    };
  } else if (debugRes.status === "fixture") {
    debugSnapshot = normalizeDataRepoDebugSnapshot(buildFixtureDebugRegisters());
    debugJson = serializeCanonicalToolsJson(debugSnapshot);
    debugSha = sha256HexString(debugJson);
    debugMeta = {
      ref: "fixture",
      source: "fixture",
      content_sha256: debugSha,
    };
  } else if (debugRes.status === "fetched") {
    const core =
      debugRes.coreXml !== undefined
        ? parseDebugRegistersXml(debugRes.coreXml, "debug_core")
        : debugRes.coreUnchanged && existing
          ? extractDebugHalfFromExisting(existing.debug, "debug_core")
          : { csrs: [], csrDetails: {} };
    const dm =
      debugRes.dmXml !== undefined
        ? parseDebugRegistersXml(debugRes.dmXml, "debug_dm")
        : debugRes.dmUnchanged && existing
          ? extractDebugHalfFromExisting(existing.debug, "debug_dm")
          : { csrs: [], csrDetails: {} };
    debugSnapshot = normalizeDataRepoDebugSnapshot({
      csrs: [...core.csrs, ...dm.csrs],
      csrDetails: { ...core.csrDetails, ...dm.csrDetails },
    });
    debugJson = serializeCanonicalToolsJson(debugSnapshot);
    debugSha = sha256HexString(debugJson);
    debugMeta = {
      ref: debugRes.ref,
      source: debugRes.source,
      ...(debugRes.coreEtag ? { core_etag: debugRes.coreEtag } : {}),
      ...(debugRes.dmEtag ? { dm_etag: debugRes.dmEtag } : {}),
      content_sha256: debugSha,
    };
  } else {
    throw new Error("Unreachable Debug Spec fetch status");
  }

  // CRITICAL NOISE-FREE RULE: never rewrite <dataDir>/tools/* if canonical content_sha256 is unchanged
  if (
    existing &&
    udbSha === existing.meta.udb.content_sha256 &&
    debugSha === existing.meta.debug_spec.content_sha256
  ) {
    vlog(
      1,
      `tools: canonical content_sha256 unchanged (udb=${udbSha.slice(0, 12)}, debug=${debugSha.slice(0, 12)}); skipping write`,
    );
    return {
      updated: false,
      committed: false,
      sourceMode: existing.meta.source_mode,
      udbRef: existing.meta.udb.ref,
      debugSpecRef: existing.meta.debug_spec.ref,
    };
  }

  const sourceMode: ToolsSourceMode =
    udbRes.status === "fixture" && debugRes.status === "fixture" ? "fixture" : "live";

  const meta: DataRepoToolsMeta = DataRepoToolsMetaSchema.parse({
    version: 1,
    source_mode: sourceMode,
    license_note: DATA_REPO_TOOLS_LICENSE_NOTE,
    udb: udbMeta,
    debug_spec: debugMeta,
  });
  const metaJson = serializeCanonicalToolsJson(meta);

  mkdirSync(toolsDir, { recursive: true });
  writeAtomicIfChanged(join(toolsDir, "udb.json"), udbJson);
  writeAtomicIfChanged(join(toolsDir, "debug.json"), debugJson);
  writeAtomicIfChanged(join(toolsDir, "meta.json"), metaJson);

  let committed = false;
  if (options.commitChanges !== false && isGitRepo(options.dataDir)) {
    const status = runGitOrThrow(["status", "--porcelain", "--", "tools"], options.dataDir);
    if (status.trim().length > 0) {
      ensureGitIdentity(options.dataDir);
      runGitOrThrow(["add", "--", "tools"], options.dataDir);
      if (runGit(["diff", "--cached", "--quiet", "--", "tools"], options.dataDir).exitCode !== 0) {
        const useSkipCi =
          options.skipCi ??
          (options.skipCiIfUntranslated === true &&
            hasUntranslatedToolsUnits(options.dataDir, udbSnapshot, debugSnapshot));
        const commitMsg = useSkipCi
          ? `chore(tools): checkpoint structured ISA data (${meta.udb.ref}) [skip ci]`
          : `chore(tools): sync structured ISA data (${meta.udb.ref})`;
        runGitOrThrow(["commit", "-m", commitMsg], options.dataDir);
        committed = true;
      }
    }
  }

  info(
    `tools: synced ${sourceMode} structured ISA data (${udbSnapshot.instructions.length} insts, ${udbSnapshot.csrs.length} CSRs, ${debugSnapshot.csrs.length} debug regs, udb=${meta.udb.ref})`,
    options.log,
  );

  return {
    updated: true,
    committed,
    sourceMode,
    udbRef: meta.udb.ref,
    debugSpecRef: meta.debug_spec.ref,
  };
}
