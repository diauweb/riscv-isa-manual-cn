import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SiteIndex, SiteSnapshot, SiteVolume } from "../types";
import { DATA_BASE_URL, siteDataVersion } from "../utils/dataClient";

export const DATA_CACHE_NAME = "riscv-cn-data-v1";
export const FONT_CACHE_NAME = "riscv-cn-fonts-v1";

export function formatCacheBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let listenersInitialized = false;
const installSubscribers = new Set<() => void>();

function notifyInstallSubscribers(): void {
  for (const fn of installSubscribers) fn();
}

function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

/**
 * Captures `beforeinstallprompt` early (before lazy popovers mount) and registers
 * the production Service Worker without blocking initial paint.
 */
export function initPwa(): void {
  if (typeof window === "undefined" || listenersInitialized) return;
  listenersInitialized = true;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    notifyInstallSubscribers();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    notifyInstallSubscribers();
  });

  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  const base = (import.meta.env.BASE_URL || "./").replace(/\/?$/, "/");
  const swUrl = `${base}sw.js`;
  let lastUpdateCheck = Date.now();

  const register = () => {
    navigator.serviceWorker
      .register(swUrl, { scope: base })
      .then((reg) => {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState !== "visible") return;
          const now = Date.now();
          if (now - lastUpdateCheck < 30 * 60_000) return;
          lastUpdateCheck = now;
          void reg.update().catch(() => {});
        });
      })
      .catch(() => {
        // Ignore SW registration failure (e.g. restricted webview or file://)
      });
  };

  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

/**
 * Seeds `index.json` into `DATA_CACHE_NAME` so even if the user goes offline right
 * after the very first visit (before SW controlled the initial `fetchSiteIndex`),
 * offline cold start still has the site index.
 */
export async function seedOfflineIndex(index: SiteIndex): Promise<void> {
  if (typeof window === "undefined" || typeof caches === "undefined") return;
  try {
    const cache = await caches.open(DATA_CACHE_NAME);
    const url = new URL(`${DATA_BASE_URL}/index.json`, window.location.href).href;
    await cache.put(
      url,
      new Response(JSON.stringify(index), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  } catch {
    // CacheStorage unavailable (insecure context or private mode quota)
  }
}

/** Collects all chapter, pack, tree, anchor, and search URLs for a snapshot. */
export function collectSnapshotOfflineUrls(
  index: SiteIndex,
  snapshot: SiteSnapshot,
  volumes: SiteVolume[],
  dataBaseUrl: string = DATA_BASE_URL,
): string[] {
  const base = dataBaseUrl.replace(/\/+$/, "");
  const ver = encodeURIComponent(siteDataVersion(index));
  const urls = new Set<string>();

  if (snapshot.tree_hash !== index.default_tree_hash) {
    urls.add(`${base}/trees/${snapshot.tree_hash}.json`);
  }
  for (const vol of volumes) {
    for (const ch of vol.chapters) {
      urls.add(`${base}/chapters/${ch.struct_hash}.json`);
      urls.add(`${base}/packs/${ch.pack_hash}.json`);
    }
  }

  const versioned = (rel: string) => `${base}/${rel}${ base.includes("?") ? "&" : "?" }v=${ver}`;
  urls.add(versioned("anchors.json"));
  urls.add(versioned("search.json"));
  urls.add(versioned("tools/catalog.json"));
  urls.add(versioned("tools/inst-details.json"));
  urls.add(versioned("tools/csrs.json"));
  urls.add(versioned("tools/normative.json"));
  return [...urls];
}

/** Extracts diagram/image asset URLs referenced inside a serialized ChapterUnitPack. */
export function extractPackAssetUrls(
  packJsonText: string,
  dataBaseUrl: string = DATA_BASE_URL,
): string[] {
  const base = dataBaseUrl.replace(/\/+$/, "");
  const found = new Set<string>();
  const re = /\.\/data\/assets\/([A-Za-z0-9._-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(packJsonText)) !== null) {
    if (m[1]) found.add(`${base}/assets/${m[1]}`);
  }
  return [...found];
}

export function usePwaInstall() {
  const [, bump] = useState(0);
  const [isStandalone, setIsStandalone] = useState(isStandaloneDisplay);

  useEffect(() => {
    const onChange = () => {
      setIsStandalone(isStandaloneDisplay());
      bump((n) => n + 1);
    };
    installSubscribers.add(onChange);
    const mq = window.matchMedia("(display-mode: standalone)");
    mq.addEventListener("change", onChange);
    return () => {
      installSubscribers.delete(onChange);
      mq.removeEventListener("change", onChange);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<boolean> => {
    const promptEvent = deferredInstallPrompt;
    if (!promptEvent) return false;
    deferredInstallPrompt = null;
    notifyInstallSubscribers();
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      return choice.outcome === "accepted";
    } catch {
      return false;
    }
  }, []);

  return {
    canInstall: Boolean(deferredInstallPrompt) && !isStandalone,
    isStandalone,
    promptInstall,
  };
}

export type OfflineCacheStatus =
  | "unsupported"
  | "checking"
  | "idle"
  | "caching"
  | "cached"
  | "error";

export interface OfflineCacheStats {
  /** Total bytes stored in `DATA_CACHE_NAME` (0 when no chapters/indices beyond bare `index.json` are cached). */
  totalBytes: number;
  /** Bytes belonging to snapshots/shards outside the currently selected snapshot. */
  otherBytes: number;
  /** Whether there is any clearable offline content cached. */
  hasContent: boolean;
  /** Number of current-snapshot URLs already present in cache. */
  currentHits: number;
  /** Total core URLs required by the current snapshot. */
  currentTotal: number;
}

const EMPTY_STATS: OfflineCacheStats = {
  totalBytes: 0,
  otherBytes: 0,
  hasContent: false,
  currentHits: 0,
  currentTotal: 0,
};

async function responseSizeBytes(res: Response): Promise<number> {
  const headerLen = res.headers.get("content-length");
  if (headerLen) {
    const parsed = Number(headerLen);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return (await res.blob()).size;
}

export async function inspectOfflineCache(options: {
  targetRelUrls: string[];
  baseHref?: string;
  dataBaseUrl?: string;
  cacheStorage?: CacheStorage;
}): Promise<OfflineCacheStats> {
  const storage = options.cacheStorage ?? caches;
  const baseHref = options.baseHref ?? window.location.href;
  const base = (options.dataBaseUrl ?? DATA_BASE_URL).replace(/\/+$/, "");
  const bucketNames = await storage.keys();
  if (!bucketNames.includes(DATA_CACHE_NAME)) {
    return { ...EMPTY_STATS, currentTotal: options.targetRelUrls.length };
  }

  const cache = await storage.open(DATA_CACHE_NAME);
  const requests = await cache.keys();
  if (requests.length === 0) {
    return { ...EMPTY_STATS, currentTotal: options.targetRelUrls.length };
  }

  const indexUrl = new URL(`${base}/index.json`, baseHref).href;
  const assetsPrefix = new URL(`${base}/assets/`, baseHref).href;
  const keepCoreSet = new Set(
    options.targetRelUrls.map((u) => new URL(u, baseHref).href),
  );

  let indexBytes = 0;
  let contentBytes = 0;
  let contentCount = 0;
  let otherBytes = 0;
  let currentHits = 0;

  await Promise.all(
    requests.map(async (req) => {
      const res = await cache.match(req);
      if (!res) return;
      const size = await responseSizeBytes(res);
      if (req.url === indexUrl) {
        indexBytes += size;
        return;
      }
      contentCount += 1;
      contentBytes += size;
      if (keepCoreSet.has(req.url)) {
        currentHits += 1;
      } else if (!req.url.startsWith(assetsPrefix)) {
        otherBytes += size;
      }
    }),
  );

  const hasContent = contentCount > 0;
  return {
    totalBytes: hasContent ? contentBytes + indexBytes : 0,
    otherBytes,
    hasContent,
    currentHits,
    currentTotal: keepCoreSet.size,
  };
}

/**
 * Deletes cached trees, chapters, packs, versioned shards, and unreferenced assets
 * that do not belong to the given snapshot's `targetRelUrls`.
 */
export async function pruneOfflineCacheToSnapshot(options: {
  targetRelUrls: string[];
  baseHref?: string;
  dataBaseUrl?: string;
  cacheStorage?: CacheStorage;
}): Promise<number> {
  const storage = options.cacheStorage ?? caches;
  const baseHref = options.baseHref ?? window.location.href;
  const dataBase = options.dataBaseUrl ?? DATA_BASE_URL;
  const base = dataBase.replace(/\/+$/, "");
  const bucketNames = await storage.keys();
  if (!bucketNames.includes(DATA_CACHE_NAME)) return 0;

  const cache = await storage.open(DATA_CACHE_NAME);
  const indexUrl = new URL(`${base}/index.json`, baseHref).href;
  const keepUrls = new Set<string>([indexUrl]);

  for (const rel of options.targetRelUrls) {
    const abs = new URL(rel, baseHref).href;
    keepUrls.add(abs);
    if (rel.includes("/packs/")) {
      const matched = await cache.match(abs);
      if (matched) {
        const text = await matched.text();
        for (const assetRel of extractPackAssetUrls(text, dataBase)) {
          keepUrls.add(new URL(assetRel, baseHref).href);
        }
      }
    }
  }

  const requests = await cache.keys();
  let removed = 0;
  await Promise.all(
    requests.map(async (req) => {
      if (!keepUrls.has(req.url)) {
        if (await cache.delete(req)) removed += 1;
      }
    }),
  );
  return removed;
}

/** Clears offline data & webfont caches while preserving app shell and `localStorage` settings. */
export async function clearAllOfflineCaches(
  cacheStorage?: CacheStorage,
): Promise<void> {
  const storage = cacheStorage ?? caches;
  await Promise.all([
    storage.delete(DATA_CACHE_NAME),
    storage.delete(FONT_CACHE_NAME),
  ]);
}

export function useOfflineSnapshot(
  index: SiteIndex | null,
  snapshot: SiteSnapshot | undefined,
  volumes: SiteVolume[],
  demoMode: boolean,
) {
  const supported =
    typeof window !== "undefined" && typeof caches !== "undefined" && !demoMode;

  const targetUrls = useMemo(() => {
    if (!supported || !index || !snapshot || volumes.length === 0) return [];
    return collectSnapshotOfflineUrls(index, snapshot, volumes);
  }, [supported, index, snapshot, volumes]);

  const [status, setStatus] = useState<OfflineCacheStatus>(
    supported ? "checking" : "unsupported",
  );
  const [progress, setProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [stats, setStats] = useState<OfflineCacheStats>(EMPTY_STATS);
  const [busyAction, setBusyAction] = useState<"pruning" | "clearing" | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refreshStats = useCallback(async () => {
    if (!supported || targetUrls.length === 0) return null;
    const inspected = await inspectOfflineCache({ targetRelUrls: targetUrls });
    setStats(inspected);
    setProgress({ done: inspected.currentHits, total: inspected.currentTotal });
    setStatus(
      inspected.currentTotal > 0 && inspected.currentHits === inspected.currentTotal
        ? "cached"
        : "idle",
    );
    return inspected;
  }, [supported, targetUrls]);

  useEffect(() => {
    if (!supported) {
      setStatus("unsupported");
      setStats(EMPTY_STATS);
      return;
    }
    if (targetUrls.length === 0) {
      setStatus("checking");
      return;
    }
    let cancelled = false;
    setStatus("checking");
    inspectOfflineCache({ targetRelUrls: targetUrls })
      .then((inspected) => {
        if (cancelled) return;
        setStats(inspected);
        setProgress({ done: inspected.currentHits, total: inspected.currentTotal });
        setStatus(
          inspected.currentTotal > 0 && inspected.currentHits === inspected.currentTotal
            ? "cached"
            : "idle",
        );
      })
      .catch(() => {
        if (!cancelled) setStatus("unsupported");
      });
    return () => {
      cancelled = true;
    };
  }, [supported, targetUrls]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const cancelDownload = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    void refreshStats();
  }, [refreshStats]);

  const download = useCallback(async () => {
    if (!supported || !index || targetUrls.length === 0 || status === "caching") return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setStatus("caching");
    try {
      await seedOfflineIndex(index);
      const cache = await caches.open(DATA_CACHE_NAME);
      const queue = [...targetUrls];
      const queuedSet = new Set(queue);
      let done = 0;
      setProgress({ done: 0, total: queue.length });

      const CONCURRENCY = 4;
      const worker = async () => {
        while (!ac.signal.aborted) {
          const relUrl = queue.shift();
          if (!relUrl) break;
          const absUrl = new URL(relUrl, window.location.href).href;
          let res = await cache.match(absUrl);
          const isPack = relUrl.includes("/packs/");
          if (!res) {
            const fetched = await fetch(absUrl, { signal: ac.signal });
            if (!fetched.ok) {
              throw new Error(`HTTP ${fetched.status}`);
            }
            await cache.put(absUrl, fetched.clone());
            res = fetched;
          }
          if (isPack) {
            const text = await res.text();
            for (const assetRel of extractPackAssetUrls(text)) {
              if (!queuedSet.has(assetRel)) {
                queuedSet.add(assetRel);
                queue.push(assetRel);
              }
            }
          }
          done += 1;
          if (!ac.signal.aborted) {
            setProgress({ done, total: queuedSet.size });
          }
        }
      };

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      if (!ac.signal.aborted) {
        await refreshStats();
      }
    } catch {
      if (!ac.signal.aborted) {
        const latest = await inspectOfflineCache({ targetRelUrls: targetUrls }).catch(
          () => null,
        );
        if (latest) setStats(latest);
        setStatus("error");
      }
    }
  }, [supported, index, targetUrls, status, refreshStats]);

  const pruneOthers = useCallback(async () => {
    if (!supported || busyAction || status === "caching") return;
    setBusyAction("pruning");
    try {
      await pruneOfflineCacheToSnapshot({ targetRelUrls: targetUrls });
      await refreshStats();
    } finally {
      setBusyAction(null);
    }
  }, [supported, busyAction, status, targetUrls, refreshStats]);

  const clearAll = useCallback(async () => {
    if (!supported || busyAction) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setBusyAction("clearing");
    try {
      await clearAllOfflineCaches();
      setStats({ ...EMPTY_STATS, currentTotal: targetUrls.length });
      setProgress({ done: 0, total: targetUrls.length });
      setStatus("idle");
    } finally {
      setBusyAction(null);
    }
  }, [supported, busyAction, targetUrls.length]);

  return {
    supported,
    status,
    progress,
    stats,
    busyAction,
    download,
    cancelDownload,
    pruneOthers,
    clearAll,
  };
}
