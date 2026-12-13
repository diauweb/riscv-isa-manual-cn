import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolsCatalogSchema,
  ToolsCsrsSchema,
  ToolsInstDetailsSchema,
  ToolsNormativeSchema,
  type AnchorTarget,
  type UnitToml,
} from "@riscv-cn/schema";
import { buildSiteData } from "../src/build-site/index.ts";
import {
  DEFAULT_DEBUG_SPEC_SOURCE,
  DEFAULT_UDB_SOURCE,
  MONOREPO_ROOT,
  TOOLS_SOURCE_FIXTURE,
  resolveAppConfig,
} from "../src/config.ts";
import { createFixtureUpstream } from "../src/dev/fixture.ts";
import { runBuildSiteStep, runSyncStep, runWorkspace } from "../src/jobs/index.ts";
import { renderAdocFragment } from "../src/parser/index.ts";
import {
  buildToolsData,
  combineRequirements,
  compileBitPattern,
  createAnchorMatcher,
  extractDirectImpliesAndConflicts,
  extractNormativeDefsFromUpstream,
  extractNormativeRules,
  extractRequirementExts,
  extractSingleXlen,
  parseDebugRegistersXml,
  parseUdbRequirement,
  parseUdbResolvedSpec,
  resolveDebugSpecSource,
  resolveUdbSource,
} from "../src/tools/index.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("UDB requirements & bit pattern helpers", () => {
  it("normalizes all UDB requirement AST shapes and extracts exts, implies, conflicts, and xlen", () => {
    const raw = {
      allOf: [
        { xlen: 64 },
        { extension: { name: "I", version: ">= 2.1" } },
        {
          extension: {
            anyOf: [{ name: "Zca" }, { name: "C" }],
          },
        },
        { not: { extension: { name: "E" } } },
        { "idl()": "MXLEN == 64", reason: "RV64 only" },
      ],
    };

    const parsed = parseUdbRequirement(raw);
    expect(parsed).toEqual({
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
        { kind: "not", item: { kind: "ext", name: "E" } },
        { kind: "idl", expr: "MXLEN == 64", reason: "RV64 only" },
      ],
    });

    expect(extractRequirementExts(parsed)).toEqual(["I", "Zca", "C"]);
    expect(extractDirectImpliesAndConflicts(parsed)).toEqual({
      implies: ["I"],
      conflicts: ["E"],
    });
    expect(extractSingleXlen(parsed)).toBe(64);

    const combined = combineRequirements([
      parseUdbRequirement({ extension: { name: "Zba" } }),
      parseUdbRequirement({ extension: { allOf: [{ name: "Zba" }, { name: "Zbb" }] } }),
    ]);
    expect(combined).toEqual({
      kind: "allOf",
      items: [
        { kind: "ext", name: "Zba" },
        { kind: "ext", name: "Zbb" },
      ],
    });
  });

  it("compiles 16-bit and 32-bit patterns cleanly without signed bit-31 overflow", () => {
    const addi = compileBitPattern("-----------------000-----0010011");
    expect(addi).toEqual({ length: 32, match: 0x00000013, mask: 0x0000707f });

    // Pattern with bit 31 = '1' must stay unsigned 0x80000000
    const msbSet = compileBitPattern("1000000----------000-----0110011");
    expect(msbSet.match).toBe(0x80000033);
    expect(msbSet.mask).toBe(0xfe00707f);
    expect((0x803100b3 & msbSet.mask) >>> 0).toBe(msbSet.match);

    const cAddi = compileBitPattern("000-----------01");
    expect(cAddi).toEqual({ length: 16, match: 0x0001, mask: 0xe003 });
  });
});

describe("parseUdbResolvedSpec", () => {
  it("parses instructions (32-bit, 16-bit, RV32/RV64 split), CSRs, extensions, profiles, trap causes, and params", () => {
    const dir = makeTempDir("udb-spec-");
    for (const sub of [
      "inst",
      "csr",
      "ext",
      "profile",
      "profile_release",
      "param",
      "exception_code",
      "interrupt_code",
    ]) {
      mkdirSync(join(dir, sub), { recursive: true });
    }

    writeFileSync(
      join(dir, "inst", "rev8.yaml"),
      [
        "kind: instruction",
        "name: rev8",
        "long_name: Byte-Reverse Register",
        "description: Reverse bytes in register.",
        "assembly: xd, xs1",
        "definedBy:",
        "  extension:",
        "    name: Zbb",
        "encoding:",
        "  RV32:",
        '    match: "011010011000-----101-----0010011"',
        "    variables:",
        "      - name: xs1",
        '        location: "19-15"',
        "      - name: xd",
        '        location: "11-7"',
        "  RV64:",
        '    match: "011010111000-----101-----0010011"',
        "    variables:",
        "      - name: xs1",
        '        location: "19-15"',
        "      - name: xd",
        '        location: "11-7"',
        'operation(): "X[xd] = byte_reverse(X[xs1]);"',
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "inst", "c.addi.yaml"),
      [
        "kind: instruction",
        "name: c.addi",
        "long_name: Compressed Add Immediate",
        "description: Add 6-bit immediate.",
        "assembly: xd, imm",
        "definedBy:",
        "  extension:",
        "    name: Zca",
        "encoding:",
        '  match: "000-----------01"',
        "  variables:",
        "    - name: xd",
        '      location: "11-7"',
        "      not: 0",
        "    - name: imm",
        '      location: "12|6-2"',
        "      sign_extend: true",
        "      not: [0]",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "csr", "satp.yaml"),
      [
        "kind: csr",
        "name: satp",
        "long_name: Supervisor Address Translation and Protection",
        "address: 384",
        "priv_mode: S",
        "length: SXLEN",
        "definedBy:",
        "  extension:",
        "    name: S",
        "description: Controls address translation.",
        "fields:",
        "  $child_of: ignore_me",
        "  MODE:",
        "    location_rv32: 31",
        '    location_rv64: "63-60"',
        '    "type()": "return CsrFieldType::RW;"',
        "    reset_value: 0",
        "    description: Translation mode.",
        "  ASID:",
        '    location_rv32: "30-22"',
        '    location_rv64: "59-44"',
        "    type: WARL",
        '    "reset_value()": "return UNDEFINED_LEGAL;"',
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "csr", "dcsr.yaml"),
      [
        "kind: csr",
        "name: dcsr",
        "long_name: Debug Control and Status",
        "address: 1968",
        "priv_mode: D",
        "length: 32",
        "definedBy:",
        "  extension:",
        "    name: Sdext",
        "description: Debug control and status CSR from UDB.",
        "fields:",
        "  prv:",
        '    location: "1-0"',
        "    type: WARL",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "ext", "B.yaml"),
      [
        "kind: extension",
        "name: B",
        "long_name: Bit Manipulation",
        "type: unprivileged",
        "description: Bit manipulation bundle.",
        "versions:",
        '  - version: "1.0.0"',
        "    state: ratified",
        '    ratification_date: "2024-04"',
        "    requirements:",
        "      extension:",
        "        allOf:",
        "          - name: Zba",
        "          - name: Zbb",
        "          - name: Zbs",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "profile_release", "RVA23.yaml"),
      [
        "kind: profile_release",
        "name: RVA23",
        "state: ratified",
        'ratification_date: "2024-10"',
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "profile", "RVA23U64.yaml"),
      [
        "kind: profile",
        "name: RVA23U64",
        "long_name: RVA23U64 User-Mode Profile",
        "base: 64",
        "mode: U",
        "release:",
        '  $ref: "profile_release/RVA23.yaml#"',
        "extensions:",
        "  $child_of: RVA22U64",
        "  $parent_of: RVA23S64",
        "  I:",
        "    presence: mandatory",
        '    version: "2.1"',
        "  Zvkng:",
        "    presence:",
        "      optional: expansion",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "param", "CACHE_BLOCK_SIZE.yaml"),
      [
        "kind: parameter",
        "name: CACHE_BLOCK_SIZE",
        "long_name: TODO",
        "description: Cache block size in bytes.",
        "definedBy:",
        "  extension:",
        "    name: Zicbom",
        "schema:",
        "  type: integer",
        "  enum: [64, 128, 9223372036854775808]",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "exception_code", "illegal_instruction.yaml"),
      [
        "kind: exception_code",
        "name: illegal_instruction",
        "display_name: Illegal instruction",
        "num: 2",
        "definedBy:",
        "  extension:",
        "    name: Sm",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      join(dir, "interrupt_code", "machine_timer_interrupt.yaml"),
      [
        "kind: interrupt_code",
        "name: machine_timer_interrupt",
        "display_name: Machine timer interrupt",
        "num: 7",
        "definedBy:",
        "  extension:",
        "    name: Sm",
      ].join("\n"),
      "utf8",
    );

    const parsed = parseUdbResolvedSpec(dir);

    // Instructions
    expect(parsed.instructions.map((i) => i.id)).toEqual(["c.addi", "rev8@rv32", "rev8@rv64"]);
    const cAddi = parsed.instructions.find((i) => i.id === "c.addi")!;
    expect(cAddi.length).toBe(16);
    expect(parsed.instDetails["c.addi"].variables[0].not).toEqual([0]);
    const rev8Rv64 = parsed.instructions.find((i) => i.id === "rev8@rv64")!;
    expect(rev8Rv64.xlen).toBe(64);
    expect(rev8Rv64.name).toBe("rev8");

    // CSRs
    const satp = parsed.csrs.find((c) => c.name === "satp")!;
    expect(satp.address_hex).toBe("0x180");
    expect(satp.field_count).toBe(2); // $child_of skipped
    const satpMode = parsed.csrDetails.satp.fields.find((f) => f.name === "MODE")!;
    expect(satpMode.location_rv32).toBe("31");
    expect(satpMode.location_rv64).toBe("63-60");
    expect(satpMode.type).toBe("RW");
    expect(satpMode.values?.some((v) => v.name === "Sv39")).toBe(true);
    const satpAsid = parsed.csrDetails.satp.fields.find((f) => f.name === "ASID")!;
    expect(satpAsid.reset_value).toBe("DYNAMIC");

    // Extensions
    expect(parsed.extensions).toHaveLength(1);
    expect(parsed.extensions[0].implies).toEqual(["Zba", "Zbb", "Zbs"]);

    // Profiles
    expect(parsed.profiles).toHaveLength(1);
    expect(parsed.profiles[0].release).toBe("RVA23");
    expect(parsed.profiles[0].state).toBe("ratified");
    expect(parsed.profiles[0].extensions).toEqual([
      { name: "I", presence: "mandatory", version: "2.1" },
      { name: "Zvkng", presence: "expansion" },
    ]);

    // Params (2^63 safe formatting & TODO fallback)
    expect(parsed.params).toHaveLength(1);
    expect(parsed.params[0].long_name).toBe("CACHE_BLOCK_SIZE");
    expect(parsed.params[0].schema_summary).toContain("2^63");

    // Trap causes
    expect(parsed.trapCauses).toHaveLength(2);
    expect(parsed.trapCauses[0]).toMatchObject({
      code: 2,
      interrupt: false,
      label_zh: "非法指令",
    });
    expect(parsed.trapCauses[1]).toMatchObject({
      code: 7,
      interrupt: true,
      label_zh: "M 模式定时器中断",
    });
  });
});

describe("parseDebugRegistersXml", () => {
  it("parses core_registers.xml (DXLEN, values, reserved bits) and dm_registers.xml", () => {
    const coreXml = `
      <registers name="Core Debug Registers" prefix="CSR_" label="core">
        <register name="Debug Control and Status" short="dcsr" address="0x7b0">
          Controls debug mode.
          <field name="debugver" bits="31:28" access="R" reset="4">Debug version.</field>
          <field name="0" bits="27:9" access="R" reset="0" />
          <field name="cause" bits="8:6" access="R" reset="0">
            Why Debug Mode was entered.
            <value v="1" name="ebreak">Executed ebreak.</value>
            <value v="3" name="haltreq">Halt requested.</value>
          </field>
        </register>
        <register name="Debug PC" short="dpc" address="0x7b1">
          Next PC on resume.
          <field name="dpc" bits="DXLEN-1:0" access="R/W" reset="0">PC value.</field>
        </register>
      </registers>
    `;

    const core = parseDebugRegistersXml(coreXml, "debug_core");
    expect(core.csrs.map((c) => c.name)).toEqual(["dcsr", "dpc"]);
    expect(core.csrs[0]).toMatchObject({
      address: 0x7b0,
      address_hex: "0x7b0",
      kind: "debug_core",
      priv_mode: "D",
      length: 32,
    });
    expect(core.csrs[1].length).toBe("DXLEN");
    expect(core.csrDetails.dpc.fields[0]).toMatchObject({
      location_rv32: "31-0",
      location_rv64: "63-0",
      type: "RW",
    });
    const dcsrCause = core.csrDetails.dcsr.fields.find((f) => f.name === "cause")!;
    expect(dcsrCause.values).toEqual([
      { value: "1", name: "ebreak", description: "Executed ebreak." },
      { value: "3", name: "haltreq", description: "Halt requested." },
    ]);
    const reserved = core.csrDetails.dcsr.fields.find((f) => f.name === "0")!;
    expect(reserved.reserved).toBe(true);

    const dmXml = `
      <registers name="Debug Module Registers" prefix="DM_">
        <register name ="Abstract Command Autoexec" short="abstractauto" address="0x18">
          <field name="autoexecprogbuf" bits="31:16" access="R/W" reset="0">Autoexec progbuf.</field>
          <field name="autoexecdata" bits="11:0" access="R/W" reset="0">Autoexec data.</field>
        </register>
        <register name="Custom" short="custom" address="0x1f">Custom register.</register>
      </registers>
    `;
    const dm = parseDebugRegistersXml(dmXml, "debug_dm");
    expect(dm.csrs.map((c) => c.name)).toEqual(["abstractauto", "custom"]);
    expect(dm.csrs[0]).toMatchObject({ address_hex: "0x18", kind: "debug_dm", priv_mode: "DM" });
    expect(dm.csrs[1].field_count).toBe(0);
  });
});

describe("createAnchorMatcher", () => {
  it("resolves manual anchors across instructions, CSRs, debug DM, extensions, and profiles", () => {
    const mk = (volume_id: AnchorTarget["volume_id"], chapter_id: string, anchor_id: string): AnchorTarget => ({
      volume_id,
      chapter_id,
      anchor_id,
    });
    const anchors: Record<string, AnchorTarget> = {
      "insns-c_addi": mk("unpriv", "c", "insns-c_addi"),
      "norm:inst:beq:operation": mk("unpriv", "rv32", "norm:inst:beq:operation"),
      "ext:zba": mk("unpriv", "b", "ext:zba"),
      "sec:mstatus": mk("priv", "machine", "sec:mstatus"),
      pmpaddr: mk("priv", "machine", "pmpaddr"),
      "csr-dcsr": mk("debug", "core", "csr-dcsr"),
      "dm-data0": mk("debug", "dm", "dm-data0"),
      _rva23u64_profile: mk("profiles", "rva23", "_rva23u64_profile"),
    };

    const matcher = createAnchorMatcher(anchors);
    expect(matcher.matchInstruction("c.addi", ["Zca"])?.anchor_id).toBe("insns-c_addi");
    expect(matcher.matchInstruction("beq", ["I"])?.anchor_id).toBe("norm:inst:beq:operation");
    expect(matcher.matchInstruction("sh1add", ["Zba"])?.anchor_id).toBe("ext:zba");
    expect(matcher.matchCsr("mstatus", "csr")?.anchor_id).toBe("sec:mstatus");
    expect(matcher.matchCsr("pmpaddr12", "csr")?.anchor_id).toBe("pmpaddr");
    expect(matcher.matchCsr("dcsr", "debug_core")?.anchor_id).toBe("csr-dcsr");
    expect(matcher.matchCsr("data7", "debug_dm")?.anchor_id).toBe("dm-data0");
    expect(matcher.matchExtension("Zba")?.anchor_id).toBe("ext:zba");
    expect(matcher.matchProfile("RVA23U64")?.anchor_id).toBe("_rva23u64_profile");
  });
});

describe("Normative rules extraction", () => {
  it("extracts block-level and inline CJK bilingual normative rules and enriches from normative_rule_defs/*.yaml", () => {
    const upstreamDir = makeTempDir("norm-up-");
    mkdirSync(join(upstreamDir, "normative_rule_defs"), { recursive: true });
    writeFileSync(
      join(upstreamDir, "normative_rule_defs", "rv32i.yaml"),
      [
        "normative_rule_definitions:",
        "  - name: add_op",
        "    summary: ADD ignores overflow.",
        "    tags: [rv32i, alu]",
      ].join("\n"),
      "utf8",
    );

    const u1 = "11111111111111111111111111111111";
    const u2 = "22222222222222222222222222222222";
    const unitMap = new Map<string, UnitToml>([
      [
        u1,
        {
          unit_id: u1,
          kind: "paragraph",
          translatable: true,
          status: "approved",
          en: "Intro. [#norm:add_op]#The insn:add[] instruction ignores overflow.# Tail.",
          zh: "简介。[#norm:add_op]##insn:add[] 指令忽略溢出。## 尾部。",
        },
      ],
      [
        u2,
        {
          unit_id: u2,
          kind: "paragraph",
          translatable: true,
          status: "machine",
          en: "Register `x0` is hardwired to zero.",
          zh: "寄存器 `x0` 硬连线为零。",
        },
      ],
    ]);

    const defs = extractNormativeDefsFromUpstream(upstreamDir, null);
    expect(defs.get("add_op")).toEqual({
      tags: ["rv32i", "alu"],
      summary: "ADD ignores overflow.",
    });

    const rules = extractNormativeRules({
      snapshot: {
        sha: "deadbeef",
        parent_sha: null,
        is_baseline: true,
        date: "2025-01-01T00:00:00Z",
        title: "test",
        ratified_tag: null,
        draft_tags: [],
        diff: { added: 0, modified: 0, moved: 0, deleted: 0, touched_chapters: [] },
        deleted_blocks: [],
        volumes: [
          {
            id: "unpriv",
            title_en: "Unprivileged",
            entry_file: "src/riscv-unprivileged.adoc",
            chapters: [
              {
                id: "rv32",
                sectname: "chapter",
                sectnum: "2",
                title_en: "RV32I",
                source_path: "src/rv32.adoc",
                sections: [
                  {
                    id: "sec-rv32",
                    level: 1,
                    sectnum: "2",
                    title: "RV32I",
                    blocks: [
                      { unit_id: u1 },
                      { unit_id: u2, anchor_id: "norm:x0_zero" },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      unitMap,
      getRenderedHtml: (text, kind) => renderAdocFragment(text, kind),
      upstreamDir,
    });

    expect(rules).toHaveLength(2);
    const inlineRule = rules.find((r) => r.id === "add_op")!;
    expect(inlineRule.scope).toBe("inline");
    expect(inlineRule.en_text).toBe("The ADD instruction ignores overflow.");
    expect(inlineRule.zh_text).toBe("ADD 指令忽略溢出。");
    expect(inlineRule.summary).toBe("ADD ignores overflow.");
    expect(inlineRule.tags).toContain("alu");
    expect(inlineRule.status).toBe("approved");

    const blockRule = rules.find((r) => r.id === "x0_zero")!;
    expect(blockRule.scope).toBe("block");
    expect(blockRule.zh_text).toContain("x0");
    expect(blockRule.status).toBe("machine");
  });
});

describe("Fetcher caching & offline fallback + end-to-end buildToolsData", () => {
  it("resolves fixture, local .tar.gz cache, and falls back gracefully on unreachable URLs", async () => {
    const cacheDir = makeTempDir("tools-cache-");

    expect(await resolveUdbSource("fixture", cacheDir)).toEqual({ mode: "fixture", ref: "fixture" });
    expect(await resolveDebugSpecSource("fixture", cacheDir)).toEqual({ mode: "fixture", ref: "fixture" });

    // Local .tar.gz extraction and caching
    const specSrc = makeTempDir("udb-tar-src-");
    mkdirSync(join(specSrc, "inst"), { recursive: true });
    writeFileSync(
      join(specSrc, "inst", "nop.yaml"),
      'name: addi\nlong_name: Add Immediate\nencoding:\n  match: "-----------------000-----0010011"\n',
      "utf8",
    );
    const archivePath = join(makeTempDir("udb-tar-out-"), "resolved_spec-v0.1.0a0.tar.gz");
    const tarRes = Bun.spawnSync(["tar", "-czf", archivePath, "-C", specSrc, "."], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(tarRes.exitCode).toBe(0);

    const resolvedTar = await resolveUdbSource(archivePath, cacheDir);
    expect(resolvedTar.mode).toBe("live");
    expect(resolvedTar.ref).toBe("v0.1.0a0");
    expect(resolvedTar.specDir && existsSync(join(resolvedTar.specDir, "inst", "nop.yaml"))).toBe(true);

    // Unreachable local/remote path falls back to fixture cleanly
    const fallbackUdb = await resolveUdbSource(join(cacheDir, "does-not-exist.tar.gz"), cacheDir);
    expect(fallbackUdb.mode).toBe("fixture");
    const fallbackDebug = await resolveDebugSpecSource("http://127.0.0.1:1/unreachable", cacheDir);
    expect(fallbackDebug.mode).toBe("fixture");
  });

  it("config resolves UDB_SOURCE and DEBUG_SPEC_SOURCE defaults by upstreamKind and honors env overrides", () => {
    const root = makeTempDir("tools-cfg-");
    const fixtureCfg = resolveAppConfig(
      {},
      { repoRoot: root, callerCwd: root, env: { UPSTREAM_REPO: "fixture" }, applyToProcessEnv: false },
    );
    expect(fixtureCfg.udbSource).toBe(TOOLS_SOURCE_FIXTURE);
    expect(fixtureCfg.debugSpecSource).toBe(TOOLS_SOURCE_FIXTURE);

    const liveCfg = resolveAppConfig(
      {},
      { repoRoot: root, callerCwd: root, env: {}, applyToProcessEnv: false },
    );
    expect(liveCfg.udbSource).toBe(DEFAULT_UDB_SOURCE);
    expect(liveCfg.debugSpecSource).toBe(DEFAULT_DEBUG_SPEC_SOURCE);

    const customCfg = resolveAppConfig(
      {},
      {
        repoRoot: root,
        callerCwd: root,
        env: {
          UPSTREAM_REPO: "fixture",
          UDB_SOURCE: "./local-udb",
          DEBUG_SPEC_SOURCE: "https://example.test/debug-xml",
        },
        applyToProcessEnv: false,
      },
    );
    expect(customCfg.udbSource).toBe(join(root, "local-udb"));
    expect(customCfg.debugSpecSource).toBe("https://example.test/debug-xml");
  });

  it("wires buildToolsData into runBuildSiteStep against offline fixture upstream with normative rules", async () => {
    const work = makeTempDir("tools-e2e-");
    const outDir = makeTempDir("tools-out-");
    const cfg = resolveAppConfig(
      {},
      {
        repoRoot: MONOREPO_ROOT,
        callerCwd: MONOREPO_ROOT,
        env: {
          UPSTREAM_REPO: "fixture",
          DATA_REMOTE: "template",
          AI_PROVIDER: "mock",
          WORK_DIR: work,
          SITE_OUT_DIR: outDir,
        },
        applyToProcessEnv: false,
        ignoreDotEnvFiles: true,
      },
    );

    const { upstream } = await runWorkspace(cfg, () => {});
    await runSyncStep(cfg, upstream, () => {});
    const res = await runBuildSiteStep(cfg, outDir);

    expect(res.tools.sourceMode).toBe("fixture");
    expect(res.tools.instructions).toBeGreaterThanOrEqual(25);
    expect(res.tools.csrs).toBeGreaterThanOrEqual(8);
    expect(res.tools.debugRegs).toBeGreaterThanOrEqual(4);
    expect(res.tools.normativeRules).toBeGreaterThanOrEqual(1);

    const catalog = ToolsCatalogSchema.parse(
      JSON.parse(readFileSync(join(outDir, "tools", "catalog.json"), "utf8")),
    );
    const instDetails = ToolsInstDetailsSchema.parse(
      JSON.parse(readFileSync(join(outDir, "tools", "inst-details.json"), "utf8")),
    );
    const csrs = ToolsCsrsSchema.parse(
      JSON.parse(readFileSync(join(outDir, "tools", "csrs.json"), "utf8")),
    );
    const normative = ToolsNormativeSchema.parse(
      JSON.parse(readFileSync(join(outDir, "tools", "normative.json"), "utf8")),
    );

    // Every catalog instruction has a matching inst-details entry
    for (const inst of catalog.instructions) {
      expect(instDetails.instructions[inst.id]).toBeDefined();
    }
    // Every catalog CSR has a matching csrs.json entry and no duplicate dcsr
    expect(catalog.csrs.filter((c) => c.name === "dcsr")).toHaveLength(1);
    for (const csr of catalog.csrs) {
      expect(csrs.csrs[csr.id]).toBeDefined();
    }

    // Normative extraction picked up `norm:add_op` from fixture + YAML enrichment
    const addOpRule = normative.rules.find((r) => r.id === "add_op");
    expect(addOpRule).toBeDefined();
    expect(addOpRule!.tags).toContain("rv32i");
    expect(addOpRule!.summary).toBe("ADD computes sum of rs1 and rs2 ignoring arithmetic overflow.");
    expect(addOpRule!.zh_text.length).toBeGreaterThan(0);

    // Direct buildToolsData call with local UDB + Debug XML merges dcsr cleanly without duplicates
    const mergeOut = makeTempDir("tools-merge-");
    const udbDir = makeTempDir("tools-merge-udb-");
    mkdirSync(join(udbDir, "inst"), { recursive: true });
    mkdirSync(join(udbDir, "csr"), { recursive: true });
    writeFileSync(
      join(udbDir, "csr", "dcsr.yaml"),
      'name: dcsr\nlong_name: Debug CSR\naddress: 1968\npriv_mode: D\nlength: 32\ndescription: UDB desc\nfields:\n  prv:\n    location: "1-0"\n    type: WARL\n',
      "utf8",
    );
    const debugDir = makeTempDir("tools-merge-dbg-");
    writeFileSync(
      join(debugDir, "core_registers.xml"),
      '<registers><register name="Debug Control and Status" short="dcsr" address="0x7b0"><field name="cause" bits="8:6" access="R"><value v="1" name="ebreak">ebreak</value></field></register></registers>',
      "utf8",
    );
    writeFileSync(
      join(debugDir, "dm_registers.xml"),
      '<registers><register name="DM Control" short="dmcontrol" address="0x10"><field name="dmactive" bits="0" access="R/W" reset="0">active</field></register></registers>',
      "utf8",
    );

    const mergeRes = await buildToolsData({
      outDir: mergeOut,
      udbSource: udbDir,
      debugSpecSource: debugDir,
      anchors: {},
      defaultSnap: null,
      unitMap: new Map(),
      getRenderedHtml: (t, k) => renderAdocFragment(t, k),
    });
    expect(mergeRes.sourceMode).toBe("live");
    const mergedCatalog = ToolsCatalogSchema.parse(
      JSON.parse(readFileSync(join(mergeOut, "tools", "catalog.json"), "utf8")),
    );
    const mergedCsrs = ToolsCsrsSchema.parse(
      JSON.parse(readFileSync(join(mergeOut, "tools", "csrs.json"), "utf8")),
    );
    expect(mergedCatalog.csrs.filter((c) => c.name === "dcsr")).toHaveLength(1);
    expect(mergedCsrs.csrs.dcsr.fields[0].values?.[0]?.name).toBe("ebreak");
    expect(mergedCatalog.csrs.some((c) => c.name === "dmcontrol" && c.kind === "debug_dm")).toBe(true);
  }, 30_000);
});
