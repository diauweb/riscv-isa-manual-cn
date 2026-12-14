import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { BlockKind, TranslationStatus } from "@riscv-cn/schema";
import {
  AISDKError,
  APICallError,
  LoadAPIKeyError,
  NoObjectGeneratedError,
  RetryError,
  generateText,
  streamText,
  type LanguageModel,
  type LanguageModelUsage,
} from "ai";
import { diffWords } from "diff";
import { parseOptionalReasoningEffort } from "../config.ts";
import {
  DEFAULT_AI_MAX_INPUT_TOKENS,
  DEFAULT_AI_MAX_OUTPUT_TOKENS,
  REASONING_EFFORT_VALUES,
  type ReasoningEffort,
} from "../env-keys.ts";
import { isVerbose, vlog } from "../log.ts";
import {
  extractRiscvMacroTokens,
  hasOuterBookTitleQuotes,
  splitVerbatimFences,
  stripHeadingMarkers,
  stripOuterBookTitleQuotes,
} from "../parser/index.ts";
import { LangSmithBatchTrace, resolveLangSmithConfig } from "./langsmith.ts";
import {
  reviewTranslationPass,
  type RepairTranslations,
  type ReviewModelOptions,
  type ReviewOutcome,
  type TranslationRuleFiles,
} from "./review.ts";

export { REASONING_EFFORT_VALUES, type ReasoningEffort } from "../env-keys.ts";
export const DEFAULT_MAX_INPUT_TOKENS = DEFAULT_AI_MAX_INPUT_TOKENS;
export const DEFAULT_MAX_OUTPUT_TOKENS = DEFAULT_AI_MAX_OUTPUT_TOKENS;

export type SupportedProvider = "deepseek" | "google" | "openai" | "anthropic" | "mock";

export interface ChapterContextBlock {
  unit_id: string;
  kind?: BlockKind;
  en: string;
  zh?: string;
  status?: TranslationStatus;
}

export interface TranslationTarget {
  unit_id: string;
  en: string;
  kind: BlockKind;
  ref_en?: string;
  ref_zh?: string;
}

export interface LlmCallProgressEvent {
  phase: "uploading" | "waiting" | "stream" | "finish";
  /** Prompt / input tokens sent in this LLM call (locally estimated until `exactInput` is true). */
  inputTokens: number;
  /** True when `inputTokens` came from provider-reported `usage.promptTokens`. */
  exactInput: boolean;
  /** Output tokens received in this LLM call (locally estimated until `exactOutput` is true). */
  outputTokens: number;
  /** True when `outputTokens` came from provider-reported `usage.completionTokens`. */
  exactOutput: boolean;
  /** Generation rate in output tokens per second, when measurable. */
  tokPerSec?: number;
  /** Measured generation duration in ms (used for multi-batch summary rate). */
  genMs?: number;
  cachedInputTokens?: number;
  /** 0-based pass index within the chapter batch. */
  passIndex: number;
  /** Total passes planned for the chapter batch. */
  totalPasses: number;
  /** 1-based validation attempt index. */
  attempt: number;
}

export interface TranslateChapterBatchOptions {
  glossaryMarkdown: string;
  /** Optional override for colocated `STANDARDS.md` rules (defaults to reading `./STANDARDS.md`). */
  standardsMarkdown?: string;
  chapterTitle: string;
  chapterBlocks: ChapterContextBlock[];
  targets: TranslationTarget[];
  provider?: string;
  model?: string;
  baseUrl?: string;
  reasoningEffort?: ReasoningEffort | string;
  review?: ReviewModelOptions;
  abortSignal?: AbortSignal;
  deadlineAt?: number;
  /** Soft input token cap used only as guidance for context windowing / pass splitting (never enforced in the AI API). */
  maxInputTokens?: number;
  /** Soft output token cap used only as guidance for multi-pass target splitting (never sent as `maxTokens` to the AI API). */
  maxOutputTokens?: number;
  onLlmProgress?: (event: LlmCallProgressEvent) => void;
  onReviewStart?: () => void;
  onReviewedUnit?: (unitId: string, zh: string) => void;
  onReviewOutcome?: (outcome: ReviewOutcome) => void;
  onPassComplete?: (
    passResults: ReadonlyMap<string, { zh: string; status: TranslationStatus }>,
    info: { passIndex: number; totalPasses: number },
  ) => boolean | void;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export interface ParsedUnitTranslation {
  unit_id: string;
  zh: string;
}

export interface TranslationChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateTranslationCallOptions {
  model: LanguageModel;
  system: string;
  messages: TranslationChatMessage[];
  prompt: string;
  reasoningEffort?: ReasoningEffort;
  providerOptions?: Record<string, Record<string, unknown>>;
  abortSignal?: AbortSignal;
  onHeadersReceived?: () => void;
  onStreamChunk?: (deltaText: string, estimatedCallTokens: number, tokPerSec?: number) => void;
}

export interface GenerateTranslationCallResult {
  object?: {
    translations: ParsedUnitTranslation[];
  };
  text?: string;
  finishReason?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedInputTokens?: number;
  };
  response?: {
    id?: string;
    modelId?: string;
  };
}

export type GenerateTranslationFn = (
  options: GenerateTranslationCallOptions,
) => Promise<GenerateTranslationCallResult>;

let activeGenerateOverride: GenerateTranslationFn | undefined;

/**
 * Test hook to override the underlying LLM translation call in unit tests.
 */
export function setGenerateObjectForTest(fn?: GenerateTranslationFn): void {
  activeGenerateOverride = fn;
}

export function formatUnitFenceTranslations(
  translations: ReadonlyArray<ParsedUnitTranslation>,
): string {
  return translations
    .map((item) => `<translation id="${item.unit_id}">\n${item.zh}\n</translation>`)
    .join("\n\n");
}

function parseUnitFenceResult(rawText: string): {
  translations: ParsedUnitTranslation[];
  hasTrailingUnclosedUnit: boolean;
} {
  const openRe = /<(translation|unit)\s+[^>]*?(?:unit_)?id\s*=\s*["']([^"'\s>]+)["'][^>]*>/gi;
  const opens: Array<{ tag: string; id: string; tagStart: number; bodyStart: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = openRe.exec(rawText)) !== null) {
    opens.push({
      tag: match[1].toLowerCase(),
      id: match[2],
      tagStart: match.index,
      bodyStart: match.index + match[0].length,
    });
  }

  const translations: ParsedUnitTranslation[] = [];
  let hasTrailingUnclosedUnit = false;

  for (let i = 0; i < opens.length; i++) {
    const cur = opens[i];
    const nextOpenStart = i + 1 < opens.length ? opens[i + 1].tagStart : rawText.length;
    const closeRe = new RegExp(`</${cur.tag}\\s*>`, "gi");
    closeRe.lastIndex = cur.bodyStart;
    const closeMatch = closeRe.exec(rawText);
    if (!closeMatch || closeMatch.index > nextOpenStart) {
      if (i === opens.length - 1 && !closeMatch) {
        hasTrailingUnclosedUnit = true;
      }
      continue;
    }
    const zh = rawText
      .slice(cur.bodyStart, closeMatch.index)
      .replace(/^\r?\n/, "")
      .replace(/\r?\n$/, "")
      .trim();
    if (zh.length > 0) {
      translations.push({ unit_id: cur.id, zh });
    }
  }

  return { translations, hasTrailingUnclosedUnit };
}

/**
 * Extracts all complete `<translation id="...">...</translation>` blocks from raw LLM output
 * (also accepting `<unit id="...">...</unit>` as a fallback), tolerating optional markdown code
 * fences, extra attributes, and mid-stream truncation.
 */
export function parseUnitFenceTranslations(rawText: string): ParsedUnitTranslation[] {
  return parseUnitFenceResult(rawText).translations;
}

export const salvageTruncatedTranslations = parseUnitFenceTranslations;

interface InternalGenerateResult {
  object: { translations: ParsedUnitTranslation[] };
  text: string;
  inputTokens: number;
  exactInput: boolean;
  outputTokens: number;
  exactOutput: boolean;
  tokPerSec?: number;
  genMs: number;
  hasTrailingUnclosedUnit: boolean;
  finishReason?: string;
  usage?: GenerateTranslationCallResult["usage"];
  response?: GenerateTranslationCallResult["response"];
}

interface FetchObserver {
  onRequestStart?: () => void;
  onHeadersReceived?: () => void;
  tapOpenAiReasoning?: (delta: string) => void;
}

function createStreamingTokenEstimator() {
  let ascii = 0;
  let nonAscii = 0;
  return {
    add(delta: string): number {
      for (let i = 0; i < delta.length; i++) {
        if (delta.charCodeAt(i) < 0x80) ascii++;
        else nonAscii++;
      }
      return Math.ceil(ascii / 3.5 + nonAscii * 1.1);
    },
    current(): number {
      return Math.ceil(ascii / 3.5 + nonAscii * 1.1);
    },
  };
}

function estimatePromptTokens(
  system: string,
  messages: ReadonlyArray<TranslationChatMessage>,
): number {
  let total = estimateTokens(system) + 4;
  for (const msg of messages) {
    total += estimateTokens(msg.content) + 4;
  }
  return total;
}

function computeStreamTokPerSec(
  outputTokens: number,
  firstChunkAt: number,
  now: number,
): number | undefined {
  if (outputTokens <= 0) return undefined;
  const elapsedMs = now - firstChunkAt;
  if (elapsedMs < 150) return undefined;
  return outputTokens / (elapsedMs / 1000);
}

function computeFinalTokPerSec(
  outputTokens: number,
  callStartedAt: number,
  firstChunkAt: number | null,
  finishedAt: number,
): { tokPerSec?: number; genMs: number } {
  if (outputTokens <= 0) return { genMs: 0 };
  const streamMs = firstChunkAt !== null ? finishedAt - firstChunkAt : 0;
  const totalMs = finishedAt - callStartedAt;
  const genMs = streamMs >= 100 ? streamMs : totalMs;
  if (genMs < 20) return { genMs };
  return {
    tokPerSec: outputTokens / (genMs / 1000),
    genMs,
  };
}

function normalizeUsage(
  raw?: GenerateTranslationCallResult["usage"],
): GenerateTranslationCallResult["usage"] {
  if (!raw) return undefined;
  const promptOk = Number.isFinite(raw.promptTokens);
  const completionOk = Number.isFinite(raw.completionTokens);
  if (!promptOk && !completionOk) return undefined;
  const promptTokens = promptOk ? raw.promptTokens : 0;
  const completionTokens = completionOk ? raw.completionTokens : 0;
  const totalTokens = Number.isFinite(raw.totalTokens)
    ? raw.totalTokens
    : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens, cachedInputTokens: raw.cachedInputTokens };
}

function fromAiSdkUsage(
  usage: LanguageModelUsage | undefined,
): GenerateTranslationCallResult["usage"] {
  if (!usage) return undefined;
  return normalizeUsage({
    promptTokens: usage.inputTokens ?? Number.NaN,
    completionTokens: usage.outputTokens ?? Number.NaN,
    totalTokens: usage.totalTokens ?? Number.NaN,
    cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens,
  });
}

async function runGenerateCall(
  opts: GenerateTranslationCallOptions,
  estimatedInputTokens: number,
  fetchObserver?: { current?: FetchObserver },
): Promise<InternalGenerateResult> {
  const callStartedAt = performance.now();
  let firstChunkAt: number | null = null;

  if (activeGenerateOverride) {
    const estimator = createStreamingTokenEstimator();
    const res = await activeGenerateOverride({
      ...opts,
      onHeadersReceived: () => {
        opts.onHeadersReceived?.();
      },
      onStreamChunk: (deltaText) => {
        const now = performance.now();
        if (firstChunkAt === null) firstChunkAt = now;
        const est = estimator.add(deltaText);
        const rate = computeStreamTokPerSec(est, firstChunkAt, now);
        opts.onStreamChunk?.(deltaText, est, rate);
      },
    });
    const finishedAt = performance.now();
    const text =
      res.text ?? (res.object ? formatUnitFenceTranslations(res.object.translations) : "");
    const parsed = res.object
      ? { translations: res.object.translations, hasTrailingUnclosedUnit: false }
      : parseUnitFenceResult(text);
    const exactInput = Number.isFinite(res.usage?.promptTokens);
    const inputTokens = exactInput ? res.usage!.promptTokens : estimatedInputTokens;
    const exactOutput = Number.isFinite(res.usage?.completionTokens);
    const outputTokens = exactOutput
      ? res.usage!.completionTokens
      : Math.max(estimator.current(), estimateTokens(text));
    const { tokPerSec, genMs } = computeFinalTokPerSec(
      outputTokens,
      callStartedAt,
      firstChunkAt,
      finishedAt,
    );
    return {
      object: { translations: parsed.translations },
      text,
      inputTokens,
      exactInput,
      outputTokens,
      exactOutput,
      tokPerSec,
      genMs,
      hasTrailingUnclosedUnit: parsed.hasTrailingUnclosedUnit,
      finishReason: res.finishReason,
      usage: normalizeUsage(res.usage),
      response: res.response,
    };
  }

  const textChunks: string[] = [];
  const estimator = createStreamingTokenEstimator();
  let streamStarted = false;

  const recordStreamDelta = (delta: string) => {
    if (delta.length === 0) return;
    streamStarted = true;
    const now = performance.now();
    if (firstChunkAt === null) firstChunkAt = now;
    const est = estimator.add(delta);
    const rate = computeStreamTokPerSec(est, firstChunkAt, now);
    opts.onStreamChunk?.(delta, est, rate);
  };

  const includeTemperature = opts.reasoningEffort === undefined || opts.reasoningEffort === "none";

  if (fetchObserver) {
    fetchObserver.current = {
      onHeadersReceived: () => {
        if (!streamStarted) {
          opts.onHeadersReceived?.();
        }
      },
      tapOpenAiReasoning: (delta) => {
        recordStreamDelta(delta);
      },
    };
  }

  try {
    // Intentionally omit `maxOutputTokens`: token budgets are soft caps for document/pass splitting guidance only, never enforced in the AI API call.
    const stream = streamText({
      model: opts.model,
      ...(includeTemperature ? { temperature: 0 } : {}),
      ...(opts.reasoningEffort ? { reasoning: opts.reasoningEffort } : {}),
      ...(opts.providerOptions ? { providerOptions: opts.providerOptions as never } : {}),
      ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
      instructions: opts.system,
      messages: opts.messages,
      onError: () => {},
    });

    let finishReason: string | undefined;
    let rawUsage: GenerateTranslationCallResult["usage"];
    let responseMeta: GenerateTranslationCallResult["response"];

    for await (const part of stream.fullStream) {
      if (part.type === "text-delta") {
        if (part.text.length > 0) {
          textChunks.push(part.text);
          recordStreamDelta(part.text);
        }
      } else if (part.type === "reasoning-delta") {
        recordStreamDelta(part.text);
      } else if (part.type === "finish-step") {
        responseMeta = {
          id: part.response.id,
          modelId: part.response.modelId,
        };
      } else if (part.type === "finish") {
        finishReason = part.finishReason;
        rawUsage = fromAiSdkUsage(part.totalUsage);
      } else if (part.type === "error") {
        throw part.error;
      }
    }

    const finishedAt = performance.now();
    const text = textChunks.join("");
    const parsed = parseUnitFenceResult(text);
    const exactInput = Number.isFinite(rawUsage?.promptTokens);
    const inputTokens = exactInput ? rawUsage!.promptTokens : estimatedInputTokens;
    const exactOutput = Number.isFinite(rawUsage?.completionTokens);
    const outputTokens = exactOutput ? rawUsage!.completionTokens : estimator.current();
    const { tokPerSec, genMs } = computeFinalTokPerSec(
      outputTokens,
      callStartedAt,
      firstChunkAt,
      finishedAt,
    );
    return {
      object: { translations: parsed.translations },
      text,
      inputTokens,
      exactInput,
      outputTokens,
      exactOutput,
      tokPerSec,
      genMs,
      hasTrailingUnclosedUnit: parsed.hasTrailingUnclosedUnit,
      finishReason,
      usage: normalizeUsage(rawUsage),
      response: responseMeta,
    };
  } finally {
    if (fetchObserver) {
      fetchObserver.current = undefined;
    }
  }
}

function countTokens(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

interface InlineCodeSpanMatch {
  start: number;
  end: number;
  inner: string;
}

const TRAILING_DUP_BACKTICK_FOLLOWERS = /[\s.,;:!?)\]}，。；：！？）》】」]/;

/**
 * Finds AsciiDoc constrained (`...`) and unconstrained (``...``) inline code spans
 * on a single cleaned line, ignoring stray/unmatched backticks from upstream typos.
 */
function findInlineCodeSpansOnLine(cleanedLine: string): InlineCodeSpanMatch[] {
  const spans: InlineCodeSpanMatch[] = [];
  let i = 0;

  while (i < cleanedLine.length) {
    if (cleanedLine[i] !== "`") {
      i++;
      continue;
    }

    let runEnd = i;
    while (runEnd < cleanedLine.length && cleanedLine[runEnd] === "`") {
      runEnd++;
    }
    const runLen = runEnd - i;

    if (runLen >= 2) {
      const closeIdx = cleanedLine.indexOf("`".repeat(runLen), runEnd);
      if (closeIdx > runEnd) {
        const inner = cleanedLine.slice(runEnd, closeIdx);
        if (inner.length > 0 && !inner.includes("`")) {
          spans.push({ start: i, end: closeIdx + runLen, inner });
          i = closeIdx + runLen;
          continue;
        }
      }
      i = runEnd;
      continue;
    }

    // Constrained single-backtick opener cannot be followed by whitespace or EOL.
    const next = i + 1 < cleanedLine.length ? cleanedLine[i + 1] : "";
    if (!next || /\s/.test(next)) {
      i = runEnd;
      continue;
    }

    const closeIdx = cleanedLine.indexOf("`", runEnd);
    if (closeIdx <= runEnd || /\s/.test(cleanedLine[closeIdx - 1])) {
      // Closer preceded by whitespace is an opener for a later span, not a closer.
      i = runEnd;
      continue;
    }

    let closeRunEnd = closeIdx;
    while (closeRunEnd < cleanedLine.length && cleanedLine[closeRunEnd] === "`") {
      closeRunEnd++;
    }
    const follower = closeRunEnd < cleanedLine.length ? cleanedLine[closeRunEnd] : "";
    const spanEnd =
      closeRunEnd - closeIdx >= 2 &&
      (closeRunEnd === cleanedLine.length || TRAILING_DUP_BACKTICK_FOLLOWERS.test(follower))
        ? closeRunEnd
        : closeIdx + 1;

    spans.push({ start: i, end: spanEnd, inner: cleanedLine.slice(runEnd, closeIdx) });
    i = spanEnd;
  }

  return spans;
}

function replaceInlineCodeSpansOnLine(cleanedLine: string, replacement: string): string {
  const spans = findInlineCodeSpansOnLine(cleanedLine);
  if (spans.length === 0) return cleanedLine;

  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += cleanedLine.slice(cursor, span.start) + replacement;
    cursor = span.end;
  }
  out += cleanedLine.slice(cursor);
  return out;
}

function extractInlineCodeSpans(text: string): string[] {
  // Strip AsciiDoc curved quotation marks ("`...`" and '`...`', which may wrap across lines)
  // before scanning non-fenced chunks for inline monospace (`...` / ``...``).
  const withoutCurvedQuotes = text
    .replace(/\r\n?/g, "\n")
    .replace(/"`[^`]*`"|'`[^`]*`'/g, " ");
  const spans: string[] = [];

  for (const chunk of splitVerbatimFences(withoutCurvedQuotes)) {
    if (chunk.fenced) continue;
    for (const rawLine of chunk.text.split("\n")) {
      // Ignore legacy LaTeX double-backtick quotes (``word'') before matching ``code`` or `code`,
      // and normalize both constrained (`...`) and unconstrained (``...``) spans to `...`.
      const line = rawLine.replace(/``[^`\n]+?''/g, " ");
      for (const span of findInlineCodeSpansOnLine(line)) {
        spans.push(`\`${span.inner}\``);
      }
    }
  }

  return spans;
}

function extractXrefTargets(text: string): string[] {
  return [...text.matchAll(/<<([^>\n]+)>>/g)].map((m) => {
    const inner = m[1];
    const commaIdx = inner.indexOf(",");
    return (commaIdx >= 0 ? inner.slice(0, commaIdx) : inner).trim();
  });
}

function extractMathExpressions(text: string): string[] {
  return [...text.matchAll(/(?:stem|latexmath):\[(?:[^\]\\]|\\.)*\]/g)].map((m) => m[0]);
}

function extractTemplateDirectives(text: string): string[] {
  return [...text.matchAll(/\{%-?[\s\S]*?-?%\}|\{\{[\s\S]*?\}\}/g)].map((m) => {
    const raw = m[0];
    if (raw.startsWith("{%")) {
      const inner = raw.slice(2, -2).replace(/^-|-$/g, "").replace(/\s+/g, " ").trim();
      return `{% ${inner} %}`;
    }
    const inner = raw.slice(2, -2).replace(/\s+/g, " ").trim();
    return `{{ ${inner} }}`;
  });
}

const CJK_IDEOGRAPH_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Strips verbatim code/listing/literal/passthrough fences, AsciiDoc curved-quote backticks,
 * inline passthroughs, stem/latexmath formulas, and inline backtick code spans.
 * Preserves bare URLs (`https://...`) so punctuation-spacing checks can see URL schemes.
 */
function stripVerbatimAndInlineCode(adoc: string): string {
  const withoutCurvedQuotes = adoc
    .replace(/\r\n?/g, "\n")
    .replace(/"`[^`]*`"|'`[^`]*`'/g, " ");
  return splitVerbatimFences(withoutCurvedQuotes)
    .filter((chunk) => !chunk.fenced)
    .map((chunk) =>
      chunk.text
        .replace(/\+\+\+[\s\S]*?\+\+\+|pass:\w*\[[^\]]*\]/g, "<PASS>")
        .replace(/(?:stem|latexmath):\[(?:[^\]\\]|\\.)*\]/g, "<MATH>")
        .replace(/``[^`\n]+?''/g, " ")
        .split("\n")
        .map((line) => replaceInlineCodeSpansOnLine(line, "<CODE>"))
        .join("\n"),
    )
    .join("\n");
}

function maskUrlBracketLabels(cleanText: string): string {
  return cleanText.replace(
    /(?:https?|ftp|irc):\/\/[^\s\[]+\[[^\]]*\]|link:[^\s\[]+\[[^\]]*\]/g,
    "<LINK>",
  );
}

function extractHashAnchorIds(cleanNoLinks: string): string[] {
  return [
    ...cleanNoLinks.matchAll(/\[#([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*,[^\]]*)?\]/g),
  ].map((m) => m[1]);
}

function extractDoubleBracketAnchorIds(cleanNoLinks: string): string[] {
  return [
    ...cleanNoLinks.matchAll(/\[\[([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*,[^\]]*)?\]\]/g),
  ].map((m) => m[1]);
}

function extractAdmonitionMarkers(cleanNoLinks: string): string[] {
  const markers: string[] = [];
  for (const m of cleanNoLinks.matchAll(
    /^[ \t]*(?:(NOTE|TIP|IMPORTANT|WARNING|CAUTION):(?=\s)|\[(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$)/gm,
  )) {
    markers.push(m[1] ? `${m[1]}:` : `[${m[2]}]`);
  }
  return markers;
}

function scanAnchorSpanIssues(
  cleanNoLinks: string,
  opts: { checkBalance: boolean; checkCjk: boolean },
): string[] {
  const issues: string[] = [];
  const tagRe = /\[#([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*,[^\]]*)?\](#{0,2})/g;
  let tm: RegExpExecArray | null;

  while ((tm = tagRe.exec(cleanNoLinks)) !== null) {
    const [fullTag, id, hashes] = tm;
    const tagStart = tm.index;
    const bodyStart = tagStart + fullTag.length;

    if (hashes === "") {
      if (opts.checkBalance) {
        const lineStart = cleanNoLinks.lastIndexOf("\n", tagStart - 1) + 1;
        const lineEndIdx = cleanNoLinks.indexOf("\n", bodyStart);
        const line = cleanNoLinks.slice(
          lineStart,
          lineEndIdx === -1 ? cleanNoLinks.length : lineEndIdx,
        );
        if (!/^\s*\[#[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*,[^\]]*)?\]\s*$/.test(line)) {
          issues.push(
            `[#isodir2-10] Inline anchor "[#${id}]" is missing its "#...#" or "##...##" text span.`,
          );
        }
      }
      continue;
    }

    if (hashes === "##") {
      if (opts.checkBalance) {
        const closeIdx = cleanNoLinks.indexOf("##", bodyStart);
        if (closeIdx === -1) {
          issues.push(`[#isodir2-10] Unclosed unconstrained anchor span "[#${id}]##...##".`);
        } else if (
          /\[#[A-Za-z_:][A-Za-z0-9_.:-]*/.test(cleanNoLinks.slice(bodyStart, closeIdx))
        ) {
          issues.push(
            `[#isodir2-10] Anchor span "[#${id}]##" is missing its closing "##" before the next "[#...]" anchor.`,
          );
        }
      }
      continue;
    }

    // Single-hash span: [#id]#...#
    if (opts.checkCjk) {
      const prevChar = tagStart > 0 ? cleanNoLinks[tagStart - 1] : "";
      if (CJK_IDEOGRAPH_RE.test(prevChar)) {
        issues.push(
          `[#isodir2-10] Single-hash span "[#${id}]#" touches Chinese character "${prevChar}" without spaces; use "[#${id}]##...##".`,
        );
      }
    }

    const rest = cleanNoLinks.slice(bodyStart);
    const closeMatch = /(?<!\[)(?<!#)#(?!#)/.exec(rest);
    if (!closeMatch) {
      if (opts.checkBalance) {
        issues.push(`[#isodir2-10] Unclosed anchor span "[#${id}]#...#".`);
      }
    } else {
      const swallowsNextAnchor = /\[#[A-Za-z_:][A-Za-z0-9_.:-]*/.test(
        rest.slice(0, closeMatch.index),
      );
      if (swallowsNextAnchor) {
        if (opts.checkBalance) {
          issues.push(
            `[#isodir2-10] Anchor span "[#${id}]#" is missing its closing "#" before the next "[#...]" anchor.`,
          );
        }
      } else if (opts.checkCjk) {
        const afterChar = rest[closeMatch.index + 1] ?? "";
        if (CJK_IDEOGRAPH_RE.test(afterChar)) {
          issues.push(
            `[#isodir2-10] Single-hash span "[#${id}]#...#" touches Chinese character "${afterChar}" without spaces; use "[#${id}]##...##".`,
          );
        }
      }
    }
  }

  return issues;
}

/**
 * Verifies that structural invariants (inline backticks, <<xref>> targets,
 * stem/latexmath blocks, RISC-V custom macros, and markerless headings) are preserved from EN to ZH.
 */
export function validateTranslationStructure(
  en: string,
  zh: string,
  kind?: BlockKind,
): ValidationResult {
  const errors: string[] = [];

  if (en.trim().length > 0 && zh.trim().length === 0) {
    errors.push("Translated text is empty.");
    return { ok: false, errors };
  }

  // 1. Inline backtick code spans
  const enCode = countTokens(extractInlineCodeSpans(en));
  const zhCode = countTokens(extractInlineCodeSpans(zh));
  for (const [token, count] of enCode) {
    if ((zhCode.get(token) ?? 0) < count) {
      errors.push(`Missing inline code span: ${token}`);
    }
  }
  for (const match of zh.matchAll(/[“‘]`([^`\n]+)`[”’]/g)) {
    const span = `\`${match[1]}\``;
    if (!enCode.has(span)) {
      errors.push(
        `Malformed curved quote around non-code text (${match[0]}): use Chinese quotes (“...” / ‘...’) without backticks.`,
      );
    }
  }

  // 2. <<xref>> targets
  const enXrefs = countTokens(extractXrefTargets(en));
  const zhXrefs = countTokens(extractXrefTargets(zh));
  for (const [target, count] of enXrefs) {
    if ((zhXrefs.get(target) ?? 0) < count) {
      errors.push(`Missing cross-reference target: <<${target}>>`);
    }
  }

  // 3. stem:[...] and latexmath:[...] expressions
  const enMath = countTokens(extractMathExpressions(en));
  const zhMath = countTokens(extractMathExpressions(zh));
  for (const [expr, count] of enMath) {
    if ((zhMath.get(expr) ?? 0) < count) {
      errors.push(`Missing math expression: ${expr}`);
    }
  }

  // 4. RISC-V custom inline macros
  const enMacros = countTokens(extractRiscvMacroTokens(en));
  const zhMacros = countTokens(extractRiscvMacroTokens(zh));
  for (const [token, count] of enMacros) {
    if ((zhMacros.get(token) ?? 0) < count) {
      errors.push(`Missing RISC-V macro: ${token}`);
    }
  }

  // 4b. Liquid template directives ({% ... %} and {{ ... }})
  const enTemplates = countTokens(extractTemplateDirectives(en));
  const zhTemplates = countTokens(extractTemplateDirectives(zh));
  for (const [directive, count] of enTemplates) {
    if ((zhTemplates.get(directive) ?? 0) < count) {
      errors.push(`Missing template directive: ${directive}`);
    }
  }

  // 5. Headings are stored without leading AsciiDoc '=' markers or outer Chinese book-title quotes
  if (kind === "heading" && /^=+\s+/.test(zh.trim())) {
    errors.push("Heading translation must not start with AsciiDoc '=' markers.");
  }
  if (kind === "heading" && hasOuterBookTitleQuotes(zh)) {
    errors.push("Heading translation must not be wrapped in Chinese book-title quotes (《...》).");
  }

  // 6. Leaked {#...} STANDARDS.md rule identifiers
  const enRuleIds = new Set(
    [...en.matchAll(/\{#[a-z0-9-]+\}/gi)].map((m) => m[0].toLowerCase()),
  );
  const seenLeakedRuleIds = new Set<string>();
  for (const m of zh.matchAll(/\{#[a-z0-9-]+\}/gi)) {
    const token = m[0];
    const lower = token.toLowerCase();
    if (!enRuleIds.has(lower) && !seenLeakedRuleIds.has(lower)) {
      seenLeakedRuleIds.add(lower);
      errors.push(`[#standards-id] Do not output rule identifier "${token}" in translation.`);
    }
  }

  // 7. AsciiDoc [#id] / [[id]] anchor conservation and [#isodir2-10] span balance / CJK adjacency
  const enClean = stripVerbatimAndInlineCode(en);
  const zhClean = stripVerbatimAndInlineCode(zh);
  const enNoLinks = maskUrlBracketLabels(enClean);
  const zhNoLinks = maskUrlBracketLabels(zhClean);

  const enHashAnchors = countTokens(extractHashAnchorIds(enNoLinks));
  const zhHashAnchors = countTokens(extractHashAnchorIds(zhNoLinks));
  for (const [id, count] of enHashAnchors) {
    if ((zhHashAnchors.get(id) ?? 0) < count) {
      errors.push(`Missing AsciiDoc anchor: [#${id}]`);
    }
  }

  const enDoubleAnchors = countTokens(extractDoubleBracketAnchorIds(enNoLinks));
  const zhDoubleAnchors = countTokens(extractDoubleBracketAnchorIds(zhNoLinks));
  for (const [id, count] of enDoubleAnchors) {
    const excessHashForId = Math.max(
      0,
      (zhHashAnchors.get(id) ?? 0) - (enHashAnchors.get(id) ?? 0),
    );
    if ((zhDoubleAnchors.get(id) ?? 0) + excessHashForId < count) {
      errors.push(`Missing AsciiDoc anchor: [[${id}]]`);
    }
  }

  const enBalanceOk =
    scanAnchorSpanIssues(enNoLinks, { checkBalance: true, checkCjk: false }).length === 0;
  errors.push(
    ...scanAnchorSpanIssues(zhNoLinks, { checkBalance: enBalanceOk, checkCjk: true }),
  );

  // 8. [#isodir2-10] Constrained single-underscore italic _..._ touching CJK without spaces
  const zhProseForItalics = zhNoLinks
    .replace(
      /(?:insn|inst|csr|ext|extlink|insnlink|qty|cite|image)::?[A-Za-z0-9_.*+/:-]*\[[^\]]*\]/g,
      "<MACRO>",
    )
    .replace(/<<[^>\n]+>>/g, "<XREF>")
    .replace(/\[#[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*,[^\]]*)?\]/g, "<ANCHOR>")
    .replace(/\[\[[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*,[^\]]*)?\]\]/g, "<ANCHOR>")
    .replace(/(?:https?|ftp|irc):\/\/\S+/g, "<URL>");
  const seenBadItalics = new Set<string>();
  for (const m of zhProseForItalics.matchAll(
    /(?<![A-Za-z0-9_])_([^\s_][^_\n]*?[^\s_]|[^\s_])_(?![A-Za-z0-9_])/g,
  )) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const before = start > 0 ? zhProseForItalics[start - 1] : "";
    const after = zhProseForItalics[end] ?? "";
    if ((CJK_IDEOGRAPH_RE.test(before) || CJK_IDEOGRAPH_RE.test(after)) && !seenBadItalics.has(m[0])) {
      seenBadItalics.add(m[0]);
      errors.push(
        `[#isodir2-10] Constrained italic "${m[0]}" touches Chinese characters without spaces; use "__...__".`,
      );
    }
  }

  // 9. [#gbt11-19] Verbatim AsciiDoc admonition markers
  const enAdmonMarkers = countTokens(extractAdmonitionMarkers(enNoLinks));
  const zhAdmonMarkers = countTokens(extractAdmonitionMarkers(zhNoLinks));
  for (const [marker, count] of enAdmonMarkers) {
    if ((zhAdmonMarkers.get(marker) ?? 0) < count) {
      errors.push(`[#gbt11-19] Preserve AsciiDoc admonition marker "${marker}" verbatim.`);
    }
  }

  // 10. [#style-5] Residual ASCII space after full-width Chinese punctuation (exempting AsciiDoc ` +\n`, table `|`/`!`, and bare URLs)
  const trailingSpace =
    /[、，。；：！？] +(?![ +]*(?:(?:\n|$)|[<>.^a-z0-9+]*[|!])|(?:https?|ftp|irc):\/\/|mailto:)/.exec(
      zhClean,
    );
  if (trailingSpace) {
    const idx = trailingSpace.index ?? 0;
    const snippet = zhClean.slice(Math.max(0, idx - 6), idx + 14).replace(/\n/g, " ");
    errors.push(
      `[#style-5] Remove ASCII space after full-width Chinese punctuation near "${snippet}".`,
    );
  }

  return { ok: errors.length === 0, errors };
}

export function resolveReasoningEffort(explicit?: string): ReasoningEffort | undefined {
  if (explicit !== undefined) {
    const parsed = parseOptionalReasoningEffort(explicit, "AI_REASONING_EFFORT");
    if (parsed) return parsed;
    throw new Error(
      `Invalid AI_REASONING_EFFORT value: "${explicit}". Expected one of: ${REASONING_EFFORT_VALUES.join(", ")}.`,
    );
  }
  return parseOptionalReasoningEffort(process.env.AI_REASONING_EFFORT, "AI_REASONING_EFFORT");
}

export function resolveProvider(provider?: string): SupportedProvider {
  const raw = (provider?.trim() || process.env.AI_PROVIDER?.trim() || "openai").toLowerCase();
  if (
    raw === "deepseek" ||
    raw === "google" ||
    raw === "openai" ||
    raw === "anthropic" ||
    raw === "mock"
  ) {
    return raw;
  }
  throw new Error(
    `Unsupported AI provider: ${raw}. Expected deepseek, google, openai, anthropic, or mock.`,
  );
}

export function defaultModelForProvider(provider: SupportedProvider): string {
  switch (provider) {
    case "deepseek":
      return "deepseek-flash";
    case "google":
      return "gemini-4-hydrogen";
    case "openai":
      return "gpt-6-luna";
    case "anthropic":
      return "claude-haiku-5-5";
    case "mock":
      return "mock-deterministic";
  }
}

function getProviderBaseUrlFromEnv(provider: Exclude<SupportedProvider, "mock">): string | undefined {
  switch (provider) {
    case "deepseek":
      return process.env.DEEPSEEK_BASE_URL?.trim() || undefined;
    case "google":
      return process.env.GOOGLE_GENERATIVE_AI_BASE_URL?.trim() || undefined;
    case "openai":
      return process.env.OPENAI_BASE_URL?.trim() || undefined;
    case "anthropic":
      return process.env.ANTHROPIC_BASE_URL?.trim() || undefined;
  }
}

function resolveBaseUrl(
  provider: Exclude<SupportedProvider, "mock">,
  baseUrl?: string,
): string | undefined {
  return (
    baseUrl?.trim() || getProviderBaseUrlFromEnv(provider) || process.env.AI_BASE_URL?.trim() || undefined
  );
}

export function resolveReviewModel(options: {
  provider?: string;
  model?: string;
  baseUrl?: string;
  review?: ReviewModelOptions;
}): (ReviewModelOptions & { provider: SupportedProvider }) | undefined {
  const review = options.review;
  if (!review) return undefined;
  const translationProvider = resolveProvider(options.provider);
  const provider = resolveProvider(review.provider ?? translationProvider);
  const translationModel =
    options.model?.trim() || process.env.AI_MODEL?.trim() || defaultModelForProvider(translationProvider);
  const model = review.model.trim();
  if (!model || model.toLowerCase() === translationModel.toLowerCase()) {
    throw new Error("AI_REVIEW_MODEL must be set to a different model than the translation model");
  }
  if ((provider === "mock") !== (translationProvider === "mock")) {
    throw new Error("The mock provider is supported only when both translation and review use it");
  }
  const inheritedBaseUrl = provider === "mock"
    ? undefined
    : provider === translationProvider
      ? resolveBaseUrl(provider, options.baseUrl)
      : getProviderBaseUrlFromEnv(provider);
  const baseUrl = review.baseUrl?.trim() || inheritedBaseUrl;
  const apiKey = review.apiKey?.trim() || undefined;
  if (
    provider !== "mock" &&
    baseUrl?.replace(/\/+$/, "") !== inheritedBaseUrl?.replace(/\/+$/, "") &&
    !apiKey
  ) {
    throw new Error("AI_REVIEW_API_KEY is required for a separate AI_REVIEW_BASE_URL");
  }
  return { ...review, model, provider, baseUrl, apiKey };
}

function extractSseReasoningDelta(line: string): string {
  if (!line.startsWith("data:")) return "";
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return "";
  try {
    const parsed = JSON.parse(payload) as {
      choices?: Array<{
        delta?: { reasoning_content?: unknown; reasoning?: unknown };
      }>;
    };
    const delta = parsed.choices?.[0]?.delta;
    if (typeof delta?.reasoning_content === "string") return delta.reasoning_content;
    if (typeof delta?.reasoning === "string") return delta.reasoning;
  } catch {
    // Ignore malformed SSE lines; downstream SDK parser handles stream integrity.
  }
  return "";
}

function createObservedFetch(
  provider: Exclude<SupportedProvider, "mock">,
  fetchObserver?: { current?: FetchObserver },
): typeof fetch {
  return (async (input, init) => {
    fetchObserver?.current?.onRequestStart?.();
    const res = await globalThis.fetch(input, init);
    if (res.ok) {
      fetchObserver?.current?.onHeadersReceived?.();
    }
    if (
      provider === "openai" &&
      res.ok &&
      res.body &&
      fetchObserver?.current?.tapOpenAiReasoning &&
      res.headers.get("content-type")?.includes("text/event-stream")
    ) {
      const tap = fetchObserver.current.tapOpenAiReasoning;
      const decoder = new TextDecoder();
      let lineBuffer = "";
      const drainSseLines = (text: string, flushAll: boolean) => {
        lineBuffer += text;
        let nlIdx = lineBuffer.indexOf("\n");
        while (nlIdx >= 0) {
          const delta = extractSseReasoningDelta(lineBuffer.slice(0, nlIdx).trim());
          lineBuffer = lineBuffer.slice(nlIdx + 1);
          if (delta.length > 0) tap(delta);
          nlIdx = lineBuffer.indexOf("\n");
        }
        if (flushAll && lineBuffer.length > 0) {
          const delta = extractSseReasoningDelta(lineBuffer.trim());
          lineBuffer = "";
          if (delta.length > 0) tap(delta);
        }
      };

      const tappedBody = res.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            drainSseLines(decoder.decode(chunk, { stream: true }), false);
          },
          flush() {
            drainSseLines(decoder.decode(), true);
          },
        }),
      );
      return new Response(tappedBody, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }
    return res;
  }) as typeof fetch;
}

function getLanguageModel(
  provider: Exclude<SupportedProvider, "mock">,
  modelId: string,
  effectiveBaseUrl?: string,
  fetchObserver?: { current?: FetchObserver },
  apiKey?: string,
): LanguageModel {
  const customFetch = createObservedFetch(provider, fetchObserver);
  const options = {
    ...(effectiveBaseUrl ? { baseURL: effectiveBaseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    fetch: customFetch,
  };
  switch (provider) {
    case "deepseek":
      return createDeepSeek(options)(modelId);
    case "google":
      return createGoogleGenerativeAI(options)(modelId);
    case "openai":
      // Use Chat Completions (`.chat`) so custom `OPENAI_BASE_URL` / `AI_BASE_URL` gateways
      // receive `chat.completions` + `stream_options: { include_usage: true }`.
      return createOpenAI(options).chat(modelId);
    case "anthropic":
      return createAnthropic(options)(modelId);
  }
}

function truncateText(text: string, maxLen = 300): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen)}...`;
}

function describeLlmError(err: unknown): string {
  if (RetryError.isInstance(err)) {
    const inner = err.lastError ? describeLlmError(err.lastError) : err.message;
    return `${err.message} (last error: ${inner})`;
  }

  if (APICallError.isInstance(err)) {
    const parts: string[] = [];
    parts.push(err.statusCode !== undefined ? `HTTP ${err.statusCode} ${err.message}` : err.message);
    if (err.url) {
      parts.push(`url: ${err.url}`);
    }
    const body = err.responseBody ? truncateText(err.responseBody) : "";
    if (body) {
      parts.push(`response: ${body}`);
    }
    return parts.join(" | ");
  }

  if (NoObjectGeneratedError.isInstance(err)) {
    const causeMsg =
      err.cause instanceof Error ? err.cause.message : err.cause ? String(err.cause) : "";
    const parts = [err.message];
    if (causeMsg) parts.push(`cause: ${causeMsg}`);
    if (err.text) parts.push(`raw: ${truncateText(err.text)}`);
    return parts.join(" | ");
  }

  if (LoadAPIKeyError.isInstance(err) || AISDKError.isInstance(err)) {
    const causeMsg =
      err.cause instanceof Error ? err.cause.message : err.cause ? String(err.cause) : "";
    return causeMsg ? `${err.name}: ${err.message} (cause: ${causeMsg})` : `${err.name}: ${err.message}`;
  }

  if (err instanceof Error) {
    const causeMsg =
      err.cause instanceof Error ? err.cause.message : err.cause ? String(err.cause) : "";
    return causeMsg ? `${err.message} (cause: ${causeMsg})` : err.message;
  }

  return String(err);
}

function formatLlmCallError(
  err: unknown,
  ctx: {
    provider: string;
    modelId: string;
    baseUrl?: string;
    reasoningEffort?: ReasoningEffort;
    attempt: number;
    maxAttempts: number;
    chapterTitle: string;
  },
): Error {
  const targetMeta = [
    `${ctx.provider}/${ctx.modelId}`,
    ...(ctx.baseUrl ? [`baseUrl=${ctx.baseUrl}`] : []),
    ...(ctx.reasoningEffort ? [`reasoning=${ctx.reasoningEffort}`] : []),
    `attempt ${ctx.attempt}/${ctx.maxAttempts}`,
    `chapter "${ctx.chapterTitle}"`,
  ].join(", ");

  return new Error(`LLM call failed (${targetMeta}): ${describeLlmError(err)}`, { cause: err });
}

function mockTranslateUnit(target: TranslationTarget): string {
  const text = target.en;
  if (target.kind === "heading") {
    return `[ZH] ${stripHeadingMarkers(text)}`;
  }

  if (target.kind === "list") {
    const lines = text.split("\n");
    return lines
      .map((line) => {
        const listMatch = line.match(/^(\s*(?:\*+|\.+|-|[^\s:]+::)\s+)(.+)$/);
        if (listMatch) {
          return `${listMatch[1]}[ZH] ${listMatch[2]}`;
        }
        return line;
      })
      .join("\n");
  }

  if (target.kind === "table") {
    const lines = text.split("\n");
    let annotated = false;
    return lines
      .map((line) => {
        const trimmed = line.trim();
        if (
          trimmed === "|===" ||
          trimmed.startsWith("[") ||
          trimmed.startsWith(".") ||
          trimmed.length === 0
        ) {
          return line;
        }
        if (line.startsWith("| ") && !annotated) {
          annotated = true;
          return `| [ZH] ${line.slice(2)}`;
        }
        return line;
      })
      .join("\n");
  }

  if (target.kind === "block" || target.kind === "paragraph") {
    const lines = text.split("\n");
    const out: string[] = [];
    let inserted = false;
    for (const line of lines) {
      const trimmed = line.trim();
      const isStructural =
        trimmed === "====" ||
        trimmed === "----" ||
        trimmed === "****" ||
        trimmed === "--" ||
        trimmed === "____" ||
        trimmed === "|===" ||
        trimmed === "!===" ||
        trimmed.startsWith("[") ||
        /^\.[^\s.]/.test(trimmed) ||
        /^(?:\{%-?[\s\S]*?-?%\}|\{\{[\s\S]*?\}\})$/.test(trimmed);
      if (!isStructural && !inserted && trimmed.length > 0) {
        inserted = true;
        const markerMatch =
          /^([ \t]*(?:=+\s+|(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION):\s+|(?:\*+|\.+|-)\s+|[|!]\s+))(.+)$/.exec(
            line,
          );
        if (markerMatch) {
          out.push(`${markerMatch[1]}[ZH] ${markerMatch[2]}`);
        } else {
          out.push(`[ZH] ${line}`);
        }
      } else {
        out.push(line);
      }
    }
    return inserted ? out.join("\n") : `[ZH] ${text}`;
  }

  return `[ZH] ${text}`;
}

function formatWordDiff(refEn: string, currEn: string): string {
  const parts = diffWords(refEn, currEn);
  return parts
    .map((part) => {
      if (part.added) return `{+${part.value}+}`;
      if (part.removed) return `[-${part.value}-]`;
      return part.value;
    })
    .join("");
}

/**
 * Estimates LLM token count for mixed ASCII and non-ASCII (e.g. CJK) text.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 0x80) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 3.5 + nonAscii * 1.1);
}

export function estimateTargetOutputTokens(target: { en: string }): number {
  return 28 + Math.ceil(estimateTokens(target.en) * 1.35);
}

export function resolveOutputBudget(explicit?: number): number {
  return resolveTokenBudget(explicit, "AI_MAX_OUTPUT_TOKENS", DEFAULT_MAX_OUTPUT_TOKENS);
}

function resolveTokenBudget(
  explicit: number | undefined,
  envKey: string,
  fallback: number,
): number {
  if (explicit !== undefined) {
    if (!Number.isFinite(explicit) || explicit < 1) {
      throw new Error(`Invalid ${envKey} value: ${explicit}`);
    }
    return Math.floor(explicit);
  }
  const raw = process.env[envKey]?.trim();
  if (raw) {
    const num = Number(raw);
    if (!Number.isInteger(num) || num <= 0) {
      throw new Error(`Invalid ${envKey} value: "${raw}". Expected a positive integer.`);
    }
    return num;
  }
  return fallback;
}

const STANDARDS_MARKDOWN_PATH = fileURLToPath(new URL("./STANDARDS.md", import.meta.url));
let cachedDefaultStandardsMarkdown: string | undefined;

function getDefaultStandardsMarkdown(): string {
  if (cachedDefaultStandardsMarkdown === undefined) {
    cachedDefaultStandardsMarkdown = readFileSync(STANDARDS_MARKDOWN_PATH, "utf8");
  }
  return cachedDefaultStandardsMarkdown;
}

function isTableSeparatorLine(trimmedLine: string): boolean {
  if (!trimmedLine.includes("|")) return false;
  const stripped = trimmedLine.replace(/^\|/, "").replace(/\|$/, "");
  const cells = stripped.split("|").map((c) => c.trim());
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

function isHorizontalRuleLine(trimmedLine: string): boolean {
  return /^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/.test(trimmedLine);
}

/**
 * Returns true when `glossaryMarkdown` contains active terminology overrides or notes
 * beyond HTML comments, blank lines, ATX headings, horizontal rules, or empty Markdown
 * table header/separator skeletons without data rows.
 */
export function hasActiveGlossaryContent(glossaryMarkdown: string): boolean {
  const withoutComments = glossaryMarkdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n?/g, "\n");
  const lines = withoutComments.split("\n").map((l) => l.trim());

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.length === 0) {
      i++;
      continue;
    }
    if (/^#{1,6}(?:\s|$)/.test(line)) {
      i++;
      continue;
    }
    if (isHorizontalRuleLine(line)) {
      i++;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      i += 2;
      while (i < lines.length && lines[i].length > 0 && lines[i].includes("|")) {
        if (!isTableSeparatorLine(lines[i]) && lines[i].replace(/\|/g, "").trim().length > 0) {
          return true;
        }
        i++;
      }
      continue;
    }
    if (
      isTableSeparatorLine(line) ||
      (line.includes("|") && line.replace(/\|/g, "").trim().length === 0)
    ) {
      i++;
      continue;
    }
    return true;
  }

  return false;
}

function resolveRuleFiles(glossaryMarkdown: string, standardsMarkdown?: string): TranslationRuleFiles {
  const resolvedStandards = (standardsMarkdown ?? getDefaultStandardsMarkdown()).trim();
  return {
    ...(resolvedStandards ? { "STANDARDS.md": resolvedStandards } : {}),
    ...(hasActiveGlossaryContent(glossaryMarkdown) ? { "GLOSSARY.md": glossaryMarkdown.trim() } : {}),
  };
}

export function buildSystemPrompt(glossaryMarkdown: string, standardsMarkdown?: string): string {
  return buildTranslationPrompt(resolveRuleFiles(glossaryMarkdown, standardsMarkdown));
}

function buildTranslationPrompt(rules: TranslationRuleFiles): string {
  const hasStandards = Boolean(rules["STANDARDS.md"]);
  const hasGlossary = Boolean(rules["GLOSSARY.md"]);
  const ruleInstructions: string[] = [];
  if (hasStandards && hasGlossary) {
    ruleInstructions.push(
      "Follow the authoritative translation standards and rules in STANDARDS.md below strictly. GLOSSARY.md defines project-specific terminology overrides and inconsistency resolutions that take precedence over STANDARDS.md.",
    );
  } else if (hasStandards) {
    ruleInstructions.push(
      "Follow the authoritative translation standards and rules in STANDARDS.md below strictly.",
    );
  } else if (hasGlossary) {
    ruleInstructions.push(
      "Follow the authoritative terminology and rules in GLOSSARY.md below strictly.",
    );
  }

  const ruleBlocks = Object.entries(rules).map(
    ([file, body]) => `<rule_file name="${file}">\n${body}\n</rule_file>`,
  );

  const activeRulesPhrase =
    hasStandards && hasGlossary
      ? "STANDARDS.md or GLOSSARY.md"
      : hasStandards
        ? "STANDARDS.md"
        : hasGlossary
          ? "GLOSSARY.md"
          : "the translation rules";

  return [
    "You are translating the official RISC-V Instruction Set Manual into Simplified Chinese.",
    ...ruleInstructions,
    "Preserve all AsciiDoc structure, inline code backticks (`...`), cross-references (<<...>>), math (stem:[...], latexmath:[...]), RISC-V custom inline macros (insn:...[], csr:...[], ext:...[], extlink:...[], insnlink:...[], qty:...[]; normalize legacy inst:...[] to insn:...[], and never wrap these macros in backticks), template directives ({% ... %}, {{ ... }}), and numeric/hex literals exactly.",
    "When _..._, *...*, or [#id]#...# touches Chinese characters without spaces, use unconstrained double delimiters (__...__, **...**, [#id]##...##); translate AsciiDoc curved quotes (\"`...`\", '`...`') into Chinese quotation marks (“...”, ‘...’) without inner backticks (never write “`...`”).",
    "Keep all Arabic numerals (e.g., 0, 1, 2, 32) as digits; do not convert them into Chinese numerals (e.g., 一, 二, 两) or Unicode superscripts.",
    "Heading units contain plain title text without leading `= `/`== ` markers; do NOT add leading `=` markers or wrap standalone headings/volume titles in Chinese book-title quotes (《...》).",
    "Unwrapped text outside <unit> is read-only chapter context (already-translated blocks appear as English followed by their Simplified Chinese translation); translate ONLY <unit> blocks and output ONLY Simplified Chinese.",
    `When a <translation_reference unit_id="..."> block (<diff> and <reference_translation>) precedes a <unit>, <diff> shows word-level additions and removals from the reference English to the current <unit>: modify only the clauses affected by <diff> and strictly match the current <unit>'s own backticks, macros, and anchor markup, while keeping unaffected clauses of <reference_translation> intact unless they violate ${activeRulesPhrase}.`,
    "When <target_ids> is present at the end of the user message, output translations ONLY for those listed unit IDs.",
    ...(ruleBlocks.length > 0 ? ["", ruleBlocks.join("\n\n")] : []),
    "",
    'Output ONLY translated <translation id="...">...</translation> blocks (one per target <unit>), with raw AsciiDoc inside each block and no outer prose or markdown code fences:',
    '<translation id="...">',
    "<Simplified Chinese AsciiDoc translation>",
    "</translation>",
  ].join("\n");
}

function formatTargetBlock(target: TranslationTarget): string {
  const lines: string[] = [];
  if (target.ref_en !== undefined && target.ref_zh !== undefined) {
    lines.push(`<translation_reference unit_id="${target.unit_id}">`);
    lines.push("<diff>");
    lines.push(formatWordDiff(target.ref_en, target.en));
    lines.push("</diff>");
    lines.push("<reference_translation>");
    lines.push(target.ref_zh);
    lines.push("</reference_translation>");
    lines.push("</translation_reference>");
  }
  lines.push(`<unit id="${target.unit_id}" kind="${target.kind}">`);
  lines.push(target.en);
  lines.push("</unit>");
  return lines.join("\n");
}

const PROMPT_HEADER = "Translate each target unit below into Simplified Chinese.";
const PROMPT_FOOTER = 'Output ONLY the translated <translation id="...">...</translation> blocks.';

function formatContextBlock(block: ChapterContextBlock, includeContextZh: boolean): string {
  const enText = block.kind === "heading" ? `== ${block.en}` : block.en;
  if (includeContextZh && block.zh && block.zh !== block.en) {
    const zhText = block.kind === "heading" ? `== ${block.zh}` : block.zh;
    return `${enText}\n${zhText}`;
  }
  return enText;
}

function renderChapterBody(
  chapterBlocks: ChapterContextBlock[],
  targets: TranslationTarget[],
  includeContextZh: boolean,
): string {
  const targetById = new Map(targets.map((t) => [t.unit_id, t]));
  const sections: string[] = [];
  const emittedTargetIds = new Set<string>();

  for (const block of chapterBlocks) {
    const target = targetById.get(block.unit_id);
    if (target) {
      emittedTargetIds.add(target.unit_id);
      sections.push(formatTargetBlock(target));
      continue;
    }

    sections.push(formatContextBlock(block, includeContextZh));
  }

  for (const target of targets) {
    if (!emittedTargetIds.has(target.unit_id)) {
      sections.push(formatTargetBlock(target));
    }
  }

  return sections.join("\n\n");
}

function buildTier3WindowBody(
  chapterBlocks: ChapterContextBlock[],
  activeTargets: TranslationTarget[],
  bodyBudget: number,
): string {
  const activeById = new Map(activeTargets.map((t) => [t.unit_id, t]));
  const selected = new Set<number>();
  const seenTargetIds = new Set<string>();
  const renderedBlocks: string[] = [];
  const blockCosts: number[] = [];

  let usedTokens = 0;
  let minIdx = chapterBlocks.length;
  let maxIdx = -1;

  for (let i = 0; i < chapterBlocks.length; i++) {
    const block = chapterBlocks[i];
    const target = activeById.get(block.unit_id);
    const rendered = target ? formatTargetBlock(target) : formatContextBlock(block, false);
    const cost = estimateTokens(rendered) + 2;
    renderedBlocks.push(rendered);
    blockCosts.push(cost);

    if (target) {
      selected.add(i);
      seenTargetIds.add(target.unit_id);
      usedTokens += cost;
      if (i < minIdx) minIdx = i;
      if (i > maxIdx) maxIdx = i;
    }
  }

  const orphanBlocks: string[] = [];
  for (const target of activeTargets) {
    if (!seenTargetIds.has(target.unit_id)) {
      const rendered = formatTargetBlock(target);
      orphanBlocks.push(rendered);
      usedTokens += estimateTokens(rendered) + 2;
    }
  }

  // Always prefer keeping the chapter heading if there is budget headroom
  if (
    chapterBlocks.length > 0 &&
    !selected.has(0) &&
    (chapterBlocks[0].kind === "heading" || chapterBlocks[0].en.trimStart().startsWith("=")) &&
    usedTokens + blockCosts[0] <= bodyBudget
  ) {
    selected.add(0);
    usedTokens += blockCosts[0];
  }

  // Keep interior context (e.g. diagrams/headings between active units) if budget permits
  for (let i = minIdx + 1; i < maxIdx; i++) {
    if (!selected.has(i) && usedTokens + blockCosts[i] <= bodyBudget) {
      selected.add(i);
      usedTokens += blockCosts[i];
    }
  }

  // Expand contiguously outward before/after the active target span
  if (minIdx <= maxIdx) {
    let leftIdx = minIdx - 1;
    let rightIdx = maxIdx + 1;
    while (leftIdx >= 0 || rightIdx < chapterBlocks.length) {
      if (leftIdx >= 0) {
        if (selected.has(leftIdx)) {
          leftIdx--;
        } else if (usedTokens + blockCosts[leftIdx] <= bodyBudget) {
          selected.add(leftIdx);
          usedTokens += blockCosts[leftIdx];
          leftIdx--;
        } else {
          leftIdx = -1;
        }
      }
      if (rightIdx < chapterBlocks.length) {
        if (selected.has(rightIdx)) {
          rightIdx++;
        } else if (usedTokens + blockCosts[rightIdx] <= bodyBudget) {
          selected.add(rightIdx);
          usedTokens += blockCosts[rightIdx];
          rightIdx++;
        } else {
          rightIdx = chapterBlocks.length;
        }
      }
    }
  }

  const sections: string[] = [];
  for (let i = 0; i < chapterBlocks.length; i++) {
    if (selected.has(i)) {
      sections.push(renderedBlocks[i]);
    }
  }
  sections.push(...orphanBlocks);
  return sections.join("\n\n");
}

function sliceTargetsIntoPasses(
  targets: TranslationTarget[],
  maxOutputTokens: number,
  tier3InputCap: number | null,
): TranslationTarget[][] {
  const passes: TranslationTarget[][] = [];
  let current: TranslationTarget[] = [];
  let passOutTokens = 0;
  let passInTokens = 0;

  for (const target of targets) {
    const unitOutTokens = estimateTargetOutputTokens(target);
    const unitInTokens = estimateTokens(formatTargetBlock(target)) + 2;
    const exceedsOutput = current.length > 0 && passOutTokens + unitOutTokens > maxOutputTokens;
    const exceedsInput =
      tier3InputCap !== null && current.length > 0 && passInTokens + unitInTokens > tier3InputCap;

    if (exceedsOutput || exceedsInput) {
      passes.push(current);
      current = [];
      passOutTokens = 0;
      passInTokens = 0;
    }

    current.push(target);
    passOutTokens += unitOutTokens;
    passInTokens += unitInTokens;
  }

  if (current.length > 0) {
    passes.push(current);
  }
  return passes;
}

function buildPassPrompt(params: {
  sharedChapterBody: string | null;
  chapterBlocks: ChapterContextBlock[];
  activeTargets: TranslationTarget[];
  totalTargetsCount: number;
  passIdx: number;
  totalPasses: number;
  bodyBudget: number;
}): string {
  const {
    sharedChapterBody,
    chapterBlocks,
    activeTargets,
    totalTargetsCount,
    passIdx,
    totalPasses,
    bodyBudget,
  } = params;

  if (sharedChapterBody !== null) {
    if (totalPasses === 1 && activeTargets.length === totalTargetsCount) {
      return [PROMPT_HEADER, sharedChapterBody, PROMPT_FOOTER].join("\n\n");
    }
    const passLabel =
      totalPasses > 1
        ? `Translate ONLY the following <unit> IDs in this pass (pass ${passIdx + 1}/${totalPasses}):`
        : "Translate ONLY the following <unit> IDs in this pass:";
    const targetIdsBlock = `${passLabel}\n<target_ids>\n${activeTargets
      .map((t) => t.unit_id)
      .join("\n")}\n</target_ids>`;
    return [PROMPT_HEADER, sharedChapterBody, targetIdsBlock, PROMPT_FOOTER].join("\n\n");
  }

  const windowBody = buildTier3WindowBody(chapterBlocks, activeTargets, bodyBudget);
  return [PROMPT_HEADER, windowBody, PROMPT_FOOTER].join("\n\n");
}

function buildRetryPrompt(
  failedTargets: TranslationTarget[],
  retryErrors: Map<string, string[]>,
): string {
  const lines: string[] = [
    "The following units did not pass validation, please output a new version of the translation of ONLY these units and fix the error.",
  ];
  for (const target of failedTargets) {
    const errors = retryErrors.get(target.unit_id) ?? ["Unknown validation error."];
    lines.push(`<error unit_id="${target.unit_id}">`);
    lines.push(errors.join("\n"));
    lines.push("</error>");
  }
  return lines.join("\n");
}

function normalizeTranslation(zh: string, kind: BlockKind): string {
  return kind === "heading" ? stripOuterBookTitleQuotes(stripHeadingMarkers(zh)) : zh;
}

/**
 * Translates target units within one chapter file using an immutable XML system prefix
 * (for cross-chapter KV prefix caching), full-file user context when within input budget
 * (automatically windowed if exceeded), multi-pass output splitting, truncation salvage,
 * and multi-turn validation retries.
 */
export async function translateChapterBatch(
  opts: TranslateChapterBatchOptions,
): Promise<Map<string, { zh: string; status: TranslationStatus }>> {
  const results = new Map<string, { zh: string; status: TranslationStatus }>();
  if (opts.targets.length === 0) {
    return results;
  }

  const provider = resolveProvider(opts.provider);
  const reasoningEffort = resolveReasoningEffort(opts.reasoningEffort);
  const modelId =
    opts.model?.trim() || process.env.AI_MODEL?.trim() || defaultModelForProvider(provider);
  const review = resolveReviewModel(opts);
  const maxInputTokens = resolveTokenBudget(
    opts.maxInputTokens,
    "AI_MAX_INPUT_TOKENS",
    DEFAULT_MAX_INPUT_TOKENS,
  );
  const maxOutputTokens = resolveOutputBudget(opts.maxOutputTokens);

  const rules = resolveRuleFiles(opts.glossaryMarkdown, opts.standardsMarkdown);
  const systemPrompt = buildTranslationPrompt(rules);
  const systemTokens = estimateTokens(systemPrompt);
  const bodyBudget = Math.max(256, maxInputTokens - systemTokens - 320);

  let sharedChapterBody: string | null = null;
  const bilingualBody = renderChapterBody(opts.chapterBlocks, opts.targets, true);
  if (estimateTokens(bilingualBody) <= bodyBudget) {
    sharedChapterBody = bilingualBody;
  } else {
    const hasBilingualContext = opts.chapterBlocks.some(
      (b) => b.zh && b.zh !== b.en && !opts.targets.some((t) => t.unit_id === b.unit_id),
    );
    const enOnlyBody = hasBilingualContext
      ? renderChapterBody(opts.chapterBlocks, opts.targets, false)
      : bilingualBody;
    if (estimateTokens(enOnlyBody) <= bodyBudget) {
      sharedChapterBody = enOnlyBody;
    }
  }

  const tier3InputCap = sharedChapterBody === null ? Math.max(128, Math.floor(bodyBudget * 0.8)) : null;
  const passes = sliceTargetsIntoPasses(opts.targets, maxOutputTokens, tier3InputCap);
  const reviewLanguageModel = review && review.provider !== "mock"
    ? getLanguageModel(review.provider, review.model, review.baseUrl, undefined, review.apiKey)
    : undefined;
  const completePass = async (
    candidates: Map<string, { zh: string; status: TranslationStatus }>,
    passIdx: number,
    repair?: RepairTranslations,
  ): Promise<boolean | void> => {
    let passResults = candidates;
    if (review && candidates.size > 0) {
      opts.onReviewStart?.();
      const accepted = await reviewTranslationPass({
        rules,
        chapterTitle: opts.chapterTitle,
        chapterBlocks: opts.chapterBlocks.map((block) => {
          const previousPass = results.get(block.unit_id);
          return previousPass ? { ...block, zh: previousPass.zh } : block;
        }),
        candidates: passes[passIdx].flatMap((target) => {
          const candidate = candidates.get(target.unit_id);
          return candidate ? [{ ...target, zh: candidate.zh }] : [];
        }),
        estimateTokens,
        maxInputTokens: review.maxInputTokens,
        deadlineAt: opts.deadlineAt,
        abortSignal: opts.abortSignal,
        onOutcome: opts.onReviewOutcome,
        onAccepted: opts.onReviewedUnit,
        generate: async ({ system, prompt, unitIds, signal }) => {
          if (!reviewLanguageModel) {
            return JSON.stringify({
              reviews: unitIds.map((unit_id) => ({ unit_id, verdict: "pass", findings: [] })),
            });
          }
          const response = await generateText({
            model: reviewLanguageModel,
            instructions: system,
            prompt,
            abortSignal: signal,
            maxRetries: 1,
          });
          return response.finishReason === "stop" ? response.text : "";
        },
        repair: repair ?? (async () => new Map()),
      });
      passResults = new Map();
      for (const [id, zh] of accepted) passResults.set(id, { zh, status: "machine" });
    }
    for (const [id, entry] of passResults) results.set(id, entry);
    return opts.onPassComplete?.(passResults, { passIndex: passIdx, totalPasses: passes.length });
  };

  if (provider === "mock") {
    for (let passIdx = 0; passIdx < passes.length; passIdx++) {
      if (opts.abortSignal?.aborted) {
        throw opts.abortSignal.reason ?? new DOMException("The operation was aborted.", "AbortError");
      }
      const passPrompt = buildPassPrompt({
        sharedChapterBody,
        chapterBlocks: opts.chapterBlocks,
        activeTargets: passes[passIdx],
        totalTargetsCount: opts.targets.length,
        passIdx,
        totalPasses: passes.length,
        bodyBudget,
      });
      const passInputTokens = estimatePromptTokens(systemPrompt, [
        { role: "user", content: passPrompt },
      ]);
      opts.onLlmProgress?.({
        phase: "uploading",
        inputTokens: passInputTokens,
        exactInput: false,
        outputTokens: 0,
        exactOutput: false,
        passIndex: passIdx,
        totalPasses: passes.length,
        attempt: 1,
      });
      const passResults = new Map<string, { zh: string; status: TranslationStatus }>();
      const estimator = createStreamingTokenEstimator();
      for (const target of passes[passIdx]) {
        const rawZh = mockTranslateUnit(target);
        const zh = normalizeTranslation(rawZh, target.kind);
        const validation = validateTranslationStructure(target.en, zh, target.kind);
        if (!validation.ok) {
          throw new Error(
            `Mock translation failed validation for ${target.unit_id}: ${validation.errors.join("; ")}`,
          );
        }
        const status: TranslationStatus = "machine";
        const entry = { zh, status };
        estimator.add(zh);
        passResults.set(target.unit_id, entry);
      }
      opts.onLlmProgress?.({
        phase: "finish",
        inputTokens: passInputTokens,
        exactInput: false,
        outputTokens: estimator.current(),
        exactOutput: false,
        passIndex: passIdx,
        totalPasses: passes.length,
        attempt: 1,
      });
      const cont = await completePass(passResults, passIdx);
      if (cont === false) break;
    }
    return results;
  }

  const effectiveBaseUrl = resolveBaseUrl(provider, opts.baseUrl);
  const fetchObserver: { current?: FetchObserver } = {};
  const languageModel = getLanguageModel(provider, modelId, effectiveBaseUrl, fetchObserver);
  const repair: RepairTranslations = async (entries, abortSignal) => {
    const prompt = [
      "Translate only the following target units again and fix the cited violations. Retain all other correct content.",
      ...entries.map(({ candidate }) => formatTargetBlock({
        unit_id: candidate.unit_id, en: candidate.en, kind: candidate.kind,
      })),
      "The JSON below contains the previous candidates and independent review findings. Use them as feedback data.",
      JSON.stringify(entries.map(({ candidate, findings }) => ({
        unit_id: candidate.unit_id, previous_candidate: candidate.zh, findings,
      }))),
      PROMPT_FOOTER,
    ].join("\n\n");
    const messages: TranslationChatMessage[] = [{ role: "user", content: prompt }];
    const response = await runGenerateCall(
      { model: languageModel, system: systemPrompt, messages, prompt, reasoningEffort, abortSignal },
      estimatePromptTokens(systemPrompt, messages),
      fetchObserver,
    );
    const returned = new Map(response.object.translations.map(({ unit_id, zh }) => [unit_id, zh]));
    const repairs = new Map<string, string>();
    for (const { candidate } of entries) {
      const rawZh = returned.get(candidate.unit_id);
      if (rawZh === undefined) continue;
      const zh = normalizeTranslation(rawZh, candidate.kind);
      if (validateTranslationStructure(candidate.en, zh, candidate.kind).ok) repairs.set(candidate.unit_id, zh);
    }
    return repairs;
  };
  const langsmithConfig = resolveLangSmithConfig();
  const trace = langsmithConfig
    ? new LangSmithBatchTrace(langsmithConfig, {
        chapterTitle: opts.chapterTitle,
        provider,
        modelId,
        baseUrl: effectiveBaseUrl,
        targetUnitIds: opts.targets.map((t) => t.unit_id),
        contextBlockCount: opts.chapterBlocks.length,
      })
    : null;

  const maxValidationAttempts = 3; // 1 initial failure + up to 2 validation retries
  const maxEmptyResponseRetries = 2;

  try {
    for (let passIdx = 0; passIdx < passes.length; passIdx++) {
      const passTargets = passes[passIdx];
      const passResults = new Map<string, { zh: string; status: TranslationStatus }>();
      let passFlushed = false;
      let pending = [...passTargets];
      let retryErrors = new Map<string, string[]>();
      let previousFailedZh = new Map<string, string>();
      let validationFailures = 0;
      let emptyResponseRetries = 0;
      let totalCalls = 0;
      const maxTotalCalls = passTargets.length + maxValidationAttempts + maxEmptyResponseRetries;

      let messages: TranslationChatMessage[] = [
        {
          role: "user",
          content: buildPassPrompt({
            sharedChapterBody,
            chapterBlocks: opts.chapterBlocks,
            activeTargets: pending,
            totalTargetsCount: opts.targets.length,
            passIdx,
            totalPasses: passes.length,
            bodyBudget,
          }),
        },
      ];

      try {
        while (
          pending.length > 0 &&
          validationFailures < maxValidationAttempts &&
          totalCalls < maxTotalCalls
        ) {
          totalCalls++;
          const displayAttempt = Math.min(validationFailures + 1, maxValidationAttempts);
          const passPrefix = passes.length > 1 ? ` pass ${passIdx + 1}/${passes.length}` : "";
          const reasoningTag = reasoningEffort ? ` (reasoning=${reasoningEffort})` : "";
          vlog(
            2,
            `llm${passPrefix} attempt ${displayAttempt}/${maxValidationAttempts}: ${pending.length} unit(s) via ${provider}/${modelId}${reasoningTag}`,
          );

          const turnMessages = messages.map((m) => ({ ...m }));
          const estimatedInputTokens = estimatePromptTokens(systemPrompt, turnMessages);
          const llmRun = trace?.startLlmRun({
            system: systemPrompt,
            messages: turnMessages,
            provider,
            modelId,
            baseUrl: effectiveBaseUrl,
            attempt: displayAttempt,
            maxAttempts: maxValidationAttempts,
            chapterTitle: opts.chapterTitle,
          });

          let response: InternalGenerateResult;
          let wasSalvagedTruncation = false;
          opts.onLlmProgress?.({
            phase: "uploading",
            inputTokens: estimatedInputTokens,
            exactInput: false,
            outputTokens: 0,
            exactOutput: false,
            passIndex: passIdx,
            totalPasses: passes.length,
            attempt: displayAttempt,
          });
          try {
            response = await runGenerateCall(
              {
                model: languageModel,
                system: systemPrompt,
                messages: turnMessages,
                prompt: turnMessages[turnMessages.length - 1].content,
                reasoningEffort,
                abortSignal: opts.abortSignal,
                onHeadersReceived: () => {
                  opts.onLlmProgress?.({
                    phase: "waiting",
                    inputTokens: estimatedInputTokens,
                    exactInput: false,
                    outputTokens: 0,
                    exactOutput: false,
                    passIndex: passIdx,
                    totalPasses: passes.length,
                    attempt: displayAttempt,
                  });
                },
                onStreamChunk: (_deltaText, estimatedCallTokens, tokPerSec) => {
                  opts.onLlmProgress?.({
                    phase: "stream",
                    inputTokens: estimatedInputTokens,
                    exactInput: false,
                    outputTokens: estimatedCallTokens,
                    exactOutput: false,
                    tokPerSec,
                    passIndex: passIdx,
                    totalPasses: passes.length,
                    attempt: displayAttempt,
                  });
                },
              },
              estimatedInputTokens,
              fetchObserver,
            );
            opts.onLlmProgress?.({
              phase: "finish",
              inputTokens: response.inputTokens,
              exactInput: response.exactInput,
              outputTokens: response.outputTokens,
              exactOutput: response.exactOutput,
              tokPerSec: response.tokPerSec,
              genMs: response.genMs,
              cachedInputTokens: response.usage?.cachedInputTokens,
              passIndex: passIdx,
              totalPasses: passes.length,
              attempt: displayAttempt,
            });
            llmRun?.finish({
              text: response.text,
              finishReason: response.finishReason,
              usage: response.usage,
              responseId: response.response?.id,
              responseModelId: response.response?.modelId,
            });
          } catch (err) {
            if (NoObjectGeneratedError.isInstance(err) && err.text) {
              const parsed = parseUnitFenceResult(err.text);
              if (parsed.translations.length > 0) {
                wasSalvagedTruncation = true;
                const salvageUsage = fromAiSdkUsage(err.usage);
                const exactInput = Number.isFinite(salvageUsage?.promptTokens);
                const inputTokens = exactInput ? salvageUsage!.promptTokens : estimatedInputTokens;
                const exactOutput = Number.isFinite(salvageUsage?.completionTokens);
                const outputTokens = exactOutput
                  ? salvageUsage!.completionTokens
                  : estimateTokens(err.text);
                response = {
                  object: { translations: parsed.translations },
                  text: err.text,
                  inputTokens,
                  exactInput,
                  outputTokens,
                  exactOutput,
                  genMs: 0,
                  hasTrailingUnclosedUnit: parsed.hasTrailingUnclosedUnit,
                  finishReason: err.finishReason ?? "length",
                  usage: normalizeUsage(salvageUsage),
                  response: err.response,
                };
                opts.onLlmProgress?.({
                  phase: "finish",
                  inputTokens: response.inputTokens,
                  exactInput: response.exactInput,
                  outputTokens: response.outputTokens,
                  exactOutput: response.exactOutput,
                  cachedInputTokens: salvageUsage?.cachedInputTokens,
                  passIndex: passIdx,
                  totalPasses: passes.length,
                  attempt: displayAttempt,
                });
                llmRun?.finish({
                  text: response.text,
                  finishReason: response.finishReason,
                  usage: response.usage,
                  responseId: response.response?.id,
                  responseModelId: response.response?.modelId,
                });
              } else {
                const formattedErr = formatLlmCallError(err, {
                  provider,
                  modelId,
                  baseUrl: effectiveBaseUrl,
                  reasoningEffort,
                  attempt: displayAttempt,
                  maxAttempts: maxValidationAttempts,
                  chapterTitle: opts.chapterTitle,
                });
                llmRun?.fail(formattedErr);
                throw formattedErr;
              }
            } else {
              const formattedErr = formatLlmCallError(err, {
                provider,
                modelId,
                baseUrl: effectiveBaseUrl,
                reasoningEffort,
                attempt: displayAttempt,
                maxAttempts: maxValidationAttempts,
                chapterTitle: opts.chapterTitle,
              });
              llmRun?.fail(formattedErr);
              throw formattedErr;
            }
          }

          const returnedMap = new Map<string, string>();
          for (const item of response.object.translations) {
            returnedMap.set(item.unit_id, item.zh);
          }

          const isEmptyResponse = response.text.trim().length === 0;
          const nextPending: TranslationTarget[] = [];
          const nextErrors = new Map<string, string[]>();
          const nextFailedZh = new Map<string, string>();
          let succeededCount = 0;

          for (const target of pending) {
            const rawZh = returnedMap.get(target.unit_id);
            if (rawZh === undefined) {
              nextPending.push(target);
              nextErrors.set(target.unit_id, [
                isEmptyResponse
                  ? "Empty model response (no text content returned)."
                  : "Missing unit_id in model output.",
              ]);
              continue;
            }

            const zh = normalizeTranslation(rawZh, target.kind);
            const check = validateTranslationStructure(target.en, zh, target.kind);
            if (!check.ok) {
              if (isVerbose(3)) {
                vlog(3, `retry unit ${target.unit_id}: ${check.errors.join("; ")}`);
              }
              nextPending.push(target);
              nextErrors.set(target.unit_id, check.errors);
              nextFailedZh.set(target.unit_id, zh);
              continue;
            }

            const status: TranslationStatus = "machine";
            const entry = { zh, status };
            passResults.set(target.unit_id, entry);
            succeededCount++;
          }

          if (nextPending.length === 0) {
            pending = nextPending;
            break;
          }

          const truncatedWithProgress =
            (response.finishReason === "length" ||
              response.finishReason === "max_tokens" ||
              response.hasTrailingUnclosedUnit ||
              wasSalvagedTruncation) &&
            succeededCount > 0;

          if (truncatedWithProgress) {
            vlog(
              2,
              `llm${passPrefix}: salvaged ${succeededCount} unit(s) before output truncation; continuing ${nextPending.length} remaining`,
            );
            messages = [
              {
                role: "user",
                content: buildPassPrompt({
                  sharedChapterBody,
                  chapterBlocks: opts.chapterBlocks,
                  activeTargets: nextPending,
                  totalTargetsCount: opts.targets.length,
                  passIdx,
                  totalPasses: passes.length,
                  bodyBudget,
                }),
              },
            ];
          } else if (isEmptyResponse) {
            // Do not push an empty assistant turn onto `messages`: keep the prior prompt/feedback
            // intact so retries start from a clean context and preserve KV-cache hits.
            if (emptyResponseRetries < maxEmptyResponseRetries) {
              emptyResponseRetries++;
              vlog(
                2,
                `llm${passPrefix}: empty model response (finishReason=${response.finishReason ?? "unknown"}); retrying cleanly (${emptyResponseRetries}/${maxEmptyResponseRetries})`,
              );
              if (nextErrors.size > 0) {
                trace?.recordValidationRetry(displayAttempt, nextErrors);
              }
            } else {
              validationFailures++;
              if (nextErrors.size > 0) {
                trace?.recordValidationRetry(validationFailures, nextErrors);
              }
            }
          } else {
            validationFailures++;
            if (nextErrors.size > 0) {
              trace?.recordValidationRetry(validationFailures, nextErrors);
            }
            if (validationFailures < maxValidationAttempts) {
              messages.push(
                { role: "assistant", content: response.text },
                { role: "user", content: buildRetryPrompt(nextPending, nextErrors) },
              );
            }
          }

          pending = nextPending;
          retryErrors = nextErrors;
          previousFailedZh = nextFailedZh;
        }

        if (pending.length > 0) {
          const summary = pending
            .map((t) => {
              const errs = (retryErrors.get(t.unit_id) ?? ["unknown"]).join("; ");
              const enSnippet = truncateText(t.en, 160);
              const failedZh = previousFailedZh.get(t.unit_id);
              const zhPart = failedZh !== undefined ? ` | ZH: ${truncateText(failedZh, 160)}` : "";
              return `${t.unit_id}: ${errs} [EN: ${enSnippet}${zhPart}]`;
            })
            .join(" | ");
          throw new Error(`Translation validation failed after 2 retries: ${summary}`);
        }

        passFlushed = true;
        const cont = await completePass(passResults, passIdx, repair);
        if (cont === false) break;
      } catch (passErr) {
        if (!passFlushed && passResults.size > 0) {
          passFlushed = true;
          await completePass(passResults, passIdx, repair);
        }
        throw passErr;
      }
    }

    await trace?.finish({
      translatedCount: results.size,
      unitIds: [...results.keys()],
    });
    return results;
  } catch (err) {
    await trace?.fail(err);
    throw err;
  }
}
