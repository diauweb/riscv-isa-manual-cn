import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  ToolsCatalog,
  ToolsCsrDetail,
  ToolsInstDetails,
  ToolsNormativeRule,
  ToolsParam,
} from "@riscv-cn/schema";
import {
  I18nProvider,
  detectBrowserLocale,
  en,
  getMessages,
  resolveUiLocale,
  zh,
} from "../src/lib/i18n";
import { BitRuler } from "../src/components/tools/BitRuler";
import { CompareBody } from "../src/components/CompareBody";
import { DocBlock } from "../src/components/DocBlock";
import { SetupWelcome } from "../src/components/SetupWelcome";
import { resolveArchitecture } from "../src/lib/reference";
import { referenceMatches } from "../src/lib/referenceSearch";
import type { ReaderSettings } from "../src/lib/settings";
import { statusLabel } from "../src/lib/snapshots";
import {
  decodeTrapCause,
  extractCsrFields,
  generateCsrSnippets,
  parseHexBigInt,
} from "../src/lib/tools/csrCodec";
import { decodeInstruction, encodeAssembly } from "../src/lib/tools/instCodec";
import { formatRequirementExpr, parseIsaString } from "../src/lib/tools/isaParser";
import { exportNormativeMarkdown, exportParamsMarkdown } from "../src/lib/tools/normativeExport";
import type { RenderedUnit } from "../src/types";

function collectLeafDiffs(a: unknown, b: unknown, path = ""): string[] {
  if (typeof a === "function" && typeof b === "function") {
    return a.length === b.length ? [] : [`${path}: arity ${a.length} !== ${b.length}`];
  }
  if (typeof a !== typeof b) {
    return [`${path}: type ${typeof a} !== ${typeof b}`];
  }
  if (a === null || b === null || typeof a !== "object") {
    return [];
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj).sort();
  const bKeys = Object.keys(bObj).sort();
  const diffs: string[] = [];
  for (const key of aKeys) {
    if (!(key in bObj)) {
      diffs.push(`${path ? `${path}.` : ""}${key}: missing in second`);
    } else {
      diffs.push(...collectLeafDiffs(aObj[key], bObj[key], path ? `${path}.${key}` : key));
    }
  }
  for (const key of bKeys) {
    if (!(key in aObj)) {
      diffs.push(`${path ? `${path}.` : ""}${key}: extra in second`);
    }
  }
  return diffs;
}

function collectStringLeaves(obj: unknown, path = ""): Array<{ path: string; value: string }> {
  if (typeof obj === "string") {
    return [{ path, value: obj }];
  }
  if (!obj || typeof obj !== "object") {
    return [];
  }
  const out: Array<{ path: string; value: string }> = [];
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    out.push(...collectStringLeaves(value, path ? `${path}.${key}` : key));
  }
  return out;
}

const MINIMAL_META: ToolsCatalog["meta"] = {
  generated_at: "2026-12-13T00:00:00Z",
  source_mode: "fixture",
  udb_ref: "fixture-v1",
  debug_spec_ref: "fixture-v1",
  counts: {
    instructions: 1,
    csrs: 1,
    debug_regs: 0,
    extensions: 1,
    profiles: 0,
    trap_causes: 0,
    normative_rules: 0,
    params: 0,
  },
};

const MINIMAL_CATALOG: ToolsCatalog = {
  meta: MINIMAL_META,
  extensions: [
    {
      name: "I",
      long_name: "Base Integer ISA",
      long_name_zh: "基础整数指令集",
      type: "unprivileged",
      description: "",
      state: "ratified",
      version: "2.1",
      versions: ["2.1"],
      implies: [],
      conflicts: [],
    },
  ],
  profiles: [],
  instructions: [
    {
      id: "addi",
      name: "addi",
      long_name: "Add Immediate",
      long_name_zh: "加立即数",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-----------------000-----0010011",
      match: 0x00000013,
      mask: 0x0000707f,
      assembly: "xd, xs1, imm",
      variables: ["imm", "xs1", "xd"],
    },
  ],
  csrs: [
    {
      id: "mstatus",
      name: "mstatus",
      long_name: "Machine Status Register",
      long_name_zh: "机器状态寄存器",
      address: 0x300,
      address_hex: "0x300",
      kind: "csr",
      priv_mode: "M",
      length: "MXLEN",
      writable: true,
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      field_count: 1,
    },
  ],
  params: [
    {
      name: "CACHE_BLOCK_SIZE",
      long_name: "Cache Block Size",
      long_name_zh: "缓存块大小",
      description: "Cache block size in bytes",
      description_zh: "缓存块字节大小",
      exts: ["I"],
      schema_type: "integer",
      schema_summary: "integer",
    },
  ],
  trap_causes: [],
  normative_rules: [],
};

const MINIMAL_INST_DETAILS: ToolsInstDetails = {
  meta: MINIMAL_META,
  instructions: {
    addi: {
      id: "addi",
      name: "addi",
      description: "Adds the sign-extended 12-bit immediate to register rs1.",
      variables: [
        { name: "imm", location: "31-20", sign_extend: true },
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
  },
};

const MINIMAL_CSR_DETAIL: ToolsCsrDetail = {
  id: "mstatus",
  name: "mstatus",
  description: "Machine status register",
  fields: [
    {
      name: "MIE",
      location_rv32: "3",
      location_rv64: "3",
      type: "RW",
      description: "Machine interrupt enable",
    },
  ],
};

const DEFAULT_SETTINGS: ReaderSettings = {
  lang: "parallel",
  uiLang: "zh",
  theme: "system",
  fontSize: "normal",
  tapToReveal: false,
  showAnchors: false,
};

describe("i18n core & dictionaries", () => {
  test("detectBrowserLocale resolves zh, en, fallback and empty navigator", () => {
    expect(detectBrowserLocale(undefined)).toBe("zh");
    expect(detectBrowserLocale({ language: "", languages: [] })).toBe("zh");
    expect(detectBrowserLocale({ language: "zh-CN", languages: ["zh-CN", "en-US"] })).toBe("zh");
    expect(detectBrowserLocale({ language: "zh-Hant-TW", languages: ["zh-Hant-TW"] })).toBe("zh");
    expect(detectBrowserLocale({ language: "en-US", languages: ["en-US"] })).toBe("en");
    expect(detectBrowserLocale({ language: "ja-JP", languages: ["ja-JP", "zh-CN"] })).toBe("en");
    expect(detectBrowserLocale({ language: "zh", languages: [] })).toBe("zh");
  });

  test("resolveUiLocale and getMessages honor system vs explicit overrides", () => {
    expect(resolveUiLocale("system", "en")).toBe("en");
    expect(resolveUiLocale("system", "zh")).toBe("zh");
    expect(resolveUiLocale("zh", "en")).toBe("zh");
    expect(resolveUiLocale("en", "zh")).toBe("en");
    expect(getMessages("en")).toBe(en);
    expect(getMessages("zh")).toBe(zh);
    expect(getMessages()).toBe(zh);
  });

  test("zh and en dictionaries have identical structure and function arities", () => {
    expect(collectLeafDiffs(zh, en)).toEqual([]);
  });

  test("en dictionary has no unexpected CJK characters", () => {
    const allowedCjkPaths = new Set([
      "topBar.toggleLanguageTitle",
      "topBar.toggleLanguageAria",
      "settings.readingModes.zh.label",
      "settings.uiLanguageOptions.zh.label",
    ]);
    const unexpected = collectStringLeaves(en)
      .filter((leaf) => /[\u4e00-\u9fff]/.test(leaf.value) && !allowedCjkPaths.has(leaf.path));
    expect(unexpected).toEqual([]);
  });
});

describe("i18n component rendering", () => {
  test("DocBlock switches empty state copy by I18nProvider locale", () => {
    const emptyUnit: RenderedUnit = {
      unit_id: "u1",
      kind: "paragraph",
      translatable: true,
      status: "untranslated",
      en_html: "",
      zh_html: "",
    };
    const blockProps = {
      unitId: "u1",
      block: emptyUnit,
      lang: "parallel" as const,
      tapToReveal: false,
      showAnchors: false,
      permalink: "#u1",
      onInspect: () => {},
      onCopyLink: () => {},
    };

    const zhHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "zh" },
        React.createElement(DocBlock, blockProps),
      ),
    );
    const enHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "en" },
        React.createElement(DocBlock, blockProps),
      ),
    );
    expect(zhHtml).toContain(zh.docBlock.emptyUntranslated);
    expect(enHtml).toContain(en.docBlock.emptyUntranslated);
  });

  test("SetupWelcome, BitRuler, and CompareBody localize strings under en", () => {
    const setupEn = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "en" },
        React.createElement(SetupWelcome, { onLoadDemo: () => {}, onToggleLocale: () => {} }),
      ),
    );
    const setupZh = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "zh" },
        React.createElement(SetupWelcome, { onLoadDemo: () => {}, onToggleLocale: () => {} }),
      ),
    );
    expect(setupEn).toContain(en.setup.loadDemo);
    expect(setupZh).toContain(zh.setup.loadDemo);

    const rulerEn = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "en" },
        React.createElement(BitRuler, {
          width: 64,
          segments: [{ hi: 63, lo: 0, label: "VAL", kind: "field" }],
        }),
      ),
    );
    const rulerZh = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "zh" },
        React.createElement(BitRuler, {
          width: 64,
          segments: [{ hi: 63, lo: 0, label: "VAL", kind: "field" }],
        }),
      ),
    );
    expect(rulerEn).toContain("Bits 63 – 32");
    expect(rulerZh).toContain("位 63 – 32");

    const compareEn = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "en" },
        React.createElement(CompareBody, {
          rows: [],
          settings: { ...DEFAULT_SETTINGS, uiLang: "en" },
          changesOnly: false,
          activeRowKey: null,
          makePermalink: (at) => `#${at}`,
          onInspect: () => {},
          onCopyLink: () => {},
        }),
      ),
    );
    const compareZh = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { locale: "zh" },
        React.createElement(CompareBody, {
          rows: [],
          settings: DEFAULT_SETTINGS,
          changesOnly: false,
          activeRowKey: null,
          makePermalink: (at) => `#${at}`,
          onInspect: () => {},
          onCopyLink: () => {},
        }),
      ),
    );
    expect(compareEn).toContain(en.compare.emptyBoth);
    expect(compareZh).toContain(zh.compare.emptyBoth);
  });
});

describe("i18n helper localization", () => {
  test("statusLabel and parseHexBigInt respect locale with zh default", () => {
    expect(statusLabel("untranslated")).toBe(zh.common.status.untranslated);
    expect(statusLabel("untranslated", "en")).toBe(en.common.status.untranslated);

    const zhErr = parseHexBigInt("not-hex", 64);
    const enErr = parseHexBigInt("not-hex", 64, "en");
    expect(zhErr.ok).toBe(false);
    expect(enErr.ok).toBe(false);
    if (!zhErr.ok && !enErr.ok) {
      expect(zhErr.error).toBe(zh.codecs.csr.parseError("not-hex"));
      expect(enErr.error).toBe(en.codecs.csr.parseError("not-hex"));
    }
  });

  test("extractCsrFields, generateCsrSnippets, and decodeTrapCause localize labels", () => {
    const zhState = extractCsrFields(0x8n, 64, MINIMAL_CSR_DETAIL);
    const enState = extractCsrFields(0x8n, 64, MINIMAL_CSR_DETAIL, undefined, "en");
    expect(zhState.fields[0]?.accessLabel).toBe(zh.codecs.csr.accessRw);
    expect(enState.fields[0]?.accessLabel).toBe(en.codecs.csr.accessRw);

    const zhSnippets = generateCsrSnippets(MINIMAL_CATALOG.csrs[0]!, MINIMAL_CSR_DETAIL, 0x8n, 64);
    const enSnippets = generateCsrSnippets(MINIMAL_CATALOG.csrs[0]!, MINIMAL_CSR_DETAIL, 0x8n, 64, 0n, "en");
    expect(zhSnippets.asmSnippet).toContain(zh.codecs.csr.asmWriteDirect("0x8"));
    expect(enSnippets.asmSnippet).toContain(en.codecs.csr.asmWriteDirect("0x8"));

    const zhTrap = decodeTrapCause(0x8000000000000007n, 64);
    const enTrap = decodeTrapCause(0x8000000000000007n, 64, [], "en");
    expect(zhTrap.category).toBe(zh.codecs.csr.trapCatInterrupt);
    expect(enTrap.category).toBe(en.codecs.csr.trapCatInterrupt);
  });

  test("decodeInstruction and encodeAssembly localize errors and annotations", () => {
    const zhMiss = decodeInstruction(0x0000, MINIMAL_CATALOG, MINIMAL_INST_DETAILS, { width: 16 });
    const enMiss = decodeInstruction(0x0000, MINIMAL_CATALOG, MINIMAL_INST_DETAILS, {
      width: 16,
      locale: "en",
    });
    expect(zhMiss.ok).toBe(false);
    expect(enMiss.ok).toBe(false);
    if (!zhMiss.ok && !enMiss.ok) {
      expect(zhMiss.error).toContain("未找到与");
      expect(enMiss.error).toContain("No matching 16-bit RISC-V instruction encoding");
    }

    const zhAddi = decodeInstruction(0xff058513, MINIMAL_CATALOG, MINIMAL_INST_DETAILS);
    const enAddi = decodeInstruction(0xff058513, MINIMAL_CATALOG, MINIMAL_INST_DETAILS, {
      locale: "en",
    });
    expect(zhAddi.ok).toBe(true);
    expect(enAddi.ok).toBe(true);
    if (zhAddi.ok && enAddi.ok) {
      const zhSteps = zhAddi.decoded.variables.find((v) => v.name === "imm")?.immSteps ?? [];
      const enSteps = enAddi.decoded.variables.find((v) => v.name === "imm")?.immSteps ?? [];
      expect(zhSteps[0]?.title).toBe(zh.codecs.inst.immExtractTitle);
      expect(enSteps[0]?.title).toBe(en.codecs.inst.immExtractTitle);
    }

    const zhEnc = encodeAssembly("unknown_op x1, x2, 0", MINIMAL_CATALOG, MINIMAL_INST_DETAILS);
    const enEnc = encodeAssembly("unknown_op x1, x2, 0", MINIMAL_CATALOG, MINIMAL_INST_DETAILS, {
      locale: "en",
    });
    expect(zhEnc.ok).toBe(false);
    expect(enEnc.ok).toBe(false);
    if (!zhEnc.ok && !enEnc.ok) {
      expect(zhEnc.error).toBe(zh.codecs.inst.encodeUnknownMnemonic("unknown_op"));
      expect(enEnc.error).toBe(en.codecs.inst.encodeUnknownMnemonic("unknown_op"));
    }
  });

  test("parseIsaString and formatRequirementExpr localize messages", () => {
    const zhIsa = parseIsaString("", MINIMAL_CATALOG);
    const enIsa = parseIsaString("", MINIMAL_CATALOG, "en");
    expect(zhIsa.diagnostics[0]?.message).toBe(zh.codecs.isa.emptyInput);
    expect(enIsa.diagnostics[0]?.message).toBe(en.codecs.isa.emptyInput);

    expect(
      formatRequirementExpr(
        {
          kind: "allOf",
          items: [
            { kind: "ext", name: "A" },
            { kind: "ext", name: "B" },
          ],
        },
        "zh",
        "zh",
      ),
    ).toBe("(A 且 B)");
    expect(
      formatRequirementExpr(
        {
          kind: "allOf",
          items: [
            { kind: "ext", name: "A" },
            { kind: "ext", name: "B" },
          ],
        },
        "zh",
        "en",
      ),
    ).toBe("(A AND B)");
  });

  test("exportNormativeMarkdown and exportParamsMarkdown localize headings", () => {
    const rules: ToolsNormativeRule[] = [
      {
        id: "addi_op",
        anchor_id: "norm:addi_op",
        volume_id: "unpriv",
        chapter_id: "rv32i",
        chapter_title_en: "RV32I Base Integer ISA",
        chapter_title_zh: "RV32I 基础整数指令集",
        section_id: "int-imm",
        unit_id: "00000000000000000000000000000001",
        scope: "inline",
        tags: ["rv32i"],
        summary: "ADDI sign-extends 12-bit immediate",
        en_text: "ADDI adds the sign-extended 12-bit immediate.",
        zh_text: "ADDI 将符号扩展的 12 位立即数相加。",
        status: "approved",
      },
    ];
    const params: ToolsParam[] = [
      {
        name: "CACHE_BLOCK_SIZE",
        long_name: "Cache Block Size",
        long_name_zh: "缓存块大小",
        description: "Cache block size in bytes",
        description_zh: "缓存块字节大小",
        exts: ["I"],
        schema_type: "integer",
        schema_summary: "integer",
      },
    ];

    const mdZh = exportNormativeMarkdown(rules);
    const mdEn = exportNormativeMarkdown(rules, { locale: "en" });
    expect(mdZh).toContain(zh.codecs.exportMd.normativeCountLine(1));
    expect(mdEn).toContain(en.codecs.exportMd.normativeCountLine(1));

    const pZh = exportParamsMarkdown(params);
    const pEn = exportParamsMarkdown(params, { locale: "en" });
    expect(pZh).toContain(zh.codecs.exportMd.paramsTableHeader);
    expect(pEn).toContain(en.codecs.exportMd.paramsTableHeader);
  });

  test("resolveArchitecture and referenceMatches respect locale", () => {
    const zhArch = resolveArchitecture(MINIMAL_CATALOG, { target: "MissingProfile" }, "zh");
    const enArch = resolveArchitecture(MINIMAL_CATALOG, { target: "MissingProfile" }, "en");
    expect(zhArch.error).toBe(zh.reference.profileNotFound);
    expect(enArch.error).toBe(en.reference.profileNotFound);

    const zhSearch = referenceMatches("0x00000013", MINIMAL_CATALOG, { page: "reference" }, MINIMAL_INST_DETAILS);
    const enSearch = referenceMatches(
      "0x00000013",
      MINIMAL_CATALOG,
      { page: "reference" },
      MINIMAL_INST_DETAILS,
      64,
      "zh",
      "en",
    );
    expect(zhSearch[0]?.type).toBe(zh.reference.hitTypeInstWidth(32));
    expect(enSearch[0]?.type).toBe(en.reference.hitTypeInstWidth(32));
  });
});
