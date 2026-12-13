import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  BlockKind,
  ToolsNormativeRule,
  TranslationStatus,
  UnitToml,
} from "@riscv-cn/schema";
import type { HydratedSnapshot } from "../manifests/index.ts";
import {
  cleanPlainHeadingTitle,
  htmlToPlainText,
  parseHtmlFragment,
} from "../parser/index.ts";

const INLINE_NORM_SPAN_RE = /\[#(norm:[A-Za-z0-9_.:-]+)\](?:##([\s\S]*?)##|#([\s\S]*?)#)/g;

export interface NormativeYamlMeta {
  tags?: string[];
  summary?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGitDirectory(dir: string): boolean {
  return existsSync(join(dir, ".git")) || existsSync(join(dir, "HEAD"));
}

function parseNormativeDefYaml(raw: string, out: Map<string, NormativeYamlMeta>): void {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(raw);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;

  const list = Array.isArray(parsed.normative_rule_definitions)
    ? parsed.normative_rule_definitions
    : Array.isArray(parsed.rules)
      ? parsed.rules
      : [];

  for (const item of list) {
    if (!isRecord(item)) continue;
    const rawName = typeof item.name === "string" ? item.name.trim() : "";
    const rawId = rawName.startsWith("norm:") ? rawName.slice("norm:".length) : rawName;
    if (!rawId) continue;

    const tags = new Set<string>();
    if (typeof item.tag === "string" && item.tag.trim()) {
      tags.add(item.tag.trim());
    }
    if (Array.isArray(item.tags)) {
      for (const t of item.tags) {
        if (typeof t === "string" && t.trim()) {
          tags.add(t.trim());
        } else if (isRecord(t) && typeof t.name === "string" && t.name.trim()) {
          const tn = t.name.trim();
          tags.add(tn.startsWith("norm:") ? tn.slice("norm:".length) : tn);
        }
      }
    }
    const summary = typeof item.summary === "string" && item.summary.trim() ? item.summary.trim() : undefined;

    const existing = out.get(rawId);
    const mergedTags = [...new Set([...(existing?.tags ?? []), ...tags])];
    out.set(rawId, {
      ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
      ...(summary || existing?.summary ? { summary: summary ?? existing?.summary } : {}),
    });
  }
}

/**
 * Reads optional `normative_rule_defs/*.yaml` files from `upstreamDir` (at `sha` or `HEAD`)
 * to enrich rule `tags` and `summary` when present (modern `riscv-isa-manual` embeds rules
 * directly via `norm:` AsciiDoc anchors, so this gracefully returns an empty map when absent).
 */
export function extractNormativeDefsFromUpstream(
  upstreamDir: string | undefined,
  sha?: string | null,
): Map<string, NormativeYamlMeta> {
  const meta = new Map<string, NormativeYamlMeta>();
  if (!upstreamDir || !existsSync(upstreamDir)) return meta;

  if (isGitDirectory(upstreamDir)) {
    const refsToTry: string[] = [];
    if (sha) refsToTry.push(sha);
    if (sha !== "HEAD") refsToTry.push("HEAD");

    for (const ref of refsToTry) {
      const treeRes = Bun.spawnSync(
        ["git", "ls-tree", "-r", "--name-only", ref, "--", "normative_rule_defs"],
        {
          cwd: upstreamDir,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (treeRes.exitCode !== 0) continue;
      const files = treeRes.stdout
        .toString("utf8")
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => /\.ya?ml$/i.test(s))
        .sort();
      for (const rel of files) {
        const showRes = Bun.spawnSync(["git", "show", `${ref}:${rel}`], {
          cwd: upstreamDir,
          stdout: "pipe",
          stderr: "pipe",
        });
        if (showRes.exitCode === 0) {
          parseNormativeDefYaml(showRes.stdout.toString("utf8"), meta);
        }
      }
      if (meta.size > 0) return meta;
    }
  }

  const diskDir = join(upstreamDir, "normative_rule_defs");
  if (existsSync(diskDir)) {
    const glob = new Bun.Glob("**/*.{yaml,yml}");
    for (const rel of Array.from(glob.scanSync({ cwd: diskDir, onlyFiles: true })).sort()) {
      parseNormativeDefYaml(readFileSync(join(diskDir, rel), "utf8"), meta);
    }
  }

  return meta;
}

function summarizeText(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= 160) return clean;
  const sentenceEnd = clean.search(/[.。!?]\s/);
  if (sentenceEnd >= 24 && sentenceEnd <= 160) {
    return clean.slice(0, sentenceEnd + 1);
  }
  return `${clean.slice(0, 157).trimEnd()}…`;
}

function deriveRuleTags(
  ruleId: string,
  volumeId: string,
  chapterId: string,
  yamlTags?: string[],
): string[] {
  const tags = new Set<string>();
  tags.add(volumeId);
  if (chapterId) tags.add(chapterId);
  const colonIdx = ruleId.indexOf(":");
  if (colonIdx > 0) {
    const prefix = ruleId.slice(0, colonIdx).trim();
    if (prefix) tags.add(prefix);
  }
  if (yamlTags) {
    for (const t of yamlTags) {
      if (t.trim()) tags.add(t.trim());
    }
  }
  return [...tags];
}

function extractInlineSpanMap(adoc: string): Map<string, string> {
  const map = new Map<string, string>();
  INLINE_NORM_SPAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_NORM_SPAN_RE.exec(adoc)) !== null) {
    const anchorId = m[1];
    const body = (m[2] ?? m[3] ?? "").trim();
    if (anchorId && !map.has(anchorId)) {
      map.set(anchorId, body);
    }
  }
  return map;
}

function extractHtmlIdElements(html: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!html || !html.includes("norm:")) return map;
  const root = parseHtmlFragment(html);
  for (const el of root.querySelectorAll("[id]")) {
    const id = el.getAttribute("id");
    if (id && id.startsWith("norm:") && !map.has(id)) {
      map.set(id, el.innerHTML);
    }
  }
  return map;
}

function stripSimpleAdocInline(raw: string): string {
  return raw
    .replace(/\[#norm:[A-Za-z0-9_.:-]+\](?:##([\s\S]*?)##|#([\s\S]*?)#)/g, "$1$2")
    .replace(/\b(?:insn|csr|reg):([A-Za-z0-9_.-]+)\[[^\]]*\]/g, "$1")
    .replace(/\bqty:([0-9A-Za-z_.-]+)\[([^\]]*)\]/g, "$1 $2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ExtractNormativeRulesOptions {
  snapshot: HydratedSnapshot | null;
  unitMap: Map<string, UnitToml>;
  getRenderedHtml: (text: string, kind: BlockKind) => string;
  upstreamDir?: string;
  snapshotSha?: string | null;
}

/**
 * Extracts all bilingual normative rules (`norm:*` block anchors and inline `[#norm:...]` spans)
 * directly from the default snapshot + `unitMap`, optionally enriched by `normative_rule_defs/*.yaml`.
 */
export function extractNormativeRules(options: ExtractNormativeRulesOptions): ToolsNormativeRule[] {
  const { snapshot, unitMap, getRenderedHtml, upstreamDir, snapshotSha } = options;
  if (!snapshot) return [];

  const yamlMeta = extractNormativeDefsFromUpstream(upstreamDir, snapshotSha ?? snapshot.sha);
  const rules: ToolsNormativeRule[] = [];
  const seenIds = new Set<string>();

  const getTranslatedZh = (unit: UnitToml | undefined): string => {
    if (!unit || !unit.translatable || unit.status === "untranslated") return "";
    return unit.zh.trim().length > 0 ? unit.zh : "";
  };

  for (const vol of snapshot.volumes) {
    for (const chap of vol.chapters) {
      const chapTitleUnit = chap.title_unit_id ? unitMap.get(chap.title_unit_id) : undefined;
      const chapTitleEn =
        (chapTitleUnit ? cleanPlainHeadingTitle(chapTitleUnit.en) : "") ||
        cleanPlainHeadingTitle(chap.title_en) ||
        chap.title_en;
      const chapTitleZhRaw = getTranslatedZh(chapTitleUnit);
      const chapTitleZh = chapTitleZhRaw
        ? cleanPlainHeadingTitle(chapTitleZhRaw) || chapTitleEn
        : chapTitleEn;

      for (const sec of chap.sections) {
        const headingUnit = sec.heading_unit_id ? unitMap.get(sec.heading_unit_id) : undefined;
        const secTitleEn =
          (headingUnit ? cleanPlainHeadingTitle(headingUnit.en) : "") ||
          cleanPlainHeadingTitle(sec.title) ||
          sec.title;
        const secTitleZhRaw = getTranslatedZh(headingUnit);
        const secTitleZh = secTitleZhRaw
          ? cleanPlainHeadingTitle(secTitleZhRaw) || secTitleEn
          : secTitleEn;

        const refs: Array<{
          unit_id: string;
          anchor_id?: string;
          extra_anchors?: string[];
        }> = [];
        if (sec.heading_unit_id) {
          refs.push({
            unit_id: sec.heading_unit_id,
            anchor_id: sec.heading_anchor_id,
            extra_anchors: sec.heading_extra_anchors,
          });
        }
        for (const b of sec.blocks) {
          refs.push(b);
        }

        for (const ref of refs) {
          const unit = unitMap.get(ref.unit_id);
          if (!unit) continue;

          const blockNormAnchors: string[] = [];
          if (ref.anchor_id?.startsWith("norm:")) {
            blockNormAnchors.push(ref.anchor_id);
          }
          if (ref.extra_anchors) {
            for (const extra of ref.extra_anchors) {
              if (extra.startsWith("norm:") && !blockNormAnchors.includes(extra)) {
                blockNormAnchors.push(extra);
              }
            }
          }

          const hasInlineNorm = unit.en.includes("[#norm:");
          if (blockNormAnchors.length === 0 && !hasInlineNorm) continue;

          const status: TranslationStatus = unit.translatable ? unit.status : "approved";
          const zhRaw = getTranslatedZh(unit);
          const enFullHtml = getRenderedHtml(unit.en, unit.kind);
          const zhFullHtml = !unit.translatable
            ? enFullHtml
            : zhRaw
              ? zhRaw === unit.en
                ? enFullHtml
                : getRenderedHtml(zhRaw, unit.kind)
              : "";
          const enFullText = htmlToPlainText(enFullHtml, unit.kind);
          const zhFullText = !unit.translatable
            ? enFullText
            : zhFullHtml
              ? htmlToPlainText(zhFullHtml, unit.kind)
              : "";

          // 1. Block-level normative anchors
          for (const anchorId of blockNormAnchors) {
            const id = anchorId.slice("norm:".length);
            if (!id || seenIds.has(id)) continue;
            seenIds.add(id);
            const extra = yamlMeta.get(id);
            rules.push({
              id,
              anchor_id: anchorId,
              volume_id: vol.id,
              chapter_id: chap.id,
              chapter_title_en: chapTitleEn,
              chapter_title_zh: chapTitleZh,
              section_id: sec.id,
              ...(sec.level >= 2 ? { section_title_en: secTitleEn, section_title_zh: secTitleZh } : {}),
              unit_id: unit.unit_id,
              scope: "block",
              tags: deriveRuleTags(id, vol.id, chap.id, extra?.tags),
              summary: extra?.summary ?? summarizeText(enFullText),
              en_text: enFullText,
              zh_text: zhFullText,
              ...(enFullHtml ? { en_html: enFullHtml } : {}),
              ...(zhFullHtml ? { zh_html: zhFullHtml } : {}),
              status,
            });
          }

          // 2. Inline [#norm:...] spans
          if (hasInlineNorm) {
            const enSpansRaw = extractInlineSpanMap(unit.en);
            const zhSpansRaw = zhRaw ? extractInlineSpanMap(zhRaw) : new Map<string, string>();
            const enSpansHtml = extractHtmlIdElements(enFullHtml);
            const zhSpansHtml = zhFullHtml ? extractHtmlIdElements(zhFullHtml) : new Map<string, string>();

            for (const [anchorId, rawEnBody] of enSpansRaw) {
              const id = anchorId.slice("norm:".length);
              if (!id || seenIds.has(id)) continue;
              seenIds.add(id);

              const spanEnHtml = enSpansHtml.get(anchorId);
              const enText = spanEnHtml
                ? htmlToPlainText(spanEnHtml, "paragraph")
                : stripSimpleAdocInline(rawEnBody);

              let spanZhHtml = zhSpansHtml.get(anchorId);
              let zhText = "";
              if (!unit.translatable) {
                spanZhHtml = spanEnHtml;
                zhText = enText;
              } else if (spanZhHtml) {
                zhText = htmlToPlainText(spanZhHtml, "paragraph");
              } else if (zhSpansRaw.has(anchorId)) {
                zhText = stripSimpleAdocInline(zhSpansRaw.get(anchorId)!);
              } else if (zhFullText) {
                // Translated unit without explicit inline span wrapper: fall back to unit zh text
                zhText = zhFullText;
                spanZhHtml = zhFullHtml || undefined;
              }

              const extra = yamlMeta.get(id);
              rules.push({
                id,
                anchor_id: anchorId,
                volume_id: vol.id,
                chapter_id: chap.id,
                chapter_title_en: chapTitleEn,
                chapter_title_zh: chapTitleZh,
                section_id: sec.id,
                ...(sec.level >= 2 ? { section_title_en: secTitleEn, section_title_zh: secTitleZh } : {}),
                unit_id: unit.unit_id,
                scope: "inline",
                tags: deriveRuleTags(id, vol.id, chap.id, extra?.tags),
                summary: extra?.summary ?? summarizeText(enText),
                en_text: enText,
                zh_text: zhText,
                ...(spanEnHtml ? { en_html: spanEnHtml } : {}),
                ...(spanZhHtml ? { zh_html: spanZhHtml } : {}),
                status,
              });
            }
          }
        }
      }
    }
  }

  return rules;
}
