import type {
  ToolsNormativeRule,
  ToolsNormativeScope,
  ToolsParam,
  TranslationStatus,
  VolumeId,
} from "@riscv-cn/schema";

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
      const hay = [p.name, p.long_name, p.description, p.schema_summary, ...p.exts]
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

const STATUS_LABEL_ZH: Record<TranslationStatus, string> = {
  approved: "已审校",
  machine: "机翻",
  untranslated: "未译",
};

const VOLUME_LABEL_ZH: Record<VolumeId, string> = {
  unpriv: "非特权架构卷",
  priv: "特权架构卷",
  profiles: "Profiles 规范",
  debug: "调试规范",
};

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
}

/**
 * Serialize filtered normative rules into a clean GitHub-Flavored Markdown checklist.
 */
export function exportNormativeMarkdown(
  rules: ToolsNormativeRule[],
  options: ExportNormativeMarkdownOptions = {},
): string {
  const title = options.title ?? "RISC-V 规范性条款核查表";
  const includeEnglish = options.includeEnglish ?? true;
  const checkedCount = options.checkedIds
    ? rules.filter((r) => options.checkedIds!.has(r.id)).length
    : 0;

  const lines: string[] = [
    `# ${title}`,
    ``,
    `> 共 ${rules.length} 条规范性条款` +
      (options.checkedIds ? `（已勾选 ${checkedCount}/${rules.length}）` : ""),
    ``,
  ];

  for (const rule of rules) {
    const checked = options.checkedIds?.has(rule.id) ? "x" : " ";
    const statusLabel = STATUS_LABEL_ZH[rule.status];
    const volLabel = VOLUME_LABEL_ZH[rule.volume_id] ?? rule.volume_id;
    const chapterLabel = rule.chapter_title_zh || rule.chapter_title_en || rule.chapter_id;
    const zh = sanitizeSingleLine(rule.zh_text);
    const en = sanitizeSingleLine(rule.en_text);

    lines.push(
      `- [${checked}] **\`${rule.id}\`** · ${volLabel} / ${chapterLabel} · [${statusLabel}]`,
    );
    if (zh) {
      lines.push(`  - 中文：${zh}`);
    }
    if (includeEnglish && en) {
      lines.push(`  - English: ${en}`);
    }
  }

  return lines.join("\n") + "\n";
}

export function exportParamsMarkdown(
  params: ToolsParam[],
  options: { title?: string } = {},
): string {
  const title = options.title ?? "RISC-V 实现参数 (Implementation Parameters) 核查表";
  const lines: string[] = [
    `# ${title}`,
    ``,
    `> 共 ${params.length} 项实现参数`,
    ``,
    `| 参数名 | 所属扩展 | 类型与约束 | 说明 |`,
    `| --- | --- | --- | --- |`,
  ];

  for (const p of params) {
    const exts = p.exts.length > 0 ? p.exts.join(", ") : "-";
    const schema = p.schema_summary || p.schema_type;
    lines.push(
      `| \`${escapeMdTableCell(p.name)}\` | ${escapeMdTableCell(exts)} | ${escapeMdTableCell(schema)} | ${escapeMdTableCell(p.description || p.long_name)} |`,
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
