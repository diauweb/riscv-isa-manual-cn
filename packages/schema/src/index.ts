import { z } from "zod";

export const Hex64Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "Expected 64-char lowercase hex string");
export type Hex64 = z.infer<typeof Hex64Schema>;

export const Hex32Schema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, "Expected 32-char lowercase hex string");
export type Hex32 = z.infer<typeof Hex32Schema>;

export const Hex16Schema = z
  .string()
  .regex(/^[0-9a-f]{16}$/, "Expected 16-char lowercase hex string");
export type Hex16 = z.infer<typeof Hex16Schema>;

export const BlockKindSchema = z.enum([
  "heading",
  "paragraph",
  "list",
  "table",
  "block",
  "code",
  "diagram",
  "math",
]);
export type BlockKind = z.infer<typeof BlockKindSchema>;

export const TranslatableBlockKindSchema = z.enum([
  "heading",
  "paragraph",
  "list",
  "table",
  "block",
]);
export type TranslatableBlockKind = z.infer<typeof TranslatableBlockKindSchema>;

export const UntranslatableBlockKindSchema = z.enum([
  "code",
  "diagram",
  "math",
  "block",
]);
export type UntranslatableBlockKind = z.infer<typeof UntranslatableBlockKindSchema>;

const UNTRANSLATABLE_DEFAULT_KINDS = new Set<BlockKind>(["code", "diagram", "math"]);

/** Whether a block kind is translatable by default (outside raw passthrough `block`). */
export function isDefaultTranslatableKind(kind: BlockKind): boolean {
  return !UNTRANSLATABLE_DEFAULT_KINDS.has(kind);
}

export const TranslationStatusSchema = z.enum([
  "untranslated",
  "machine",
  "approved",
]);
export type TranslationStatus = z.infer<typeof TranslationStatusSchema>;

export const DiffStatusSchema = z.enum([
  "added",
  "modified",
  "moved",
]);
export type DiffStatus = z.infer<typeof DiffStatusSchema>;

export const UntranslatableUnitTomlSchema = z
  .object({
    unit_id: Hex32Schema,
    kind: UntranslatableBlockKindSchema,
    translatable: z.literal(false),
    en: z.string(),
  })
  .strict();
export type UntranslatableUnitToml = z.infer<typeof UntranslatableUnitTomlSchema>;

const TranslatableUnitTomlObjectSchema = z
  .object({
    unit_id: Hex32Schema,
    kind: TranslatableBlockKindSchema,
    translatable: z.literal(true),
    status: TranslationStatusSchema,
    en: z.string(),
    zh: z.string(),
  })
  .strict();

export const TranslatableUnitTomlSchema = TranslatableUnitTomlObjectSchema.superRefine(
  (val, ctx) => {
    if (val.status === "untranslated") {
      if (val.zh !== "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["zh"],
          message: 'status "untranslated" requires zh to be ""',
        });
      }
    } else if (val.zh.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zh"],
        message: `status "${val.status}" requires non-empty zh`,
      });
    }
  },
);
export type TranslatableUnitToml = z.infer<typeof TranslatableUnitTomlSchema>;

export const UnitTomlSchema = z
  .discriminatedUnion("translatable", [
    UntranslatableUnitTomlSchema,
    TranslatableUnitTomlObjectSchema,
  ])
  .superRefine((val, ctx) => {
    if (!val.translatable) return;
    if (val.status === "untranslated") {
      if (val.zh !== "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["zh"],
          message: 'status "untranslated" requires zh to be ""',
        });
      }
    } else if (val.zh.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zh"],
        message: `status "${val.status}" requires non-empty zh`,
      });
    }
  });
export type UnitToml = z.infer<typeof UnitTomlSchema>;

export const BlockAnchorObjectSchema = z
  .object({
    unit_id: Hex32Schema,
    anchor_id: z.string().min(1).optional(),
    extra_anchors: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.anchor_id !== undefined ||
      (val.extra_anchors !== undefined && val.extra_anchors.length > 0),
    { message: "Plain unanchored block must be serialized as a bare Hex32 string" },
  );
export type BlockAnchorObject = z.infer<typeof BlockAnchorObjectSchema>;

export const BlockEntrySchema = z.union([Hex32Schema, BlockAnchorObjectSchema]);
export type BlockEntry = z.infer<typeof BlockEntrySchema>;

export interface NormalizedBlockAnchor {
  unit_id: Hex32;
  anchor_id?: string;
  extra_anchors?: string[];
}

export function blockEntryUnitId(entry: BlockEntry): Hex32 {
  return typeof entry === "string" ? entry : entry.unit_id;
}

export function normalizeBlockEntry(entry: BlockEntry): NormalizedBlockAnchor {
  return typeof entry === "string" ? { unit_id: entry } : entry;
}

export function compactBlockEntry(ref: {
  unit_id: Hex32;
  anchor_id?: string;
  extra_anchors?: string[];
}): BlockEntry {
  const extras = ref.extra_anchors?.filter((a) => a.length > 0);
  if (!ref.anchor_id && (!extras || extras.length === 0)) {
    return ref.unit_id;
  }
  return {
    unit_id: ref.unit_id,
    ...(ref.anchor_id ? { anchor_id: ref.anchor_id } : {}),
    ...(extras && extras.length > 0 ? { extra_anchors: extras } : {}),
  };
}

export const BlockRefSchema = z
  .object({
    unit_id: Hex32Schema,
    anchor_id: z.string().optional(),
    extra_anchors: z.array(z.string()).optional(),
    diff_status: DiffStatusSchema.optional(),
    moved_from: z.string().optional(),
    prev_unit_id: Hex32Schema.optional(),
  })
  .strict();
export type BlockRef = z.infer<typeof BlockRefSchema>;

export const SectionNodeSchema = z
  .object({
    id: z.string(),
    level: z.number().int().min(0).max(6),
    sectnum: z.string().nullable(),
    title: z.string(),
    heading_unit_id: Hex32Schema.optional(),
    heading_anchor_id: z.string().optional(),
    heading_extra_anchors: z.array(z.string()).optional(),
    heading_diff_status: DiffStatusSchema.optional(),
    heading_moved_from: z.string().optional(),
    heading_prev_unit_id: Hex32Schema.optional(),
    blocks: z.array(BlockRefSchema),
  })
  .strict();
export type SectionNode = z.infer<typeof SectionNodeSchema>;

export const ChapterNodeSchema = z
  .object({
    id: z.string(),
    sectname: z.string(),
    sectnum: z.string().nullable(),
    title_en: z.string(),
    title_unit_id: Hex32Schema.optional(),
    source_path: z.string(),
    sections: z.array(SectionNodeSchema),
  })
  .strict();
export type ChapterNode = z.infer<typeof ChapterNodeSchema>;

export const VolumeIdSchema = z.enum(["unpriv", "priv", "profiles", "debug"]);
export type VolumeId = z.infer<typeof VolumeIdSchema>;

export interface VolumeMeta {
  readonly id: VolumeId;
  readonly numeral: string;
  readonly title_en: string;
  readonly title_zh: string;
  readonly short_en: string;
  readonly short_zh: string;
  readonly full_title_en: string;
  readonly full_title_zh: string;
}

export const VOLUME_META: Readonly<Record<VolumeId, VolumeMeta>> = {
  unpriv: {
    id: "unpriv",
    numeral: "I",
    title_en: "Unprivileged Architecture",
    title_zh: "非特权架构",
    short_en: "Unprivileged",
    short_zh: "非特权",
    full_title_en: "The RISC-V Instruction Set Manual, Volume I: Unprivileged Architecture",
    full_title_zh: "RISC-V 指令集手册，第一卷：非特权架构",
  },
  priv: {
    id: "priv",
    numeral: "II",
    title_en: "Privileged Architecture",
    title_zh: "特权架构",
    short_en: "Privileged",
    short_zh: "特权",
    full_title_en: "The RISC-V Instruction Set Manual, Volume II: Privileged Architecture",
    full_title_zh: "RISC-V 指令集手册，第二卷：特权架构",
  },
  profiles: {
    id: "profiles",
    numeral: "III",
    title_en: "Profiles",
    title_zh: "配置集",
    short_en: "Profiles",
    short_zh: "配置集",
    full_title_en: "The RISC-V Instruction Set Manual, Volume III: Profiles",
    full_title_zh: "RISC-V 指令集手册，第三卷：配置集",
  },
  debug: {
    id: "debug",
    numeral: "IV",
    title_en: "Debug and Trace",
    title_zh: "调试与跟踪",
    short_en: "Debug and Trace",
    short_zh: "调试与跟踪",
    full_title_en: "The RISC-V Instruction Set Manual, Volume IV: Debug and Trace",
    full_title_zh: "RISC-V 指令集手册，第四卷：调试与跟踪",
  },
};

export const VolumeNodeSchema = z
  .object({
    id: VolumeIdSchema,
    title_en: z.string(),
    title_unit_id: Hex32Schema.optional(),
    title_prev_unit_id: Hex32Schema.optional(),
    entry_file: z.string(),
    chapters: z.array(ChapterNodeSchema),
  })
  .strict();
export type VolumeNode = z.infer<typeof VolumeNodeSchema>;

export const DiffSummarySchema = z.object({
  added: z.number().int().nonnegative(),
  modified: z.number().int().nonnegative(),
  moved: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  touched_chapters: z.array(z.string()),
});
export type DiffSummary = z.infer<typeof DiffSummarySchema>;

export const DeletedBlockRefSchema = z.object({
  chapter_key: z.string(),
  section_id: z.string(),
  after_unit_id: z.string().nullable(),
  unit_id: Hex32Schema,
});
export type DeletedBlockRef = z.infer<typeof DeletedBlockRefSchema>;

export const ManifestSectionNodeSchema = z
  .object({
    id: z.string(),
    level: z.number().int().min(0).max(6),
    sectnum: z.string().nullable(),
    title: z.string(),
    heading_unit_id: Hex32Schema.optional(),
    heading_anchor_id: z.string().optional(),
    heading_extra_anchors: z.array(z.string().min(1)).min(1).optional(),
    blocks: z.array(BlockEntrySchema),
  })
  .strict();
export type ManifestSectionNode = z.infer<typeof ManifestSectionNodeSchema>;

export const ChapterManifestSchema = z
  .object({
    chap_hash: Hex16Schema,
    id: z.string(),
    sectname: z.string(),
    sectnum: z.string().nullable(),
    title_en: z.string(),
    title_unit_id: Hex32Schema.optional(),
    source_path: z.string(),
    sections: z.array(ManifestSectionNodeSchema),
  })
  .strict();
export type ChapterManifest = z.infer<typeof ChapterManifestSchema>;

export const SnapshotChapterRefSchema = z
  .object({
    id: z.string(),
    chap_hash: Hex16Schema,
  })
  .strict();
export type SnapshotChapterRef = z.infer<typeof SnapshotChapterRefSchema>;

export const SnapshotVolumeSchema = z
  .object({
    id: VolumeIdSchema,
    title_en: z.string(),
    title_unit_id: Hex32Schema.optional(),
    title_prev_unit_id: Hex32Schema.optional(),
    entry_file: z.string(),
    chapters: z.array(SnapshotChapterRefSchema),
  })
  .strict();
export type SnapshotVolume = z.infer<typeof SnapshotVolumeSchema>;

export const SnapshotSlotChangeSchema = z
  .object({
    chapter_key: z.string(),
    section_id: z.string(),
    slot: z.union([z.literal("heading"), z.number().int().nonnegative()]),
    unit_id: Hex32Schema,
    status: DiffStatusSchema,
    moved_from: z.string().optional(),
    prev_unit_id: Hex32Schema.optional(),
  })
  .strict();
export type SnapshotSlotChange = z.infer<typeof SnapshotSlotChangeSchema>;

export const SnapshotManifestSchema = z
  .object({
    sha: z.string(),
    parent_sha: z.string().nullable(),
    is_baseline: z.boolean(),
    date: z.string(),
    title: z.string(),
    ratified_tag: z.string().nullable(),
    draft_tags: z.array(z.string()),
    diff: DiffSummarySchema,
    changes: z.array(SnapshotSlotChangeSchema),
    deleted_blocks: z.array(DeletedBlockRefSchema),
    volumes: z.array(SnapshotVolumeSchema),
  })
  .strict();
export type SnapshotManifest = z.infer<typeof SnapshotManifestSchema>;

export const CommitIndexEntrySchema = z.object({
  sha: z.string(),
  parent_sha: z.string().nullable(),
  is_baseline: z.boolean(),
  date: z.string(),
  title: z.string(),
  ratified_tag: z.string().nullable(),
  draft_tags: z.array(z.string()),
  diff: DiffSummarySchema,
});
export type CommitIndexEntry = z.infer<typeof CommitIndexEntrySchema>;

export const ManifestIndexSchema = z.object({
  upstream_repo: z.string(),
  baseline_cutoff: z.string(),
  last_synced_sha: z.string().nullable(),
  known_tags: z.record(z.string(), z.string()),
  commits: z.array(CommitIndexEntrySchema),
});
export type ManifestIndex = z.infer<typeof ManifestIndexSchema>;

export const SiteChapterEntrySchema = z.object({
  id: z.string(),
  sectname: z.string(),
  sectnum: z.string().nullable(),
  title_en: z.string(),
  title_zh: z.string(),
  struct_hash: z.string(),
  pack_hash: z.string(),
  changed_blocks: z.number().int().positive().optional(),
});
export type SiteChapterEntry = z.infer<typeof SiteChapterEntrySchema>;

export const SiteVolumeSchema = z.object({
  id: VolumeIdSchema,
  title_en: z.string(),
  title_zh: z.string(),
  chapters: z.array(SiteChapterEntrySchema),
});
export type SiteVolume = z.infer<typeof SiteVolumeSchema>;

export const SiteTreeSchema = z.object({
  tree_hash: z.string(),
  volumes: z.array(SiteVolumeSchema),
});
export type SiteTree = z.infer<typeof SiteTreeSchema>;

export const SiteSnapshotSchema = z.object({
  sha: z.string(),
  parent_sha: z.string().nullable(),
  is_baseline: z.boolean(),
  date: z.string(),
  title: z.string(),
  ratified_tag: z.string().nullable(),
  draft_tags: z.array(z.string()),
  diff: DiffSummarySchema,
  approval_ratio: z.number().min(0).max(1),
  tree_hash: z.string(),
});
export type SiteSnapshot = z.infer<typeof SiteSnapshotSchema>;

export const SiteIndexSchema = z.object({
  generated_at: z.string(),
  data_repo_url: z.string(),
  upstream_repo_url: z.string(),
  glossary_markdown: z.string(),
  default_sha: z.string(),
  default_tree_hash: z.string(),
  default_volumes: z.array(SiteVolumeSchema),
  snapshots: z.array(SiteSnapshotSchema),
});
export type SiteIndex = z.infer<typeof SiteIndexSchema>;

export const SiteSectionNodeSchema = z
  .object({
    id: z.string(),
    level: z.number().int().min(0).max(6),
    sectnum: z.string().nullable(),
    title_en: z.string(),
    title_zh: z.string(),
    heading_unit_id: Hex32Schema.optional(),
    heading_anchor_id: z.string().optional(),
    heading_extra_anchors: z.array(z.string().min(1)).min(1).optional(),
    blocks: z.array(BlockEntrySchema),
  })
  .strict();
export type SiteSectionNode = z.infer<typeof SiteSectionNodeSchema>;

export const UnitHtmlOverrideSchema = z.object({
  en_html: z.string(),
  zh_html: z.string().optional(),
});
export type UnitHtmlOverride = z.infer<typeof UnitHtmlOverrideSchema>;

export const ChapterStructureSchema = z.object({
  struct_hash: z.string(),
  volume_id: VolumeIdSchema,
  chapter_id: z.string(),
  sectname: z.string(),
  sectnum: z.string().nullable(),
  title_en: z.string(),
  title_zh: z.string(),
  title_unit_id: Hex32Schema.optional(),
  sections: z.array(SiteSectionNodeSchema),
  unit_overrides: z.record(Hex32Schema, UnitHtmlOverrideSchema).optional(),
});
export type ChapterStructure = z.infer<typeof ChapterStructureSchema>;

export const RenderedUnitSchema = z.object({
  unit_id: Hex32Schema,
  kind: BlockKindSchema,
  translatable: z.boolean(),
  status: TranslationStatusSchema.optional(),
  prev_unit_id: Hex32Schema.optional(),
  en_html: z.string(),
  zh_html: z.string().optional(),
});
export type RenderedUnit = z.infer<typeof RenderedUnitSchema>;

export const ChapterUnitPackSchema = z.object({
  pack_hash: z.string(),
  volume_id: VolumeIdSchema,
  chapter_id: z.string(),
  units: z.record(Hex32Schema, RenderedUnitSchema),
});
export type ChapterUnitPack = z.infer<typeof ChapterUnitPackSchema>;

export const AnchorTargetSchema = z.object({
  volume_id: VolumeIdSchema,
  chapter_id: z.string(),
  section_id: z.string().optional(),
  anchor_id: z.string(),
  snapshot_ref: z.string().min(1).optional(),
});
export type AnchorTarget = z.infer<typeof AnchorTargetSchema>;

export const AnchorIndexSchema = z.object({
  anchors: z.record(z.string(), AnchorTargetSchema),
});
export type AnchorIndex = z.infer<typeof AnchorIndexSchema>;

export const UpstreamChangeKindSchema = z.enum([
  "baseline",
  "added",
  "modified",
  "moved",
]);
export type UpstreamChangeKind = z.infer<typeof UpstreamChangeKindSchema>;

export const UnitUpstreamRefSchema = z.object({
  sha: z.string(),
  date: z.string(),
  title: z.string(),
  ratified_tag: z.string().nullable(),
  change_kind: UpstreamChangeKindSchema,
  unit_id: Hex32Schema,
  prev_unit_id: Hex32Schema.optional(),
  moved_from: z.string().optional(),
});
export type UnitUpstreamRef = z.infer<typeof UnitUpstreamRefSchema>;

export const UnitRevisionEntrySchema = z.object({
  commit_sha: z.string(),
  date: z.string(),
  author: z.string(),
  message: z.string(),
  status: TranslationStatusSchema,
  zh: z.string(),
});
export type UnitRevisionEntry = z.infer<typeof UnitRevisionEntrySchema>;

export const UnitMetaSchema = z.object({
  unit_id: Hex32Schema,
  kind: BlockKindSchema,
  translatable: z.boolean(),
  status: TranslationStatusSchema.optional(),
  en_raw: z.string(),
  zh_raw: z.string().optional(),
  origin_hint: z.string().optional(),
  prev_unit_id: Hex32Schema.optional(),
  upstream_history: z.array(UnitUpstreamRefSchema),
  revisions: z.array(UnitRevisionEntrySchema),
});
export type UnitMeta = z.infer<typeof UnitMetaSchema>;

export const UnitMetaShardSchema = z.record(Hex32Schema, UnitMetaSchema);
export type UnitMetaShard = z.infer<typeof UnitMetaShardSchema>;

export const SearchEntrySchema = z.object({
  unit_id: z.string(),
  volume_id: VolumeIdSchema,
  chapter_id: z.string(),
  section_id: z.string(),
  chapter_title: z.string(),
  chapter_title_zh: z.string().optional(),
  section_title: z.string().optional(),
  section_title_zh: z.string().optional(),
  kind: BlockKindSchema.optional(),
  en: z.string(),
  zh: z.string(),
  symbols: z.array(z.string()).optional(),
  anchor_id: z.string().optional(),
  extra_anchors: z.array(z.string()).optional(),
});
export type SearchEntry = z.infer<typeof SearchEntrySchema>;

export const SearchIndexSchema = z.array(SearchEntrySchema);
export type SearchIndex = z.infer<typeof SearchIndexSchema>;

// ===========================================================================
// Structured-Data Tools Artifacts (`tools/catalog.json`, `tools/inst-details.json`,
// `tools/csrs.json`, `tools/normative.json`)
// ===========================================================================

export const ToolsSourceModeSchema = z.enum(["live", "fixture"]);
export type ToolsSourceMode = z.infer<typeof ToolsSourceModeSchema>;

export const ToolsXlenSchema = z.union([z.literal(32), z.literal(64)]);
export type ToolsXlen = z.infer<typeof ToolsXlenSchema>;

/**
 * Normalized requirement / `definedBy` expression AST extracted from RISC-V UDB.
 */
export type ToolsRequirementExpr =
  | { kind: "ext"; name: string; version?: string }
  | { kind: "xlen"; xlen: 32 | 64 }
  | { kind: "allOf"; items: ToolsRequirementExpr[] }
  | { kind: "anyOf"; items: ToolsRequirementExpr[] }
  | { kind: "oneOf"; items: ToolsRequirementExpr[] }
  | { kind: "not"; item: ToolsRequirementExpr }
  | { kind: "idl"; expr: string; reason?: string; reason_zh?: string };

export const ToolsRequirementExprSchema: z.ZodType<ToolsRequirementExpr> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("ext"),
        name: z.string().min(1),
        version: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("xlen"),
        xlen: ToolsXlenSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("allOf"),
        items: z.array(ToolsRequirementExprSchema).min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal("anyOf"),
        items: z.array(ToolsRequirementExprSchema).min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal("oneOf"),
        items: z.array(ToolsRequirementExprSchema).min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal("not"),
        item: ToolsRequirementExprSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("idl"),
        expr: z.string().min(1),
        reason: z.string().optional(),
        reason_zh: z.string().optional(),
      })
      .strict(),
  ]),
);

// ---------------------------------------------------------------------------
// Instructions
// ---------------------------------------------------------------------------

export const ToolsInstLengthSchema = z.union([z.literal(16), z.literal(32)]);
export type ToolsInstLength = z.infer<typeof ToolsInstLengthSchema>;

export const ToolsCatalogInstSchema = z
  .object({
    /** Unique key into `ToolsInstDetails.instructions` (usually `name`, or `${name}@rv32`/`${name}@rv64` for split encodings). */
    id: z.string().min(1),
    name: z.string().min(1),
    long_name: z.string(),
    long_name_zh: z.string().optional(),
    exts: z.array(z.string().min(1)),
    defined_by: ToolsRequirementExprSchema.optional(),
    /** Present when encoding or instruction definition is restricted to RV32 or RV64. */
    xlen: ToolsXlenSchema.optional(),
    length: ToolsInstLengthSchema,
    /** Bit pattern string of length 16 or 32 containing `'0'`, `'1'`, `'-'`. */
    pattern: z.string().regex(/^[01-]{16}$|^[01-]{32}$/),
    /** Unsigned 32-bit integer of fixed `'1'` bits (`(word & mask) >>> 0 === match`). */
    match: z.number().int().nonnegative(),
    /** Unsigned 32-bit integer of fixed `'0'`/`'1'` bit positions. */
    mask: z.number().int().nonnegative(),
    assembly: z.string(),
    /** Ordered variable names for compact display without loading `inst-details.json`. */
    variables: z.array(z.string().min(1)),
    manual_anchor: AnchorTargetSchema.optional(),
  })
  .strict();
export type ToolsCatalogInst = z.infer<typeof ToolsCatalogInstSchema>;

export const ToolsInstVariableSchema = z
  .object({
    name: z.string().min(1),
    /** Bit location spec such as `"31-20"`, `"12|6-2"`, `"31|7|30-25|11-8"`. */
    location: z.string().min(1),
    sign_extend: z.boolean().optional(),
    left_shift: z.number().int().nonnegative().optional(),
    /** Forbidden raw field values (normalized from UDB `not: number | number[]`). */
    not: z.array(z.number().int()).optional(),
  })
  .strict();
export type ToolsInstVariable = z.infer<typeof ToolsInstVariableSchema>;

export const ToolsInstDetailSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    variables: z.array(ToolsInstVariableSchema),
    description: z.string(),
    description_zh: z.string().optional(),
    /** AsciiDoc compiled at site build time. The source remains available for export. */
    description_html: z.string().optional(),
    description_zh_html: z.string().optional(),
    /** Optional UDB IDL pseudocode (`operation()`). */
    operation: z.string().optional(),
  })
  .strict();
export type ToolsInstDetail = z.infer<typeof ToolsInstDetailSchema>;

export const ToolsInstDetailsSchema = z
  .object({
    instructions: z.record(z.string(), ToolsInstDetailSchema),
  })
  .strict();
export type ToolsInstDetails = z.infer<typeof ToolsInstDetailsSchema>;

// ---------------------------------------------------------------------------
// CSRs & Debug Registers
// ---------------------------------------------------------------------------

export const ToolsCsrKindSchema = z.enum(["csr", "debug_core", "debug_dm"]);
export type ToolsCsrKind = z.infer<typeof ToolsCsrKindSchema>;

export const ToolsCsrPrivModeSchema = z.enum(["U", "S", "M", "VS", "D", "DM"]);
export type ToolsCsrPrivMode = z.infer<typeof ToolsCsrPrivModeSchema>;

export const ToolsCsrLengthSchema = z.union([
  z.literal(32),
  z.literal(64),
  z.enum(["XLEN", "MXLEN", "SXLEN", "VSXLEN", "DXLEN"]),
]);
export type ToolsCsrLength = z.infer<typeof ToolsCsrLengthSchema>;

export const ToolsCatalogCsrSchema = z
  .object({
    /** Unique key into `ToolsCsrs.csrs` (normally `name`, or `${kind}:${name}` on collision). */
    id: z.string().min(1),
    name: z.string().min(1),
    long_name: z.string(),
    long_name_zh: z.string().optional(),
    address: z.number().int().nonnegative(),
    address_hex: z.string().regex(/^0x[0-9a-f]+$/),
    kind: ToolsCsrKindSchema,
    priv_mode: ToolsCsrPrivModeSchema,
    length: ToolsCsrLengthSchema,
    writable: z.boolean(),
    exts: z.array(z.string().min(1)),
    defined_by: ToolsRequirementExprSchema.optional(),
    field_count: z.number().int().nonnegative(),
    manual_anchor: AnchorTargetSchema.optional(),
  })
  .strict();
export type ToolsCatalogCsr = z.infer<typeof ToolsCatalogCsrSchema>;

export const ToolsCsrFieldValueSchema = z
  .object({
    value: z.string().min(1),
    name: z.string().optional(),
    description: z.string().optional(),
    description_zh: z.string().optional(),
  })
  .strict();
export type ToolsCsrFieldValue = z.infer<typeof ToolsCsrFieldValueSchema>;

export const ToolsCsrFieldSchema = z
  .object({
    name: z.string().min(1),
    long_name: z.string().optional(),
    long_name_zh: z.string().optional(),
    /** Bit location on RV32 (e.g. `"31"`, `"12-11"`, `"31-0"`). Omitted if field is RV64-only. */
    location_rv32: z.string().min(1).optional(),
    /** Bit location on RV64 (e.g. `"63-60"`, `"12-11"`, `"63-0"`). Omitted if field is RV32-only. */
    location_rv64: z.string().min(1).optional(),
    /** Access type (`RW`, `RO`, `WARL`, `WLRL`, `WPRI`, `RO-H`, `RW-H`, `RW-R`, `RW-RH`, `WARZ`, `W1`, `R/W1C`, `DYNAMIC`). */
    type: z.string().min(1),
    reset_value: z.string().optional(),
    description: z.string().optional(),
    description_zh: z.string().optional(),
    description_html: z.string().optional(),
    description_zh_html: z.string().optional(),
    values: z.array(ToolsCsrFieldValueSchema).optional(),
    reserved: z.boolean().optional(),
  })
  .strict();
export type ToolsCsrField = z.infer<typeof ToolsCsrFieldSchema>;

export const ToolsCsrDetailSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string(),
    description_zh: z.string().optional(),
    description_html: z.string().optional(),
    description_zh_html: z.string().optional(),
    fields: z.array(ToolsCsrFieldSchema),
  })
  .strict();
export type ToolsCsrDetail = z.infer<typeof ToolsCsrDetailSchema>;

export const ToolsCsrsSchema = z
  .object({
    csrs: z.record(z.string(), ToolsCsrDetailSchema),
  })
  .strict();
export type ToolsCsrs = z.infer<typeof ToolsCsrsSchema>;

// ---------------------------------------------------------------------------
// Extensions, Profiles & Trap Causes
// ---------------------------------------------------------------------------

export const ToolsExtTypeSchema = z.enum(["unprivileged", "privileged"]);
export type ToolsExtType = z.infer<typeof ToolsExtTypeSchema>;

export const ToolsExtVersionSchema = z
  .object({
    version: z.string().min(1),
    state: z.string().min(1),
    ratification_date: z.string().optional(),
  })
  .strict();
export type ToolsExtVersion = z.infer<typeof ToolsExtVersionSchema>;

export const ToolsCatalogExtSchema = z
  .object({
    name: z.string().min(1),
    long_name: z.string(),
    long_name_zh: z.string().optional(),
    type: ToolsExtTypeSchema,
    description: z.string(),
    description_zh: z.string().optional(),
    description_html: z.string().optional(),
    description_zh_html: z.string().optional(),
    state: z.string(),
    version: z.string(),
    ratification_date: z.string().optional(),
    versions: z.array(ToolsExtVersionSchema),
    requirements: ToolsRequirementExprSchema.optional(),
    /** Directly required / implied extension names (convenience summary). */
    implies: z.array(z.string().min(1)),
    /** Directly conflicting extension names (`not` clauses). */
    conflicts: z.array(z.string().min(1)),
    manual_anchor: AnchorTargetSchema.optional(),
  })
  .strict();
export type ToolsCatalogExt = z.infer<typeof ToolsCatalogExtSchema>;

export const ToolsProfileExtPresenceSchema = z.enum([
  "mandatory",
  "optional",
  "expansion",
  "development",
  "localized",
]);
export type ToolsProfileExtPresence = z.infer<typeof ToolsProfileExtPresenceSchema>;

export const ToolsProfileExtEntrySchema = z
  .object({
    name: z.string().min(1),
    presence: ToolsProfileExtPresenceSchema,
    version: z.string().optional(),
    note: z.string().optional(),
    note_zh: z.string().optional(),
    note_html: z.string().optional(),
    note_zh_html: z.string().optional(),
  })
  .strict();
export type ToolsProfileExtEntry = z.infer<typeof ToolsProfileExtEntrySchema>;

export const ToolsCatalogProfileSchema = z
  .object({
    name: z.string().min(1),
    long_name: z.string(),
    long_name_zh: z.string().optional(),
    marketing_name: z.string().optional(),
    release: z.string().min(1),
    base: ToolsXlenSchema,
    mode: z.enum(["U", "S"]),
    state: z.string().optional(),
    ratification_date: z.string().optional(),
    extensions: z.array(ToolsProfileExtEntrySchema),
    manual_anchor: AnchorTargetSchema.optional(),
  })
  .strict();
export type ToolsCatalogProfile = z.infer<typeof ToolsCatalogProfileSchema>;

export const ToolsTrapCauseSchema = z
  .object({
    code: z.number().int().nonnegative(),
    interrupt: z.boolean(),
    name: z.string().min(1),
    label_en: z.string().min(1),
    label_zh: z.string().min(1),
    exts: z.array(z.string().min(1)),
  })
  .strict();
export type ToolsTrapCause = z.infer<typeof ToolsTrapCauseSchema>;

export const ToolsMetaSchema = z
  .object({
    generated_at: z.string(),
    source_mode: ToolsSourceModeSchema,
    udb_ref: z.string(),
    debug_spec_ref: z.string(),
    counts: z
      .object({
        instructions: z.number().int().nonnegative(),
        csrs: z.number().int().nonnegative(),
        debug_regs: z.number().int().nonnegative(),
        extensions: z.number().int().nonnegative(),
        profiles: z.number().int().nonnegative(),
        trap_causes: z.number().int().nonnegative(),
        normative_rules: z.number().int().nonnegative(),
        params: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type ToolsMeta = z.infer<typeof ToolsMetaSchema>;

export const ToolsCatalogSchema = z
  .object({
    meta: ToolsMetaSchema,
    instructions: z.array(ToolsCatalogInstSchema),
    csrs: z.array(ToolsCatalogCsrSchema),
    extensions: z.array(ToolsCatalogExtSchema),
    profiles: z.array(ToolsCatalogProfileSchema),
    trap_causes: z.array(ToolsTrapCauseSchema),
  })
  .strict();
export type ToolsCatalog = z.infer<typeof ToolsCatalogSchema>;

// ---------------------------------------------------------------------------
// Normative Rules & Implementation Parameters
// ---------------------------------------------------------------------------

export const ToolsNormativeScopeSchema = z.enum(["block", "inline"]);
export type ToolsNormativeScope = z.infer<typeof ToolsNormativeScopeSchema>;

export const ToolsNormativeRuleSchema = z
  .object({
    /** Rule ID without `norm:` prefix (e.g. `"add_op"`). */
    id: z.string().min(1),
    /** Manual anchor ID (e.g. `"norm:add_op"`). */
    anchor_id: z.string().min(1),
    volume_id: VolumeIdSchema,
    chapter_id: z.string().min(1),
    chapter_title_en: z.string(),
    chapter_title_zh: z.string(),
    section_id: z.string().min(1),
    section_title_en: z.string().optional(),
    section_title_zh: z.string().optional(),
    unit_id: Hex32Schema,
    scope: ToolsNormativeScopeSchema,
    tags: z.array(z.string().min(1)),
    summary: z.string(),
    en_text: z.string(),
    zh_text: z.string(),
    en_html: z.string().optional(),
    zh_html: z.string().optional(),
    status: TranslationStatusSchema,
  })
  .strict();
export type ToolsNormativeRule = z.infer<typeof ToolsNormativeRuleSchema>;

export const ToolsParamSchema = z
  .object({
    name: z.string().min(1),
    long_name: z.string(),
    long_name_zh: z.string().optional(),
    description: z.string(),
    description_zh: z.string().optional(),
    description_html: z.string().optional(),
    description_zh_html: z.string().optional(),
    exts: z.array(z.string().min(1)),
    defined_by: ToolsRequirementExprSchema.optional(),
    schema_type: z.string().min(1),
    schema_summary: z.string(),
    manual_anchor: AnchorTargetSchema.optional(),
  })
  .strict();
export type ToolsParam = z.infer<typeof ToolsParamSchema>;

export const ToolsNormativeSchema = z
  .object({
    rules: z.array(ToolsNormativeRuleSchema),
    params: z.array(ToolsParamSchema),
  })
  .strict();
export type ToolsNormative = z.infer<typeof ToolsNormativeSchema>;

// ===========================================================================
// Data-Repository Structured-Data Tools Snapshots (`<dataDir>/tools/{udb,debug,meta}.json`)
// ===========================================================================

export const DataRepoUdbInstSchema = ToolsCatalogInstSchema.omit({
  manual_anchor: true,
}).strict();
export type DataRepoUdbInst = z.infer<typeof DataRepoUdbInstSchema>;

export const DataRepoCsrSchema = ToolsCatalogCsrSchema.omit({
  manual_anchor: true,
}).strict();
export type DataRepoCsr = z.infer<typeof DataRepoCsrSchema>;

export const DataRepoUdbExtSchema = ToolsCatalogExtSchema.omit({
  manual_anchor: true,
}).strict();
export type DataRepoUdbExt = z.infer<typeof DataRepoUdbExtSchema>;

export const DataRepoUdbProfileSchema = ToolsCatalogProfileSchema.omit({
  manual_anchor: true,
}).strict();
export type DataRepoUdbProfile = z.infer<typeof DataRepoUdbProfileSchema>;

export const DataRepoUdbParamSchema = ToolsParamSchema.omit({
  manual_anchor: true,
}).strict();
export type DataRepoUdbParam = z.infer<typeof DataRepoUdbParamSchema>;

export const DataRepoUdbSnapshotSchema = z
  .object({
    version: z.literal(1),
    instructions: z.array(DataRepoUdbInstSchema),
    inst_details: z.record(z.string(), ToolsInstDetailSchema),
    csrs: z.array(DataRepoCsrSchema),
    csr_details: z.record(z.string(), ToolsCsrDetailSchema),
    extensions: z.array(DataRepoUdbExtSchema),
    profiles: z.array(DataRepoUdbProfileSchema),
    trap_causes: z.array(ToolsTrapCauseSchema),
    params: z.array(DataRepoUdbParamSchema),
  })
  .strict();
export type DataRepoUdbSnapshot = z.infer<typeof DataRepoUdbSnapshotSchema>;

export const DataRepoDebugSnapshotSchema = z
  .object({
    version: z.literal(1),
    csrs: z.array(DataRepoCsrSchema),
    csr_details: z.record(z.string(), ToolsCsrDetailSchema),
  })
  .strict();
export type DataRepoDebugSnapshot = z.infer<typeof DataRepoDebugSnapshotSchema>;

export const DataRepoToolsUdbMetaSchema = z
  .object({
    ref: z.string().min(1),
    source: z.string().min(1),
    release_tag: z.string().min(1).optional(),
    asset_digest: z.string().min(1).optional(),
    etag: z.string().min(1).optional(),
    content_sha256: Hex64Schema,
  })
  .strict();
export type DataRepoToolsUdbMeta = z.infer<typeof DataRepoToolsUdbMetaSchema>;

export const DataRepoToolsDebugMetaSchema = z
  .object({
    ref: z.string().min(1),
    source: z.string().min(1),
    core_etag: z.string().min(1).optional(),
    dm_etag: z.string().min(1).optional(),
    content_sha256: Hex64Schema,
  })
  .strict();
export type DataRepoToolsDebugMeta = z.infer<typeof DataRepoToolsDebugMetaSchema>;

export const DataRepoToolsMetaSchema = z
  .object({
    version: z.literal(1),
    source_mode: ToolsSourceModeSchema,
    license_note: z.string().min(1),
    udb: DataRepoToolsUdbMetaSchema,
    debug_spec: DataRepoToolsDebugMetaSchema,
  })
  .strict();
export type DataRepoToolsMeta = z.infer<typeof DataRepoToolsMetaSchema>;
