import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS_SOURCE_FIXTURE, isRemoteGitOrHttpUrl } from "../config.ts";
import { vlog, warn } from "../log.ts";

const FETCH_TIMEOUT_MS = 25_000;

function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 12);
}

function inferUdbRef(source: string): string {
  if (source.toLowerCase() === TOOLS_SOURCE_FIXTURE) return "fixture";
  const cleaned = source.replace(/\/+$/, "").replace(/\.(?:tar\.gz|tgz)$/i, "");
  const m = cleaned.match(/v\d+\.\d+\.\d+[A-Za-z0-9-]*/);
  if (m) return m[0];
  const base = cleaned.split("/").pop();
  return base || "custom";
}

function inferDebugRef(source: string): string {
  if (source.toLowerCase() === TOOLS_SOURCE_FIXTURE) return "fixture";
  const m = source.match(/riscv-debug-spec\/([^/]+)\//);
  if (m?.[1]) return m[1];
  return "custom";
}

async function fetchBufferWithTimeout(url: string): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: "follow" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

function extractTarGz(archivePath: string, destDir: string): void {
  const tmpDir = `${destDir}.tmp-${process.pid}-${Date.now()}`;
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });
  try {
    const res = Bun.spawnSync(["tar", "-xzf", archivePath, "-C", tmpDir], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) {
      throw new Error(`tar -xzf failed: ${res.stderr.toString("utf8").trim()}`);
    }
    rmSync(destDir, { recursive: true, force: true });
    renameSync(tmpDir, destDir);
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

export interface ResolvedUdbSource {
  mode: "live" | "fixture";
  ref: string;
  specDir?: string;
}

/**
 * Resolves `UDB_SOURCE` (fixture | local dir | local `.tar.gz` | remote `.tar.gz` URL),
 * caching extracted tarballs under `${cacheDir}/udb-<hash>/`.
 * Falls back gracefully to `{ mode: "fixture" }` when offline without cache.
 */
export async function resolveUdbSource(
  source: string,
  cacheDir: string,
): Promise<ResolvedUdbSource> {
  const trimmed = source.trim();
  if (!trimmed || trimmed.toLowerCase() === TOOLS_SOURCE_FIXTURE) {
    return { mode: "fixture", ref: "fixture" };
  }

  const ref = inferUdbRef(trimmed);

  if (!isRemoteGitOrHttpUrl(trimmed)) {
    if (!existsSync(trimmed)) {
      warn(`tools: UDB_SOURCE path not found (${trimmed}); falling back to fixture data`);
      return { mode: "fixture", ref: "fixture" };
    }
    const st = statSync(trimmed);
    if (st.isDirectory()) {
      return { mode: "live", ref, specDir: trimmed };
    }
    // Local .tar.gz file
    const extractDir = join(cacheDir, `udb-${shortHash(`${trimmed}:${st.size}:${st.mtimeMs}`)}`);
    if (!existsSync(join(extractDir, "inst"))) {
      mkdirSync(cacheDir, { recursive: true });
      extractTarGz(trimmed, extractDir);
    }
    return { mode: "live", ref, specDir: extractDir };
  }

  const extractDir = join(cacheDir, `udb-${shortHash(trimmed)}`);
  const archivePath = `${extractDir}.tar.gz`;
  if (existsSync(join(extractDir, "inst"))) {
    vlog(1, `tools: using cached UDB spec at ${extractDir}`);
    return { mode: "live", ref, specDir: extractDir };
  }

  try {
    mkdirSync(cacheDir, { recursive: true });
    if (!existsSync(archivePath)) {
      vlog(1, `tools: downloading UDB resolved_spec from ${trimmed}`);
      const bytes = await fetchBufferWithTimeout(trimmed);
      const tmpArchive = `${archivePath}.tmp-${process.pid}`;
      writeFileSync(tmpArchive, bytes);
      renameSync(tmpArchive, archivePath);
    }
    extractTarGz(archivePath, extractDir);
    return { mode: "live", ref, specDir: extractDir };
  } catch (err) {
    warn(
      `tools: unable to fetch UDB spec from ${trimmed} (${err instanceof Error ? err.message : String(err)}); falling back to fixture data`,
    );
    return { mode: "fixture", ref: "fixture" };
  }
}

export interface ResolvedDebugSpecSource {
  mode: "live" | "fixture";
  ref: string;
  coreXml?: string;
  dmXml?: string;
}

/**
 * Resolves `DEBUG_SPEC_SOURCE` (fixture | local XML dir | remote base URL),
 * caching `core_registers.xml` and `dm_registers.xml` under `${cacheDir}/debug-<hash>/`.
 * Falls back gracefully to `{ mode: "fixture" }` when offline without cache.
 */
export async function resolveDebugSpecSource(
  source: string,
  cacheDir: string,
): Promise<ResolvedDebugSpecSource> {
  const trimmed = source.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed.toLowerCase() === TOOLS_SOURCE_FIXTURE) {
    return { mode: "fixture", ref: "fixture" };
  }

  const ref = inferDebugRef(trimmed);

  if (!isRemoteGitOrHttpUrl(trimmed)) {
    const corePath = join(trimmed, "core_registers.xml");
    const dmPath = join(trimmed, "dm_registers.xml");
    if (!existsSync(corePath) && !existsSync(dmPath)) {
      warn(`tools: DEBUG_SPEC_SOURCE XML files not found in ${trimmed}; falling back to fixture data`);
      return { mode: "fixture", ref: "fixture" };
    }
    return {
      mode: "live",
      ref,
      ...(existsSync(corePath) ? { coreXml: readFileSync(corePath, "utf8") } : {}),
      ...(existsSync(dmPath) ? { dmXml: readFileSync(dmPath, "utf8") } : {}),
    };
  }

  const dir = join(cacheDir, `debug-${shortHash(trimmed)}`);
  const corePath = join(dir, "core_registers.xml");
  const dmPath = join(dir, "dm_registers.xml");

  if (existsSync(corePath) && existsSync(dmPath)) {
    vlog(1, `tools: using cached Debug Spec XML at ${dir}`);
    return {
      mode: "live",
      ref,
      coreXml: readFileSync(corePath, "utf8"),
      dmXml: readFileSync(dmPath, "utf8"),
    };
  }

  try {
    mkdirSync(dir, { recursive: true });
    vlog(1, `tools: downloading Debug Spec XML from ${trimmed}`);
    const [coreBytes, dmBytes] = await Promise.all([
      fetchBufferWithTimeout(`${trimmed}/core_registers.xml`),
      fetchBufferWithTimeout(`${trimmed}/dm_registers.xml`),
    ]);
    const coreXml = Buffer.from(coreBytes).toString("utf8");
    const dmXml = Buffer.from(dmBytes).toString("utf8");
    writeFileSync(corePath, coreXml, "utf8");
    writeFileSync(dmPath, dmXml, "utf8");
    return { mode: "live", ref, coreXml, dmXml };
  } catch (err) {
    warn(
      `tools: unable to fetch Debug Spec XML from ${trimmed} (${err instanceof Error ? err.message : String(err)}); falling back to fixture data`,
    );
    return { mode: "fixture", ref: "fixture" };
  }
}
