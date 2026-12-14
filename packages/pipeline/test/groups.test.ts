import { describe, expect, it } from "bun:test";
import type { BlockRef, ChapterNode } from "@riscv-cn/schema";
import { planChapterGroups } from "../src/sync/groups.ts";
import { estimateTargetOutputTokens } from "../src/translate/index.ts";

const ref = (unit_id: string): BlockRef => ({ unit_id });
const section = (id: string, level: number, ...blocks: string[]) => ({
  id, level, title: id, sectnum: null, heading_unit_id: id, blocks: blocks.map(ref),
});
const chapter: ChapterNode = {
  id: "vector", sectname: "chapter", sectnum: "9", title_en: "Vector",
  title_unit_id: "V", source_path: "vector.adoc",
  sections: [
    section("V", 1, "intro"),
    section("Base", 2, "a", "b"),
    section("Mask", 3, "c", "d", "e", "f", "g", "h", "i"),
    section("Loads", 2, "j", "k", "l"),
  ],
};
const refs = chapter.sections.flatMap((s) => [ref(s.id), ...s.blocks]);
const unit = { en: "word", translatable: true, pending: true };
const weight = estimateTargetOutputTokens(unit);
const ids = (items: BlockRef[]) => items.map((r) => r.unit_id);

describe("chapter groups", () => {
  it("prefers section boundaries and covers each target once in document order", () => {
    const groups = planChapterGroups(chapter, refs, () => unit, 8 * weight);
    expect(groups.map((g) => g.targets[0].unit_id)).toEqual(["V", "Mask", "Loads"]);
    expect(groups.flatMap((g) => g.targets)).toEqual(refs);
    expect(groups.every((g) => g.weight <= 8 * weight)).toBe(true);
    expect(ids(groups[2].context)).not.toContain("Base");
  });

  it("retains title paths and nearby read-only blocks for sparse updates", () => {
    const lookup = (id: string) => ({ ...unit, pending: id === "f", translatable: id !== "e" });
    const [compact] = planChapterGroups(chapter, refs, lookup, 8 * weight);
    expect(ids(compact.targets)).toEqual(["f"]);
    expect(ids(compact.context)).toEqual(["V", "Base", "Mask", "d", "e", "f", "g", "h"]);
    const [whole] = planChapterGroups(chapter, refs, lookup, 20 * weight);
    expect(whole.context).toEqual(refs);
    expect(ids(whole.targets)).toEqual(["f"]);
  });

  it("keeps an oversized unit intact, even with an attached volume title", () => {
    const all = [...refs, ref("volume")];
    const groups = planChapterGroups(chapter, all,
      (id) => id === "f" ? { ...unit, en: "long ".repeat(500) } : unit, 6 * weight);
    expect(groups.flatMap((g) => g.targets)).toEqual(all);
    expect(groups.filter((g) => g.weight > 6 * weight).map((g) => ids(g.targets))).toEqual([["f"]]);
  });
});
