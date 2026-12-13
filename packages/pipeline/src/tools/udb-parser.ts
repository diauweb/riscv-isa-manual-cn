import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ToolsCatalogCsr,
  ToolsCatalogExt,
  ToolsCatalogInst,
  ToolsCatalogProfile,
  ToolsCsrDetail,
  ToolsCsrField,
  ToolsCsrFieldValue,
  ToolsCsrLength,
  ToolsCsrPrivMode,
  ToolsExtType,
  ToolsExtVersion,
  ToolsInstDetail,
  ToolsInstVariable,
  ToolsParam,
  ToolsProfileExtEntry,
  ToolsProfileExtPresence,
  ToolsTrapCause,
} from "@riscv-cn/schema";
import {
  combineRequirements,
  extractDirectImpliesAndConflicts,
  extractRequirementExts,
  extractSingleXlen,
  parseUdbRequirement,
} from "./requirements.ts";
import { resolveTrapCauseZh } from "./trap-causes.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function formatSchemaNumber(val: unknown): string {
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "number") {
    if (Number.isFinite(val) && Math.abs(val) > Number.MAX_SAFE_INTEGER && val > 0) {
      const log2 = Math.log2(val);
      if (Number.isInteger(log2) || Math.abs(log2 - Math.round(log2)) < 1e-12) {
        return `2^${Math.round(log2)}`;
      }
    }
    return String(val);
  }
  return asString(val);
}

function readYamlDir(baseDir: string, subDir: string): Array<{ file: string; data: Record<string, unknown> }> {
  const dir = join(baseDir, subDir);
  if (!existsSync(dir)) return [];
  const results: Array<{ file: string; data: Record<string, unknown> }> = [];
  const walk = (curDir: string) => {
    for (const entry of readdirSync(curDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const full = join(curDir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
        const raw = readFileSync(full, "utf8");
        const parsed = Bun.YAML.parse(raw);
        if (isRecord(parsed)) {
          results.push({ file: full, data: parsed });
        }
      }
    }
  };
  walk(dir);
  return results;
}

/**
 * Computes unsigned 32-bit `(match, mask)` from a 16- or 32-char MSB-first UDB bit pattern.
 */
export function compileBitPattern(pattern: string): {
  length: 16 | 32;
  match: number;
  mask: number;
} {
  const clean = pattern.trim();
  if (clean.length !== 16 && clean.length !== 32) {
    throw new Error(`Invalid instruction bit pattern length (${clean.length}): ${pattern}`);
  }
  let match = 0n;
  let mask = 0n;
  const len = clean.length;
  for (let i = 0; i < len; i++) {
    const ch = clean[i];
    const bit = BigInt(len - 1 - i);
    if (ch === "1") {
      match |= 1n << bit;
      mask |= 1n << bit;
    } else if (ch === "0") {
      mask |= 1n << bit;
    } else if (ch !== "-") {
      throw new Error(`Invalid character "${ch}" in bit pattern: ${pattern}`);
    }
  }
  return {
    length: len as 16 | 32,
    match: Number(match),
    mask: Number(mask),
  };
}

function parseVariables(rawVars: unknown): ToolsInstVariable[] {
  if (!Array.isArray(rawVars)) return [];
  const out: ToolsInstVariable[] = [];
  for (const item of rawVars) {
    if (!isRecord(item)) continue;
    const name = asString(item.name).trim();
    const location = asString(item.location).trim();
    if (!name || !location) continue;
    const entry: ToolsInstVariable = { name, location };
    if (item.sign_extend === true) {
      entry.sign_extend = true;
    }
    if (typeof item.left_shift === "number" && Number.isInteger(item.left_shift) && item.left_shift > 0) {
      entry.left_shift = item.left_shift;
    }
    if (typeof item.not === "number" && Number.isInteger(item.not)) {
      entry.not = [item.not];
    } else if (Array.isArray(item.not)) {
      const nums = item.not.filter((v): v is number => typeof v === "number" && Number.isInteger(v));
      if (nums.length > 0) {
        entry.not = nums;
      }
    }
    out.push(entry);
  }
  return out;
}

function normalizeBitLocation(raw: unknown): string | undefined {
  const s = asString(raw).trim().replace(/:/g, "-");
  return s.length > 0 ? s : undefined;
}

export function maxBitInLocation(location: string): number {
  let max = -1;
  for (const m of location.matchAll(/\d+/g)) {
    const n = Number(m[0]);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

function inferFieldType(fieldRaw: Record<string, unknown>): string {
  if (typeof fieldRaw.type === "string" && fieldRaw.type.trim()) {
    return fieldRaw.type.trim();
  }
  const typeIdl = fieldRaw["type()"];
  if (typeof typeIdl === "string") {
    const matches = [...typeIdl.matchAll(/CsrFieldType::([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    const unique = [...new Set(matches)];
    if (unique.length === 1) {
      const token = unique[0];
      const map: Record<string, string> = {
        RO: "RO",
        ROH: "RO-H",
        RW: "RW",
        RWH: "RW-H",
        RWR: "RW-R",
        RWRH: "RW-RH",
      };
      return map[token] ?? token;
    }
    return "DYNAMIC";
  }
  return "WARL";
}

function inferResetValue(fieldRaw: Record<string, unknown>): string | undefined {
  if (fieldRaw.reset_value !== undefined && fieldRaw.reset_value !== null) {
    if (typeof fieldRaw.reset_value === "number" || typeof fieldRaw.reset_value === "bigint") {
      return formatSchemaNumber(fieldRaw.reset_value);
    }
    const s = asString(fieldRaw.reset_value).trim();
    return s || undefined;
  }
  if (typeof fieldRaw["reset_value()"] === "string") {
    return "DYNAMIC";
  }
  return undefined;
}

const CURATED_CSR_FIELD_VALUES: Record<string, ToolsCsrFieldValue[]> = {
  "mstatus.MPP": [
    { value: "0", name: "U", description: "User mode" },
    { value: "1", name: "S", description: "Supervisor mode" },
    { value: "3", name: "M", description: "Machine mode" },
  ],
  "mstatus.SPP": [
    { value: "0", name: "U", description: "User mode" },
    { value: "1", name: "S", description: "Supervisor mode" },
  ],
  "mstatus.FS": [
    { value: "0", name: "Off", description: "Floating-point unit off" },
    { value: "1", name: "Initial", description: "Initial state" },
    { value: "2", name: "Clean", description: "Clean state" },
    { value: "3", name: "Dirty", description: "Dirty state" },
  ],
  "mstatus.VS": [
    { value: "0", name: "Off", description: "Vector unit off" },
    { value: "1", name: "Initial", description: "Initial state" },
    { value: "2", name: "Clean", description: "Clean state" },
    { value: "3", name: "Dirty", description: "Dirty state" },
  ],
  "mstatus.XS": [
    { value: "0", name: "All off", description: "All additional user extensions off" },
    { value: "1", name: "None dirty/clean", description: "Some on, none dirty or clean" },
    { value: "2", name: "None dirty, some clean", description: "None dirty, some clean" },
    { value: "3", name: "Some dirty", description: "Some extension state dirty" },
  ],
  "mstatus.UXL": [
    { value: "1", name: "RV32", description: "XLEN = 32" },
    { value: "2", name: "RV64", description: "XLEN = 64" },
    { value: "3", name: "RV128", description: "XLEN = 128" },
  ],
  "mstatus.SXL": [
    { value: "1", name: "RV32", description: "XLEN = 32" },
    { value: "2", name: "RV64", description: "XLEN = 64" },
    { value: "3", name: "RV128", description: "XLEN = 128" },
  ],
  "sstatus.SPP": [
    { value: "0", name: "U", description: "User mode" },
    { value: "1", name: "S", description: "Supervisor mode" },
  ],
  "sstatus.FS": [
    { value: "0", name: "Off", description: "Floating-point unit off" },
    { value: "1", name: "Initial", description: "Initial state" },
    { value: "2", name: "Clean", description: "Clean state" },
    { value: "3", name: "Dirty", description: "Dirty state" },
  ],
  "sstatus.VS": [
    { value: "0", name: "Off", description: "Vector unit off" },
    { value: "1", name: "Initial", description: "Initial state" },
    { value: "2", name: "Clean", description: "Clean state" },
    { value: "3", name: "Dirty", description: "Dirty state" },
  ],
  "satp.MODE": [
    { value: "0", name: "Bare", description: "No translation or protection" },
    { value: "1", name: "Sv32", description: "RV32 page-based 32-bit virtual addressing" },
    { value: "8", name: "Sv39", description: "RV64 page-based 39-bit virtual addressing" },
    { value: "9", name: "Sv48", description: "RV64 page-based 48-bit virtual addressing" },
    { value: "10", name: "Sv57", description: "RV64 page-based 57-bit virtual addressing" },
  ],
  "mtvec.MODE": [
    { value: "0", name: "Direct", description: "All traps set pc to BASE" },
    { value: "1", name: "Vectored", description: "Async interrupts set pc to BASE + 4*cause" },
  ],
  "stvec.MODE": [
    { value: "0", name: "Direct", description: "All traps set pc to BASE" },
    { value: "1", name: "Vectored", description: "Async interrupts set pc to BASE + 4*cause" },
  ],
  "misa.MXL": [
    { value: "1", name: "RV32", description: "32-bit base integer ISA" },
    { value: "2", name: "RV64", description: "64-bit base integer ISA" },
    { value: "3", name: "RV128", description: "128-bit base integer ISA" },
  ],
};

function normalizePrivMode(raw: unknown): ToolsCsrPrivMode {
  const s = asString(raw).trim().toUpperCase();
  if (s === "U" || s === "S" || s === "M" || s === "VS" || s === "D" || s === "DM") {
    return s;
  }
  return "M";
}

function normalizeCsrLength(raw: unknown): ToolsCsrLength {
  if (raw === 32 || raw === "32") return 32;
  if (raw === 64 || raw === "64") return 64;
  const s = asString(raw).trim().toUpperCase();
  if (s === "XLEN" || s === "MXLEN" || s === "SXLEN" || s === "VSXLEN" || s === "DXLEN") {
    return s;
  }
  return "XLEN";
}

function summarizeParamSchema(raw: unknown): { schema_type: string; schema_summary: string } {
  if (!isRecord(raw)) {
    return { schema_type: "unknown", schema_summary: "unknown" };
  }
  const type = typeof raw.type === "string" && raw.type.trim() ? raw.type.trim() : "unknown";
  const parts: string[] = [];
  if (raw.const !== undefined) {
    parts.push(`const: ${formatSchemaNumber(raw.const)}`);
  }
  if (Array.isArray(raw.enum) && raw.enum.length > 0) {
    const vals = raw.enum.slice(0, 12).map((v) => formatSchemaNumber(v));
    const suffix = raw.enum.length > 12 ? `, … (+${raw.enum.length - 12})` : "";
    parts.push(`enum: ${vals.join(", ")}${suffix}`);
  }
  if (raw.minimum !== undefined || raw.maximum !== undefined) {
    const lo = raw.minimum !== undefined ? formatSchemaNumber(raw.minimum) : "-∞";
    const hi = raw.maximum !== undefined ? formatSchemaNumber(raw.maximum) : "+∞";
    parts.push(`[${lo}..${hi}]`);
  }
  if (type === "array" && isRecord(raw.items) && typeof raw.items.type === "string") {
    parts.push(`items: ${raw.items.type}`);
  }
  return {
    schema_type: type,
    schema_summary: parts.length > 0 ? `${type} (${parts.join("; ")})` : type,
  };
}

function parseProfilePresence(raw: unknown): ToolsProfileExtPresence {
  if (raw === "mandatory") return "mandatory";
  if (raw === "optional") return "optional";
  if (isRecord(raw) && typeof raw.optional === "string") {
    const kind = raw.optional.trim().toLowerCase();
    if (kind === "expansion" || kind === "development" || kind === "localized") {
      return kind;
    }
    return "optional";
  }
  return "optional";
}

function parseReleaseName(raw: unknown, profileName: string): string {
  if (isRecord(raw) && typeof raw.$ref === "string") {
    const m = raw.$ref.match(/profile_release\/([^/.#]+)/i);
    if (m?.[1]) return m[1];
  }
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim();
  }
  const fallback = profileName.match(/^(RV[A-Z]\d+(?:p\d+)?)/i);
  return fallback?.[1] ?? profileName;
}

export interface ParsedUdbSpec {
  instructions: ToolsCatalogInst[];
  instDetails: Record<string, ToolsInstDetail>;
  csrs: ToolsCatalogCsr[];
  csrDetails: Record<string, ToolsCsrDetail>;
  extensions: ToolsCatalogExt[];
  profiles: ToolsCatalogProfile[];
  trapCauses: ToolsTrapCause[];
  params: ToolsParam[];
}

/**
 * Parses an extracted `riscv-unified-db` `resolved_spec` directory into normalized schema objects
 * (manual anchors are attached separately in `buildToolsData`).
 */
export function parseUdbResolvedSpec(specDir: string): ParsedUdbSpec {
  const instructions: ToolsCatalogInst[] = [];
  const instDetails: Record<string, ToolsInstDetail> = {};

  for (const { data } of readYamlDir(specDir, "inst")) {
    const name = asString(data.name).trim();
    if (!name || !isRecord(data.encoding)) continue;

    const longName = asString(data.long_name, name).trim();
    const assembly = asString(data.assembly).trim();
    const description = asString(data.description).trim();
    const operationRaw = typeof data["operation()"] === "string" ? data["operation()"].trim() : "";
    const definedBy = parseUdbRequirement(data.definedBy);
    const exts = extractRequirementExts(definedBy);
    const enc = data.encoding;

    const addEncoding = (
      id: string,
      encObj: Record<string, unknown>,
      xlenOverride?: 32 | 64,
    ) => {
      if (typeof encObj.match !== "string" || !encObj.match.trim()) return;
      const pattern = encObj.match.trim();
      const { length, match, mask } = compileBitPattern(pattern);
      const variables = parseVariables(encObj.variables);
      const xlen = xlenOverride ?? extractSingleXlen(definedBy);

      instructions.push({
        id,
        name,
        long_name: longName,
        exts,
        ...(definedBy ? { defined_by: definedBy } : {}),
        ...(xlen ? { xlen } : {}),
        length,
        pattern,
        match,
        mask,
        assembly,
        variables: variables.map((v) => v.name),
      });
      instDetails[id] = {
        id,
        name,
        variables,
        description,
        ...(operationRaw ? { operation: operationRaw } : {}),
      };
    };

    if (typeof enc.match === "string") {
      addEncoding(name, enc);
    } else {
      if (isRecord(enc.RV32)) addEncoding(`${name}@rv32`, enc.RV32, 32);
      if (isRecord(enc.RV64)) addEncoding(`${name}@rv64`, enc.RV64, 64);
    }
  }
  instructions.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // CSRs
  const csrs: ToolsCatalogCsr[] = [];
  const csrDetails: Record<string, ToolsCsrDetail> = {};

  for (const { data } of readYamlDir(specDir, "csr")) {
    const name = asString(data.name).trim();
    if (!name || typeof data.address !== "number" || !Number.isInteger(data.address) || data.address < 0) {
      continue;
    }
    const address = data.address;
    const addressHex = `0x${address.toString(16).padStart(3, "0")}`;
    const longName = asString(data.long_name, name).trim();
    const description = asString(data.description).trim();
    const privMode = normalizePrivMode(data.priv_mode);
    const length = normalizeCsrLength(data.length);
    const writable = typeof data.writable === "boolean" ? data.writable : (address & 0xc00) !== 0xc00;
    const definedBy = parseUdbRequirement(data.definedBy);
    const exts = extractRequirementExts(definedBy);
    const csrXlen = extractSingleXlen(definedBy);

    const fields: ToolsCsrField[] = [];
    if (isRecord(data.fields)) {
      for (const [fieldName, fieldRaw] of Object.entries(data.fields)) {
        if (fieldName.startsWith("$") || !isRecord(fieldRaw)) continue;
        const fieldDefinedBy = parseUdbRequirement(fieldRaw.definedBy);
        const fieldXlen = extractSingleXlen(fieldDefinedBy);

        let loc32 = normalizeBitLocation(fieldRaw.location_rv32);
        let loc64 = normalizeBitLocation(fieldRaw.location_rv64);

        if (!loc32 && !loc64) {
          const loc = normalizeBitLocation(fieldRaw.location);
          if (loc) {
            const maxBit = maxBitInLocation(loc);
            if (fieldXlen === 32 || csrXlen === 32) {
              loc32 = loc;
            } else if (fieldXlen === 64 || csrXlen === 64) {
              loc64 = loc;
            } else if (maxBit >= 32) {
              loc64 = loc;
            } else {
              loc32 = loc;
              loc64 = loc;
            }
          }
        }
        if (!loc32 && !loc64) continue;

        const fieldLongName = asString(fieldRaw.long_name).trim();
        const fieldDesc = asString(fieldRaw.description).trim();
        const resetValue = inferResetValue(fieldRaw);
        const curatedValues = CURATED_CSR_FIELD_VALUES[`${name}.${fieldName}`];

        fields.push({
          name: fieldName,
          ...(fieldLongName ? { long_name: fieldLongName } : {}),
          ...(loc32 ? { location_rv32: loc32 } : {}),
          ...(loc64 ? { location_rv64: loc64 } : {}),
          type: inferFieldType(fieldRaw),
          ...(resetValue !== undefined ? { reset_value: resetValue } : {}),
          ...(fieldDesc ? { description: fieldDesc } : {}),
          ...(curatedValues ? { values: curatedValues } : {}),
        });
      }
    }

    fields.sort((a, b) => {
      const aMax = maxBitInLocation(a.location_rv64 ?? a.location_rv32 ?? "0");
      const bMax = maxBitInLocation(b.location_rv64 ?? b.location_rv32 ?? "0");
      return bMax - aMax || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });

    csrs.push({
      id: name,
      name,
      long_name: longName,
      address,
      address_hex: addressHex,
      kind: privMode === "D" ? "debug_core" : "csr",
      priv_mode: privMode,
      length,
      writable,
      exts,
      ...(definedBy ? { defined_by: definedBy } : {}),
      field_count: fields.length,
    });
    csrDetails[name] = {
      id: name,
      name,
      description,
      fields,
    };
  }
  csrs.sort((a, b) => a.address - b.address || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // Extensions
  const extensions: ToolsCatalogExt[] = [];
  for (const { data } of readYamlDir(specDir, "ext")) {
    const name = asString(data.name).trim();
    if (!name) continue;
    const longName = asString(data.long_name, name).trim();
    const rawType = asString(data.type, "unprivileged").trim().toLowerCase();
    const type: ToolsExtType = rawType === "privileged" ? "privileged" : "unprivileged";
    const description = asString(data.description).trim();

    const versions: ToolsExtVersion[] = [];
    const versionReqs: Array<{ state: string; req: ReturnType<typeof parseUdbRequirement> }> = [];
    if (Array.isArray(data.versions)) {
      for (const v of data.versions) {
        if (!isRecord(v)) continue;
        const verStr = asString(v.version).trim();
        if (!verStr) continue;
        const state = asString(v.state, "development").trim();
        const ratDate = asString(v.ratification_date).trim();
        versions.push({
          version: verStr,
          state,
          ...(ratDate ? { ratification_date: ratDate } : {}),
        });
        versionReqs.push({ state, req: parseUdbRequirement(v.requirements) });
      }
    }

    let chosenIdx = -1;
    for (let i = 0; i < versions.length; i++) {
      if (versions[i].state === "ratified") chosenIdx = i;
    }
    if (chosenIdx < 0 && versions.length > 0) chosenIdx = versions.length - 1;
    const chosen = chosenIdx >= 0 ? versions[chosenIdx] : undefined;
    const chosenReq = chosenIdx >= 0 ? versionReqs[chosenIdx]?.req : undefined;

    const topReq = parseUdbRequirement(data.requirements);
    const requirements = combineRequirements([topReq, chosenReq]);
    const { implies, conflicts } = extractDirectImpliesAndConflicts(requirements);

    extensions.push({
      name,
      long_name: longName,
      type,
      description,
      state: chosen?.state ?? "development",
      version: chosen?.version ?? "",
      ...(chosen?.ratification_date ? { ratification_date: chosen.ratification_date } : {}),
      versions,
      ...(requirements ? { requirements } : {}),
      implies: implies.filter((x) => x !== name),
      conflicts: conflicts.filter((x) => x !== name),
    });
  }
  extensions.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // Profile releases
  const releaseMeta = new Map<string, { state?: string; ratification_date?: string }>();
  for (const { data } of readYamlDir(specDir, "profile_release")) {
    const relName = asString(data.name).trim();
    if (!relName) continue;
    const state = asString(data.state).trim() || undefined;
    const ratification_date = asString(data.ratification_date).trim() || undefined;
    releaseMeta.set(relName, { state, ratification_date });
  }

  // Profiles
  const profiles: ToolsCatalogProfile[] = [];
  for (const { data } of readYamlDir(specDir, "profile")) {
    const name = asString(data.name).trim();
    if (!name) continue;
    const base = data.base === 32 ? 32 : 64;
    const mode = asString(data.mode, "U").trim().toUpperCase() === "S" ? "S" : "U";
    const release = parseReleaseName(data.release, name);
    const relInfo = releaseMeta.get(release);
    const marketingName = asString(data.marketing_name).trim() || undefined;

    const profileExts: ToolsProfileExtEntry[] = [];
    if (isRecord(data.extensions)) {
      for (const [extName, extRaw] of Object.entries(data.extensions)) {
        if (extName.startsWith("$") || !isRecord(extRaw)) continue;
        const version = asString(extRaw.version).trim() || undefined;
        const note = asString(extRaw.note).trim() || undefined;
        profileExts.push({
          name: extName,
          presence: parseProfilePresence(extRaw.presence),
          ...(version ? { version } : {}),
          ...(note ? { note } : {}),
        });
      }
    }
    profileExts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    profiles.push({
      name,
      long_name: asString(data.long_name, name).trim(),
      ...(marketingName ? { marketing_name: marketingName } : {}),
      release,
      base,
      mode,
      ...(relInfo?.state ? { state: relInfo.state } : {}),
      ...(relInfo?.ratification_date ? { ratification_date: relInfo.ratification_date } : {}),
      extensions: profileExts,
    });
  }
  profiles.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // Trap causes (exception_code + interrupt_code)
  const trapCauses: ToolsTrapCause[] = [];
  for (const [subDir, isInterrupt] of [
    ["exception_code", false],
    ["interrupt_code", true],
  ] as const) {
    for (const { data } of readYamlDir(specDir, subDir)) {
      const name = asString(data.name).trim();
      if (!name || typeof data.num !== "number" || !Number.isInteger(data.num) || data.num < 0) {
        continue;
      }
      const labelEn = asString(data.display_name, name).trim();
      const definedBy = parseUdbRequirement(data.definedBy);
      const exts = extractRequirementExts(definedBy);
      trapCauses.push({
        code: data.num,
        interrupt: isInterrupt,
        name,
        label_en: labelEn,
        label_zh: resolveTrapCauseZh(name, isInterrupt, data.num, labelEn),
        exts,
      });
    }
  }
  trapCauses.sort((a, b) => Number(a.interrupt) - Number(b.interrupt) || a.code - b.code);

  // Implementation parameters
  const params: ToolsParam[] = [];
  for (const { data } of readYamlDir(specDir, "param")) {
    const name = asString(data.name).trim();
    if (!name) continue;
    const rawLong = asString(data.long_name).trim();
    const longName = rawLong && rawLong.toUpperCase() !== "TODO" ? rawLong : name;
    const description = asString(data.description).trim();
    const definedBy = parseUdbRequirement(data.definedBy);
    const exts = extractRequirementExts(definedBy);
    const { schema_type, schema_summary } = summarizeParamSchema(data.schema);

    params.push({
      name,
      long_name: longName,
      description,
      exts,
      ...(definedBy ? { defined_by: definedBy } : {}),
      schema_type,
      schema_summary,
    });
  }
  params.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return {
    instructions,
    instDetails,
    csrs,
    csrDetails,
    extensions,
    profiles,
    trapCauses,
    params,
  };
}
