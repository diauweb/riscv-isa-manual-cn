import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SiteIndex, SiteSnapshot, SiteVolume } from "../types";
import { DATA_BASE_URL, siteDataVersion } from "../utils/dataClient";

export const DATA_CACHE_NAME = "riscv-cn-data-v1";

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

export type OfflineCacheStatus = "unsupported" | "checking" | "idle" | "caching" | "cached" | "error";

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
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!supported) {
      setStatus("unsupported");
      return;
    }
    if (targetUrls.length === 0) {
      setStatus("checking");
      return;
    }
    let cancelled = false;
    setStatus("checking");
    caches
      .open(DATA_CACHE_NAME)
      .then(async (cache) => {
        const checks = await Promise.all(
          targetUrls.map((u) => cache.match(new URL(u, window.location.href).href)),
        );
        if (cancelled) return;
        const hits = checks.filter(Boolean).length;
        setProgress({ done: hits, total: targetUrls.length });
        setStatus(hits === targetUrls.length ? "cached" : "idle");
      })
      .catch(() => {
        if (!cancelled) setStatus("unsupported");
      });
    return () => {
      cancelled = true;
    };
  }, [supported, targetUrls]);

  useEffect(() => () => abortRef.current?.abort(), []);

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
        setStatus("cached");
      }
    } catch {
      if (!ac.signal.aborted) {
        setStatus("error");
      }
    }
  }, [supported, index, targetUrls, status]);

  return {
    supported,
    status,
    progress,
    download,
  };
}
