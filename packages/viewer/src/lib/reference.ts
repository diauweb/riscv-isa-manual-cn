import {
  VOLUME_META,
  type AnchorTarget,
  type SearchEntry,
  type ToolsCatalog,
  type ToolsCatalogCsr,
  type ToolsCatalogInst,
  type ToolsXlen,
} from "../types";
import { formatManualAnchorHref, manualAnchorTargetVersion } from "./anchors";
import { getMessages, type UiLocale } from "./i18n";
import { formatHash, referenceRoute, type ReferenceSection, type Route } from "./route";
import type { ReadingLang } from "./settings";
import { searchEntryAt } from "./search";
import { compareCanonicalExtOrder, enabledObjects, expandExtensions, parseIsaString } from "./tools/isaParser";

export function primaryText(en?: string, zh?: string, lang: ReadingLang = "zh"): string | undefined {
  return lang === "en" ? (en || zh) : (zh || en);
}

export function referenceHref(from: Partial<Route>, section?: ReferenceSection, entry?: string) {
  return formatHash(referenceRoute(from, section, entry));
}

/** A missing selector means all entries. RV64 is the default for interactive examples only. */
export function resolveArchitecture(
  catalog: ToolsCatalog,
  selection: Pick<Route, "xlen" | "march" | "target">,
  locale: UiLocale = "zh",
) {
  const t = getMessages(locale);
  const { march, target, xlen } = selection;
  const profile = target && !march
    ? catalog.profiles.find((p) => p.name.toLowerCase() === target.toLowerCase())
    : undefined;
  const parsed = march ? parseIsaString(march, catalog, locale) : undefined;
  const error = parsed && !parsed.ok
    ? parsed.diagnostics.find((d) => d.level === "error")?.message ?? t.reference.unableToParseArch
    : target && !march && !profile ? t.reference.profileNotFound : undefined;
  const width: ToolsXlen = profile?.base ?? (parsed?.ok ? parsed.xlen : xlen === "32" ? 32 : 64);
  const active = profile
    ? expandExtensions(
      new Set(profile.extensions.filter((e) => e.presence === "mandatory").map((e) => e.name.toLowerCase())),
      width, new Map(catalog.extensions.map((e) => [e.name.toLowerCase(), e])),
    )
    : parsed?.ok ? new Set(parsed.effectiveExts.map((e) => e.toLowerCase())) : undefined;
  const enabled = profile && active
    ? enabledObjects(catalog, { xlen: width, activeExts: active })
    : parsed?.ok ? parsed : undefined;
  const instIds = enabled && new Set(enabled.enabledInstructionIds);
  const regIds = enabled && new Set(enabled.enabledCsrIds);
  const includesInst = (i: ToolsCatalogInst) =>
    instIds ? instIds.has(i.id) : !xlen || !i.xlen || i.xlen === width;
  const includesReg = (c: ToolsCatalogCsr) => !regIds || regIds.has(c.id);
  const includesExt = (name: string) => !active || active.has(name.toLowerCase());
  return {
    width, profile, parsed, error, active,
    includesInst, includesReg, includesExt,
    instructions: catalog.instructions.filter(includesInst),
    registers: catalog.csrs.filter(includesReg),
    extensions: catalog.extensions.filter((e) => includesExt(e.name))
      .sort((a, b) => compareCanonicalExtOrder(a.name, b.name)),
  };
}

export type Architecture = ReturnType<typeof resolveArchitecture>;

export function withArchitecture(route: Route, selection: Pick<Route, "xlen" | "march" | "target">): Route {
  const { march, xlen, target } = selection;
  return {
    ...route, march, xlen, target, at: undefined,
    q: route.section === "configuration" ? undefined : route.q,
  };
}

export function findInstruction(catalog: ToolsCatalog, name: string, width: ToolsXlen) {
  const lower = name.toLowerCase();
  const exact = catalog.instructions.find((i) => i.id.toLowerCase() === lower);
  if (exact) return exact;
  const variants = catalog.instructions.filter((i) => i.name.toLowerCase() === lower);
  return variants.find((i) => i.xlen === width) ?? variants[0];
}

export function findRegister(catalog: ToolsCatalog, name: string) {
  const lower = name.toLowerCase();
  return catalog.csrs.find((c) => c.id.toLowerCase() === lower)
    ?? catalog.csrs.find((c) => c.name.toLowerCase() === lower)
    ?? (/^0x[0-9a-f]+$/i.test(name)
      ? catalog.csrs.find((c) => c.address === Number.parseInt(name, 16)) : undefined);
}

export function registerKind(kind: ToolsCatalogCsr["kind"]) {
  return kind === "debug_core" ? "Debug Core" : kind === "debug_dm" ? "Debug DM" : "CSR";
}

export interface ManualMatch {
  entry: SearchEntry;
  via: "anchor" | "title";
}

export function manualSourceHref(entry: SearchEntry, version: string) {
  return formatHash({
    page: "chapter", volume: entry.volume_id, chapter: entry.chapter_id, v: version, at: searchEntryAt(entry),
  });
}

// Prefer a width-specific rule regardless of its position in search.json.
// The manual uses both norm:ld_op_rv64i and norm:Zacas_rv32_amocas-d_op.
// Zilsd/Zclsd reuse the RV64 load/store names for RV32 register pairs.
function instructionOperation(entries: SearchEntry[], symbol: string, width?: ToolsXlen) {
  const slug = symbol.replaceAll(".", "-");
  const underscored = symbol.replaceAll(".", "_");
  let exact: SearchEntry | undefined;
  let grouped: SearchEntry | undefined;
  for (const entry of entries) {
    if (entry.kind !== "paragraph") continue;
    for (const id of [entry.anchor_id, ...(entry.extra_anchors ?? [])]) {
      if (!id?.startsWith("norm:")) continue;
      if (id === "norm:inst:" + symbol + ":operation") {
        exact ??= entry;
        continue;
      }
      const rule = /^norm:(.+)_op(?:_rv(32|64)i)?$/i.exec(id);
      if (!rule) continue;
      const name = rule[1].toLowerCase();
      const single = name === slug || name === underscored;
      if (!single && !name.split("_").includes(slug)) continue;
      const xlen = rule[2] ?? /(?:^|_)rv(32|64)_/.exec(name)?.[1]
        ?? (name.startsWith("zilsd_") ? "32" : /^c-(?:ld|sd)(?:sp)?$/.test(name) ? "64" : undefined);
      if (xlen) {
        if (Number(xlen) === width) return entry;
        continue;
      }
      if (single) exact ??= entry;
      else grouped ??= entry; // e.g. norm:and_or_xor_op
    }
  }
  return exact ?? grouped;
}

/** Only link to a target in the default manual's search index. Older catalogs
 * may contain anchors from other snapshots. A title match is a reading
 * suggestion, never proof that the UDB and manual versions correspond. */
export function manualEntry(
  entries: SearchEntry[], section: ReferenceSection | undefined, name: string,
  anchor?: AnchorTarget, width?: ToolsXlen,
): ManualMatch | undefined {
  const hasAnchor = (e: SearchEntry, id: string) => e.anchor_id === id || e.extra_anchors?.includes(id);
  const symbol = name.toLowerCase();
  if (section === "instructions") {
    const slug = symbol.replaceAll(".", "-");
    const operation = instructionOperation(entries, symbol, width);
    if (operation) return { entry: operation, via: "anchor" };
    const instruction = entries.filter((e) => hasAnchor(e, "insns-" + slug) || e.section_id === "insns-" + slug);
    const entry = instruction.find((e) => e.kind === "paragraph" && hasAnchor(e, "insns-" + slug))
      ?? instruction.find((e) => e.kind === "heading");
    if (entry) return { entry, via: "anchor" };
  }
  if (section === "registers") {
    const definition = entries.find((e) => e.kind === "paragraph" && (
      hasAnchor(e, "norm:" + symbol + "_sz_acc") || hasAnchor(e, "norm:" + symbol + "_acc")
      || hasAnchor(e, "csr-" + symbol) || hasAnchor(e, symbol + "-csr")
    ));
    if (definition) return { entry: definition, via: "anchor" };
  }
  const heading = anchor?.anchor_id && entries.find((e) => e.kind === "heading"
    && e.volume_id === anchor.volume_id && e.chapter_id === anchor.chapter_id && hasAnchor(e, anchor.anchor_id));
  if (heading) return { entry: heading, via: "anchor" };
  if (section === "extensions") {
    const title = '"' + symbol + '" extension';
    const base = "rv" + width + "i base integer instruction set";
    const matches = entries.filter((e) => {
      if (e.kind !== "heading") return false;
      const text = e.en.toLowerCase().replace(/[“”]/g, '"');
      return text === title || text.startsWith(title + " ") || text.startsWith(title + ",")
        || (symbol === "i" && text.startsWith(base));
    });
    if (matches.length === 1) return { entry: matches[0], via: "title" };
  }
}

export interface ManualAnchorLink {
  href: string;
  targetVersion: string;
  title: string;
  label: string;
  isCrossSnapshot: boolean;
}

/**
 * Builds the fallback `"相关手册章节"` link when `manualEntry` has no excerpt in the default
 * snapshot's `search.json` (e.g. `profiles`, `debug`, or post-default draft `snapshot_ref` anchors).
 * Rejects unversioned stale anchors whose chapter is absent from `entries`.
 */
export function manualAnchorFallbackLink(
  anchor: AnchorTarget | undefined,
  manualVersion: string,
  lang: ReadingLang = "zh",
  entries?: SearchEntry[],
): ManualAnchorLink | undefined {
  if (!anchor) return undefined;
  const chapterHit = !anchor.snapshot_ref
    ? entries?.find((e) => e.volume_id === anchor.volume_id && e.chapter_id === anchor.chapter_id)
    : undefined;
  if (!anchor.snapshot_ref && entries && !chapterHit) {
    return undefined;
  }
  const targetVersion = manualAnchorTargetVersion(anchor, manualVersion) ?? manualVersion;
  const href = formatManualAnchorHref(anchor, manualVersion)!;
  const isCrossSnapshot = Boolean(anchor.snapshot_ref && anchor.snapshot_ref !== manualVersion);
  const volMeta = VOLUME_META[anchor.volume_id];
  const volTitle = lang === "en" ? volMeta?.title_en : volMeta?.title_zh;
  const chapTitle = chapterHit
    ? (lang !== "en" && chapterHit.chapter_title_zh) || chapterHit.chapter_title
    : anchor.chapter_id;
  const title = volTitle ? `${volTitle} · ${chapTitle}` : chapTitle;
  return {
    href,
    targetVersion,
    title,
    label: `${targetVersion} · ${title}`,
    isCrossSnapshot,
  };
}

