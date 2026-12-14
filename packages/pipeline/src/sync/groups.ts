import type { BlockRef, ChapterNode } from "@riscv-cn/schema";
import { estimateTargetOutputTokens } from "../translate/index.ts";

interface Target {
  index: number;
  weight: number;
  headingLevel?: number;
}

export interface TranslationGroup {
  targets: BlockRef[];
  context: BlockRef[];
  weight: number;
}

// Find balanced contiguous groups. Prefer a heading at each boundary, then a
// shallower heading. A single oversized unit stays intact for structural validation.
function partition(targets: Target[], budget: number): Target[][] {
  const cost = [0];
  const previous: number[] = [];
  for (let end = 1; end <= targets.length; end++) {
    cost[end] = Infinity;
    let weight = 0;
    for (let start = end - 1; start >= 0; start--) {
      weight += targets[start].weight;
      if (weight > budget && start < end - 1) break;
      const level = targets[start].headingLevel;
      const boundary = start === 0 ? 0 : level === undefined ? 0.9 : level * 0.03;
      // One unit of cost per call, plus the squared fraction of unused budget.
      const candidate = cost[start] + 1 + boundary + (1 - weight / budget) ** 2;
      if (candidate < cost[end]) {
        cost[end] = candidate;
        previous[end] = start;
      }
    }
  }
  const groups: Target[][] = [];
  for (let end = targets.length; end > 0; end = previous[end]) {
    groups.push(targets.slice(previous[end], end));
  }
  return groups.reverse();
}

/** Input refs are deduplicated in chapter order, including any attached volume title. */
export function planChapterGroups(
  chapter: ChapterNode,
  refs: BlockRef[],
  lookup: (id: string) => { en: string; translatable: boolean; pending: boolean } | undefined,
  budget: number,
): TranslationGroup[] {
  const targets: Target[] = [];
  let chapterWeight = 0;
  for (const [index, ref] of refs.entries()) {
    const unit = lookup(ref.unit_id);
    if (!unit) continue;
    const weight = estimateTargetOutputTokens(unit);
    // Count existing translations and read-only material when deciding whether
    // even a one-unit update would otherwise resend a large chapter.
    chapterWeight += weight;
    if (unit.translatable && unit.pending) targets.push({ index, weight });
  }
  if (!targets.length) return [];
  const refFor = (target: Target) => refs[target.index];
  const weightOf = (group: Target[]) => group.reduce((sum, t) => sum + t.weight, 0);
  if (chapterWeight <= budget) {
    return [{ targets: targets.map(refFor), context: refs, weight: weightOf(targets) }];
  }

  // Build paths from the section tree, since identical headings can share an ID.
  const positions = new Map(refs.map((ref, index) => [ref.unit_id, index]));
  const paths = new Map<string, string[]>();
  const levels = new Map<string, number>();
  const ancestors: string[] = [];
  for (const section of chapter.sections) {
    ancestors.length = section.level;
    if (section.heading_unit_id) {
      ancestors.push(section.heading_unit_id);
      levels.set(section.heading_unit_id, section.level);
    }
    const path = ancestors.filter(Boolean);
    for (const { unit_id } of section.blocks) {
      if (!paths.has(unit_id)) paths.set(unit_id, path);
    }
    if (section.heading_unit_id && !paths.has(section.heading_unit_id)) {
      paths.set(section.heading_unit_id, path);
    }
  }
  for (const target of targets) target.headingLevel = levels.get(refFor(target).unit_id);

  const groups = weightOf(targets) <= budget ? [targets] : partition(targets, budget);
  return groups.map((group) => {
    const keep = new Set<number>();
    const include = (id: string) => {
      const index = positions.get(id);
      if (index !== undefined) keep.add(index);
    };
    if (chapter.title_unit_id) include(chapter.title_unit_id);
    for (const target of group) {
      for (const id of paths.get(refFor(target).unit_id) ?? []) include(id);
      const end = Math.min(refs.length, target.index + 3);
      for (let i = Math.max(0, target.index - 2); i < end; i++) keep.add(i);
    }
    return {
      targets: group.map(refFor),
      context: [...keep].sort((a, b) => a - b).map((index) => refs[index]),
      weight: weightOf(group),
    };
  });
}
