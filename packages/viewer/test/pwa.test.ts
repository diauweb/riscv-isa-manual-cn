import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEMO_SITE_INDEX } from "../src/demoData";
import {
  DATA_CACHE_NAME,
  FONT_CACHE_NAME,
  clearAllOfflineCaches,
  collectSnapshotOfflineUrls,
  extractPackAssetUrls,
  formatCacheBytes,
  inspectOfflineCache,
  pruneOfflineCacheToSnapshot,
} from "../src/lib/pwa";
import { siteDataVersion } from "../src/utils/dataClient";
import { buildServiceWorkerScript, shouldPrecacheBundleFile } from "../vite.config";

class MockCache {
  readonly store = new Map<string, Response>();

  private keyOf(req: RequestInfo | URL): string {
    if (typeof req === "string") return req;
    if (req instanceof URL) return req.href;
    return req.url;
  }

  async match(
    req: RequestInfo | URL,
    options?: { ignoreSearch?: boolean },
  ): Promise<Response | undefined> {
    const target = this.keyOf(req);
    if (!options?.ignoreSearch) {
      const hit = this.store.get(target);
      return hit ? hit.clone() : undefined;
    }
    const targetPlain = target.split("?")[0];
    for (const [k, v] of this.store) {
      if (k.split("?")[0] === targetPlain) return v.clone();
    }
    return undefined;
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    this.store.set(this.keyOf(req), res.clone());
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.store.delete(this.keyOf(req));
  }

  async keys(): Promise<Request[]> {
    return [...this.store.keys()].map((url) => new Request(url));
  }
}

class MockCacheStorage {
  readonly buckets = new Map<string, MockCache>();

  async open(name: string): Promise<MockCache> {
    let bucket = this.buckets.get(name);
    if (!bucket) {
      bucket = new MockCache();
      this.buckets.set(name, bucket);
    }
    return bucket;
  }

  async keys(): Promise<string[]> {
    return [...this.buckets.keys()];
  }

  async delete(name: string): Promise<boolean> {
    return this.buckets.delete(name);
  }
}

function createSwHarness(options: {
  version: string;
  precacheUrls: string[];
  dataBaseUrl?: string;
  scope?: string;
  fetchImpl: (req: Request) => Promise<Response>;
}) {
  const caches = new MockCacheStorage();
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  let skipWaitingCalls = 0;
  let claimCalls = 0;

  const selfObj = {
    registration: {
      scope: options.scope ?? "https://example.com/manual/",
    },
    skipWaiting: async () => {
      skipWaitingCalls += 1;
    },
    clients: {
      claim: async () => {
        claimCalls += 1;
      },
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };

  const script = buildServiceWorkerScript({
    version: options.version,
    precacheUrls: options.precacheUrls,
    dataBaseUrl: options.dataBaseUrl ?? "./data",
  });

  const runner = new Function("self", "caches", "fetch", "URL", "Request", "Response", script);
  runner(
    selfObj,
    caches,
    (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request && !init ? input : new Request(input, init);
      return options.fetchImpl(req);
    },
    URL,
    Request,
    Response,
  );

  const dispatchLifecycle = async (type: "install" | "activate") => {
    const tasks: Promise<unknown>[] = [];
    for (const fn of listeners.get(type) ?? []) {
      fn({
        waitUntil: (p: Promise<unknown>) => tasks.push(p),
      });
    }
    await Promise.all(tasks);
  };

  const dispatchFetch = async (
    url: string,
    opts?: { method?: string; mode?: "navigate" | "cors" | "same-origin" },
  ): Promise<Response | null> => {
    const req = new Request(url, { method: opts?.method ?? "GET" });
    if (opts?.mode) {
      Object.defineProperty(req, "mode", { value: opts.mode });
    }
    let responded: Promise<Response> | null = null;
    for (const fn of listeners.get("fetch") ?? []) {
      fn({
        request: req,
        respondWith: (p: Promise<Response>) => {
          responded = p;
        },
      });
    }
    return responded ? await responded : null;
  };

  return {
    caches,
    get skipWaitingCalls() {
      return skipWaitingCalls;
    },
    get claimCalls() {
      return claimCalls;
    },
    dispatchLifecycle,
    dispatchFetch,
  };
}

describe("PWA manifest, icons, and bundle precache filtering", () => {
  it("ships valid manifest.webmanifest, index.html links, and non-empty PNG icons", () => {
    const viewerDir = join(import.meta.dir, "..");
    const publicDir = join(viewerDir, "public");
    const html = readFileSync(join(viewerDir, "index.html"), "utf8");
    expect(html).toContain('rel="manifest" href="./manifest.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png"');
    expect(html).toContain("lxgw-wenkai-lite-webfont@1.7.0/lxgwwenkailite-regular.min.css");
    expect(html).toContain("lxgw-wenkai-lite-webfont@1.7.0/lxgwwenkailite-bold.min.css");
    expect(html).not.toContain("lxgw-wenkai-screen-webfont");

    const css = readFileSync(join(viewerDir, "src", "index.css"), "utf8");
    expect(css).toContain('"LXGW WenKai Lite"');
    expect(css).toContain('"LxgwWenKai-Lite"');
    expect(css).not.toContain("Kaiti SC");
    expect(css).not.toContain("LXGW WenKai Screen");

    const manifestPath = join(publicDir, "manifest.webmanifest");
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      scope: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.icons.some((i) => i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);

    for (const file of [
      "apple-touch-icon.png",
      "pwa-192x192.png",
      "pwa-512x512.png",
      "pwa-maskable-512x512.png",
      "favicon.svg",
    ]) {
      const p = join(publicDir, file);
      expect(existsSync(p)).toBe(true);
      expect(statSync(p).size).toBeGreaterThan(200);
    }
  });

  it("precaches app shell bundles and .woff2 fonts while excluding data/ and legacy font formats", () => {
    expect(shouldPrecacheBundleFile("assets/index-abc123.js")).toBe(true);
    expect(shouldPrecacheBundleFile("assets/index-def456.css")).toBe(true);
    expect(shouldPrecacheBundleFile("assets/KaTeX_Main-Regular-xyz.woff2")).toBe(true);
    expect(shouldPrecacheBundleFile("assets/KaTeX_Main-Regular-xyz.ttf")).toBe(false);
    expect(shouldPrecacheBundleFile("assets/KaTeX_Main-Regular-xyz.woff")).toBe(false);
    expect(shouldPrecacheBundleFile("assets/index-abc123.js.map")).toBe(false);
    expect(shouldPrecacheBundleFile("data/index.json")).toBe(false);
    expect(shouldPrecacheBundleFile("data/packs/deadbeef.json")).toBe(false);
    expect(shouldPrecacheBundleFile("sw.js")).toBe(false);
  });

  it("collects snapshot offline URLs and extracts referenced asset paths from chapter packs", () => {
    const snap = DEMO_SITE_INDEX.snapshots[DEMO_SITE_INDEX.snapshots.length - 1]!;
    const urls = collectSnapshotOfflineUrls(
      DEMO_SITE_INDEX,
      snap,
      DEMO_SITE_INDEX.default_volumes,
      "./data",
    );
    const ver = encodeURIComponent(siteDataVersion(DEMO_SITE_INDEX));
    expect(urls).toContain(`./data/anchors.json?v=${ver}`);
    expect(urls).toContain(`./data/search.json?v=${ver}`);
    expect(urls).toContain(`./data/tools/catalog.json?v=${ver}`);
    expect(urls).toContain(`./data/tools/inst-details.json?v=${ver}`);
    expect(urls).toContain(`./data/tools/csrs.json?v=${ver}`);
    expect(urls).toContain(`./data/tools/normative.json?v=${ver}`);
    expect(urls.some((u) => u.startsWith("./data/chapters/"))).toBe(true);
    expect(urls.some((u) => u.startsWith("./data/packs/"))).toBe(true);

    const assets = extractPackAssetUrls(
      '{"en_html":"<img src=\\"./data/assets/fig-a1b2.svg\\"><img src=\\"./data/assets/fig-a1b2.svg\\"><img src=\\"./data/assets/diag_2.png\\">"}',
      "./data",
    );
    expect(assets).toEqual(["./data/assets/fig-a1b2.svg", "./data/assets/diag_2.png"]);
  });
});

describe("Service Worker offline & deployment cache semantics", () => {
  it("precaches shell, serves offline navigation & index.json fallback, caches immutable packs, and prunes superseded ?v= search indices", async () => {
    let online = true;
    let indexPayload = { rev: 1 };
    const networkHits: string[] = [];

    const sw = createSwHarness({
      version: "build001",
      precacheUrls: ["./", "./manifest.webmanifest", "./assets/app-1.js"],
      scope: "https://example.com/manual/",
      fetchImpl: async (req) => {
        networkHits.push(req.url);
        if (!online) throw new TypeError("Failed to fetch (offline)");

        if (req.url === "https://example.com/manual/") {
          return new Response("<!doctype html><title>App</title>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        if (req.url === "https://example.com/manual/manifest.webmanifest") {
          return new Response("{}", {
            status: 200,
            headers: { "Content-Type": "application/manifest+json" },
          });
        }
        if (req.url === "https://example.com/manual/assets/app-1.js") {
          return new Response("console.log(1)", {
            status: 200,
            headers: { "Content-Type": "application/javascript" },
          });
        }
        if (req.url.startsWith("https://example.com/manual/data/index.json")) {
          return new Response(JSON.stringify(indexPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (req.url === "https://example.com/manual/data/packs/aa11.json") {
          return new Response('{"pack_hash":"aa11"}', {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (req.url.startsWith("https://example.com/manual/data/search.json?v=")) {
          const v = new URL(req.url).searchParams.get("v");
          return new Response(JSON.stringify([{ v }]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (req.url.startsWith("https://cdn.jsdelivr.net/npm/lxgw-wenkai-lite-webfont@1.7.0/")) {
          return new Response("woff2-bytes", {
            status: 200,
            headers: { "Content-Type": "font/woff2" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    // Seed an older shell cache to verify activate cleanup
    await (await sw.caches.open("riscv-cn-shell-old000")).put(
      "https://example.com/manual/old.js",
      new Response("old"),
    );

    await sw.dispatchLifecycle("install");
    expect(sw.skipWaitingCalls).toBe(1);

    await sw.dispatchLifecycle("activate");
    expect(sw.claimCalls).toBe(1);
    expect(await sw.caches.keys()).toEqual(["riscv-cn-shell-build001"]);

    networkHits.length = 0;

    // 1. Precached JS asset is served from SHELL_CACHE with zero network calls
    const jsRes = await sw.dispatchFetch("https://example.com/manual/assets/app-1.js");
    expect(await jsRes?.text()).toBe("console.log(1)");
    expect(networkHits).toHaveLength(0);

    // 2. index.json is network-first when online (including ?_= cache-busting)
    const idxRes1 = await sw.dispatchFetch("https://example.com/manual/data/index.json");
    expect(await idxRes1?.json()).toEqual({ rev: 1 });
    indexPayload = { rev: 2 };
    const idxRes2 = await sw.dispatchFetch("https://example.com/manual/data/index.json?_=999");
    expect(await idxRes2?.json()).toEqual({ rev: 2 });

    // 3. Content-addressed pack is fetched once and then served cache-first
    const pack1 = await sw.dispatchFetch("https://example.com/manual/data/packs/aa11.json");
    expect(await pack1?.json()).toEqual({ pack_hash: "aa11" });
    const hitsBeforeSecondPack = networkHits.length;
    const pack2 = await sw.dispatchFetch("https://example.com/manual/data/packs/aa11.json");
    expect(await pack2?.json()).toEqual({ pack_hash: "aa11" });
    expect(networkHits.length).toBe(hitsBeforeSecondPack);

    // 4. Versioned search.json prunes superseded versions
    await sw.dispatchFetch("https://example.com/manual/data/search.json?v=v1");
    await sw.dispatchFetch("https://example.com/manual/data/search.json?v=v2");
    const dataCache = await sw.caches.open("riscv-cn-data-v1");
    expect(await dataCache.match("https://example.com/manual/data/search.json?v=v1")).toBeUndefined();
    expect(await dataCache.match("https://example.com/manual/data/search.json?v=v2")).toBeDefined();

    // 4b. LXGW WenKai Lite webfont assets are cached cache-first in FONT_CACHE_NAME
    const fontUrl =
      "https://cdn.jsdelivr.net/npm/lxgw-wenkai-lite-webfont@1.7.0/files/lxgwwenkailite-regular-subset-119.woff2";
    const fontRes1 = await sw.dispatchFetch(fontUrl);
    expect(await fontRes1?.text()).toBe("woff2-bytes");
    const hitsBeforeSecondFont = networkHits.length;
    const fontRes2 = await sw.dispatchFetch(fontUrl);
    expect(await fontRes2?.text()).toBe("woff2-bytes");
    expect(networkHits.length).toBe(hitsBeforeSecondFont);

    // 5. Go completely offline: navigation, index.json, pack, search.json, and webfont all succeed!
    online = false;
    const navOffline = await sw.dispatchFetch("https://example.com/manual/", { mode: "navigate" });
    expect(await navOffline?.text()).toContain("<title>App</title>");

    const idxOffline = await sw.dispatchFetch("https://example.com/manual/data/index.json");
    expect(await idxOffline?.json()).toEqual({ rev: 2 });

    const packOffline = await sw.dispatchFetch("https://example.com/manual/data/packs/aa11.json");
    expect(await packOffline?.json()).toEqual({ pack_hash: "aa11" });

    const searchOffline = await sw.dispatchFetch("https://example.com/manual/data/search.json?v=v2");
    expect(await searchOffline?.json()).toEqual([{ v: "v2" }]);

    const fontOffline = await sw.dispatchFetch(fontUrl);
    expect(await fontOffline?.text()).toBe("woff2-bytes");
  });
});

describe("offline cache inspection, per-snapshot pruning, and clearing", () => {
  it("formats cache byte counts readably", () => {
    expect(formatCacheBytes(0)).toBe("0 B");
    expect(formatCacheBytes(512)).toBe("512 B");
    expect(formatCacheBytes(2048)).toBe("2.0 KB");
    expect(formatCacheBytes(25 * 1024)).toBe("25 KB");
    expect(formatCacheBytes(26.4 * 1024 * 1024)).toBe("26.4 MB");
  });

  it("ignores bare auto-seeded index.json, prunes non-current snapshot entries & orphaned assets, and clears data/font caches", async () => {
    const storage = new MockCacheStorage();
    const baseHref = "https://example.com/manual/";
    const targetRelUrls = [
      "./data/chapters/chap_cur.json",
      "./data/packs/pack_cur.json",
      "./data/anchors.json?v=cur",
      "./data/search.json?v=cur",
    ];

    const dataCache = await storage.open(DATA_CACHE_NAME);
    const fontCache = await storage.open(FONT_CACHE_NAME);
    const shellCache = await storage.open("riscv-cn-shell-keep");

    await shellCache.put("https://example.com/manual/", new Response("<html></html>"));
    await fontCache.put(
      "https://cdn.jsdelivr.net/npm/lxgw-wenkai-lite-webfont@1.7.0/files/lxgwwenkailite-regular-subset-119.woff2",
      new Response("fontdata"),
    );

    // Only index.json seeded -> treated as empty user cache (0 B, hasContent=false)
    await dataCache.put("https://example.com/manual/data/index.json", new Response('{"ok":1}'));
    const bareStats = await inspectOfflineCache({
      targetRelUrls,
      baseHref,
      dataBaseUrl: "./data",
      cacheStorage: storage as unknown as CacheStorage,
    });
    expect(bareStats.hasContent).toBe(false);
    expect(bareStats.totalBytes).toBe(0);

    // Populate current snapshot + kept asset + older snapshot + orphaned asset + meta shard
    await dataCache.put("https://example.com/manual/data/chapters/chap_cur.json", new Response("1234567890"));
    await dataCache.put(
      "https://example.com/manual/data/packs/pack_cur.json",
      new Response('{"html":"<img src=\\"./data/assets/keep.svg\\">"}'),
    );
    await dataCache.put("https://example.com/manual/data/assets/keep.svg", new Response("<svg/>"));
    await dataCache.put("https://example.com/manual/data/anchors.json?v=cur", new Response("{}"));
    await dataCache.put("https://example.com/manual/data/search.json?v=cur", new Response("[]"));

    const oldPackBody = "x".repeat(200);
    const oldMetaBody = "m".repeat(100);
    await dataCache.put("https://example.com/manual/data/packs/pack_old.json", new Response(oldPackBody));
    await dataCache.put("https://example.com/manual/data/meta/3a.json?v=cur", new Response(oldMetaBody));
    await dataCache.put("https://example.com/manual/data/assets/orphan.svg", new Response("<svg id='old'/>"));

    const fullStats = await inspectOfflineCache({
      targetRelUrls,
      baseHref,
      dataBaseUrl: "./data",
      cacheStorage: storage as unknown as CacheStorage,
    });
    expect(fullStats.hasContent).toBe(true);
    expect(fullStats.currentHits).toBe(4);
    expect(fullStats.currentTotal).toBe(4);
    expect(fullStats.otherBytes).toBe(300);
    expect(fullStats.totalBytes).toBeGreaterThan(fullStats.otherBytes);

    // Prune to current snapshot: keeps index + current URLs + keep.svg, drops pack_old, meta, and orphan.svg
    const removed = await pruneOfflineCacheToSnapshot({
      targetRelUrls,
      baseHref,
      dataBaseUrl: "./data",
      cacheStorage: storage as unknown as CacheStorage,
    });
    expect(removed).toBe(3);
    expect(await dataCache.match("https://example.com/manual/data/assets/keep.svg")).toBeDefined();
    expect(await dataCache.match("https://example.com/manual/data/assets/orphan.svg")).toBeUndefined();
    expect(await dataCache.match("https://example.com/manual/data/packs/pack_old.json")).toBeUndefined();

    const prunedStats = await inspectOfflineCache({
      targetRelUrls,
      baseHref,
      dataBaseUrl: "./data",
      cacheStorage: storage as unknown as CacheStorage,
    });
    expect(prunedStats.otherBytes).toBe(0);
    expect(prunedStats.currentHits).toBe(4);

    // Clear all offline caches: wipes data + font caches, preserves shell cache
    await clearAllOfflineCaches(storage as unknown as CacheStorage);
    expect(await storage.keys()).toEqual(["riscv-cn-shell-keep"]);
  });
});
