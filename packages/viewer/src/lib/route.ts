import { useCallback, useEffect, useState } from "react";
import type { VolumeId } from "../types";

/**
 * Hash-based routes, so every view is shareable and works on GitHub Pages
 * without an SPA fallback:
 *
 *   #/                                   home (book overview)
 *   #/<volume>/<chapter>                 read a chapter
 *   #/reference[/<section>[/<entry>]]    current architecture reference
 *   #/rules                              manual's normative index
 *   #/tools/<tool>                       legacy shared links
 *
 * Optional query parameters (after `?` inside the hash):
 *   v        manual snapshot ref, never selects a historical UDB
 *   cmp      base snapshot ref; present = compare mode (`v` is the target)
 *   at       anchor / section id / `u-<unit id prefix>` to scroll to
 *   q        index filter, decoder input or ISA draft
 *   reg      CSR / Debug register name or hex address
 *   val      register hex value
 *   xlen     register width ("32" | "64")
 *   march    ISA `-march` string
 *   profile  selected Profile name(s)
 *   target   scope the reference to a Profile's mandatory extensions
 *   vol      normative rules volume filter
 *   ch       normative rules chapter filter
 */
export type Page = "home" | "chapter" | "tools" | "reference" | "rules";
export type ToolTab = "inst" | "csr" | "isa" | "normative";
export const REFERENCE_SECTIONS = {
  extensions: "扩展",
  instructions: "指令",
  registers: "寄存器",
  traps: "异常与中断",
  profiles: "Profiles",
  parameters: "实现参数",
  configuration: "架构配置",
} as const;
export type ReferenceSection = keyof typeof REFERENCE_SECTIONS;

export interface Route {
  page: Page;
  volume?: VolumeId;
  chapter?: string;
  tool?: ToolTab;
  section?: ReferenceSection;
  entry?: string;
  target?: string;
  ext?: string;
  filter?: string;
  v?: string;
  cmp?: string;
  at?: string;
  q?: string;
  reg?: string;
  val?: string;
  xlen?: "32" | "64";
  march?: string;
  profile?: string;
  vol?: string;
  ch?: string;
}

const VOLUMES: VolumeId[] = ["unpriv", "priv", "profiles", "debug"];
const TOOL_TABS: ToolTab[] = ["inst", "csr", "isa", "normative"];

function enc(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ":");
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  const qIdx = raw.indexOf("?");
  const path = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const query = new URLSearchParams(qIdx >= 0 ? raw.slice(qIdx + 1) : "");
  const segs = path
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  const common = {
    v: query.get("v") || undefined,
    cmp: query.get("cmp") || undefined,
    at: query.get("at") || undefined,
  };

  if (segs[0] === "rules") {
    return {
      page: "rules",
      v: common.v,
      vol: query.get("vol") || undefined,
      ch: query.get("ch") || undefined,
      q: query.get("q") || undefined,
    };
  }

  if (segs[0] === "reference" || segs[0] === "tools") {
    const rawTool = segs[1];
    const rawXlen = query.get("xlen");
    const xlen = rawXlen === "32" || rawXlen === "64" ? rawXlen : undefined;
    if (segs[0] === "reference") {
      const section = Object.hasOwn(REFERENCE_SECTIONS, rawTool) ? rawTool as ReferenceSection : undefined;
      return {
        page: "reference", section, entry: section ? segs[2] : undefined,
        v: common.v, at: common.at, xlen,
        march: query.get("march") || undefined,
        target: query.get("target") || undefined,
        q: query.get("q") ?? undefined,
        val: query.get("val") || undefined,
        profile: query.get("profile") || undefined,
        ext: query.get("ext") || undefined,
        filter: query.get("filter") || undefined,
      };
    }
    const tool = rawTool && TOOL_TABS.includes(rawTool as ToolTab) ? (rawTool as ToolTab) : undefined;
    return {
      page: "tools",
      tool,
      ...common,
      q: query.get("q") || undefined,
      reg: query.get("reg") || undefined,
      val: query.get("val") || undefined,
      xlen,
      march: query.get("march") || undefined,
      profile: query.get("profile") || undefined,
      vol: query.get("vol") || undefined,
      ch: query.get("ch") || undefined,
    };
  }

  if (segs.length >= 1 && VOLUMES.includes(segs[0] as VolumeId)) {
    return {
      page: "chapter",
      volume: segs[0] as VolumeId,
      chapter: segs[1],
      ...common,
    };
  }
  return { page: "home", ...common };
}

export function formatHash(route: Route): string {
  let path = "/";
  if (route.page === "chapter" && route.volume) {
    path = `/${route.volume}${route.chapter ? `/${enc(route.chapter)}` : ""}`;
  } else if (route.page === "tools") {
    path = `/tools${route.tool ? `/${enc(route.tool)}` : ""}`;
  } else if (route.page === "reference") {
    path = "/reference";
    if (route.section) {
      path += `/${route.section}`;
      if (route.entry) path += `/${enc(route.entry)}`;
    }
  } else if (route.page === "rules") {
    path = "/rules";
  }
  const q = new URLSearchParams();
  if (route.v) q.set("v", route.v);
  if (route.page === "chapter" && route.cmp) q.set("cmp", route.cmp);
  if (route.at) q.set("at", route.at);
  if (route.page === "tools" || route.page === "reference" || route.page === "rules") {
    if (route.q !== undefined) q.set("q", route.q);
  }
  if (route.page === "tools" || route.page === "reference") {
    if (route.page === "tools" && route.reg) q.set("reg", route.reg);
    if (route.val) q.set("val", route.val);
    if (route.xlen) q.set("xlen", route.xlen);
    if (route.march) q.set("march", route.march);
    if (route.profile) q.set("profile", route.profile);
  }
  if (route.page === "reference") {
    if (route.target) q.set("target", route.target);
    if (route.ext) q.set("ext", route.ext);
    if (route.filter) q.set("filter", route.filter);
  }
  if (route.page === "tools" || route.page === "rules") {
    if (route.vol) q.set("vol", route.vol);
    if (route.ch) q.set("ch", route.ch);
  }
  const qs = q.toString().replace(/%3A/gi, ":");
  return `#${path}${qs ? `?${qs}` : ""}`;
}

/** Carry only the architecture and manual origin when changing documents. */
export function referenceRoute(
  from: Partial<Route>, section?: ReferenceSection, entry?: string,
): Route {
  const { v, march, xlen, target } = from;
  return { page: "reference", section, entry, v, march, xlen, target };
}

export function resolveLegacyRoute(route: Route): Route {
  if (route.page !== "tools") return route;
  const { v, q, reg, val, profile, vol, ch } = route;
  switch (route.tool) {
    case "csr": return { ...referenceRoute(route, "registers", reg ?? "mstatus"), q, val };
    case "inst": return { ...referenceRoute(route, "instructions"), q };
    case "isa": return { ...referenceRoute(route, "configuration"), profile };
    case "normative": return { page: "rules", v, q, vol, ch };
    default: return referenceRoute(route);
  }
}

export interface NavigateOptions {
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean;
}

/**
 * Current route plus `navKey`, which increments on every *navigation* (link
 * click, back/forward, push) but not on silent `replace` updates. Scroll
 * restoration keys off `navKey` so syncing the URL while reading never jumps.
 */
export function useHashRoute() {
  const [route, setRoute] = useState<Route>(() =>
    parseHash(window.location.hash),
  );
  const [navKey, setNavKey] = useState(0);

  useEffect(() => {
    const onHash = () => {
      setRoute(parseHash(window.location.hash));
      setNavKey((k) => k + 1);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = useCallback((next: Route, opts: NavigateOptions = {}) => {
    const hash = formatHash(next);
    if (opts.replace) {
      if (hash !== window.location.hash) {
        window.history.replaceState(window.history.state, "", hash);
      }
      setRoute(parseHash(hash));
      return;
    }
    if (hash === window.location.hash) {
      setRoute(parseHash(hash));
      setNavKey((k) => k + 1);
    } else {
      window.location.hash = hash;
    }
  }, []);

  return { route, navKey, navigate };
}

export function absoluteUrl(route: Route): string {
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${search}${formatHash(route)}`;
}
