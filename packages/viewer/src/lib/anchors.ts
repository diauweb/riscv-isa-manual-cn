import type {
  AnchorIndex,
  AnchorTarget as SchemaAnchorTarget,
  SiteVolume,
  VolumeId,
} from "../types";
import { fetchAnchorIndex, getActiveDataVersion, queryClient } from "../utils/dataClient";
import { formatHash } from "./route";
import { findChapter } from "./snapshots";

export interface AnchorTarget {
  volume: VolumeId;
  chapter: string;
  sectionId?: string;
  anchorId: string;
  snapshotRef?: string;
}

/** Resolves the snapshot version (`?v=`) for a UDB/Tools `manual_anchor` target. */
export function manualAnchorTargetVersion(
  anchor: Pick<SchemaAnchorTarget, "snapshot_ref">,
  manualVersion?: string,
): string | undefined {
  return anchor.snapshot_ref ?? manualVersion;
}

/** Builds a hash route (`#/<vol>/<chap>?v=<snapshot>&at=<anchor>`) for a `manual_anchor`. */
export function formatManualAnchorHref(
  anchor: SchemaAnchorTarget | undefined,
  manualVersion?: string,
): string | undefined {
  if (!anchor) return undefined;
  return formatHash({
    page: "chapter",
    volume: anchor.volume_id,
    chapter: anchor.chapter_id,
    v: manualAnchorTargetVersion(anchor, manualVersion),
    at: anchor.anchor_id || anchor.section_id,
  });
}

/**
 * Resolves the `?v=` query parameter when following an in-manual cross-reference (`anchors.json`)
 * so chapters absent from the currently viewed snapshot switch cleanly to `target.snapshotRef`
 * (or default snapshot when `undefined`) instead of landing on `"未找到章节"`.
 */
export function resolveAnchorNavigationVersion(
  target: Pick<AnchorTarget, "volume" | "chapter" | "snapshotRef">,
  currentV: string | undefined,
  activeVolumes: SiteVolume[],
): string | undefined {
  if (activeVolumes.length === 0) {
    return target.snapshotRef ?? currentV;
  }
  if (findChapter(activeVolumes, target.volume, target.chapter)) {
    return currentV;
  }
  return target.snapshotRef;
}

export function resetAnchorCacheForTest(): void {
  queryClient.removeQueries({ queryKey: ["anchorMap"] });
}

function buildMap(index: AnchorIndex): Map<string, AnchorTarget> {
  const map = new Map<string, AnchorTarget>();
  for (const [id, entry] of Object.entries(index.anchors)) {
    const target: AnchorTarget = {
      volume: entry.volume_id,
      chapter: entry.chapter_id,
      sectionId: entry.section_id,
      anchorId: entry.anchor_id,
      snapshotRef: entry.snapshot_ref,
    };
    if (!map.has(id)) map.set(id, target);
    if (entry.anchor_id && !map.has(entry.anchor_id)) {
      map.set(entry.anchor_id, target);
    }
    if (entry.section_id && !map.has(entry.section_id)) {
      map.set(entry.section_id, target);
    }
  }
  return map;
}

/** Resolve a cross-reference id to the chapter that defines it (lazy, cached per data version). */
export async function lookupAnchor(
  id: string,
  demoMode: boolean,
): Promise<AnchorTarget | null> {
  const version = demoMode ? "demo" : (getActiveDataVersion() ?? "");
  const map = await queryClient.fetchQuery({
    queryKey: ["anchorMap", demoMode ? "demo" : "live", version] as const,
    queryFn: async () => buildMap(await fetchAnchorIndex(demoMode)),
  });
  return map.get(id) ?? null;
}

/** Find the element for an `at` value inside the current page. */
export function findAnchorElement(at: string): HTMLElement | null {
  if (at.startsWith("u-")) {
    const prefix = at.slice(2).replace(/[^0-9a-f]/gi, "");
    if (!prefix) return null;
    return document.querySelector<HTMLElement>(
      `[data-unit-id^="${prefix}"]`,
    );
  }
  const byId = document.getElementById(at);
  if (byId) return byId;
  try {
    return document.querySelector<HTMLElement>(
      `[data-anchor="${CSS.escape(at)}"]`,
    );
  } catch {
    return null;
  }
}

/** Scroll so the element sits just below the sticky header. */
export function scrollToElement(el: HTMLElement, smooth = true) {
  const header = document.getElementById("site-header");
  const offset = (header?.offsetHeight ?? 56) + 20;
  const top = el.getBoundingClientRect().top + window.scrollY - offset;
  window.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
}

export function flashElement(el: HTMLElement) {
  el.classList.remove("doc-flash");
  // force reflow so the animation restarts
  void el.offsetWidth;
  el.classList.add("doc-flash");
  window.setTimeout(() => el.classList.remove("doc-flash"), 2200);
}
