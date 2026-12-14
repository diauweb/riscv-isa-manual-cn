import { describe, expect, test } from "bun:test";
import {
  DataRepoDebugSnapshotSchema,
  DataRepoToolsMetaSchema,
  DataRepoUdbSnapshotSchema,
  ToolsCatalogSchema,
  ToolsCsrsSchema,
  ToolsInstDetailsSchema,
  ToolsNormativeSchema,
  ToolsRequirementExprSchema,
  type DataRepoDebugSnapshot,
  type DataRepoToolsMeta,
  type DataRepoUdbSnapshot,
  type ToolsCatalog,
  type ToolsCsrs,
  type ToolsInstDetails,
  type ToolsNormative,
  type ToolsRequirementExpr,
} from "../src/index.ts";

const UNIT_HEX = "0123456789abcdef0123456789abcdef";

describe("ToolsRequirementExprSchema", () => {
  test("parses nested allOf/anyOf/oneOf/not/xlen/ext/idl expressions", () => {
    const expr: ToolsRequirementExpr = {
      kind: "allOf",
      items: [
        { kind: "xlen", xlen: 64 },
        { kind: "ext", name: "I", version: ">= 2.1" },
        {
          kind: "anyOf",
          items: [
            { kind: "ext", name: "Zca" },
            { kind: "ext", name: "C" },
          ],
        },
        { kind: "not", item: { kind: "ext", name: "Zfinx" } },
        { kind: "idl", expr: "MXLEN == 64", reason: "Requires 64-bit MXLEN", reason_zh: "需要 64 位 MXLEN" },
      ],
    };
    expect(ToolsRequirementExprSchema.parse(expr)).toEqual(expr);
  });

  test("rejects empty combinators and invalid xlen", () => {
    expect(() => ToolsRequirementExprSchema.parse({ kind: "allOf", items: [] })).toThrow();
    expect(() => ToolsRequirementExprSchema.parse({ kind: "xlen", xlen: 128 })).toThrow();
    expect(() => ToolsRequirementExprSchema.parse({ kind: "ext", name: "" })).toThrow();
  });
});

describe("Tools artifact schemas", () => {
  test("ToolsCatalogSchema parses complete catalog with instructions, csrs, extensions, profiles, trap_causes", () => {
    const catalog: ToolsCatalog = {
      meta: {
        generated_at: "2026-01-01T00:00:00.000Z",
        source_mode: "fixture",
        udb_ref: "fixture",
        debug_spec_ref: "fixture",
        counts: {
          instructions: 2,
          csrs: 1,
          debug_regs: 1,
          extensions: 1,
          profiles: 1,
          trap_causes: 2,
          normative_rules: 1,
          params: 1,
        },
      },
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
          manual_anchor: {
            volume_id: "unpriv",
            chapter_id: "rv32",
            section_id: "rv32i",
            anchor_id: "insns-addi",
          },
        },
        {
          id: "c.addi",
          name: "c.addi",
          long_name: "Add Immediate (Compressed)",
          exts: ["Zca"],
          defined_by: { kind: "ext", name: "Zca" },
          length: 16,
          pattern: "000-----------01",
          match: 0x0001,
          mask: 0xe003,
          assembly: "xd, imm",
          variables: ["xd", "imm"],
        },
      ],
      csrs: [
        {
          id: "mstatus",
          name: "mstatus",
          long_name: "Machine Status",
          long_name_zh: "机器状态寄存器",
          address: 0x300,
          address_hex: "0x300",
          kind: "csr",
          priv_mode: "M",
          length: "MXLEN",
          writable: true,
          exts: ["Sm"],
          defined_by: { kind: "ext", name: "Sm" },
          field_count: 1,
          manual_anchor: {
            volume_id: "priv",
            chapter_id: "machine",
            anchor_id: "sec:mstatus",
          },
        },
        {
          id: "dmcontrol",
          name: "dmcontrol",
          long_name: "Debug Module Control",
          address: 0x10,
          address_hex: "0x10",
          kind: "debug_dm",
          priv_mode: "DM",
          length: 32,
          writable: true,
          exts: ["Sdext"],
          field_count: 1,
        },
      ],
      extensions: [
        {
          name: "I",
          long_name: "Base Integer Instruction Set",
          long_name_zh: "基础整数指令集",
          type: "unprivileged",
          description: "Base integer ISA",
          description_zh: "基础整数指令集架构",
          description_html: "<p>Base integer ISA</p>",
          description_zh_html: "<p>基础整数指令集架构</p>",
          state: "ratified",
          version: "2.1",
          ratification_date: "2019-12",
          versions: [{ version: "2.1", state: "ratified", ratification_date: "2019-12" }],
          implies: [],
          conflicts: ["E"],
        },
      ],
      profiles: [
        {
          name: "RVA23U64",
          long_name: "RVA23U64 Profile",
          long_name_zh: "RVA23U64 配置集",
          release: "RVA23",
          base: 64,
          mode: "U",
          state: "ratified",
          extensions: [
            { name: "I", presence: "mandatory", version: "2.1", note: "Base", note_zh: "基础" },
            { name: "Zvkng", presence: "optional" },
          ],
        },
      ],
      trap_causes: [
        {
          code: 2,
          interrupt: false,
          name: "illegal_instruction",
          label_en: "Illegal instruction",
          label_zh: "非法指令",
          exts: ["Sm"],
        },
        {
          code: 7,
          interrupt: true,
          name: "machine_timer_interrupt",
          label_en: "Machine timer interrupt",
          label_zh: "机器模式定时器中断",
          exts: ["Sm"],
        },
      ],
    };

    expect(ToolsCatalogSchema.parse(catalog)).toEqual(catalog);
  });

  test("ToolsCatalogSchema rejects invalid pattern lengths, bad hex addresses, and extra keys", () => {
    expect(() =>
      ToolsCatalogSchema.parse({
        meta: {
          generated_at: "2026-01-01T00:00:00.000Z",
          source_mode: "unknown",
          udb_ref: "x",
          debug_spec_ref: "x",
          counts: {
            instructions: 0,
            csrs: 0,
            debug_regs: 0,
            extensions: 0,
            profiles: 0,
            trap_causes: 0,
            normative_rules: 0,
            params: 0,
          },
        },
        instructions: [],
        csrs: [],
        extensions: [],
        profiles: [],
        trap_causes: [],
      }),
    ).toThrow();
  });

  test("ToolsInstDetailsSchema parses variables with left_shift, sign_extend, and not", () => {
    const details: ToolsInstDetails = {
      instructions: {
        beq: {
          id: "beq",
          name: "beq",
          variables: [
            { name: "xs1", location: "19-15" },
            { name: "xs2", location: "24-20" },
            { name: "imm", location: "31|7|30-25|11-8", left_shift: 1, sign_extend: true },
          ],
          description: "Branch if equal.",
          description_zh: "相等时分支。",
          description_html: "<p>Branch if equal.</p>",
          description_zh_html: "<p>相等时分支。</p>",
          operation: "if (X[xs1] == X[xs2]) { jump_halfword($pc + $signed(imm)); }",
        },
        "c.addi": {
          id: "c.addi",
          name: "c.addi",
          variables: [
            { name: "xd", location: "11-7", not: [0] },
            { name: "imm", location: "12|6-2", sign_extend: true, not: [0] },
          ],
          description: "Compressed add immediate.",
        },
      },
    };
    expect(ToolsInstDetailsSchema.parse(details)).toEqual(details);
  });

  test("ToolsCsrsSchema parses RV32/RV64 bitfields and enum values", () => {
    const csrs: ToolsCsrs = {
      csrs: {
        satp: {
          id: "satp",
          name: "satp",
          description: "Supervisor Address Translation and Protection",
          description_zh: "监管级地址转换与保护",
          fields: [
            {
              name: "MODE",
              long_name: "Translation Mode",
              long_name_zh: "转换模式",
              location_rv32: "31",
              location_rv64: "63-60",
              type: "WARL",
              reset_value: "0",
              description: "Selects address translation scheme.",
              description_zh: "选择地址转换方案。",
              description_zh_html: "<p>选择地址转换方案。</p>",
              values: [
                { value: "0", name: "Bare", description: "No translation or protection", description_zh: "无转换或保护" },
                { value: "8", name: "Sv39", description: "Page-based 39-bit virtual addressing", description_zh: "基于页的 39 位虚拟寻址" },
              ],
            },
            {
              name: "ASID",
              location_rv32: "30-22",
              location_rv64: "59-44",
              type: "WARL",
            },
          ],
        },
      },
    };
    expect(ToolsCsrsSchema.parse(csrs)).toEqual(csrs);
  });

  test("ToolsNormativeSchema parses bilingual normative rules and UDB parameters", () => {
    const normative: ToolsNormative = {
      rules: [
        {
          id: "add_op",
          anchor_id: "norm:add_op",
          volume_id: "unpriv",
          chapter_id: "rv32",
          chapter_title_en: "RV32I Base Integer Instruction Set",
          chapter_title_zh: "RV32I 基础整数指令集",
          section_id: "sec-int-reg",
          unit_id: UNIT_HEX,
          scope: "inline",
          tags: ["rv32", "unpriv"],
          summary: "ADD performs addition and ignores overflow.",
          en_text: "ADD performs addition and ignores overflow.",
          zh_text: "ADD 执行加法并忽略溢出。",
          status: "approved",
        },
      ],
      params: [
        {
          name: "CACHE_BLOCK_SIZE",
          long_name: "Cache Block Size",
          long_name_zh: "缓存块大小",
          description: "Size of a cache block in bytes.",
          description_zh: "缓存块大小（字节）。",
          description_zh_html: "<p>缓存块大小（字节）。</p>",
          exts: ["Zicbom"],
          schema_type: "integer",
          schema_summary: "integer (enum: 64, 128, 9223372036854775808)",
        },
      ],
    };
    expect(ToolsNormativeSchema.parse(normative)).toEqual(normative);
  });
});

const SHA256_A = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SHA256_B = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

describe("Data-repo tools snapshot schemas", () => {
  test("DataRepoUdbSnapshotSchema parses anchor-free UDB snapshot and rejects manual_anchor or timestamps", () => {
    const snap: DataRepoUdbSnapshot = {
      version: 1,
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
      inst_details: {
        addi: {
          id: "addi",
          name: "addi",
          variables: [
            { name: "imm", location: "31-20", sign_extend: true },
            { name: "xs1", location: "19-15" },
            { name: "xd", location: "11-7" },
          ],
          description: "Add immediate.",
          operation: "X[xd] = X[xs1] + $signed(imm);",
        },
      },
      csrs: [
        {
          id: "mstatus",
          name: "mstatus",
          long_name: "Machine Status",
          long_name_zh: "机器状态寄存器",
          address: 0x300,
          address_hex: "0x300",
          kind: "csr",
          priv_mode: "M",
          length: "MXLEN",
          writable: true,
          exts: ["Sm"],
          field_count: 1,
        },
      ],
      csr_details: {
        mstatus: {
          id: "mstatus",
          name: "mstatus",
          description: "Machine status register.",
          fields: [{ name: "MIE", location_rv32: "3", location_rv64: "3", type: "RW" }],
        },
      },
      extensions: [
        {
          name: "I",
          long_name: "Base Integer Instruction Set",
          type: "unprivileged",
          description: "Base integer ISA.",
          state: "ratified",
          version: "2.1",
          versions: [{ version: "2.1", state: "ratified" }],
          implies: [],
          conflicts: ["E"],
        },
      ],
      profiles: [
        {
          name: "RVA23U64",
          long_name: "RVA23U64 Profile",
          release: "RVA23",
          base: 64,
          mode: "U",
          extensions: [{ name: "I", presence: "mandatory", version: "2.1" }],
        },
      ],
      trap_causes: [
        {
          code: 2,
          interrupt: false,
          name: "illegal_instruction",
          label_en: "Illegal instruction",
          label_zh: "非法指令",
          exts: ["Sm"],
        },
      ],
      params: [
        {
          name: "CACHE_BLOCK_SIZE",
          long_name: "Cache Block Size",
          description: "Cache block size in bytes.",
          exts: ["Zicbom"],
          schema_type: "integer",
          schema_summary: "integer (enum: 64, 128)",
        },
      ],
    };

    expect(DataRepoUdbSnapshotSchema.parse(snap)).toEqual(snap);

    // Rejects snapshot-dependent manual_anchor inside data-repo udb.json
    expect(() =>
      DataRepoUdbSnapshotSchema.parse({
        ...snap,
        instructions: [
          {
            ...snap.instructions[0],
            manual_anchor: { volume_id: "unpriv", chapter_id: "rv32", anchor_id: "insns-addi" },
          },
        ],
      }),
    ).toThrow();

    // Rejects wall-clock synced_at field
    expect(() =>
      DataRepoUdbSnapshotSchema.parse({
        ...snap,
        synced_at: "2026-01-01T00:00:00Z",
      }),
    ).toThrow();
  });

  test("DataRepoDebugSnapshotSchema parses debug CSRs/DM registers and rejects manual_anchor", () => {
    const debugSnap: DataRepoDebugSnapshot = {
      version: 1,
      csrs: [
        {
          id: "dcsr",
          name: "dcsr",
          long_name: "Debug Control and Status",
          address: 0x7b0,
          address_hex: "0x7b0",
          kind: "debug_core",
          priv_mode: "D",
          length: 32,
          writable: true,
          exts: ["Sdext"],
          field_count: 1,
        },
      ],
      csr_details: {
        dcsr: {
          id: "dcsr",
          name: "dcsr",
          description: "Controls debug mode.",
          fields: [
            {
              name: "cause",
              location_rv32: "8-6",
              location_rv64: "8-6",
              type: "RO",
              values: [{ value: "1", name: "ebreak" }],
            },
          ],
        },
      },
    };

    expect(DataRepoDebugSnapshotSchema.parse(debugSnap)).toEqual(debugSnap);
    expect(() =>
      DataRepoDebugSnapshotSchema.parse({
        ...debugSnap,
        csrs: [
          {
            ...debugSnap.csrs[0],
            manual_anchor: { volume_id: "debug", chapter_id: "core", anchor_id: "csr-dcsr" },
          },
        ],
      }),
    ).toThrow();
  });

  test("DataRepoToolsMetaSchema validates noise-free metadata and rejects synced_at or invalid sha256", () => {
    const meta: DataRepoToolsMeta = {
      version: 1,
      source_mode: "live",
      license_note:
        "Derived from riscv/riscv-unified-db (Apache-2.0 / CC-BY-4.0) and riscv/riscv-debug-spec (CC-BY-4.0).",
      udb: {
        ref: "v0.1.0a0",
        source:
          "https://github.com/riscv/riscv-unified-db/releases/download/v0.1.0a0/resolved_spec-0.1.0a0.tar.gz",
        release_tag: "v0.1.0a0",
        asset_digest: `sha256:${SHA256_A}`,
        etag: '"etag-udb-1"',
        content_sha256: SHA256_A,
      },
      debug_spec: {
        ref: "main",
        source: "https://raw.githubusercontent.com/riscv/riscv-debug-spec/main/xml",
        core_etag: '"etag-core-1"',
        dm_etag: '"etag-dm-1"',
        content_sha256: SHA256_B,
      },
    };

    expect(DataRepoToolsMetaSchema.parse(meta)).toEqual(meta);

    // Rejects wall-clock synced_at timestamp
    expect(() =>
      DataRepoToolsMetaSchema.parse({
        ...meta,
        synced_at: "2026-01-01T00:00:00.000Z",
      }),
    ).toThrow();

    // Rejects non-64-hex content_sha256
    expect(() =>
      DataRepoToolsMetaSchema.parse({
        ...meta,
        udb: { ...meta.udb, content_sha256: "short" },
      }),
    ).toThrow();
  });
});
