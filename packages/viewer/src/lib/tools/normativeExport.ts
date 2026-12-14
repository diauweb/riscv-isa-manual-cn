import {
  VOLUME_META,
  type ToolsNormativeRule,
  type ToolsNormativeScope,
  type ToolsParam,
  type TranslationStatus,
  type VolumeId,
} from "../../types";
import { getMessages, type UiLocale } from "../i18n";
import type { ReadingLang } from "../settings";

// ============================================================================
// Filtering Helpers
// ============================================================================

export interface NormativeRuleFilter {
  volume?: VolumeId | "all";
  chapter?: string | "all";
  status?: TranslationStatus | "all";
  scope?: ToolsNormativeScope | "all";
  tag?: string | "all";
  query?: string;
  checkFilter?: "all" | "checked" | "unchecked";
  checkedIds?: ReadonlySet<string>;
}

export function filterNormativeRules(
  rules: ToolsNormativeRule[],
  filter: NormativeRuleFilter,
): ToolsNormativeRule[] {
  const q = filter.query?.trim().toLowerCase() ?? "";
  const tagLower = filter.tag && filter.tag !== "all" ? filter.tag.toLowerCase() : null;

  return rules.filter((rule) => {
    if (filter.volume && filter.volume !== "all" && rule.volume_id !== filter.volume) {
      return false;
    }
    if (filter.chapter && filter.chapter !== "all" && rule.chapter_id !== filter.chapter) {
      return false;
    }
    if (filter.status && filter.status !== "all" && rule.status !== filter.status) {
      return false;
    }
    if (filter.scope && filter.scope !== "all" && rule.scope !== filter.scope) {
      return false;
    }
    if (tagLower && !rule.tags.some((t) => t.toLowerCase() === tagLower)) {
      return false;
    }
    if (filter.checkFilter === "checked" && !filter.checkedIds?.has(rule.id)) {
      return false;
    }
    if (filter.checkFilter === "unchecked" && filter.checkedIds?.has(rule.id)) {
      return false;
    }
    if (q) {
      const hay = [
        rule.id,
        rule.anchor_id,
        rule.summary,
        rule.zh_text,
        rule.en_text,
        rule.chapter_title_zh,
        rule.chapter_title_en,
        rule.section_title_zh ?? "",
        rule.section_title_en ?? "",
        ...rule.tags,
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export interface ParamFilter {
  ext?: string | "all";
  schemaType?: string | "all";
  query?: string;
}

export function filterParams(params: ToolsParam[], filter: ParamFilter): ToolsParam[] {
  const q = filter.query?.trim().toLowerCase() ?? "";
  const extLower = filter.ext && filter.ext !== "all" ? filter.ext.toLowerCase() : null;
  const schemaLower =
    filter.schemaType && filter.schemaType !== "all" ? filter.schemaType.toLowerCase() : null;

  return params.filter((p) => {
    if (extLower && !p.exts.some((e) => e.toLowerCase() === extLower)) {
      return false;
    }
    if (schemaLower && p.schema_type.toLowerCase() !== schemaLower) {
      return false;
    }
    if (q) {
      const hay = [
        p.name,
        p.long_name,
        p.long_name_zh ?? "",
        p.description,
        p.description_zh ?? "",
        p.schema_summary,
        ...p.exts,
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// ============================================================================
// Markdown Checklist Serialization
// ============================================================================

function sanitizeSingleLine(text: string): string {
  return text.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
}

function escapeMdTableCell(text: string): string {
  return sanitizeSingleLine(text).replace(/\|/g, "\\|");
}

export interface ExportNormativeMarkdownOptions {
  title?: string;
  checkedIds?: ReadonlySet<string>;
  includeEnglish?: boolean;
  locale?: UiLocale;
}

/**
 * Serialize filtered normative rules into a clean GitHub-Flavored Markdown checklist.
 */
export function exportNormativeMarkdown(
  rules: ToolsNormativeRule[],
  options: ExportNormativeMarkdownOptions = {},
): string {
  const locale = options.locale ?? "zh";
  const t = getMessages(locale);
  const title = options.title ?? t.codecs.exportMd.normativeTitle;
  const includeEnglish = options.includeEnglish ?? true;
  const checkedCount = options.checkedIds
    ? rules.filter((r) => options.checkedIds!.has(r.id)).length
    : undefined;

  const lines: string[] = [
    `# ${title}`,
    ``,
    t.codecs.exportMd.normativeCountLine(rules.length, checkedCount),
    ``,
  ];

  for (const rule of rules) {
    const checked = options.checkedIds?.has(rule.id) ? "x" : " ";
    const statusLabel = t.common.statusShort[rule.status];
    const volMeta = VOLUME_META[rule.volume_id];
    const volLabel =
      locale === "en"
        ? (volMeta?.title_en ?? rule.volume_id)
        : (volMeta?.title_zh ?? rule.volume_id);
    const chapterLabel =
      locale === "en"
        ? (rule.chapter_title_en || rule.chapter_title_zh || rule.chapter_id)
        : (rule.chapter_title_zh || rule.chapter_title_en || rule.chapter_id);
    const zh = sanitizeSingleLine(rule.zh_text);
    const en = sanitizeSingleLine(rule.en_text);

    lines.push(
      `- [${checked}] **\`${rule.id}\`** · ${volLabel} / ${chapterLabel} · [${statusLabel}]`,
    );
    if (zh) {
      lines.push(`  - ${t.codecs.exportMd.zhLinePrefix}${zh}`);
    }
    if (includeEnglish && en) {
      lines.push(`  - ${t.codecs.exportMd.enLinePrefix}${en}`);
    }
  }

  return lines.join("\n") + "\n";
}

export function exportParamsMarkdown(
  params: ToolsParam[],
  options: { title?: string; lang?: ReadingLang; locale?: UiLocale } = {},
): string {
  const locale = options.locale ?? "zh";
  const t = getMessages(locale);
  const title = options.title ?? t.codecs.exportMd.paramsTitle;
  const lang = options.lang ?? "zh";
  const lines: string[] = [
    `# ${title}`,
    ``,
    t.codecs.exportMd.paramsCountLine(params.length),
    ``,
    t.codecs.exportMd.paramsTableHeader,
    `| --- | --- | --- | --- |`,
  ];

  for (const p of params) {
    const exts = p.exts.length > 0 ? p.exts.join(", ") : "-";
    const schema = p.schema_summary || p.schema_type;
    const desc =
      lang === "en"
        ? p.description || p.long_name || p.description_zh || p.long_name_zh || ""
        : p.description_zh || p.long_name_zh || p.description || p.long_name;
    lines.push(
      `| \`${escapeMdTableCell(p.name)}\` | ${escapeMdTableCell(exts)} | ${escapeMdTableCell(schema)} | ${escapeMdTableCell(desc)} |`,
    );
  }

  return lines.join("\n") + "\n";
}

// ============================================================================
// RFC-4180 CSV Serialization
// ============================================================================

/** Escape a single cell strictly per RFC-4180. */
export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeCsvRows(
  headers: string[],
  rows: string[][],
  options: { bom?: boolean } = {},
): string {
  const allRows = [headers, ...rows];
  const body = allRows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
  return options.bom ? `\uFEFF${body}` : body;
}

export interface ExportNormativeCsvOptions {
  checkedIds?: ReadonlySet<string>;
  bom?: boolean;
}

export function exportNormativeCsv(
  rules: ToolsNormativeRule[],
  options: ExportNormativeCsvOptions = {},
): string {
  const headers = [
    "checked",
    "id",
    "anchor_id",
    "volume",
    "chapter_id",
    "chapter_title_zh",
    "section_id",
    "scope",
    "status",
    "tags",
    "zh_text",
    "en_text",
  ];

  const rows = rules.map((r) => [
    options.checkedIds?.has(r.id) ? "true" : "false",
    r.id,
    r.anchor_id,
    r.volume_id,
    r.chapter_id,
    r.chapter_title_zh,
    r.section_id,
    r.scope,
    r.status,
    r.tags.join(";"),
    r.zh_text,
    r.en_text,
  ]);

  return serializeCsvRows(headers, rows, { bom: options.bom });
}

export function exportParamsCsv(
  params: ToolsParam[],
  options: { bom?: boolean } = {},
): string {
  const headers = [
    "name",
    "long_name",
    "exts",
    "schema_type",
    "schema_summary",
    "description",
  ];

  const rows = params.map((p) => [
    p.name,
    p.long_name,
    p.exts.join(";"),
    p.schema_type,
    p.schema_summary,
    p.description,
  ]);

  return serializeCsvRows(headers, rows, { bom: options.bom });
}
