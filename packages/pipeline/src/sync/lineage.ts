import type { BlockKind, UnitToml } from "@riscv-cn/schema";
import { tokenizeText, tokenJaccard } from "../diff/index.ts";

export const REFERENCE_MAX_DEPTH = 10;
export const REFERENCE_MIN_SIMILARITY = 0.65;

/**
 * Tracks cross-version block lineage (`prev_unit_id` + bidirectional neighbors)
 * for concurrent conflict guarding and `<translation_reference>` lookup.
 */
export class LineageGraph {
  readonly prevUnitById = new Map<string, string>();
  readonly unitNeighbors = new Map<string, Set<string>>();
  private readonly closureCache = new Map<string, readonly string[]>();

  link(unitId: string, prevUnitId: string): void {
    if (!unitId || !prevUnitId || unitId === prevUnitId) return;
    let mutated = false;

    // First-seen precedence keeps the direct predecessor when a unit is modified
    // in an earlier commit and unchanged through HEAD.
    if (!this.prevUnitById.has(unitId)) {
      this.prevUnitById.set(unitId, prevUnitId);
      mutated = true;
    }

    if (this.addBidirectionalEdge(unitId, prevUnitId)) {
      mutated = true;
    }

    if (mutated && this.closureCache.size > 0) {
      this.closureCache.clear();
    }
  }

  private addBidirectionalEdge(unitA: string, unitB: string): boolean {
    let added = false;

    let neighborsA = this.unitNeighbors.get(unitA);
    if (!neighborsA) {
      neighborsA = new Set<string>();
      this.unitNeighbors.set(unitA, neighborsA);
    }
    if (!neighborsA.has(unitB)) {
      neighborsA.add(unitB);
      added = true;
    }

    let neighborsB = this.unitNeighbors.get(unitB);
    if (!neighborsB) {
      neighborsB = new Set<string>();
      this.unitNeighbors.set(unitB, neighborsB);
    }
    if (!neighborsB.has(unitA)) {
      neighborsB.add(unitA);
      added = true;
    }

    return added;
  }

  private traverse(
    rootUnitId: string,
    immediatePrevId?: string,
  ): Array<{ unitId: string; depth: number }> {
    const visited = new Set<string>([rootUnitId]);
    const queue: Array<{ unitId: string; depth: number }> = [];
    const enqueue = (id: string | undefined, depth: number) => {
      if (!id || visited.has(id) || depth > REFERENCE_MAX_DEPTH) return;
      visited.add(id);
      queue.push({ unitId: id, depth });
    };

    if (immediatePrevId) enqueue(immediatePrevId, 1);
    enqueue(this.prevUnitById.get(rootUnitId), 1);
    const direct = this.unitNeighbors.get(rootUnitId);
    if (direct) {
      for (const nb of direct) enqueue(nb, 1);
    }

    for (let head = 0; head < queue.length; head++) {
      const { unitId, depth } = queue[head];
      if (depth >= REFERENCE_MAX_DEPTH) continue;
      enqueue(this.prevUnitById.get(unitId), depth + 1);
      const nextNeighbors = this.unitNeighbors.get(unitId);
      if (nextNeighbors) {
        for (const nb of nextNeighbors) enqueue(nb, depth + 1);
      }
    }

    return queue;
  }

  getNeighborClosure(unitId: string, immediatePrevId?: string): readonly string[] {
    const canUseCache =
      !immediatePrevId ||
      immediatePrevId === unitId ||
      Boolean(this.unitNeighbors.get(unitId)?.has(immediatePrevId));
    if (canUseCache) {
      const cached = this.closureCache.get(unitId);
      if (cached) return cached;
    }

    const result = this.traverse(unitId, immediatePrevId).map((node) => node.unitId);
    if (canUseCache) {
      this.closureCache.set(unitId, result);
    }
    return result;
  }

  resolveReferenceUnit(
    targetUnitId: string,
    targetKind: BlockKind,
    targetEn: string,
    loadUnit: (unitId: string) => UnitToml | null,
    immediatePrevId?: string,
  ): { refEn: string; refZh: string } | undefined {
    const visitedNodes = this.traverse(targetUnitId, immediatePrevId);
    if (visitedNodes.length === 0) return undefined;

    const targetTokens = tokenizeText(targetEn);
    const candidates: Array<{
      en: string;
      zh: string;
      status: "approved" | "machine";
      depth: number;
      similarity: number;
    }> = [];

    for (const { unitId, depth } of visitedNodes) {
      const candidate = loadUnit(unitId);
      if (
        candidate &&
        candidate.translatable &&
        candidate.status !== "untranslated" &&
        candidate.kind === targetKind
      ) {
        const similarity = tokenJaccard(candidate.en, targetTokens);
        if (similarity >= REFERENCE_MIN_SIMILARITY) {
          candidates.push({
            en: candidate.en,
            zh: candidate.zh,
            status: candidate.status,
            depth,
            similarity,
          });
        }
      }
    }

    if (candidates.length === 0) return undefined;

    candidates.sort((a, b) => {
      const statusRankA = a.status === "approved" ? 0 : 1;
      const statusRankB = b.status === "approved" ? 0 : 1;
      if (statusRankA !== statusRankB) return statusRankA - statusRankB;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return b.similarity - a.similarity;
    });

    return {
      refEn: candidates[0].en,
      refZh: candidates[0].zh,
    };
  }
}
