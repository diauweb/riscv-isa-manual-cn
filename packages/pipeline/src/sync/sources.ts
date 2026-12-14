import { existsSync } from "node:fs";
import type { BlockRef, ChapterNode, CommitIndexEntry, UntranslatableBlockKind } from "@riscv-cn/schema";
import { isVerbose, vlog } from "../log.ts";
import { readHydratedSnapshot, snapshotManifestPath } from "../manifests/index.ts";
import type { SnapshotInput } from "../diff/index.ts";
import type { ToolsTranslationPlan } from "../tools/index.ts";
import type { UpstreamWorkspace } from "./git-upstream.ts";
import { planChapterGroups, type TranslationGroup } from "./groups.ts";
import type { SyncStore } from "./store.ts";

export type SyncSource = { kind: "snapshot"; sha: string } | { kind: "tools" };

export interface PageProgress {
  remaining: number;
  total: number;
  failed: boolean;
}

export interface ChapterPage {
  snapRank: number;
  chap: ChapterNode;
  orderedRefs: BlockRef[];
  docOrder: number;
}

export interface PendingPage extends TranslationGroup {
  snapRank: number;
  chap: ChapterNode;
  docOrder: number;
  groupIndex: number;
  priority: number;
  progress: PageProgress;
}

/**
 * Prioritizes translation sources:
 * Tier 1 (HEAD, latest ratified tag) -> Tools (UDB/Debug) -> Tier 2 (earlier ratified tags) -> Tier 3 (backfill).
 */
export function buildPrioritizedSources(
  allCommits: readonly CommitIndexEntry[],
  opts: { hasTools: boolean },
): SyncSource[] {
  const headCommitSha = allCommits.length > 0 ? allCommits[allCommits.length - 1].sha : null;
  const ratifiedShas = allCommits.filter((c) => c.ratified_tag !== null).map((c) => c.sha);
  const latestRatifiedSha = ratifiedShas.length > 0 ? ratifiedShas[ratifiedShas.length - 1] : null;
  const earlierRatifiedShas = ratifiedShas.slice(0, -1).reverse();

  const orderedSources: SyncSource[] = [];
  const seenShas = new Set<string>();
  const addSha = (sha: string | null) => {
    if (sha && !seenShas.has(sha)) {
      seenShas.add(sha);
      orderedSources.push({ kind: "snapshot", sha });
    }
  };

  addSha(headCommitSha);
  addSha(latestRatifiedSha);
  if (opts.hasTools) {
    orderedSources.push({ kind: "tools" });
  }
  for (const sha of earlierRatifiedShas) addSha(sha);
  for (let i = allCommits.length - 1; i >= 0; i--) addSha(allCommits[i].sha);

  return orderedSources;
}

export function collectOrderedChapterRefs(chap: ChapterNode): BlockRef[] {
  const orderedRefs: BlockRef[] = [];
  const seenInChap = new Set<string>();
  const pushRef = (ref: BlockRef) => {
    if (!seenInChap.has(ref.unit_id)) {
      seenInChap.add(ref.unit_id);
      orderedRefs.push(ref);
    }
  };
  const firstHeadingPrevId =
    chap.title_unit_id && chap.sections[0]?.heading_unit_id === chap.title_unit_id
      ? chap.sections[0].heading_prev_unit_id
      : undefined;
  if (chap.title_unit_id) {
    pushRef({
      unit_id: chap.title_unit_id,
      ...(firstHeadingPrevId ? { prev_unit_id: firstHeadingPrevId } : {}),
    });
  }
  for (const sec of chap.sections) {
    if (sec.heading_unit_id) {
      pushRef({
        unit_id: sec.heading_unit_id,
        ...(sec.heading_anchor_id ? { anchor_id: sec.heading_anchor_id } : {}),
        ...(sec.heading_extra_anchors ? { extra_anchors: sec.heading_extra_anchors } : {}),
        ...(sec.heading_diff_status ? { diff_status: sec.heading_diff_status } : {}),
        ...(sec.heading_moved_from ? { moved_from: sec.heading_moved_from } : {}),
        ...(sec.heading_prev_unit_id ? { prev_unit_id: sec.heading_prev_unit_id } : {}),
      });
    }
    for (const ref of sec.blocks) {
      pushRef(ref);
    }
  }
  return orderedRefs;
}

export function countUntranslatedRefs(
  orderedRefs: readonly BlockRef[],
  store: SyncStore,
  failedUnitIds: ReadonlySet<string>,
): { untranslatedChars: number; pendingCount: number } {
  let untranslatedChars = 0;
  let pendingCount = 0;
  for (const ref of orderedRefs) {
    if (store.translatedUnitIds.has(ref.unit_id) || failedUnitIds.has(ref.unit_id)) continue;
    const extracted = store.extractedUnitsById.get(ref.unit_id);
    if (!extracted || !extracted.translatable) continue;
    untranslatedChars += extracted.en.length;
    pendingCount++;
  }
  return { untranslatedChars, pendingCount };
}

/**
 * Streams prioritized translation pages on demand, prefetching recoverable
 * historical snapshots cleanly in parallel worktrees when older commits need stubs.
 */
export class SnapshotSourceLoader {
  private nextSourceIdx = 0;
  private nextRecIdx = 0;
  private knownTotalPages = 0;
  private readonly unitOwnerRank = new Map<string, number>();
  private readonly recoverableShas: string[];
  private readonly useRecoveryPool: boolean;
  private readonly recoveryWindow: number;
  private readonly recoveryInFlight = new Map<string, Promise<SnapshotInput>>();

  constructor(
    private readonly orderedSources: readonly SyncSource[],
    private readonly store: SyncStore,
    private readonly upstream: UpstreamWorkspace,
    private readonly toolsPlan: ToolsTranslationPlan | null,
    private readonly outputBudget: number,
    private readonly jobs: number,
    maxBatches: number | undefined,
    private readonly failedUnitIds: ReadonlySet<string>,
  ) {
    const coveredUnitIds = new Set<string>(store.onDiskUnitIds);
    for (const id of store.extractedUnitsById.keys()) {
      coveredUnitIds.add(id);
    }
    const recoverableShas: string[] = [];
    for (const src of orderedSources) {
      if (src.kind !== "snapshot") continue;
      const missingInSnap = store.missingBySnapshot.get(src.sha);
      if (!missingInSnap) continue;
      let hasUncovered = false;
      for (const id of missingInSnap) {
        if (!coveredUnitIds.has(id)) {
          hasUncovered = true;
          break;
        }
      }
      if (hasUncovered) {
        recoverableShas.push(src.sha);
        for (const id of missingInSnap) {
          coveredUnitIds.add(id);
        }
      }
    }
    this.recoverableShas = recoverableShas;
    this.useRecoveryPool =
      jobs > 1 &&
      (recoverableShas.length > 1 || (upstream.hasActivePool() && recoverableShas.length > 0));
    this.recoveryWindow =
      maxBatches !== undefined ? Math.min(2, jobs) : Math.min(recoverableShas.length, jobs * 2);
  }

  hasMoreSources(): boolean {
    return this.nextSourceIdx < this.orderedSources.length;
  }

  getOwnerRank(unitId: string): number | undefined {
    return this.unitOwnerRank.get(unitId);
  }

  getKnownTotalPages(): number {
    return this.knownTotalPages;
  }

  private pumpRecovery(isBudgetExceeded: () => boolean): void {
    if (!this.useRecoveryPool || this.recoverableShas.length === 0) return;
    const pool = this.upstream.ensureSnapshotPool(
      Math.min(this.jobs, Math.max(1, this.recoverableShas.length)),
      this.recoverableShas[0],
    );
    while (
      this.nextRecIdx < this.recoverableShas.length &&
      this.recoveryInFlight.size < this.recoveryWindow &&
      !isBudgetExceeded()
    ) {
      const recSha = this.recoverableShas[this.nextRecIdx++];
      const p = this.upstream.parseSnapshotInPool(pool, recSha);
      p.catch(() => {});
      this.recoveryInFlight.set(recSha, p);
    }
  }

  private planOwnedPages(snapRank: number, snapPages: readonly ChapterPage[]): PendingPage[] {
    for (const page of snapPages) {
      for (const ref of page.orderedRefs) {
        if (this.store.translatedUnitIds.has(ref.unit_id) || this.failedUnitIds.has(ref.unit_id)) {
          continue;
        }
        const extracted = this.store.extractedUnitsById.get(ref.unit_id);
        if (!extracted || !extracted.translatable) continue;
        if (!this.unitOwnerRank.has(ref.unit_id)) {
          this.unitOwnerRank.set(ref.unit_id, snapRank);
        }
      }
    }

    if (snapPages.length === 0) return [];

    const pages: PendingPage[] = [];
    for (const { snapRank: rank, chap, orderedRefs, docOrder } of snapPages) {
      const groups = planChapterGroups(
        chap,
        orderedRefs,
        (id) => {
          const unit = this.store.loadUnit(id);
          if (!unit) return undefined;
          const pending =
            this.unitOwnerRank.get(id) === rank &&
            !this.store.translatedUnitIds.has(id) &&
            !this.failedUnitIds.has(id);
          return { en: unit.en, translatable: unit.translatable, pending };
        },
        this.outputBudget,
      );
      if (!groups.length) continue;
      this.knownTotalPages++;
      const progress: PageProgress = { remaining: groups.length, total: groups.length, failed: false };
      // Start the longest group first, then share slots with other chapters.
      const ranked = groups.map((group, groupIndex) => ({ ...group, groupIndex }));
      ranked.sort((a, b) => b.weight - a.weight);
      for (const [priority, group] of ranked.entries()) {
        pages.push({ ...group, snapRank: rank, chap, docOrder, progress, priority });
      }
    }
    return pages;
  }

  async loadNextPages(opts: {
    isDispatchBudgetExceeded: () => boolean;
    isRecoveryBudgetExceeded: () => boolean;
    shouldStop: () => boolean;
  }): Promise<{ pages: PendingPage[] | null; blockedByBudget: boolean }> {
    while (this.nextSourceIdx < this.orderedSources.length) {
      if (this.store.allMissingIds.size === 0 || opts.shouldStop()) {
        return { pages: null, blockedByBudget: false };
      }
      const snapRank = this.nextSourceIdx;
      const src = this.orderedSources[snapRank];

      if (src.kind === "tools") {
        const hasOwnedPendingTools = [...this.store.toolsMissingIds].some(
          (id) =>
            !this.store.translatedUnitIds.has(id) &&
            !this.failedUnitIds.has(id) &&
            !this.unitOwnerRank.has(id),
        );
        if (!hasOwnedPendingTools || !this.toolsPlan) {
          this.nextSourceIdx++;
          continue;
        }
        if (opts.isDispatchBudgetExceeded()) {
          return { pages: null, blockedByBudget: true };
        }
        this.nextSourceIdx++;

        for (const unit of this.toolsPlan.units.values()) {
          this.store.persistExtractedStub(unit);
        }

        const snapPages: ChapterPage[] = [];
        let docOrder = 0;
        for (const chap of this.toolsPlan.chapters) {
          const orderedRefs = collectOrderedChapterRefs(chap);
          if (orderedRefs.every((r) => this.store.translatedUnitIds.has(r.unit_id))) {
            docOrder++;
            continue;
          }
          const hasNewlyOwnedPending = orderedRefs.some(
            (r) =>
              !this.store.translatedUnitIds.has(r.unit_id) &&
              !this.failedUnitIds.has(r.unit_id) &&
              this.store.extractedUnitsById.get(r.unit_id)?.translatable === true &&
              !this.unitOwnerRank.has(r.unit_id),
          );
          if (hasNewlyOwnedPending) {
            snapPages.push({ snapRank, chap, orderedRefs, docOrder });
          }
          docOrder++;
        }

        const pages = this.planOwnedPages(snapRank, snapPages);
        if (pages.length === 0) continue;
        return { pages, blockedByBudget: false };
      }

      const sha = src.sha;
      const missingInSnap = this.store.missingBySnapshot.get(sha);
      if (!missingInSnap) {
        this.nextSourceIdx++;
        continue;
      }

      let hasOwnedPendingUnit = false;
      let needsRecovery = false;
      for (const id of missingInSnap) {
        if (
          !this.store.translatedUnitIds.has(id) &&
          !this.failedUnitIds.has(id) &&
          !this.unitOwnerRank.has(id)
        ) {
          hasOwnedPendingUnit = true;
          if (!this.store.extractedUnitsById.has(id)) {
            needsRecovery = true;
            break;
          }
        }
      }
      if (!hasOwnedPendingUnit) {
        this.nextSourceIdx++;
        continue;
      }
      if (opts.isDispatchBudgetExceeded()) {
        return { pages: null, blockedByBudget: true };
      }
      this.nextSourceIdx++;

      if (needsRecovery) {
        vlog(2, `recover snapshot: ${sha.slice(0, 8)}`);
        this.pumpRecovery(opts.isRecoveryBudgetExceeded);
        const pendingRecovery = this.recoveryInFlight.get(sha);
        let recovered: SnapshotInput;
        if (pendingRecovery) {
          this.recoveryInFlight.delete(sha);
          this.pumpRecovery(opts.isRecoveryBudgetExceeded);
          recovered = await pendingRecovery;
        } else {
          recovered = this.upstream.parseSnapshotInline(sha);
        }
        for (const [, unit] of recovered.units) {
          this.store.persistExtractedStub(unit);
        }
        let stillNeedsSnap = false;
        for (const id of missingInSnap) {
          if (
            !this.store.translatedUnitIds.has(id) &&
            !this.failedUnitIds.has(id) &&
            !this.unitOwnerRank.has(id)
          ) {
            stillNeedsSnap = true;
            break;
          }
        }
        if (!stillNeedsSnap) continue;
      }

      if (opts.shouldStop()) {
        return { pages: null, blockedByBudget: false };
      }

      const snapPath = snapshotManifestPath(this.store.dataDir, sha);
      if (!existsSync(snapPath)) continue;
      const snap = readHydratedSnapshot(this.store.dataDir, sha, this.store.chapterCache);

      const snapPages: ChapterPage[] = [];
      let docOrder = 0;

      for (const vol of snap.volumes) {
        const volPages: ChapterPage[] = [];
        for (const chap of vol.chapters) {
          const orderedRefs = collectOrderedChapterRefs(chap);
          if (orderedRefs.every((r) => this.store.translatedUnitIds.has(r.unit_id))) {
            docOrder++;
            continue;
          }

          // Persist non-translatable stubs upfront so only translatable blocks count toward page size.
          for (const ref of orderedRefs) {
            if (this.store.translatedUnitIds.has(ref.unit_id)) continue;
            const extracted = this.store.extractedUnitsById.get(ref.unit_id);
            if (!extracted || extracted.translatable) continue;
            if (isVerbose(3)) {
              vlog(3, `unit ${extracted.unit_id} (${extracted.kind}, non-translatable)`);
            }
            this.store.persistNonTranslatableUnit(extracted);
          }

          const hasNewlyOwnedPending = orderedRefs.some(
            (r) =>
              !this.store.translatedUnitIds.has(r.unit_id) &&
              !this.failedUnitIds.has(r.unit_id) &&
              this.store.extractedUnitsById.get(r.unit_id)?.translatable === true &&
              !this.unitOwnerRank.has(r.unit_id),
          );
          if (hasNewlyOwnedPending) {
            volPages.push({ snapRank, chap, orderedRefs, docOrder });
          }
          docOrder++;
        }

        if (
          vol.title_unit_id &&
          !this.store.translatedUnitIds.has(vol.title_unit_id) &&
          !this.failedUnitIds.has(vol.title_unit_id)
        ) {
          const volTitleExtracted = this.store.extractedUnitsById.get(vol.title_unit_id);
          if (volTitleExtracted && !volTitleExtracted.translatable) {
            if (isVerbose(3)) {
              vlog(3, `unit ${volTitleExtracted.unit_id} (${volTitleExtracted.kind}, non-translatable)`);
            }
            this.store.persistNonTranslatableUnit(volTitleExtracted);
          } else if (volTitleExtracted?.translatable && !this.unitOwnerRank.has(vol.title_unit_id)) {
            const volTitleRef: BlockRef = {
              unit_id: vol.title_unit_id,
              ...(vol.title_prev_unit_id ? { prev_unit_id: vol.title_prev_unit_id } : {}),
            };
            if (volPages.length > 0) {
              // Piggyback the single-line volume title onto the largest pending chapter in this volume
              // so shortest-chapter-first scheduling order is preserved.
              let largest = volPages[0];
              let largestChars = countUntranslatedRefs(
                largest.orderedRefs,
                this.store,
                this.failedUnitIds,
              ).untranslatedChars;
              for (let i = 1; i < volPages.length; i++) {
                const chars = countUntranslatedRefs(
                  volPages[i].orderedRefs,
                  this.store,
                  this.failedUnitIds,
                ).untranslatedChars;
                if (chars >= largestChars) {
                  largest = volPages[i];
                  largestChars = chars;
                }
              }
              if (!largest.orderedRefs.some((r) => r.unit_id === vol.title_unit_id)) {
                largest.orderedRefs.push(volTitleRef);
              }
            } else {
              const syntheticChap: ChapterNode = vol.chapters[0] ?? {
                id: "__volume_title__",
                sectname: "chapter",
                sectnum: null,
                title_en: vol.title_en,
                source_path: vol.entry_file,
                sections: [],
              };
              const refs: BlockRef[] = [volTitleRef];
              if (countUntranslatedRefs(refs, this.store, this.failedUnitIds).pendingCount > 0) {
                volPages.push({ snapRank, chap: syntheticChap, orderedRefs: refs, docOrder: docOrder++ });
              }
            }
          }
        }

        snapPages.push(...volPages);
      }

      const pages = this.planOwnedPages(snapRank, snapPages);
      if (pages.length === 0) continue;
      return { pages, blockedByBudget: false };
    }

    return { pages: null, blockedByBudget: false };
  }
}
