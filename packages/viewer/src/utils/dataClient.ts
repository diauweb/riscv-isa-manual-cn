import { QueryClient, queryOptions } from "@tanstack/react-query";
import {
  DEMO_ANCHORS,
  DEMO_META_SHARDS,
  DEMO_PACKS,
  DEMO_SEARCH_ENTRIES,
  DEMO_SITE_INDEX,
  DEMO_STRUCTURES,
  DEMO_TOOLS_CATALOG,
  DEMO_TOOLS_CSRS,
  DEMO_TOOLS_INST_DETAILS,
  DEMO_TOOLS_NORMATIVE,
  DEMO_TREES,
} from "../demoData";
import type {
  AnchorIndex,
  ChapterStructure,
  ChapterUnitPack,
  ResolvedChapter,
  SearchEntry,
  SiteChapterEntry,
  SiteIndex,
  SiteTree,
  ToolsCatalog,
  ToolsCsrs,
  ToolsInstDetails,
  ToolsNormative,
  UnitMeta,
  UnitMetaShard,
} from "../types";

export class DataNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataNotFoundError";
  }
}

export const DATA_BASE_URL = (import.meta.env.VITE_DATA_URL || "./data").replace(/\/+$/, "");

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Infinity,
      gcTime: 30 * 60 * 1000,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      networkMode: "always",
    },
  },
});

let activeDataVersion: string | null = null;

/** Derives a deployment-scoped cache key from `SiteIndex` for unhashed JSON endpoints. */
export function siteDataVersion(
  index: Pick<SiteIndex, "generated_at" | "default_tree_hash">,
): string {
  return `${index.default_tree_hash}-${index.generated_at}`;
}

export function getActiveDataVersion(): string | null {
  return activeDataVersion;
}

export function setActiveDataVersion(version: string | null): void {
  if (activeDataVersion === version) return;
  activeDataVersion = version;
  // Invalidate only unhashed versioned query families; content-hashed bundles stay cached.
  queryClient.removeQueries({ queryKey: ["anchors"] });
  queryClient.removeQueries({ queryKey: ["anchorMap"] });
  queryClient.removeQueries({ queryKey: ["search"] });
  queryClient.removeQueries({ queryKey: ["meta"] });
  queryClient.removeQueries({ queryKey: ["unitMeta"] });
  queryClient.removeQueries({ queryKey: ["compareLineage"] });
  queryClient.removeQueries({ queryKey: ["tools"] });
}

export function resetDataClientCachesForTest(): void {
  queryClient.clear();
  activeDataVersion = null;
}

function resolvedVersionKey(demoMode: boolean, dataVersion?: string): string {
  return demoMode ? "demo" : (dataVersion ?? activeDataVersion ?? "");
}

function versionedUrl(relPath: string): string {
  const url = `${DATA_BASE_URL}/${relPath.replace(/^\/+/, "")}`;
  if (!activeDataVersion) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}v=${encodeURIComponent(activeDataVersion)}`;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = init ? await fetch(url, init) : await fetch(url);
  if (res.status === 404) {
    throw new DataNotFoundError(`Resource not found: ${url}`);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const text = await res.text();
  if (text.trimStart().startsWith("<")) {
    throw new DataNotFoundError(`HTML fallback returned instead of JSON for ${url}`);
  }
  return JSON.parse(text) as T;
}

export interface FetchSiteIndexOptions {
  /** Bypass browser and edge caches when recovering a stale open tab after deployment. */
  bustCache?: boolean;
}

export async function fetchSiteIndex(options: FetchSiteIndexOptions = {}): Promise<SiteIndex> {
  const base = `${DATA_BASE_URL}/index.json`;
  const url = options.bustCache
    ? `${base}${base.includes("?") ? "&" : "?"}_=${Date.now()}`
    : base;
  const index = await fetchJson<SiteIndex>(url, {
    cache: options.bustCache ? "reload" : "no-cache",
  });
  setActiveDataVersion(siteDataVersion(index));
  return index;
}

export function getDemoSiteIndex(): SiteIndex {
  return DEMO_SITE_INDEX;
}

export function siteTreeQueryOptions(treeHash: string, demoMode: boolean) {
  return queryOptions({
    queryKey: ["tree", demoMode ? "demo" : "live", treeHash] as const,
    queryFn: async (): Promise<SiteTree> => {
      if (demoMode) {
        const demo = DEMO_TREES[treeHash];
        if (!demo) {
          throw new DataNotFoundError(`Demo site tree not found: ${treeHash}`);
        }
        return demo;
      }
      return fetchJson<SiteTree>(`${DATA_BASE_URL}/trees/${treeHash}.json`);
    },
  });
}

export async function fetchSiteTree(
  treeHash: string,
  index: SiteIndex | null,
  demoMode: boolean,
): Promise<SiteTree> {
  if (index && treeHash === index.default_tree_hash) {
    return {
      tree_hash: index.default_tree_hash,
      volumes: index.default_volumes,
    };
  }
  return queryClient.fetchQuery(siteTreeQueryOptions(treeHash, demoMode));
}

export function chapterStructureQueryOptions(structHash: string, demoMode: boolean) {
  return queryOptions({
    queryKey: ["structure", demoMode ? "demo" : "live", structHash] as const,
    queryFn: async (): Promise<ChapterStructure> => {
      if (demoMode) {
        const demo = DEMO_STRUCTURES[structHash];
        if (!demo) {
          throw new DataNotFoundError(`Demo chapter structure not found: ${structHash}`);
        }
        return demo;
      }
      return fetchJson<ChapterStructure>(`${DATA_BASE_URL}/chapters/${structHash}.json`);
    },
  });
}

export async function fetchChapterStructure(
  structHash: string,
  demoMode: boolean,
): Promise<ChapterStructure> {
  return queryClient.fetchQuery(chapterStructureQueryOptions(structHash, demoMode));
}

export function chapterUnitPackQueryOptions(packHash: string, demoMode: boolean) {
  return queryOptions({
    queryKey: ["pack", demoMode ? "demo" : "live", packHash] as const,
    queryFn: async (): Promise<ChapterUnitPack> => {
      if (demoMode) {
        const demo = DEMO_PACKS[packHash];
        if (!demo) {
          throw new DataNotFoundError(`Demo chapter unit pack not found: ${packHash}`);
        }
        return demo;
      }
      return fetchJson<ChapterUnitPack>(`${DATA_BASE_URL}/packs/${packHash}.json`);
    },
  });
}

export async function fetchChapterUnitPack(
  packHash: string,
  demoMode: boolean,
): Promise<ChapterUnitPack> {
  return queryClient.fetchQuery(chapterUnitPackQueryOptions(packHash, demoMode));
}

export function resolveChapter(
  structure: ChapterStructure,
  pack: ChapterUnitPack,
): ResolvedChapter {
  let units = pack.units;
  const overrides = structure.unit_overrides;
  if (overrides && Object.keys(overrides).length > 0) {
    units = { ...pack.units };
    for (const [unitId, override] of Object.entries(overrides)) {
      const existing = units[unitId];
      if (!existing) continue;
      units[unitId] = {
        ...existing,
        en_html: override.en_html,
        ...(override.zh_html !== undefined ? { zh_html: override.zh_html } : {}),
      };
    }
  }
  return {
    struct_hash: structure.struct_hash,
    pack_hash: pack.pack_hash,
    volume_id: structure.volume_id,
    chapter_id: structure.chapter_id,
    sectname: structure.sectname,
    sectnum: structure.sectnum,
    title_en: structure.title_en,
    title_zh: structure.title_zh,
    title_unit_id: structure.title_unit_id,
    sections: structure.sections,
    units,
  };
}

export function resolvedChapterQueryOptions(
  entry: Pick<SiteChapterEntry, "struct_hash" | "pack_hash">,
  demoMode: boolean,
) {
  return queryOptions({
    queryKey: ["chapter", demoMode ? "demo" : "live", entry.struct_hash, entry.pack_hash] as const,
    queryFn: async (): Promise<ResolvedChapter> => {
      const [structure, pack] = await Promise.all([
        fetchChapterStructure(entry.struct_hash, demoMode),
        fetchChapterUnitPack(entry.pack_hash, demoMode),
      ]);
      return resolveChapter(structure, pack);
    },
  });
}

export async function fetchResolvedChapter(
  entry: SiteChapterEntry,
  demoMode: boolean,
): Promise<ResolvedChapter> {
  return queryClient.fetchQuery(resolvedChapterQueryOptions(entry, demoMode));
}

export function anchorIndexQueryOptions(demoMode: boolean, dataVersion?: string) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["anchors", demoMode ? "demo" : "live", versionKey] as const,
    queryFn: async (): Promise<AnchorIndex> => {
      if (demoMode) {
        return DEMO_ANCHORS;
      }
      return fetchJson<AnchorIndex>(versionedUrl("anchors.json"));
    },
  });
}

export async function fetchAnchorIndex(demoMode: boolean): Promise<AnchorIndex> {
  return queryClient.fetchQuery(anchorIndexQueryOptions(demoMode));
}

export function unitMetaShardQueryOptions(
  prefix: string,
  demoMode: boolean,
  dataVersion?: string,
) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["meta", demoMode ? "demo" : "live", versionKey, prefix] as const,
    queryFn: async (): Promise<UnitMetaShard | null> => {
      if (demoMode) {
        return DEMO_META_SHARDS[prefix] ?? null;
      }
      try {
        return await fetchJson<UnitMetaShard>(versionedUrl(`meta/${prefix}.json`));
      } catch (err) {
        if (err instanceof DataNotFoundError) {
          return null;
        }
        throw err;
      }
    },
  });
}

export async function fetchUnitMetaShard(
  prefix: string,
  demoMode: boolean,
): Promise<UnitMetaShard | null> {
  return queryClient.fetchQuery(unitMetaShardQueryOptions(prefix, demoMode));
}

export function unitMetaQueryOptions(
  unitId: string,
  demoMode: boolean,
  dataVersion?: string,
) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["unitMeta", demoMode ? "demo" : "live", versionKey, unitId] as const,
    queryFn: async (): Promise<UnitMeta | null> => {
      if (!unitId) return null;
      const prefix = unitId.slice(0, 2);
      const shard = await fetchUnitMetaShard(prefix, demoMode);
      return shard?.[unitId] ?? null;
    },
  });
}

export async function fetchUnitMeta(
  unitId: string,
  demoMode: boolean,
): Promise<UnitMeta | null> {
  const prefix = unitId.slice(0, 2);
  const shard = await fetchUnitMetaShard(prefix, demoMode);
  return shard?.[unitId] ?? null;
}

export function searchIndexQueryOptions(demoMode: boolean, dataVersion?: string) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["search", demoMode ? "demo" : "live", versionKey] as const,
    queryFn: async (): Promise<SearchEntry[]> => {
      if (demoMode) {
        return DEMO_SEARCH_ENTRIES;
      }
      return fetchJson<SearchEntry[]>(versionedUrl("search.json"));
    },
  });
}

export async function fetchSearchIndex(demoMode: boolean): Promise<SearchEntry[]> {
  return queryClient.fetchQuery(searchIndexQueryOptions(demoMode));
}

export function toolsCatalogQueryOptions(demoMode: boolean, dataVersion?: string) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["tools", "catalog", demoMode ? "demo" : "live", versionKey] as const,
    queryFn: async (): Promise<ToolsCatalog> => {
      if (demoMode) {
        return DEMO_TOOLS_CATALOG;
      }
      return fetchJson<ToolsCatalog>(versionedUrl("tools/catalog.json"));
    },
  });
}

export async function fetchToolsCatalog(demoMode: boolean): Promise<ToolsCatalog> {
  return queryClient.fetchQuery(toolsCatalogQueryOptions(demoMode));
}

export function toolsInstDetailsQueryOptions(demoMode: boolean, dataVersion?: string) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["tools", "instDetails", demoMode ? "demo" : "live", versionKey] as const,
    queryFn: async (): Promise<ToolsInstDetails> => {
      if (demoMode) {
        return DEMO_TOOLS_INST_DETAILS;
      }
      return fetchJson<ToolsInstDetails>(versionedUrl("tools/inst-details.json"));
    },
  });
}

export async function fetchToolsInstDetails(demoMode: boolean): Promise<ToolsInstDetails> {
  return queryClient.fetchQuery(toolsInstDetailsQueryOptions(demoMode));
}

export function toolsCsrsQueryOptions(demoMode: boolean, dataVersion?: string) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["tools", "csrs", demoMode ? "demo" : "live", versionKey] as const,
    queryFn: async (): Promise<ToolsCsrs> => {
      if (demoMode) {
        return DEMO_TOOLS_CSRS;
      }
      return fetchJson<ToolsCsrs>(versionedUrl("tools/csrs.json"));
    },
  });
}

export async function fetchToolsCsrs(demoMode: boolean): Promise<ToolsCsrs> {
  return queryClient.fetchQuery(toolsCsrsQueryOptions(demoMode));
}

export function toolsNormativeQueryOptions(demoMode: boolean, dataVersion?: string) {
  const versionKey = resolvedVersionKey(demoMode, dataVersion);
  return queryOptions({
    queryKey: ["tools", "normative", demoMode ? "demo" : "live", versionKey] as const,
    queryFn: async (): Promise<ToolsNormative> => {
      if (demoMode) {
        return DEMO_TOOLS_NORMATIVE;
      }
      return fetchJson<ToolsNormative>(versionedUrl("tools/normative.json"));
    },
  });
}

export async function fetchToolsNormative(demoMode: boolean): Promise<ToolsNormative> {
  return queryClient.fetchQuery(toolsNormativeQueryOptions(demoMode));
}
