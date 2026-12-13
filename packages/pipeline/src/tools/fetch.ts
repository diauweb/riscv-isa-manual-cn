import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type {
  DataRepoToolsDebugMeta,
  DataRepoToolsUdbMeta,
  ToolsSourceMode,
} from "@riscv-cn/schema";
import {
  DEFAULT_UDB_FALLBACK_URL,
  TOOLS_SOURCE_AUTO,
  TOOLS_SOURCE_FIXTURE,
  isRemoteGitOrHttpUrl,
} from "../config.ts";
import { vlog, warn } from "../log.ts";

export const UDB_RELEASES_API_URL =
  "https://api.github.com/repos/riscv/riscv-unified-db/releases?per_page=10";

const DISCOVER_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 25_000;
const USER_AGENT = "riscv-isa-manual-cn";
const RESOLVED_SPEC_ASSET_RE = /^resolved_spec.*\.(?:tar\.gz|tgz)$/i;

function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 12);
}

function sha256HexBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function inferUdbRef(source: string): string {
  const lower = source.trim().toLowerCase();
  if (lower === TOOLS_SOURCE_FIXTURE) return "fixture";
  if (lower === TOOLS_SOURCE_AUTO) return "auto";
  const cleaned = source.replace(/\/+$/, "").replace(/\.(?:tar\.gz|tgz)$/i, "");
  const m = cleaned.match(/v\d+\.\d+\.\d+[A-Za-z0-9.-]*/);
  if (m) return m[0];
  const base = cleaned.split("/").pop();
  return base || "custom";
}

export function inferDebugRef(source: string): string {
  if (source.trim().toLowerCase() === TOOLS_SOURCE_FIXTURE) return "fixture";
  const m = source.match(/riscv-debug-spec\/([^/]+)\//);
  if (m?.[1]) return m[1];
  return "custom";
}

export interface ToolsFetchCacheState {
  udb?: Record<
    string,
    {
      etag?: string;
      asset_digest?: string;
      release_tag?: string;
    }
  >;
  debug_spec?: Record<
    string,
    {
      core_etag?: string;
      dm_etag?: string;
    }
  >;
}

function fetchStatePath(cacheDir: string): string {
  return join(cacheDir, "fetch-state.json");
}

export function readToolsFetchState(cacheDir: string): ToolsFetchCacheState {
  const p = fetchStatePath(cacheDir);
  if (!existsSync(p)) return {};
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as ToolsFetchCacheState)
      : {};
  } catch {
    return {};
  }
}

function writeToolsFetchState(cacheDir: string, state: ToolsFetchCacheState): void {
  mkdirSync(cacheDir, { recursive: true });
  const p = fetchStatePath(cacheDir);
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, p);
}

function updateUdbFetchState(
  cacheDir: string,
  url: string,
  patch: { etag?: string; asset_digest?: string; release_tag?: string },
): void {
  const state = readToolsFetchState(cacheDir);
  const udb = { ...(state.udb ?? {}) };
  const prev = udb[url] ?? {};
  udb[url] = {
    ...(patch.etag ?? prev.etag ? { etag: patch.etag ?? prev.etag } : {}),
    ...(patch.asset_digest ?? prev.asset_digest
      ? { asset_digest: patch.asset_digest ?? prev.asset_digest }
      : {}),
    ...(patch.release_tag ?? prev.release_tag
      ? { release_tag: patch.release_tag ?? prev.release_tag }
      : {}),
  };
  writeToolsFetchState(cacheDir, { ...state, udb });
}

function updateDebugFetchState(
  cacheDir: string,
  baseUrl: string,
  patch: { core_etag?: string; dm_etag?: string },
): void {
  const state = readToolsFetchState(cacheDir);
  const debugSpec = { ...(state.debug_spec ?? {}) };
  const prev = debugSpec[baseUrl] ?? {};
  debugSpec[baseUrl] = {
    ...(patch.core_etag ?? prev.core_etag ? { core_etag: patch.core_etag ?? prev.core_etag } : {}),
    ...(patch.dm_etag ?? prev.dm_etag ? { dm_etag: patch.dm_etag ?? prev.dm_etag } : {}),
  };
  writeToolsFetchState(cacheDir, { ...state, debug_spec: debugSpec });
}

export interface DiscoveredUdbRelease {
  releaseTag: string;
  downloadUrl: string;
  assetDigest?: string;
}

/**
 * Queries the GitHub Releases API for `riscv/riscv-unified-db` and selects the newest
 * release (including prereleases) containing a `resolved_spec*.tar.gz` / `.tgz` asset.
 * Returns `null` (with `vlog(1, ...)`) if offline, rate-limited, or no asset matches.
 */
export async function discoverLatestUdbRelease(
  env: Record<string, string | undefined> = process.env,
): Promise<DiscoveredUdbRelease | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVER_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": USER_AGENT,
    };
    const token = env.GITHUB_TOKEN?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(UDB_RELEASES_API_URL, {
      headers,
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      vlog(
        1,
        `tools: GitHub Releases API returned HTTP ${res.status} ${res.statusText}; falling back from auto discovery`,
      );
      return null;
    }

    const data: unknown = await res.json();
    if (!Array.isArray(data)) {
      vlog(1, "tools: GitHub Releases API returned non-array payload; falling back from auto discovery");
      return null;
    }

    for (const rel of data) {
      if (typeof rel !== "object" || rel === null) continue;
      const rec = rel as Record<string, unknown>;
      if (rec.draft === true) continue;
      const tagName = typeof rec.tag_name === "string" ? rec.tag_name.trim() : "";
      const assets = Array.isArray(rec.assets) ? rec.assets : [];
      for (const asset of assets) {
        if (typeof asset !== "object" || asset === null) continue;
        const a = asset as Record<string, unknown>;
        const name = typeof a.name === "string" ? a.name.trim() : "";
        const url =
          typeof a.browser_download_url === "string" ? a.browser_download_url.trim() : "";
        if (!name || !url || !RESOLVED_SPEC_ASSET_RE.test(name)) continue;
        const digest =
          typeof a.digest === "string" && a.digest.trim().length > 0 ? a.digest.trim() : undefined;
        return {
          releaseTag: tagName || inferUdbRef(url),
          downloadUrl: url,
          ...(digest ? { assetDigest: digest } : {}),
        };
      }
    }

    vlog(1, "tools: no resolved_spec tarball found in recent UDB releases; falling back from auto discovery");
    return null;
  } catch (err) {
    vlog(
      1,
      `tools: UDB release discovery failed (${err instanceof Error ? err.message : String(err)}); falling back from auto discovery`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface ConditionalFetchResult {
  notModified: boolean;
  bytes?: Uint8Array;
  etag?: string;
}

async function fetchConditionalWithTimeout(
  url: string,
  ifNoneMatch?: string,
): Promise<ConditionalFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
    };
    if (ifNoneMatch) {
      headers["If-None-Match"] = ifNoneMatch;
    }
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
      redirect: "follow",
    });
    const etag = res.headers.get("etag")?.trim() || undefined;
    if (res.status === 304) {
      return { notModified: true, etag: etag ?? ifNoneMatch };
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return {
      notModified: false,
      bytes: new Uint8Array(await res.arrayBuffer()),
      ...(etag ? { etag } : {}),
    };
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

export interface SyncFetchUdbOptions {
  source: string;
  cacheDir: string;
  existingMeta?: DataRepoToolsUdbMeta;
  existingSourceMode?: ToolsSourceMode;
}

export type SyncUdbFetchResult =
  | { status: "fixture" }
  | {
      status: "unchanged";
      ref: string;
      source: string;
      releaseTag?: string;
      assetDigest?: string;
      etag?: string;
    }
  | {
      status: "fetched";
      specDir: string;
      ref: string;
      source: string;
      releaseTag?: string;
      assetDigest?: string;
      etag?: string;
    }
  | {
      status: "error";
      message: string;
      fallback?: {
        specDir: string;
        ref: string;
        source: string;
        releaseTag?: string;
        assetDigest?: string;
        etag?: string;
      };
    };

/**
 * Resolves and conditionally fetches `UDB_SOURCE` (`auto` | URL | local dir | local `.tar.gz` | `fixture`)
 * for `syncToolsDataRepo`, supporting fast `asset.digest` and `If-None-Match` (`304`) checks.
 */
export async function syncFetchUdb(options: SyncFetchUdbOptions): Promise<SyncUdbFetchResult> {
  const trimmed = options.source.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === TOOLS_SOURCE_FIXTURE) {
    return { status: "fixture" };
  }

  // Local directory or local .tar.gz
  if (lower !== TOOLS_SOURCE_AUTO && !isRemoteGitOrHttpUrl(trimmed)) {
    if (!existsSync(trimmed)) {
      return { status: "error", message: `UDB_SOURCE path not found (${trimmed})` };
    }
    try {
      const st = statSync(trimmed);
      const ref = inferUdbRef(trimmed);
      const localLabel = `local:${basename(trimmed) || "udb"}`;
      if (st.isDirectory()) {
        return { status: "fetched", specDir: trimmed, ref, source: localLabel };
      }
      const bytes = new Uint8Array(readFileSync(trimmed));
      const digest = `sha256:${sha256HexBytes(bytes)}`;
      const extractDir = join(options.cacheDir, `udb-${shortHash(`${trimmed}:${digest}`)}`);
      if (!existsSync(join(extractDir, "inst"))) {
        mkdirSync(options.cacheDir, { recursive: true });
        extractTarGz(trimmed, extractDir);
      }
      return {
        status: "fetched",
        specDir: extractDir,
        ref,
        source: localLabel,
        assetDigest: digest,
      };
    } catch (err) {
      return {
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // Remote URL or "auto"
  const existingLiveMeta =
    options.existingSourceMode === "live" ? options.existingMeta : undefined;

  let downloadUrl: string;
  let releaseTag: string | undefined;
  let discoveredDigest: string | undefined;

  if (lower === TOOLS_SOURCE_AUTO) {
    const discovered = await discoverLatestUdbRelease();
    if (discovered) {
      downloadUrl = discovered.downloadUrl;
      releaseTag = discovered.releaseTag;
      discoveredDigest = discovered.assetDigest;
    } else if (existingLiveMeta && isRemoteGitOrHttpUrl(existingLiveMeta.source)) {
      // Never downgrade an already-synced live release to v0.1.0a0 on transient API errors/rate-limits
      downloadUrl = existingLiveMeta.source;
      releaseTag = existingLiveMeta.release_tag;
      vlog(1, `tools: keeping existing UDB URL ${downloadUrl} after auto discovery fallback`);
    } else {
      downloadUrl = DEFAULT_UDB_FALLBACK_URL;
      releaseTag = inferUdbRef(DEFAULT_UDB_FALLBACK_URL);
      vlog(1, `tools: falling back to default UDB URL ${downloadUrl}`);
    }
  } else {
    downloadUrl = trimmed;
  }

  const ref = releaseTag || inferUdbRef(downloadUrl);
  const extractDir = join(options.cacheDir, `udb-${shortHash(downloadUrl)}`);
  const archivePath = `${extractDir}.tar.gz`;
  const state = readToolsFetchState(options.cacheDir);
  const cachedEntry = state.udb?.[downloadUrl];
  const hasCachedExtract = existsSync(join(extractDir, "inst"));
  const sameExistingUrl = Boolean(existingLiveMeta && existingLiveMeta.source === downloadUrl);

  // Fast skip 1: asset_digest matches existing <dataDir>/tools/meta.json
  if (
    discoveredDigest &&
    sameExistingUrl &&
    existingLiveMeta!.asset_digest &&
    existingLiveMeta!.asset_digest.toLowerCase() === discoveredDigest.toLowerCase()
  ) {
    vlog(1, `tools: UDB ${ref} asset_digest unchanged (${discoveredDigest})`);
    return {
      status: "unchanged",
      ref,
      source: downloadUrl,
      ...(releaseTag ? { releaseTag } : {}),
      assetDigest: discoveredDigest,
      ...(existingLiveMeta!.etag ? { etag: existingLiveMeta!.etag } : {}),
    };
  }

  // Fast skip 2: initial sync without <dataDir>/tools/, but .work/tools-cache already has matching asset_digest
  if (
    discoveredDigest &&
    !sameExistingUrl &&
    hasCachedExtract &&
    cachedEntry?.asset_digest &&
    cachedEntry.asset_digest.toLowerCase() === discoveredDigest.toLowerCase()
  ) {
    vlog(1, `tools: using cached UDB ${ref} matching asset_digest (${discoveredDigest})`);
    return {
      status: "fetched",
      specDir: extractDir,
      ref,
      source: downloadUrl,
      ...(releaseTag ? { releaseTag } : {}),
      assetDigest: discoveredDigest,
      ...(cachedEntry.etag ? { etag: cachedEntry.etag } : {}),
    };
  }

  const knownEtag =
    sameExistingUrl && existingLiveMeta!.etag
      ? existingLiveMeta!.etag
      : hasCachedExtract
        ? cachedEntry?.etag
        : undefined;

  try {
    const res = await fetchConditionalWithTimeout(downloadUrl, knownEtag);
    if (res.notModified) {
      updateUdbFetchState(options.cacheDir, downloadUrl, {
        etag: res.etag ?? knownEtag,
        asset_digest: discoveredDigest,
        release_tag: releaseTag,
      });
      if (sameExistingUrl) {
        vlog(1, `tools: UDB ${ref} returned 304 Not Modified`);
        return {
          status: "unchanged",
          ref,
          source: downloadUrl,
          ...(releaseTag ?? existingLiveMeta!.release_tag
            ? { releaseTag: releaseTag ?? existingLiveMeta!.release_tag }
            : {}),
          ...(discoveredDigest ?? existingLiveMeta!.asset_digest
            ? { assetDigest: discoveredDigest ?? existingLiveMeta!.asset_digest }
            : {}),
          ...(res.etag ?? knownEtag ? { etag: res.etag ?? knownEtag } : {}),
        };
      }
      if (hasCachedExtract) {
        vlog(1, `tools: cached UDB ${ref} validated via 304 Not Modified`);
        return {
          status: "fetched",
          specDir: extractDir,
          ref,
          source: downloadUrl,
          ...(releaseTag ? { releaseTag } : {}),
          ...(discoveredDigest ?? cachedEntry?.asset_digest
            ? { assetDigest: discoveredDigest ?? cachedEntry?.asset_digest }
            : {}),
          ...(res.etag ?? knownEtag ? { etag: res.etag ?? knownEtag } : {}),
        };
      }
    }

    const bytes =
      res.bytes ?? (await fetchConditionalWithTimeout(downloadUrl, undefined)).bytes!;
    const computedDigest = `sha256:${sha256HexBytes(bytes)}`;
    if (
      discoveredDigest &&
      discoveredDigest.toLowerCase().startsWith("sha256:") &&
      discoveredDigest.toLowerCase() !== computedDigest
    ) {
      throw new Error(
        `UDB asset digest mismatch for ${downloadUrl}: expected ${discoveredDigest}, got ${computedDigest}`,
      );
    }

    const finalDigest = discoveredDigest ?? computedDigest;
    mkdirSync(options.cacheDir, { recursive: true });
    const tmpArchive = `${archivePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmpArchive, bytes);
    renameSync(tmpArchive, archivePath);
    extractTarGz(archivePath, extractDir);

    updateUdbFetchState(options.cacheDir, downloadUrl, {
      etag: res.etag,
      asset_digest: finalDigest,
      release_tag: releaseTag,
    });

    return {
      status: "fetched",
      specDir: extractDir,
      ref,
      source: downloadUrl,
      ...(releaseTag ? { releaseTag } : {}),
      assetDigest: finalDigest,
      ...(res.etag ? { etag: res.etag } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!existingLiveMeta && (hasCachedExtract || existsSync(archivePath))) {
      try {
        if (!hasCachedExtract && existsSync(archivePath)) {
          extractTarGz(archivePath, extractDir);
        }
        const archiveDigest = existsSync(archivePath)
          ? `sha256:${sha256HexBytes(new Uint8Array(readFileSync(archivePath)))}`
          : cachedEntry?.asset_digest;
        return {
          status: "error",
          message,
          fallback: {
            specDir: extractDir,
            ref,
            source: downloadUrl,
            ...(releaseTag ?? cachedEntry?.release_tag
              ? { releaseTag: releaseTag ?? cachedEntry?.release_tag }
              : {}),
            ...(archiveDigest ? { assetDigest: archiveDigest } : {}),
            ...(cachedEntry?.etag ? { etag: cachedEntry.etag } : {}),
          },
        };
      } catch {
        // Ignore corrupt local cache fallback
      }
    }
    return { status: "error", message };
  }
}

export interface SyncFetchDebugSpecOptions {
  source: string;
  cacheDir: string;
  existingMeta?: DataRepoToolsDebugMeta;
  existingSourceMode?: ToolsSourceMode;
}

export type SyncDebugFetchResult =
  | { status: "fixture" }
  | {
      status: "unchanged";
      ref: string;
      source: string;
      coreEtag?: string;
      dmEtag?: string;
    }
  | {
      status: "fetched";
      ref: string;
      source: string;
      coreXml?: string;
      dmXml?: string;
      coreUnchanged?: boolean;
      dmUnchanged?: boolean;
      coreEtag?: string;
      dmEtag?: string;
    }
  | {
      status: "error";
      message: string;
      fallback?: {
        ref: string;
        source: string;
        coreXml?: string;
        dmXml?: string;
        coreEtag?: string;
        dmEtag?: string;
      };
    };

/**
 * Resolves and conditionally fetches `DEBUG_SPEC_SOURCE` (base URL | local XML dir | `fixture`)
 * for `syncToolsDataRepo`, supporting `If-None-Match` (`304`) on `core_registers.xml` and `dm_registers.xml`.
 */
export async function syncFetchDebugSpec(
  options: SyncFetchDebugSpecOptions,
): Promise<SyncDebugFetchResult> {
  const trimmed = options.source.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed.toLowerCase() === TOOLS_SOURCE_FIXTURE) {
    return { status: "fixture" };
  }

  const ref = inferDebugRef(trimmed);

  if (!isRemoteGitOrHttpUrl(trimmed)) {
    const corePath = join(trimmed, "core_registers.xml");
    const dmPath = join(trimmed, "dm_registers.xml");
    if (!existsSync(corePath) && !existsSync(dmPath)) {
      return {
        status: "error",
        message: `DEBUG_SPEC_SOURCE XML files not found in ${trimmed}`,
      };
    }
    return {
      status: "fetched",
      ref,
      source: `local:${basename(trimmed) || "debug-xml"}`,
      ...(existsSync(corePath) ? { coreXml: readFileSync(corePath, "utf8") } : {}),
      ...(existsSync(dmPath) ? { dmXml: readFileSync(dmPath, "utf8") } : {}),
    };
  }

  const existingLiveMeta =
    options.existingSourceMode === "live" ? options.existingMeta : undefined;
  const sameExistingUrl = Boolean(existingLiveMeta && existingLiveMeta.source === trimmed);

  const dir = join(options.cacheDir, `debug-${shortHash(trimmed)}`);
  const corePath = join(dir, "core_registers.xml");
  const dmPath = join(dir, "dm_registers.xml");
  const hasCachedXml = existsSync(corePath) && existsSync(dmPath);
  const state = readToolsFetchState(options.cacheDir);
  const cachedEntry = state.debug_spec?.[trimmed];

  const knownCoreEtag =
    sameExistingUrl && existingLiveMeta!.core_etag
      ? existingLiveMeta!.core_etag
      : hasCachedXml
        ? cachedEntry?.core_etag
        : undefined;
  const knownDmEtag =
    sameExistingUrl && existingLiveMeta!.dm_etag
      ? existingLiveMeta!.dm_etag
      : hasCachedXml
        ? cachedEntry?.dm_etag
        : undefined;

  try {
    const [coreRes, dmRes] = await Promise.all([
      fetchConditionalWithTimeout(`${trimmed}/core_registers.xml`, knownCoreEtag),
      fetchConditionalWithTimeout(`${trimmed}/dm_registers.xml`, knownDmEtag),
    ]);

    const coreEtag = coreRes.etag ?? knownCoreEtag;
    const dmEtag = dmRes.etag ?? knownDmEtag;

    if (coreRes.notModified && dmRes.notModified) {
      updateDebugFetchState(options.cacheDir, trimmed, {
        core_etag: coreEtag,
        dm_etag: dmEtag,
      });
      if (sameExistingUrl) {
        vlog(1, "tools: Debug Spec XML returned 304 Not Modified");
        return {
          status: "unchanged",
          ref,
          source: trimmed,
          ...(coreEtag ? { coreEtag } : {}),
          ...(dmEtag ? { dmEtag } : {}),
        };
      }
      if (hasCachedXml) {
        vlog(1, "tools: cached Debug Spec XML validated via 304 Not Modified");
        return {
          status: "fetched",
          ref,
          source: trimmed,
          coreXml: readFileSync(corePath, "utf8"),
          dmXml: readFileSync(dmPath, "utf8"),
          ...(coreEtag ? { coreEtag } : {}),
          ...(dmEtag ? { dmEtag } : {}),
        };
      }
    }

    mkdirSync(dir, { recursive: true });
    let coreXml: string | undefined;
    let dmXml: string | undefined;
    let coreUnchanged = false;
    let dmUnchanged = false;

    if (coreRes.notModified) {
      if (existsSync(corePath)) {
        coreXml = readFileSync(corePath, "utf8");
      } else {
        coreUnchanged = true;
      }
    } else if (coreRes.bytes) {
      coreXml = Buffer.from(coreRes.bytes).toString("utf8");
      writeFileSync(corePath, coreXml, "utf8");
    }

    if (dmRes.notModified) {
      if (existsSync(dmPath)) {
        dmXml = readFileSync(dmPath, "utf8");
      } else {
        dmUnchanged = true;
      }
    } else if (dmRes.bytes) {
      dmXml = Buffer.from(dmRes.bytes).toString("utf8");
      writeFileSync(dmPath, dmXml, "utf8");
    }

    updateDebugFetchState(options.cacheDir, trimmed, {
      core_etag: coreEtag,
      dm_etag: dmEtag,
    });

    return {
      status: "fetched",
      ref,
      source: trimmed,
      ...(coreXml !== undefined ? { coreXml } : {}),
      ...(dmXml !== undefined ? { dmXml } : {}),
      ...(coreUnchanged ? { coreUnchanged: true } : {}),
      ...(dmUnchanged ? { dmUnchanged: true } : {}),
      ...(coreEtag ? { coreEtag } : {}),
      ...(dmEtag ? { dmEtag } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!existingLiveMeta && hasCachedXml) {
      return {
        status: "error",
        message,
        fallback: {
          ref,
          source: trimmed,
          coreXml: readFileSync(corePath, "utf8"),
          dmXml: readFileSync(dmPath, "utf8"),
          ...(cachedEntry?.core_etag ? { coreEtag: cachedEntry.core_etag } : {}),
          ...(cachedEntry?.dm_etag ? { dmEtag: cachedEntry.dm_etag } : {}),
        },
      };
    }
    return { status: "error", message };
  }
}

export interface ResolvedUdbSource {
  mode: "live" | "fixture";
  ref: string;
  specDir?: string;
}

/**
 * Strictly offline local-filesystem resolver for `buildToolsData` when `<dataDir>/tools/`
 * is absent: parses explicit local directories or local `.tar.gz` archives, and uses
 * built-in fixture data for `fixture`, `auto`, or remote URLs (never makes HTTP requests).
 */
export function resolveLocalUdbSource(source: string, cacheDir: string): ResolvedUdbSource {
  const trimmed = source.trim();
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    lower === TOOLS_SOURCE_FIXTURE ||
    lower === TOOLS_SOURCE_AUTO ||
    isRemoteGitOrHttpUrl(trimmed)
  ) {
    return { mode: "fixture", ref: "fixture" };
  }
  if (!existsSync(trimmed)) {
    warn(`tools: UDB_SOURCE path not found (${trimmed}); falling back to fixture data`);
    return { mode: "fixture", ref: "fixture" };
  }
  const ref = inferUdbRef(trimmed);
  const st = statSync(trimmed);
  if (st.isDirectory()) {
    return { mode: "live", ref, specDir: trimmed };
  }
  const extractDir = join(cacheDir, `udb-${shortHash(`${trimmed}:${st.size}:${st.mtimeMs}`)}`);
  if (!existsSync(join(extractDir, "inst"))) {
    mkdirSync(cacheDir, { recursive: true });
    extractTarGz(trimmed, extractDir);
  }
  return { mode: "live", ref, specDir: extractDir };
}

export interface ResolvedDebugSpecSource {
  mode: "live" | "fixture";
  ref: string;
  coreXml?: string;
  dmXml?: string;
}

/**
 * Strictly offline local-filesystem resolver for `buildToolsData` when `<dataDir>/tools/`
 * is absent: reads local XML directories and uses built-in fixture data for `fixture`,
 * `auto`, or remote URLs (never makes HTTP requests).
 */
export function resolveLocalDebugSpecSource(source: string): ResolvedDebugSpecSource {
  const trimmed = source.trim().replace(/\/+$/, "");
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    lower === TOOLS_SOURCE_FIXTURE ||
    lower === TOOLS_SOURCE_AUTO ||
    isRemoteGitOrHttpUrl(trimmed)
  ) {
    return { mode: "fixture", ref: "fixture" };
  }
  const corePath = join(trimmed, "core_registers.xml");
  const dmPath = join(trimmed, "dm_registers.xml");
  if (!existsSync(corePath) && !existsSync(dmPath)) {
    warn(`tools: DEBUG_SPEC_SOURCE XML files not found in ${trimmed}; falling back to fixture data`);
    return { mode: "fixture", ref: "fixture" };
  }
  return {
    mode: "live",
    ref: inferDebugRef(trimmed),
    ...(existsSync(corePath) ? { coreXml: readFileSync(corePath, "utf8") } : {}),
    ...(existsSync(dmPath) ? { dmXml: readFileSync(dmPath, "utf8") } : {}),
  };
}

/**
 * Resolves `UDB_SOURCE` (`auto` | `fixture` | local dir | local `.tar.gz` | remote `.tar.gz` URL),
 * caching extracted tarballs under `${cacheDir}/udb-<hash>/`.
 * Falls back gracefully to `{ mode: "fixture" }` when offline without cache.
 */
export async function resolveUdbSource(
  source: string,
  cacheDir: string,
): Promise<ResolvedUdbSource> {
  const trimmed = source.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === TOOLS_SOURCE_FIXTURE) {
    return { mode: "fixture", ref: "fixture" };
  }

  if (lower !== TOOLS_SOURCE_AUTO && !isRemoteGitOrHttpUrl(trimmed)) {
    return resolveLocalUdbSource(trimmed, cacheDir);
  }

  let targetUrl = trimmed;
  let ref = inferUdbRef(trimmed);
  if (lower === TOOLS_SOURCE_AUTO) {
    const discovered = await discoverLatestUdbRelease();
    targetUrl = discovered?.downloadUrl ?? DEFAULT_UDB_FALLBACK_URL;
    ref = discovered?.releaseTag ?? inferUdbRef(targetUrl);
  }

  const extractDir = join(cacheDir, `udb-${shortHash(targetUrl)}`);
  const archivePath = `${extractDir}.tar.gz`;
  if (existsSync(join(extractDir, "inst"))) {
    vlog(1, `tools: using cached UDB spec at ${extractDir}`);
    return { mode: "live", ref, specDir: extractDir };
  }

  try {
    mkdirSync(cacheDir, { recursive: true });
    if (!existsSync(archivePath)) {
      vlog(1, `tools: downloading UDB resolved_spec from ${targetUrl}`);
      const res = await fetchConditionalWithTimeout(targetUrl);
      const tmpArchive = `${archivePath}.tmp-${process.pid}`;
      writeFileSync(tmpArchive, res.bytes!);
      renameSync(tmpArchive, archivePath);
    }
    extractTarGz(archivePath, extractDir);
    return { mode: "live", ref, specDir: extractDir };
  } catch (err) {
    warn(
      `tools: unable to fetch UDB spec from ${targetUrl} (${err instanceof Error ? err.message : String(err)}); falling back to fixture data`,
    );
    return { mode: "fixture", ref: "fixture" };
  }
}

/**
 * Resolves `DEBUG_SPEC_SOURCE` (`fixture` | local XML dir | remote base URL),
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

  if (!isRemoteGitOrHttpUrl(trimmed)) {
    return resolveLocalDebugSpecSource(trimmed);
  }

  const ref = inferDebugRef(trimmed);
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
    const [coreRes, dmRes] = await Promise.all([
      fetchConditionalWithTimeout(`${trimmed}/core_registers.xml`),
      fetchConditionalWithTimeout(`${trimmed}/dm_registers.xml`),
    ]);
    const coreXml = Buffer.from(coreRes.bytes!).toString("utf8");
    const dmXml = Buffer.from(dmRes.bytes!).toString("utf8");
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
