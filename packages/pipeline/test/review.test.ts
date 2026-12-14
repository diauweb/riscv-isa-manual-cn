import { describe, expect, it } from "bun:test";
import { formatConfigForDisplay, resolveAppConfig } from "../src/config.ts";
import { estimateTokens, resolveReviewModel } from "../src/translate/index.ts";
import { reviewTranslationPass, type ReviewFinding, type ReviewOutcome } from "../src/translate/review.ts";

const ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NEIGHBOR = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const target = {
  unit_id: ID,
  kind: "paragraph" as const,
  en: "Software should not write this field.",
  zh: "软件不应写入此字段。",
  ref_en: "Software should not write either field.",
  ref_zh: "软件不宜写入任一字段。",
};
const rules = {
  "STANDARDS.md": "- {#gbt11-8} Translate should not as 不宜.",
  "GLOSSARY.md": "- field → 栏位",
};
const glossaryFinding: ReviewFinding = {
  rule: { file: "GLOSSARY.md", excerpt: "- field → 栏位" },
  en_excerpt: "field",
  zh_excerpt: "字段",
  reason: "按术语表使用“栏位”。",
};
const standardFinding: ReviewFinding = {
  rule: { file: "STANDARDS.md", id: "gbt11-8" },
  en_excerpt: "should not",
  zh_excerpt: "不应",
  reason: "应改为“不宜”。",
};
const response = (verdict: string, findings: unknown[] = [], unit_id = ID) =>
  JSON.stringify({ reviews: [{ unit_id, verdict, findings }] });
const options = {
  rules,
  chapterTitle: "Registers",
  chapterBlocks: [
    { unit_id: NEIGHBOR, en: "The field is reserved.", zh: "该栏位保留。" },
    target,
  ],
  candidates: [target],
  estimateTokens,
};

describe("independent reviewer", () => {
  it("uses the same rule files and bilingual context, then gates the exact repair on a second review", async () => {
    const outcomes: ReviewOutcome[] = [];
    const prompts: string[] = [];
    const systems: string[] = [];
    const repaired = "软件不宜写入此栏位。";
    const accepted = await reviewTranslationPass({
      ...options,
      onOutcome: (outcome) => outcomes.push(outcome),
      generate: async ({ system, prompt }) => {
        systems.push(system);
        prompts.push(prompt);
        return prompts.length === 1 ? response("revise", [glossaryFinding, standardFinding]) : response("pass");
      },
      repair: async (entries) => {
        expect(entries).toEqual([{ candidate: target, findings: [glossaryFinding, standardFinding] }]);
        return new Map([[ID, repaired]]);
      },
    });
    expect(accepted).toEqual(new Map([[ID, repaired]]));
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["repaired"]);
    expect(systems[0]).toContain("take precedence over STANDARDS.md");
    expect(systems[0]).toContain(rules["STANDARDS.md"]);
    expect(systems[0]).toContain(rules["GLOSSARY.md"]);
    expect(systems[1]).toBe(systems[0]);
    expect(JSON.parse(prompts[0])).toEqual({
      chapter: "Registers",
      targets: [{
        unit_id: ID, kind: "paragraph", en: target.en, zh: target.zh, chapter_index: 1,
        previous: { en: target.ref_en, zh: target.ref_zh },
      }],
      context: [{ unit_id: NEIGHBOR, en: "The field is reserved.", zh: "该栏位保留。", chapter_index: 0 }],
    });
    expect(JSON.parse(prompts[1]).targets[0].zh).toBe(repaired);
  });

  it("releases approved candidates before the next request and leaves interrupted work pending", async () => {
    const candidates = Array.from({ length: 10 }, (_, index) => ({
      ...target, unit_id: index.toString(16).padStart(32, "0"),
    }));
    const controller = new AbortController();
    const saved: string[] = [];
    const outcomes: ReviewOutcome[] = [];
    const result = await reviewTranslationPass({
      ...options,
      candidates,
      abortSignal: controller.signal,
      onOutcome: (outcome) => outcomes.push(outcome),
      onAccepted: (id) => {
        saved.push(id);
        if (saved.length === 8) controller.abort();
      },
      generate: async ({ unitIds }) => JSON.stringify({
        reviews: unitIds.map((unit_id) => ({ unit_id, verdict: "pass", findings: [] })),
      }),
      repair: async () => new Map(),
    });
    expect(saved).toEqual(candidates.slice(0, 8).map((c) => c.unit_id));
    expect([...result.keys()]).toEqual(saved);
    expect(outcomes.slice(8).map((o) => o.status)).toEqual(["deferred", "deferred"]);
  });

  it("requires exactly one justified verdict for each input", async () => {
    const invalidSingle = [
      "not JSON",
      '{"reviews":[]}',
      response("pass", [], NEIGHBOR),
      response("pass", [standardFinding]),
      response("revise"),
      response("revise", [{ ...standardFinding, en_excerpt: "shall not" }]),
      response("revise", [{ ...standardFinding, rule: { file: "STANDARDS.md", id: "missing" } }]),
    ];
    const pass = { unit_id: ID, verdict: "pass", findings: [] };
    const cases = [
      ...invalidSingle.map((raw) => ({ raw, candidates: [target] })),
      {
        raw: JSON.stringify({ reviews: [pass, pass] }),
        candidates: [target, { ...target, unit_id: NEIGHBOR }],
      },
    ];
    for (const { raw, candidates } of cases) {
      const outcomes: ReviewOutcome[] = [];
      const accepted = await reviewTranslationPass({
        ...options,
        candidates,
        onOutcome: (outcome) => outcomes.push(outcome),
        generate: async () => raw,
        repair: async () => { throw new Error("Unexpected repair"); },
      });
      expect(accepted.size).toBe(0);
      expect(outcomes).toHaveLength(candidates.length);
      expect(outcomes.every((outcome) => outcome.status === "unavailable")).toBe(true);
    }
  });

  it("keeps uncertain judgments, deadline deferrals, and oversized targets pending", async () => {
    const outcomes: ReviewOutcome[] = [];
    const args = {
      ...options,
      onOutcome: (outcome: ReviewOutcome) => outcomes.push(outcome),
      generate: async () => response("uncertain", [standardFinding]),
      repair: async () => { throw new Error("Unexpected repair"); },
    };
    expect((await reviewTranslationPass(args)).size).toBe(0);
    expect((await reviewTranslationPass({ ...args, deadlineAt: 0 })).size).toBe(0);
    expect((await reviewTranslationPass({ ...args, maxInputTokens: 1 })).size).toBe(0);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["blocked", "deferred", "unavailable"]);
  });

  it("resolves a distinct reviewer and redacts its API key", () => {
    const config = resolveAppConfig({}, {
      env: { AI_MODEL: "translate-model", AI_REVIEW_MODEL: "review-model", AI_REVIEW_API_KEY: "private-key" },
      ignoreDotEnvFiles: true,
      applyToProcessEnv: false,
    });
    expect(resolveReviewModel({ provider: config.aiProvider, model: config.aiModel, review: config.aiReview }))
      .toMatchObject({ provider: "openai", model: "review-model" });
    const displayed = JSON.stringify(formatConfigForDisplay(config, { AI_REVIEW_API_KEY: "private-key" }));
    expect(displayed).toContain('"AI_REVIEW_API_KEY":"(set)"');
    expect(displayed).not.toContain("private-key");
    expect(() => resolveReviewModel({ model: "same-model", review: { model: "same-model" } })).toThrow("different model");
    expect(() => resolveReviewModel({ review: { model: "review-model", baseUrl: "https://example.test/v1" } }))
      .toThrow("AI_REVIEW_API_KEY");
  });
});
