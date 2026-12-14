import { describe, expect, it } from "bun:test";
import type { CommitIndexEntry, UnitToml } from "@riscv-cn/schema";
import { filterSpecCommits, parseCommitCandidates } from "../src/sync/git-upstream.ts";
import { LineageGraph } from "../src/sync/lineage.ts";
import { TranslationUsage } from "../src/sync/scheduler.ts";
import { buildPrioritizedSources } from "../src/sync/sources.ts";

const hexId = (n: number) => n.toString(16).padStart(32, "0");

function makeCommit(
  sha: string,
  ratifiedTag: string | null = null,
): CommitIndexEntry {
  return {
    sha,
    parent_sha: null,
    is_baseline: false,
    date: "2026-01-01T00:00:00Z",
    title: `commit ${sha}`,
    ratified_tag: ratifiedTag,
    draft_tags: [],
    diff: { added: 0, modified: 0, moved: 0, deleted: 0, touched_chapters: [] },
  };
}

describe("LineageGraph", () => {
  it("preserves first-seen prevUnitById, caches closure safely, and invalidates cache on new edges", () => {
    const graph = new LineageGraph();
    const u1 = hexId(1);
    const u2 = hexId(2);
    const u3 = hexId(3);
    const u4 = hexId(4);

    // First-seen prev_unit_id wins when linked multiple times
    graph.link(u1, u2);
    graph.link(u1, u3);
    expect(graph.prevUnitById.get(u1)).toBe(u2);

    const firstClosure = graph.getNeighborClosure(u1);
    expect(firstClosure).toContain(u2);
    expect(firstClosure).toContain(u3);
    expect(firstClosure).not.toContain(u4);
    expect(graph.getNeighborClosure(u1)).toBe(firstClosure); // cache hit

    graph.link(u3, u4);
    const updatedClosure = graph.getNeighborClosure(u1);
    expect(updatedClosure).toContain(u4);
    expect(updatedClosure).not.toBe(firstClosure);

    // An immediatePrevId outside recorded neighbors bypasses the cached entry cleanly
    const u5 = hexId(5);
    expect(graph.getNeighborClosure(u1, u5)).toContain(u5);
    expect(graph.getNeighborClosure(u1)).not.toContain(u5);
  });

  it("prefers approved references over shallower machine ones and enforces kind & 0.65 similarity", () => {
    const graph = new LineageGraph();
    const target = hexId(10);
    const shallowMachine = hexId(11);
    const deeperApproved = hexId(12);
    const mismatchedKind = hexId(13);
    const dissimilar = hexId(14);

    graph.link(target, shallowMachine);
    graph.link(shallowMachine, deeperApproved);
    graph.link(target, mismatchedKind);
    graph.link(target, dissimilar);

    const enTarget = "The machine status register tracks and controls current hart operating state.";
    const db = new Map<string, UnitToml>([
      [
        shallowMachine,
        {
          unit_id: shallowMachine,
          kind: "paragraph",
          translatable: true,
          status: "machine",
          en: "The machine status register tracks current hart operating state.",
          zh: "机器状态寄存器跟踪当前硬件线程的运行状态。",
        },
      ],
      [
        deeperApproved,
        {
          unit_id: deeperApproved,
          kind: "paragraph",
          translatable: true,
          status: "approved",
          en: "The machine status register tracks and controls current hart state.",
          zh: "mstatus 寄存器负责跟踪并控制当前硬件线程的运行状态。",
        },
      ],
      [
        mismatchedKind,
        {
          unit_id: mismatchedKind,
          kind: "heading",
          translatable: true,
          status: "approved",
          en: enTarget,
          zh: "不应匹配不同 kind 的标题",
        },
      ],
      [
        dissimilar,
        {
          unit_id: dissimilar,
          kind: "paragraph",
          translatable: true,
          status: "approved",
          en: "Completely unrelated floating point rounding mode discussion.",
          zh: "完全无关的浮点舍入模式描述。",
        },
      ],
    ]);

    const ref = graph.resolveReferenceUnit(target, "paragraph", enTarget, (id) => db.get(id) ?? null);
    expect(ref).toEqual({
      refEn: "The machine status register tracks and controls current hart state.",
      refZh: "mstatus 寄存器负责跟踪并控制当前硬件线程的运行状态。",
    });
  });
});

describe("git-upstream commit log parsing & filtering", () => {
  it("filters pre-baseline commits on initial sync and retains spec/tagged/HEAD/first commits", () => {
    const rawLog = [
      "COMMIT\x00aaa1\x002022-05-01T00:00:00Z\x00too old",
      "src/rv32i.adoc",
      "COMMIT\x00bbb2\x002024-01-10T00:00:00Z\x00initial readme only",
      "README.md",
      "COMMIT\x00ccc3\x002024-02-10T00:00:00Z\x00chore: ci update",
      ".github/workflows/ci.yml",
      "COMMIT\x00ddd4\x002024-03-10T00:00:00Z\x00docs: add wavedrom diagram",
      "images/reg.wavedrom",
      "COMMIT\x00eee5\x002024-04-10T00:00:00Z\x00release tag only",
      "Makefile",
      "COMMIT\x00fff6\x002024-05-10T00:00:00Z\x00head non-spec",
      "README.md",
    ].join("\n");

    const candidates = parseCommitCandidates(rawLog, {
      hasParent: false,
      baselineDate: "2023-06-01",
    });
    expect(candidates.map((c) => c.sha)).toEqual(["bbb2", "ccc3", "ddd4", "eee5", "fff6"]);
    expect(candidates.find((c) => c.sha === "ddd4")?.touchesSpec).toBe(true);
    expect(candidates.find((c) => c.sha === "ccc3")?.touchesSpec).toBe(false);

    const filtered = filterSpecCommits(candidates, {
      hasParent: false,
      remoteHeadSha: "fff6",
      taggedShas: new Set(["eee5"]),
    });
    expect(filtered.map((c) => c.sha)).toEqual(["bbb2", "ddd4", "eee5", "fff6"]);
  });
});

describe("buildPrioritizedSources", () => {
  it("orders HEAD and latest ratified tag first, then tools, earlier ratified tags, and remaining history", () => {
    const commits = [
      makeCommit("c1"),
      makeCommit("c2", "20240411"),
      makeCommit("c3"),
      makeCommit("c4", "20250120"),
      makeCommit("c5"),
    ];

    const withTools = buildPrioritizedSources(commits, { hasTools: true });
    expect(withTools).toEqual([
      { kind: "snapshot", sha: "c5" },
      { kind: "snapshot", sha: "c4" },
      { kind: "tools" },
      { kind: "snapshot", sha: "c2" },
      { kind: "snapshot", sha: "c3" },
      { kind: "snapshot", sha: "c1" },
    ]);

    const withoutTools = buildPrioritizedSources(commits, { hasTools: false });
    expect(withoutTools.some((s) => s.kind === "tools")).toBe(false);
  });
});

describe("TranslationUsage", () => {
  it("aggregates tokens, cache hits, exactness flags, and excludes sub-20ms bursts from tokPerSec", () => {
    const usage = new TranslationUsage();
    usage.add({
      phase: "finish",
      inputTokens: 1000,
      exactInput: true,
      outputTokens: 500,
      exactOutput: true,
      genMs: 1000,
      cachedInputTokens: 400,
      passIndex: 0,
      totalPasses: 2,
      attempt: 1,
    });
    usage.add({
      phase: "finish",
      inputTokens: 200,
      exactInput: false,
      outputTokens: 100,
      exactOutput: false,
      genMs: 5,
      passIndex: 1,
      totalPasses: 2,
      attempt: 1,
    });

    expect(usage.calls).toBe(2);
    expect(usage.inputTokens).toBe(1200);
    expect(usage.outputTokens).toBe(600);
    expect(usage.cachedInputs).toBe(400);
    expect(usage.exactInput).toBe(false);
    expect(usage.exactOutput).toBe(false);
    expect(usage.tokPerSec).toBe(500);
  });
});
