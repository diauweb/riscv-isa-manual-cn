import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DataRepoDebugSnapshotSchema,
  DataRepoToolsMetaSchema,
  DataRepoUdbSnapshotSchema,
  ToolsCatalogSchema,
  ToolsCsrsSchema,
  ToolsInstDetailsSchema,
  ToolsNormativeSchema,
  UnitMetaShardSchema,
  type AnchorTarget,
  type UnitToml,
} from "@riscv-cn/schema";
import { buildSiteData } from "../src/build-site/index.ts";
import {
  DEFAULT_DEBUG_SPEC_SOURCE,
  DEFAULT_UDB_FALLBACK_URL,
  DEFAULT_UDB_SOURCE,
  MONOREPO_ROOT,
  TOOLS_SOURCE_AUTO,
  TOOLS_SOURCE_FIXTURE,
  resolveAppConfig,
} from "../src/config.ts";
import { createFixtureUpstream } from "../src/dev/fixture.ts";
import { runGitOrThrow } from "../src/git.ts";
import { runBuildSiteStep, runSyncStep, runWorkspace } from "../src/jobs/index.ts";
import { computeUnitId, renderAdocFragment } from "../src/parser/index.ts";
import { planChapterGroups } from "../src/sync/groups.ts";
import { runSync } from "../src/sync/index.ts";
import {
  UDB_RELEASES_API_URL,
  buildFixtureDebugRegisters,
  buildFixtureUdbSpec,
  buildToolsData,
  buildToolsTranslationPlan,
  combineRequirements,
  compileBitPattern,
  createAnchorMatcher,
  discoverLatestUdbRelease,
  extractDirectImpliesAndConflicts,
  extractNormativeDefsFromUpstream,
  extractNormativeRules,
  extractRequirementExts,
  extractSingleXlen,
  loadToolsSnapshotFromDataDir,
  lookupToolsTranslation,
  normalizeToolsText,
  normalizeUdbAdoc,
  parseDebugRegistersXml,
  parseUdbRequirement,
  parseUdbResolvedSpec,
  resolveDebugSpecSource,
  resolveToolsUnitRef,
  resolveUdbSource,
  serializeCanonicalToolsJson,
  sha256HexString,
  syncToolsDataRepo,
  translateRequirementExpr,
} from "../src/tools/index.ts";
import { validateDataRepo } from "../src/validate/index.ts";
import { ensureData } from "../src/workspace/index.ts";

const originalFetch = globalThis.fetch;
const originalGithubToken = process.env.GITHUB_TOKEN;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalGithubToken === undefined) {
    delete process.env.GITHUB_TOKEN;
  } else {
    process.env.GITHUB_TOKEN = originalGithubToken;
  }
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
      "chap:debug": mk("debug", "chap:debug", "chap:debug"),
      "frm-csr": mk("unpriv", "zf", "frm-csr"),
      "vstart-reg": mk("unpriv", "zv", "vstart-reg"),
      _fflags: mk("unpriv", "zf", "_fflags"),
      "norm:fcsr_op": mk("unpriv", "zf", "norm:fcsr_op"),
      _rva23u64_profile: mk("profiles", "rva23", "_rva23u64_profile"),
    };

    const matcher = createAnchorMatcher(anchors);
    expect(matcher.matchInstruction("c.addi", ["Zca"])?.anchor_id).toBe("insns-c_addi");
    expect(matcher.matchInstruction("beq", ["I"])?.anchor_id).toBe("norm:inst:beq:operation");
    expect(matcher.matchInstruction("sh1add", ["Zba"])?.anchor_id).toBe("ext:zba");
    expect(matcher.matchCsr("mstatus", "csr")?.anchor_id).toBe("sec:mstatus");
    expect(matcher.matchCsr("pmpaddr12", "csr")?.anchor_id).toBe("pmpaddr");
    expect(matcher.matchCsr("frm", "csr", ["Zicsr", "F"])?.anchor_id).toBe("frm-csr");
    expect(matcher.matchCsr("vstart", "csr")?.anchor_id).toBe("vstart-reg");
    expect(matcher.matchCsr("fflags", "csr")?.anchor_id).toBe("_fflags");
    expect(matcher.matchCsr("fcsr", "csr")?.anchor_id).toBe("norm:fcsr_op");
    expect(matcher.matchCsr("customzba", "csr", ["Zba"])?.anchor_id).toBe("ext:zba");
    expect(matcher.matchCsr("dcsr", "debug_core")?.anchor_id).toBe("csr-dcsr");
    expect(matcher.matchCsr("tselect", "debug_core")?.anchor_id).toBe("chap:debug");
    expect(matcher.matchCsr("data7", "debug_dm")?.anchor_id).toBe("dm-data0");
    expect(matcher.matchCsr("sbcs", "debug_dm")?.anchor_id).toBe("chap:debug");
    expect(matcher.matchExtension("Zba")?.anchor_id).toBe("ext:zba");
    expect(matcher.matchProfile("RVA23U64")?.anchor_id).toBe("_rva23u64_profile");
  });
});

describe("UDB AsciiDoc !=== normalization and snapshot-aware anchors", () => {
  it("renders frm !=== table with mixed !/| header cells, caption without Table 1., and KaTeX math", async () => {
    const frmRaw = [
      "Rounding modes are encoded as follows:",
      "",
      "[[rm]]",
      ".Rounding mode encoding.",
      '[%autowidth,float="center",align="center",cols="^,^,<",options="header"]',
      "!===",
      "!Rounding Mode |Mnemonic |Meaning",
      "!000 !RNE !Round to Nearest, ties to Even",
      "!010 !RDN !Round Down (towards latexmath:[$-\\infty$])",
      "!011 !RUP !Round Up (towards latexmath:[$+\\infty$])",
      "!101 ! !_Reserved for future use._",
      "!===",
    ].join("\n");

    const html = renderAdocFragment(normalizeUdbAdoc(frmRaw), "paragraph");
    expect(html).toContain("<table");
    expect(html).toContain("Rounding mode encoding.");
    expect(html).not.toContain("Table 1.");
    expect(html).toContain("katex");
    expect(html).toContain("−");
    expect(html).toContain("∞");
    expect(html).toContain("<em>Reserved for future use.</em>");
    expect(html).not.toContain("! ===");
    expect(html).not.toContain("!===");
    expect(html).not.toContain("latexmath:");

    // Also verify buildToolsData preserves raw upstream description while compiling description_html
    const udbDir = makeTempDir("udb-frm-");
    mkdirSync(join(udbDir, "csr"), { recursive: true });
    writeFileSync(
      join(udbDir, "csr", "frm.yaml"),
      [
        "kind: csr",
        "name: frm",
        "long_name: Floating-Point Dynamic Rounding Mode",
        "address: 2",
        "priv_mode: U",
        "length: 32",
        "definedBy:",
        "  extension:",
        "    name: F",
        "description: Floating-point dynamic rounding mode register.",
        "fields:",
        "  ROUNDINGMODE:",
        '    location: "2-0"',
        "    type: RW",
        `    description: ${JSON.stringify(frmRaw)}`,
      ].join("\n"),
      "utf8",
    );
    const outDir = makeTempDir("udb-frm-out-");
    await buildToolsData({
      outDir,
      udbSource: udbDir,
      anchors: {
        "frm-csr": {
          volume_id: "unpriv",
          chapter_id: "zf",
          anchor_id: "frm-csr",
          snapshot_ref: "3142f66f",
        },
      },
      defaultSnap: null,
      unitMap: new Map(),
      getRenderedHtml: (t, k) => renderAdocFragment(t, k),
    });

    const builtCatalog = ToolsCatalogSchema.parse(
      JSON.parse(readFileSync(join(outDir, "tools", "catalog.json"), "utf8")),
    );
    const builtCsrs = ToolsCsrsSchema.parse(
      JSON.parse(readFileSync(join(outDir, "tools", "csrs.json"), "utf8")),
    );
    const frmCat = builtCatalog.csrs.find((c) => c.name === "frm")!;
    expect(frmCat.manual_anchor).toEqual({
      volume_id: "unpriv",
      chapter_id: "zf",
      anchor_id: "frm-csr",
      snapshot_ref: "3142f66f",
    });
    const rmField = builtCsrs.csrs.frm.fields.find((f) => f.name === "ROUNDINGMODE")!;
    expect(rmField.description).toContain("!===");
    expect(rmField.description_html).toContain("<table");
    expect(rmField.description_html).not.toContain("Table 1.");
    expect(rmField.description_html).not.toContain("!===");
    // Plain single-sentence CSR description without markup omits redundant description_html
    expect(builtCsrs.csrs.frm.description_html).toBeUndefined();
  });

  it("renders cycle separator=\"!\" table with .2+h! rowspans, 4+^.>h! colspans, .rotate spans, backticks, and unclosed EOF !===", () => {
    const cycleRaw = [
      "Alias for M-mode CSR `mcycle`.",
      "",
      '[%autowidth,cols="1,1,1,1,1,1,1",separator="!"]',
      "!===",
      ".2+h![.rotate]#`mcounteren.CY`# .2+h! [.rotate]#`scounteren.CY`# .2+h! [.rotate]#`hcounteren.CY`#",
      "4+^.>h! `cycle` behavior",
      ".^h! S-mode .^h! U-mode .^h! VS-mode .^h! VU-mode",
      "",
      "! 0 ! - ! - ! `IllegalInstruction` ! `IllegalInstruction` ! `IllegalInstruction` ! `IllegalInstruction`",
      "! 1 ! 1 ! 1 ! read-only ! read-only ! read-only ! read-only",
    ].join("\n");

    const normalized = normalizeUdbAdoc(cycleRaw);
    expect(normalized).not.toContain('separator="!"');
    expect(normalized).toContain(".2+h|[.rotate]#`mcounteren.CY`#");
    expect(normalized).toContain("4+^.>h| `cycle` behavior");

    const html = renderAdocFragment(normalized, "paragraph");
    expect(html).toContain('rowspan="2"');
    expect(html).toContain('colspan="4"');
    expect(html).toContain('<span class="rotate"><code>mcounteren.CY</code></span>');
    expect(html).not.toContain("!===");
    expect(html).not.toContain("|===");
  });

  it("preserves !=== nested inside outer |=== in ext:C and demotes = Overview level-0 headings", () => {
    const extCRaw = [
      "The `C` extension reduces static and dynamic code size.",
      "",
      "= Overview",
      "",
      "RVC uses a simple compression scheme.",
      "",
      '[float="center",align="center",cols="1a, 2a",frame="none",grid="none"]',
      "|===",
      "|",
      '[%autowidth,cols="^,^",options="noheader"]',
      "!===",
      "!Format ! Meaning",
      "!CR ! Register",
      "!CI ! Immediate",
      "!===",
      "|",
      '[cols="1,1,1",options="noheader"]',
      "!===",
      "^!funct3 ^!imm ^!op",
      "!===",
      "|===",
    ].join("\n");

    const normalized = normalizeUdbAdoc(extCRaw);
    expect(normalized).toContain("=== Overview");
    expect(normalized).toContain("!Format ! Meaning");

    const html = renderAdocFragment(normalized, "paragraph");
    expect(html).toContain("<h3");
    expect(html).toContain("Overview");
    expect((html.match(/<table\b/g) ?? []).length).toBe(3);
    expect(html).not.toContain("!===");
    expect(html).not.toContain("|===");
  });

  it("records newest non-default snapshot_ref in anchors.json and persists inline extra_anchors into ChapterStructure", async () => {
    const dataDir = makeTempDir("snap-anchors-data-");
    const outDir = makeTempDir("snap-anchors-out-");
    for (const sub of ["manifests/snapshots", "manifests/chapters", "units/11", "units/22", "units/33"]) {
      mkdirSync(join(dataDir, sub), { recursive: true });
    }

    const uDefault = "11111111111111111111111111111111";
    const uOldDraft = "22222222222222222222222222222222";
    const uNewDraft = "33333333333333333333333333333333";

    writeFileSync(
      join(dataDir, "units", "11", `${uDefault}.toml`),
      [
        `unit_id = "${uDefault}"`,
        'kind = "paragraph"',
        "translatable = true",
        'status = "approved"',
        'en = "[[insns-addi]] Add immediate."',
        'zh = "立即数加法。"',
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "units", "22", `${uOldDraft}.toml`),
      [
        `unit_id = "${uOldDraft}"`,
        'kind = "paragraph"',
        "translatable = true",
        'status = "untranslated"',
        'en = "[[frm-csr]] Old 2024 frm location."',
        'zh = ""',
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "units", "33", `${uNewDraft}.toml`),
      [
        `unit_id = "${uNewDraft}"`,
        'kind = "paragraph"',
        "translatable = true",
        'status = "approved"',
        'en = "[[frm-csr]] New 2026 frm CSR definition."',
        'zh = "新的 frm CSR 定义（译文中不含内联锚点）。"',
      ].join("\n"),
      "utf8",
    );

    const chapOldHash = "aaaaaaaaaaaaaaaa";
    const chapDefHash = "bbbbbbbbbbbbbbbb";
    const chapNewHash = "cccccccccccccccc";

    writeFileSync(
      join(dataDir, "manifests", "chapters", `${chapOldHash}.json`),
      JSON.stringify({
        chap_hash: chapOldHash,
        id: "old-float",
        sectname: "chapter",
        sectnum: "11",
        title_en: "Old Float",
        source_path: "src/old-float.adoc",
        sections: [{ id: "sec-old-f", level: 1, sectnum: "11", title: "Old Float", blocks: [uOldDraft] }],
      }),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "manifests", "chapters", `${chapDefHash}.json`),
      JSON.stringify({
        chap_hash: chapDefHash,
        id: "rv32",
        sectname: "chapter",
        sectnum: "2",
        title_en: "RV32I",
        source_path: "src/rv32.adoc",
        sections: [{ id: "sec-rv32", level: 1, sectnum: "2", title: "RV32I", blocks: [uDefault] }],
      }),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "manifests", "chapters", `${chapNewHash}.json`),
      JSON.stringify({
        chap_hash: chapNewHash,
        id: "zf",
        sectname: "chapter",
        sectnum: "20",
        title_en: "F Extension",
        source_path: "src/zf.adoc",
        sections: [{ id: "sec:fcsr", heading_extra_anchors: ["csr-dcsr"], level: 1, sectnum: "20", title: "F Extension", blocks: [uNewDraft] }],
      }),
      "utf8",
    );

    const shaOld = "1000000000000000000000000000000000000000";
    const shaDef = "2000000000000000000000000000000000000000";
    const shaNew = "3142f66f00000000000000000000000000000000";
    const emptyDiff = { added: 0, modified: 0, moved: 0, deleted: 0, touched_chapters: [] };

    writeFileSync(
      join(dataDir, "manifests", "snapshots", `${shaOld}.json`),
      JSON.stringify({
        sha: shaOld,
        parent_sha: null,
        is_baseline: true,
        date: "2024-01-01T00:00:00Z",
        title: "old",
        ratified_tag: null,
        draft_tags: [],
        diff: emptyDiff,
        changes: [],
        deleted_blocks: [],
        volumes: [{ id: "unpriv", title_en: "Unpriv", entry_file: "src/unpriv.adoc", chapters: [{ id: "old-float", chap_hash: chapOldHash }] }],
      }),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "manifests", "snapshots", `${shaDef}.json`),
      JSON.stringify({
        sha: shaDef,
        parent_sha: shaOld,
        is_baseline: false,
        date: "2026-01-20T00:00:00Z",
        title: "ratified",
        ratified_tag: "20260120",
        draft_tags: [],
        diff: emptyDiff,
        changes: [],
        deleted_blocks: [],
        volumes: [{ id: "unpriv", title_en: "Unpriv", entry_file: "src/unpriv.adoc", chapters: [{ id: "rv32", chap_hash: chapDefHash }] }],
      }),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "manifests", "snapshots", `${shaNew}.json`),
      JSON.stringify({
        sha: shaNew,
        parent_sha: shaDef,
        is_baseline: false,
        date: "2026-06-01T00:00:00Z",
        title: "new draft",
        ratified_tag: null,
        draft_tags: [],
        diff: emptyDiff,
        changes: [],
        deleted_blocks: [],
        volumes: [{ id: "unpriv", title_en: "Unpriv", entry_file: "src/unpriv.adoc", chapters: [{ id: "zf", chap_hash: chapNewHash }] }],
      }),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "manifests", "index.json"),
      JSON.stringify({
        upstream_repo: "fixture",
        baseline_cutoff: "2024-01-01",
        last_synced_sha: shaNew,
        known_tags: { "20260120": shaDef },
        commits: [
          { sha: shaOld, parent_sha: null, is_baseline: true, date: "2024-01-01T00:00:00Z", title: "old", ratified_tag: null, draft_tags: [], diff: emptyDiff },
          { sha: shaDef, parent_sha: shaOld, is_baseline: false, date: "2026-01-20T00:00:00Z", title: "ratified", ratified_tag: "20260120", draft_tags: [], diff: emptyDiff },
          { sha: shaNew, parent_sha: shaDef, is_baseline: false, date: "2026-06-01T00:00:00Z", title: "new draft", ratified_tag: null, draft_tags: [], diff: emptyDiff },
        ],
      }),
      "utf8",
    );

    await buildSiteData({ dataDir, outDir, jobs: 1 });

    const anchorsJson = JSON.parse(readFileSync(join(outDir, "anchors.json"), "utf8"));
    expect(anchorsJson.anchors["insns-addi"]).toEqual({
      volume_id: "unpriv",
      chapter_id: "rv32",
      section_id: "sec-rv32",
      anchor_id: "insns-addi",
    });
    expect(anchorsJson.anchors["frm-csr"]).toEqual({
      volume_id: "unpriv",
      chapter_id: "zf",
      section_id: "sec:fcsr",
      anchor_id: "frm-csr",
      snapshot_ref: "3142f66f",
    });

    const builtToolsCatalog = JSON.parse(readFileSync(join(outDir, "tools", "catalog.json"), "utf8"));
    expect(builtToolsCatalog.csrs.find((c: { name: string }) => c.name === "dcsr")?.manual_anchor).toEqual({
      volume_id: "unpriv",
      chapter_id: "zf",
      section_id: "sec:fcsr",
      anchor_id: "sec:fcsr",
      snapshot_ref: "3142f66f",
    });

    const siteIdx = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
    const draftSnap = siteIdx.snapshots.find((s: { sha: string }) => s.sha === shaNew);
    const draftTree = JSON.parse(readFileSync(join(outDir, "trees", `${draftSnap.tree_hash}.json`), "utf8"));
    const zfEntry = draftTree.volumes[0].chapters[0];
    const zfStruct = JSON.parse(readFileSync(join(outDir, "chapters", `${zfEntry.struct_hash}.json`), "utf8"));
    expect(zfStruct.sections[0].blocks[0]).toEqual({
      unit_id: uNewDraft,
      extra_anchors: ["frm-csr"],
    });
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
    expect(DEFAULT_UDB_SOURCE).toBe(TOOLS_SOURCE_AUTO);
    expect(liveCfg.udbSource).toBe(TOOLS_SOURCE_AUTO);
    expect(liveCfg.debugSpecSource).toBe(DEFAULT_DEBUG_SPEC_SOURCE);

    const explicitAutoCfg = resolveAppConfig(
      {},
      {
        repoRoot: root,
        callerCwd: root,
        env: { UPSTREAM_REPO: "fixture", UDB_SOURCE: "AUTO" },
        applyToProcessEnv: false,
      },
    );
    expect(explicitAutoCfg.udbSource).toBe(TOOLS_SOURCE_AUTO);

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

function createTestUdbTarball(options: { reorderKeys?: boolean; extraComment?: string } = {}): {
  bytes: Uint8Array;
  digest: string;
} {
  const srcDir = makeTempDir("udb-mock-tar-src-");
  for (const sub of ["inst", "csr", "ext", "exception_code"]) {
    mkdirSync(join(srcDir, sub), { recursive: true });
  }

  const comment = options.extraComment ? `# ${options.extraComment}\n` : "";
  writeFileSync(
    join(srcDir, "inst", "addi.yaml"),
    options.reorderKeys
      ? [
          comment + 'operation(): "X[xd] = X[xs1] + $signed(imm);"',
          "encoding:",
          "  variables:",
          "    - sign_extend: true",
          '      location: "31-20"',
          "      name: imm",
          '    - location: "19-15"',
          "      name: xs1",
          '    - location: "11-7"',
          "      name: xd",
          '  match: "-----------------000-----0010011"',
          "definedBy:",
          "  extension:",
          "    name: I",
          "assembly: xd, xs1, imm",
          "description: Adds sign-extended immediate to xs1.",
          "long_name: Add Immediate",
          "name: addi",
          "kind: instruction",
        ].join("\n")
      : [
          "kind: instruction",
          "name: addi",
          "long_name: Add Immediate",
          "description: Adds sign-extended immediate to xs1.",
          "assembly: xd, xs1, imm",
          "definedBy:",
          "  extension:",
          "    name: I",
          "encoding:",
          '  match: "-----------------000-----0010011"',
          "  variables:",
          "    - name: imm",
          '      location: "31-20"',
          "      sign_extend: true",
          "    - name: xs1",
          '      location: "19-15"',
          "    - name: xd",
          '      location: "11-7"',
          'operation(): "X[xd] = X[xs1] + $signed(imm);"',
        ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(srcDir, "csr", "mstatus.yaml"),
    options.reorderKeys
      ? [
          comment + "fields:",
          "  MIE:",
          "    type: RW",
          "    location: 3",
          "  MPIE:",
          "    type: RW",
          "    location: 7",
          "description: Machine status register.",
          "definedBy:",
          "  extension:",
          "    name: Sm",
          "length: MXLEN",
          "priv_mode: M",
          "address: 768",
          "long_name: Machine Status Register",
          "name: mstatus",
          "kind: csr",
        ].join("\n")
      : [
          "kind: csr",
          "name: mstatus",
          "long_name: Machine Status Register",
          "address: 768",
          "priv_mode: M",
          "length: MXLEN",
          "definedBy:",
          "  extension:",
          "    name: Sm",
          "description: Machine status register.",
          "fields:",
          "  MPIE:",
          "    location: 7",
          "    type: RW",
          "  MIE:",
          "    location: 3",
          "    type: RW",
        ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(srcDir, "ext", "I.yaml"),
    [
      "kind: extension",
      "name: I",
      "long_name: Base Integer Instruction Set",
      "type: unprivileged",
      "description: |",
      "  Base integer ISA. See <<modes>>.",
      "",
      "  [NOTE]",
      "  ====",
      "  A note about `misa`.",
      "  ====",
      "",
      "  = Privilege Modes",
      "",
      "  <<<",
      "",
      "  [[modes]]",
      "  .Modes",
      "  [cols=\"~,~\"]",
      "  |===",
      "  |Mode |Name",
      "  |U |User",
      "  |===",
      "versions:",
      '  - version: "2.1"',
      "    state: ratified",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(srcDir, "exception_code", "illegal_instruction.yaml"),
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

  const outTar = join(makeTempDir("udb-mock-tar-out-"), "resolved_spec.tar.gz");
  const tarRes = Bun.spawnSync(["tar", "-czf", outTar, "-C", srcDir, "."], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(tarRes.exitCode).toBe(0);
  const bytes = new Uint8Array(readFileSync(outTar));
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  return { bytes, digest };
}

describe("Data-repo tools sync, conditional ETag/digest fast-skip, validation, and offline build", () => {
  it("discovers newest UDB release (including prereleases) via GitHub API and falls back on rate-limit", async () => {
    let seenHeaders: Headers | null = null;
    process.env.GITHUB_TOKEN = "ghp_test_token_123";

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe(UDB_RELEASES_API_URL);
      seenHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify([
          {
            tag_name: "v0.3.0-draft",
            draft: true,
            prerelease: true,
            assets: [
              {
                name: "resolved_spec-0.3.0-draft.tar.gz",
                browser_download_url: "https://example.test/draft.tar.gz",
              },
            ],
          },
          {
            tag_name: "v0.2.0-alpha1",
            draft: false,
            prerelease: true,
            assets: [
              { name: "notes.txt", browser_download_url: "https://example.test/notes.txt" },
              {
                name: "resolved_spec-0.2.0-alpha1.tar.gz",
                browser_download_url:
                  "https://github.com/riscv/riscv-unified-db/releases/download/v0.2.0-alpha1/resolved_spec-0.2.0-alpha1.tar.gz",
                digest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
              },
            ],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const discovered = await discoverLatestUdbRelease();
    expect(discovered).toEqual({
      releaseTag: "v0.2.0-alpha1",
      downloadUrl:
        "https://github.com/riscv/riscv-unified-db/releases/download/v0.2.0-alpha1/resolved_spec-0.2.0-alpha1.tar.gz",
      assetDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    });
    expect(seenHeaders!.get("accept")).toBe("application/vnd.github+json");
    expect(seenHeaders!.get("user-agent")).toBe("riscv-isa-manual-cn");
    expect(seenHeaders!.get("authorization")).toBe("Bearer ghp_test_token_123");

    // Rate-limited GitHub API falls back cleanly to DEFAULT_UDB_FALLBACK_URL
    const tar1 = createTestUdbTarball();
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url === UDB_RELEASES_API_URL) {
        return new Response("API rate limit exceeded", { status: 403, statusText: "Forbidden" });
      }
      if (url === DEFAULT_UDB_FALLBACK_URL) {
        return new Response(tar1.bytes, { status: 200, headers: { ETag: '"fallback-etag"' } });
      }
      if (url.endsWith("/core_registers.xml")) {
        return new Response('<registers><register name="Debug PC" short="dpc" address="0x7b1"><field name="dpc" bits="DXLEN-1:0" access="R/W" /></register></registers>', {
          status: 200,
          headers: { ETag: '"core-fallback"' },
        });
      }
      if (url.endsWith("/dm_registers.xml")) {
        return new Response('<registers><register name="DM Control" short="dmcontrol" address="0x10"><field name="dmactive" bits="0" access="R/W" /></register></registers>', {
          status: 200,
          headers: { ETag: '"dm-fallback"' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const fallbackDataDir = makeTempDir("tools-fallback-data-");
    const fallbackWorkDir = makeTempDir("tools-fallback-work-");
    const fallbackSync = await syncToolsDataRepo({
      dataDir: fallbackDataDir,
      workDir: fallbackWorkDir,
      udbSource: "auto",
      debugSpecSource: DEFAULT_DEBUG_SPEC_SOURCE,
      commitChanges: false,
      log: () => {},
    });
    expect(fallbackSync.updated).toBe(true);
    expect(fallbackSync.udbRef).toBe("v0.1.0a0");
    expect(requestedUrls).toContain(UDB_RELEASES_API_URL);
    expect(requestedUrls).toContain(DEFAULT_UDB_FALLBACK_URL);
  });

  it("syncs live tools to <dataDir>/tools/, fast-skips via asset_digest/304, stays noise-free on re-tarred YAML, preserves on transient offline errors, validates hashes, and builds site offline", async () => {
    const work = makeTempDir("tools-sync-work-");
    const cfg = resolveAppConfig(
      {},
      {
        repoRoot: MONOREPO_ROOT,
        callerCwd: MONOREPO_ROOT,
        env: {
          DATA_REMOTE: "template",
          WORK_DIR: work,
        },
        applyToProcessEnv: false,
        ignoreDotEnvFiles: true,
      },
    );
    ensureData(cfg, () => {});

    // Create an unrelated untracked file in dataDir to verify syncToolsDataRepo ONLY stages `tools/`
    writeFileSync(join(cfg.dataDir, "UNRELATED.tmp"), "do not stage me\n", "utf8");

    const releaseUrl =
      "https://github.com/riscv/riscv-unified-db/releases/download/v0.2.0-rc1/resolved_spec-0.2.0-rc1.tar.gz";
    const debugBaseUrl = "https://raw.githubusercontent.com/riscv/riscv-debug-spec/main/xml";
    const coreXml =
      '<registers><register name="Debug Control and Status" short="dcsr" address="0x7b0"><field name="cause" bits="8:6" access="R"><value v="1" name="ebreak">ebreak</value></field></register></registers>';
    const dmXml =
      '<registers><register name="DM Control" short="dmcontrol" address="0x10"><field name="dmactive" bits="0" access="R/W" reset="0">active</field></register></registers>';

    const tarA = createTestUdbTarball({ reorderKeys: false });

    // 1. Initial live sync (with skipCi: true checkpoint commit message)
    const callsPhase1: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      callsPhase1.push(url);
      if (url === UDB_RELEASES_API_URL) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v0.2.0-rc1",
              prerelease: true,
              assets: [
                {
                  name: "resolved_spec-0.2.0-rc1.tar.gz",
                  browser_download_url: releaseUrl,
                  digest: tarA.digest,
                },
              ],
            },
          ]),
          { status: 200 },
        );
      }
      if (url === releaseUrl) {
        return new Response(tarA.bytes, { status: 200, headers: { ETag: '"udb-etag-1"' } });
      }
      if (url === `${debugBaseUrl}/core_registers.xml`) {
        return new Response(coreXml, { status: 200, headers: { ETag: '"core-etag-1"' } });
      }
      if (url === `${debugBaseUrl}/dm_registers.xml`) {
        return new Response(dmXml, { status: 200, headers: { ETag: '"dm-etag-1"' } });
      }
      throw new Error(`Unexpected fetch URL in phase 1: ${url}`);
    }) as typeof fetch;

    const firstSync = await syncToolsDataRepo({
      dataDir: cfg.dataDir,
      workDir: work,
      udbSource: "auto",
      debugSpecSource: debugBaseUrl,
      commitChanges: true,
      skipCi: true,
      log: () => {},
    });
    expect(firstSync).toEqual({
      updated: true,
      committed: true,
      sourceMode: "live",
      udbRef: "v0.2.0-rc1",
      debugSpecRef: "main",
    });

    const head1 = runGitOrThrow(["rev-parse", "HEAD"], cfg.dataDir).trim();
    const msg1 = runGitOrThrow(["log", "-1", "--format=%s"], cfg.dataDir).trim();
    expect(msg1).toBe("chore(tools): checkpoint structured ISA data (v0.2.0-rc1) [skip ci]");
    // UNRELATED.tmp was NOT committed
    const committedFiles1 = runGitOrThrow(["show", "--name-only", "--format=", "HEAD"], cfg.dataDir)
      .trim()
      .split("\n")
      .sort();
    expect(committedFiles1).toEqual(["tools/debug.json", "tools/meta.json", "tools/udb.json"]);

    // Verify noise-free schemas & no timestamps in any file
    const metaPath = join(cfg.dataDir, "tools", "meta.json");
    const udbPath = join(cfg.dataDir, "tools", "udb.json");
    const debugPath = join(cfg.dataDir, "tools", "debug.json");
    const metaRaw1 = readFileSync(metaPath, "utf8");
    const udbRaw1 = readFileSync(udbPath, "utf8");
    const debugRaw1 = readFileSync(debugPath, "utf8");
    expect(metaRaw1).not.toContain("synced_at");
    expect(metaRaw1).not.toContain("generated_at");
    const parsedMeta1 = DataRepoToolsMetaSchema.parse(JSON.parse(metaRaw1));
    DataRepoUdbSnapshotSchema.parse(JSON.parse(udbRaw1));
    DataRepoDebugSnapshotSchema.parse(JSON.parse(debugRaw1));
    expect(parsedMeta1.udb.release_tag).toBe("v0.2.0-rc1");
    expect(parsedMeta1.udb.asset_digest).toBe(tarA.digest);
    expect(parsedMeta1.udb.etag).toBe('"udb-etag-1"');
    expect(parsedMeta1.debug_spec.core_etag).toBe('"core-etag-1"');
    expect(parsedMeta1.debug_spec.dm_etag).toBe('"dm-etag-1"');

    // 2. Fast-skip via asset_digest + 304 Not Modified (tarball URL is NOT even fetched!)
    const callsPhase2: Array<{ url: string; ifNoneMatch: string | null }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      callsPhase2.push({ url, ifNoneMatch: headers.get("if-none-match") });
      if (url === UDB_RELEASES_API_URL) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v0.2.0-rc1",
              prerelease: true,
              assets: [
                {
                  name: "resolved_spec-0.2.0-rc1.tar.gz",
                  browser_download_url: releaseUrl,
                  digest: tarA.digest,
                },
              ],
            },
          ]),
          { status: 200 },
        );
      }
      if (url === `${debugBaseUrl}/core_registers.xml`) {
        expect(headers.get("if-none-match")).toBe('"core-etag-1"');
        return new Response(null, { status: 304 });
      }
      if (url === `${debugBaseUrl}/dm_registers.xml`) {
        expect(headers.get("if-none-match")).toBe('"dm-etag-1"');
        return new Response(null, { status: 304 });
      }
      throw new Error(`Tarball should have been skipped by asset_digest, but fetched: ${url}`);
    }) as typeof fetch;

    const secondSync = await syncToolsDataRepo({
      dataDir: cfg.dataDir,
      workDir: work,
      udbSource: "auto",
      debugSpecSource: debugBaseUrl,
      commitChanges: true,
      log: () => {},
    });
    expect(secondSync.updated).toBe(false);
    expect(secondSync.committed).toBe(false);
    expect(callsPhase2.some((c) => c.url === releaseUrl)).toBe(false);
    expect(runGitOrThrow(["rev-parse", "HEAD"], cfg.dataDir).trim()).toBe(head1);

    // 2b. Fast-skip via explicit UDB URL 304 Not Modified (when no GitHub API asset_digest is available)
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      if (url === releaseUrl) {
        expect(headers.get("if-none-match")).toBe('"udb-etag-1"');
        return new Response(null, { status: 304 });
      }
      if (url === `${debugBaseUrl}/core_registers.xml` || url === `${debugBaseUrl}/dm_registers.xml`) {
        return new Response(null, { status: 304 });
      }
      throw new Error(`Unexpected URL in 304 check: ${url}`);
    }) as typeof fetch;

    const etag304Sync = await syncToolsDataRepo({
      dataDir: cfg.dataDir,
      workDir: work,
      udbSource: releaseUrl,
      debugSpecSource: debugBaseUrl,
      commitChanges: true,
      log: () => {},
    });
    expect(etag304Sync.updated).toBe(false);

    // 3. CRITICAL NOISE-FREE RULE: Re-tarred YAML with different key order, comments, mtime, new digest, and new ETag
    const tarB = createTestUdbTarball({
      reorderKeys: true,
      extraComment: "overnight rebuild with different tar bytes and YAML key ordering",
    });
    expect(tarB.digest).not.toBe(tarA.digest);

    const metaMtimeBefore = statSync(metaPath).mtimeMs;
    let downloadedReTar = false;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === UDB_RELEASES_API_URL) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v0.2.0-rc2-retar",
              prerelease: true,
              assets: [
                {
                  name: "resolved_spec-0.2.0-rc2-retar.tar.gz",
                  browser_download_url: releaseUrl,
                  digest: tarB.digest,
                },
              ],
            },
          ]),
          { status: 200 },
        );
      }
      if (url === releaseUrl) {
        downloadedReTar = true;
        return new Response(tarB.bytes, { status: 200, headers: { ETag: '"udb-etag-2"' } });
      }
      if (url === `${debugBaseUrl}/core_registers.xml`) {
        return new Response(coreXml, { status: 200, headers: { ETag: '"core-etag-2"' } });
      }
      if (url === `${debugBaseUrl}/dm_registers.xml`) {
        return new Response(dmXml, { status: 200, headers: { ETag: '"dm-etag-2"' } });
      }
      throw new Error(`Unexpected URL in re-tar check: ${url}`);
    }) as typeof fetch;

    const retarSync = await syncToolsDataRepo({
      dataDir: cfg.dataDir,
      workDir: work,
      udbSource: "auto",
      debugSpecSource: debugBaseUrl,
      commitChanges: true,
      log: () => {},
    });
    expect(downloadedReTar).toBe(true);
    expect(retarSync.updated).toBe(false);
    expect(retarSync.committed).toBe(false);
    expect(readFileSync(metaPath, "utf8")).toBe(metaRaw1);
    expect(readFileSync(udbPath, "utf8")).toBe(udbRaw1);
    expect(readFileSync(debugPath, "utf8")).toBe(debugRaw1);
    expect(statSync(metaPath).mtimeMs).toBe(metaMtimeBefore);
    expect(runGitOrThrow(["rev-parse", "HEAD"], cfg.dataDir).trim()).toBe(head1);

    // 4. Transient network error preserves existing live <dataDir>/tools/* untouched (never overwrites with fixture)
    globalThis.fetch = (async () => {
      throw new Error("Simulated transient DNS/network outage");
    }) as unknown as typeof fetch;

    const offlineSync = await syncToolsDataRepo({
      dataDir: cfg.dataDir,
      workDir: makeTempDir("tools-empty-cache-"),
      udbSource: "auto",
      debugSpecSource: debugBaseUrl,
      commitChanges: true,
      log: () => {},
    });
    expect(offlineSync.updated).toBe(false);
    expect(offlineSync.committed).toBe(false);
    expect(offlineSync.sourceMode).toBe("live");
    expect(offlineSync.udbRef).toBe("v0.2.0-rc1");
    expect(readFileSync(metaPath, "utf8")).toBe(metaRaw1);
    expect(readFileSync(udbPath, "utf8")).toBe(udbRaw1);

    // 5. validateDataRepo validates tools/{meta,udb,debug}.json and catches tampered tools/udb.json
    const validRes = await validateDataRepo(cfg.dataDir, { jobs: 1 });
    expect(validRes.ok).toBe(true);
    expect(validRes.errors).toEqual([]);

    const tamperedUdb = udbRaw1.replace('"Add Immediate"', '"Tampered Instruction Name"');
    expect(tamperedUdb).not.toBe(udbRaw1);
    writeFileSync(udbPath, tamperedUdb, "utf8");
    const invalidRes = await validateDataRepo(cfg.dataDir, { jobs: 1 });
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.errors.some((e) => e.includes("Tools content hash mismatch for tools/udb.json"))).toBe(
      true,
    );

    // Restore valid udb.json and verify tampered debug.json is also caught
    writeFileSync(udbPath, udbRaw1, "utf8");
    writeFileSync(debugPath, debugRaw1.replace('"DM Control"', '"Tampered DM"'), "utf8");
    const invalidDebugRes = await validateDataRepo(cfg.dataDir, { jobs: 1 });
    expect(invalidDebugRes.ok).toBe(false);
    expect(
      invalidDebugRes.errors.some((e) => e.includes("Tools content hash mismatch for tools/debug.json")),
    ).toBe(true);
    writeFileSync(debugPath, debugRaw1, "utf8");

    // 6. Offline buildToolsData reads directly from <dataDir>/tools/ with ZERO network calls and attaches manual anchors
    globalThis.fetch = (async (input: string | URL | Request) => {
      throw new Error(`Forbidden network request during buildToolsData: ${String(input)}`);
    }) as unknown as typeof fetch;

    const siteOut = makeTempDir("tools-offline-site-");
    const buildRes = await buildToolsData({
      outDir: siteOut,
      dataDir: cfg.dataDir,
      udbSource: "auto",
      debugSpecSource: debugBaseUrl,
      anchors: {
        "insns-addi": { volume_id: "unpriv", chapter_id: "rv32", anchor_id: "insns-addi" },
        "sec:mstatus": { volume_id: "priv", chapter_id: "machine", anchor_id: "sec:mstatus" },
        "csr-dcsr": { volume_id: "debug", chapter_id: "core", anchor_id: "csr-dcsr" },
      },
      defaultSnap: null,
      unitMap: new Map(),
      getRenderedHtml: (t, k) => renderAdocFragment(t, k),
    });

    expect(buildRes.sourceMode).toBe("live");
    expect(buildRes.instructions).toBe(1);
    expect(buildRes.csrs).toBe(1);
    expect(buildRes.debugRegs).toBe(2);

    const builtCatalog = ToolsCatalogSchema.parse(
      JSON.parse(readFileSync(join(siteOut, "tools", "catalog.json"), "utf8")),
    );
    expect(builtCatalog.meta.source_mode).toBe("live");
    expect(builtCatalog.meta.udb_ref).toBe("v0.2.0-rc1");
    const base = builtCatalog.extensions.find((e) => e.name === "I")!;
    expect(base.description).toContain("|===");
    expect(base.description_html).toContain('href="#modes"');
    expect(base.description_html).toContain('class="admonitionblock note"');
    expect(base.description_html).toContain("<code>misa</code>");
    expect(base.description_html).toContain("<table id=\"modes\"");
    expect(base.description_html).not.toContain("&lt;&lt;&lt;");
    expect(builtCatalog.instructions[0].manual_anchor?.anchor_id).toBe("insns-addi");
    expect(builtCatalog.csrs.find((c) => c.name === "mstatus")?.manual_anchor?.anchor_id).toBe(
      "sec:mstatus",
    );
    expect(builtCatalog.csrs.find((c) => c.name === "dcsr")?.manual_anchor?.anchor_id).toBe(
      "csr-dcsr",
    );

    // When <dataDir>/tools/ is absent and udbSource is "auto" / remote URL, buildToolsData STILL makes zero network calls
    const unsyncedDataDir = makeTempDir("tools-unsynced-data-");
    const unsyncedOut = makeTempDir("tools-unsynced-site-");
    const fallbackBuildRes = await buildToolsData({
      outDir: unsyncedOut,
      dataDir: unsyncedDataDir,
      udbSource: "auto",
      debugSpecSource: debugBaseUrl,
      anchors: {},
      defaultSnap: null,
      unitMap: new Map(),
      getRenderedHtml: (t, k) => renderAdocFragment(t, k),
    });
    expect(fallbackBuildRes.sourceMode).toBe("fixture");
    expect(fallbackBuildRes.instructions).toBeGreaterThanOrEqual(25);
  });

  it("extracts UDB/Debug units, deduplicates strings, preserves Liquid/AsciiDoc headers, and skips untranslated units cleanly", () => {
    const udbTextWithAttrs = [
      '[when="xlen() == 64"]',
      "{%- if ext?(:S) -%}",
      "Supports supervisor mode.",
      "{%- endif -%}",
      "",
      "[separator=\"!\"]",
      "!===",
      "!Bit !Meaning",
      "!0 !Enable",
      "!===\r\n  ",
    ].join("\r\n");

    const normalized = normalizeToolsText(udbTextWithAttrs, "paragraph");
    expect(normalized).not.toContain("\r");
    expect(normalized.startsWith('[when="xlen() == 64"]')).toBe(true);
    expect(normalized).toContain("{%- if ext?(:S) -%}");
    expect(normalized.endsWith("!===")).toBe(true);

    expect(resolveToolsUnitRef("TODO", "heading")).toBeNull();
    expect(resolveToolsUnitRef("add", "heading", "add")).toBeNull();
    expect(resolveToolsUnitRef("Add immediate", "heading", "addi")).toMatchObject({
      kind: "heading",
      en: "Add immediate",
      translatable: true,
    });

    const fixtureUdb = buildFixtureUdbSpec();
    const fixtureDebug = buildFixtureDebugRegisters();
    const firstInst = fixtureUdb.instructions[0];
    const sharedDesc = "Shared description across two entities.";
    const sampleUdb = {
      instructions: [firstInst],
      instDetails: {
        [firstInst.id]: {
          ...fixtureUdb.instDetails[firstInst.id],
          description: sharedDesc,
        },
      },
      csrs: fixtureUdb.csrs.slice(0, 1),
      csrDetails: {},
      extensions: [
        {
          ...fixtureUdb.extensions[0],
          description: sharedDesc,
          requirements: {
            kind: "idl" as const,
            expr: "MXLEN == 64",
            reason: "Requires 64-bit MXLEN.",
          },
        },
      ],
      profiles: fixtureUdb.profiles.slice(0, 1),
      trapCauses: [],
      params: [
        {
          name: "TEST_PARAM",
          long_name: "Test Parameter",
          description: udbTextWithAttrs,
          exts: ["I"],
          schema_type: "boolean",
          schema_summary: "boolean",
        },
      ],
    };

    const plan = buildToolsTranslationPlan(sampleUdb, {
      csrs: fixtureDebug.csrs.slice(0, 1),
      csrDetails: { [fixtureDebug.csrs[0].id]: fixtureDebug.csrDetails[fixtureDebug.csrs[0].id] },
    });

    const sharedId = computeUnitId("paragraph", sharedDesc);
    const paramId = computeUnitId("paragraph", normalized);
    const reasonId = computeUnitId("paragraph", "Requires 64-bit MXLEN.");
    expect(plan.units.get(sharedId)?.kind).toBe("paragraph");
    expect(plan.units.get(paramId)?.en).toBe(normalized);
    expect(plan.originHints.get(sharedId)?.startsWith("udb:")).toBe(true);
    expect(plan.chapters.some((c) => c.id.startsWith("debug-"))).toBe(true);

    const unitMap = new Map<string, UnitToml>([
      [
        sharedId,
        {
          unit_id: sharedId,
          kind: "paragraph",
          translatable: true,
          status: "machine",
          en: sharedDesc,
          zh: "两个实体共享的描述。",
        },
      ],
      [
        reasonId,
        {
          unit_id: reasonId,
          kind: "paragraph",
          translatable: true,
          status: "untranslated",
          en: "Requires 64-bit MXLEN.",
          zh: "",
        },
      ],
    ]);
    expect(lookupToolsTranslation(unitMap, sharedDesc, "paragraph")).toBe("两个实体共享的描述。");
    expect(lookupToolsTranslation(unitMap, "Requires 64-bit MXLEN.", "paragraph")).toBeUndefined();

    expect(
      translateRequirementExpr(
        { kind: "idl", expr: "MXLEN == 64", reason: "Requires 64-bit MXLEN." },
        unitMap,
      ),
    ).toEqual({ kind: "idl", expr: "MXLEN == 64", reason: "Requires 64-bit MXLEN." });

    unitMap.set(reasonId, {
      unit_id: reasonId,
      kind: "paragraph",
      translatable: true,
      status: "approved",
      en: "Requires 64-bit MXLEN.",
      zh: "需要 64 位 MXLEN。",
    });
    expect(
      translateRequirementExpr(
        { kind: "idl", expr: "MXLEN == 64", reason: "Requires 64-bit MXLEN." },
        unitMap,
      ),
    ).toEqual({
      kind: "idl",
      expr: "MXLEN == 64",
      reason: "Requires 64-bit MXLEN.",
      reason_zh: "需要 64 位 MXLEN。",
    });
  });

  it("keeps extensions unmerged, caps each virtual chapter <= 24 units, preserves parent headings, and avoids planChapterGroups re-slicing", () => {
    const baseUdb = buildFixtureUdbSpec();
    const baseDebug = buildFixtureDebugRegisters();

    const synthInsts = Array.from({ length: 30 }, (_, i) => ({
      ...baseUdb.instructions[0],
      id: `extbig_i${i}`,
      name: `extbig.i${i}`,
      long_name: `Big Extension Instruction ${i}`,
      exts: ["ExtBig"],
    }));
    const synthInstDetails: typeof baseUdb.instDetails = {};
    for (let i = 0; i < 30; i++) {
      synthInstDetails[`extbig_i${i}`] = {
        id: `extbig_i${i}`,
        name: `extbig.i${i}`,
        variables: [],
        description: `Executes synthetic operation number ${i} in ExtBig.`,
      };
    }

    const hugeCsrFields = Array.from({ length: 20 }, (_, i) => ({
      name: `BIT${i}`,
      long_name: `Control Bit ${i}`,
      location_rv32: String(i),
      location_rv64: String(i),
      type: "RW",
      description: `Controls feature flag ${i} inside synthetic CSR.`,
    }));

    const synthPlan = buildToolsTranslationPlan(
      {
        extensions: [
          {
            ...baseUdb.extensions[0],
            name: "ExtAlpha",
            long_name: "Alpha Tiny Extension",
            description: "Tiny extension alpha.",
          },
          {
            ...baseUdb.extensions[0],
            name: "ExtBeta",
            long_name: "Beta Tiny Extension",
            description: "Tiny extension beta.",
          },
          {
            ...baseUdb.extensions[0],
            name: "ExtBig",
            long_name: "Large Extension",
            description: "Large extension with many instructions and an oversized CSR.",
          },
        ],
        instructions: synthInsts,
        instDetails: synthInstDetails,
        csrs: [
          {
            ...baseUdb.csrs[0],
            id: "bigcsr",
            name: "bigcsr",
            long_name: "Large Control Status Register",
            exts: ["ExtBig"],
          },
        ],
        csrDetails: {
          bigcsr: {
            id: "bigcsr",
            name: "bigcsr",
            description: "Top-level description of bigcsr.",
            fields: hugeCsrFields,
          },
        },
        profiles: [],
        trapCauses: [],
        params: [],
      },
      baseDebug,
    );

    // Unrelated tiny extensions never merge together
    expect(synthPlan.chapters.some((c) => c.id === "udb-ext-ExtAlpha")).toBe(true);
    expect(synthPlan.chapters.some((c) => c.id === "udb-ext-ExtBeta")).toBe(true);

    // Big extension splits cleanly into overview, instruction pages, and oversized CSR pages
    const extBigInstChaps = synthPlan.chapters.filter((c) => c.id.startsWith("udb-ext-ExtBig-inst"));
    expect(extBigInstChaps.length).toBeGreaterThanOrEqual(3);
    const extHeadingId = computeUnitId("heading", "Large Extension");
    for (const ch of extBigInstChaps) {
      expect(ch.sections[0]?.heading_unit_id).toBe(extHeadingId);
    }

    const bigCsrChaps = synthPlan.chapters.filter((c) => c.id.startsWith("udb-csr-bigcsr"));
    expect(bigCsrChaps.length).toBeGreaterThanOrEqual(2);
    const csrHeadingId = computeUnitId("heading", "Large Control Status Register");
    for (const ch of bigCsrChaps) {
      expect(ch.sections[0]?.heading_unit_id).toBe(csrHeadingId);
    }

    // Check invariant across both synthetic and full fixture plans: <= 24 unique units & 1 LLM group per chapter
    for (const plan of [synthPlan, buildToolsTranslationPlan(baseUdb, baseDebug)]) {
      for (const ch of plan.chapters) {
        const seen = new Set<string>();
        const refs = [];
        for (const s of ch.sections) {
          if (s.heading_unit_id && !seen.has(s.heading_unit_id)) {
            seen.add(s.heading_unit_id);
            refs.push({ unit_id: s.heading_unit_id });
          }
          for (const b of s.blocks) {
            if (!seen.has(b.unit_id)) {
              seen.add(b.unit_id);
              refs.push(b);
            }
          }
        }
        expect(refs.length).toBeLessThanOrEqual(24);
        const groups = planChapterGroups(
          ch,
          refs,
          (id) => {
            const u = plan.units.get(id);
            return u ? { en: u.en, translatable: u.translatable, pending: true } : undefined;
          },
          12_000,
        );
        expect(groups).toHaveLength(1);
      }
    }
  });

  it("translates UDB & Debug units through runSyncStep -> validate -> buildSiteData and incrementally syncs UDB edits", async () => {
    const work = makeTempDir("tools-e2e-work-");
    const outDir = makeTempDir("tools-e2e-out-");
    const cfg = resolveAppConfig(
      {},
      {
        repoRoot: MONOREPO_ROOT,
        callerCwd: MONOREPO_ROOT,
        env: {
          UPSTREAM_REPO: "fixture",
          DATA_REMOTE: "template",
          WORK_DIR: work,
          UDB_SOURCE: "fixture",
          DEBUG_SPEC_SOURCE: "fixture",
          AI_PROVIDER: "mock",
        },
        applyToProcessEnv: false,
        ignoreDotEnvFiles: true,
      },
    );
    const { upstream } = await runWorkspace(cfg, () => {});

    const syncRes = await runSyncStep(cfg, upstream, () => {});
    expect(syncRes.processedCommits).toBeGreaterThan(0);
    expect(syncRes.translatedUnits).toBeGreaterThan(0);
    expect(syncRes.hasRemaining).toBe(false);

    // Raw dataRepo tools/*.json remain strictly English-only (no *_zh or *_html)
    const rawUdb = DataRepoUdbSnapshotSchema.parse(
      JSON.parse(readFileSync(join(cfg.dataDir, "tools", "udb.json"), "utf8")),
    );
    const rawDebug = DataRepoDebugSnapshotSchema.parse(
      JSON.parse(readFileSync(join(cfg.dataDir, "tools", "debug.json"), "utf8")),
    );
    for (const forbidden of ["long_name_zh", "description_zh", "note_zh", "reason_zh", "_html"]) {
      expect(JSON.stringify(rawUdb)).not.toContain(forbidden);
      expect(JSON.stringify(rawDebug)).not.toContain(forbidden);
    }

    const validation = await validateDataRepo(cfg.dataDir);
    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);

    await buildSiteData({
      dataDir: cfg.dataDir,
      outDir,
      jobs: 2,
      udbSource: "fixture",
      debugSpecSource: "fixture",
    });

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

    const extWithDesc = catalog.extensions.find((e) => e.description);
    expect(extWithDesc?.long_name_zh).toContain("[ZH]");
    expect(extWithDesc?.description_zh).toContain("[ZH]");
    const instWithDesc = Object.values(instDetails.instructions).find((i) => i.description);
    expect(instWithDesc?.description_zh).toContain("[ZH]");
    const csrWithDesc = Object.values(csrs.csrs).find((c) => c.description);
    expect(csrWithDesc?.description_zh).toContain("[ZH]");
    const paramWithDesc = normative.params.find((p) => p.description);
    expect(paramWithDesc?.description_zh).toContain("[ZH]");
    const extWithIdl = catalog.extensions.find((e) => JSON.stringify(e.requirements ?? "").includes('"idl"'));
    if (extWithIdl?.requirements) {
      expect(JSON.stringify(extWithIdl.requirements)).toContain("reason_zh");
    }

    // Meta shards carry udb:... / debug:... origin_hint for tools-only units
    const metaDir = join(outDir, "meta");
    const allMetaEntries = readdirSync(metaDir)
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => Object.values(UnitMetaShardSchema.parse(JSON.parse(readFileSync(join(metaDir, f), "utf8")))));
    expect(allMetaEntries.some((m) => m.origin_hint?.startsWith("udb:"))).toBe(true);
    expect(allMetaEntries.some((m) => m.origin_hint?.startsWith("debug:"))).toBe(true);

    // Mutate one description in <dataDir>/tools/udb.json (manual git commits unchanged):
    // incremental runSync translates only the 1 new unit, and re-running translates 0.
    const udbPath = join(cfg.dataDir, "tools", "udb.json");
    const metaPath = join(cfg.dataDir, "tools", "meta.json");
    const mutatedUdb = {
      ...rawUdb,
      params: rawUdb.params.map((p, idx) =>
        idx === 0 ? { ...p, description: "Unique mutated parameter description for incremental test." } : p,
      ),
    };
    const serializedUdb = serializeCanonicalToolsJson(mutatedUdb);
    writeFileSync(udbPath, serializedUdb, "utf8");
    const metaJson = DataRepoToolsMetaSchema.parse(JSON.parse(readFileSync(metaPath, "utf8")));
    writeFileSync(
      metaPath,
      serializeCanonicalToolsJson({
        ...metaJson,
        udb: { ...metaJson.udb, content_sha256: sha256HexString(serializedUdb) },
      }),
      "utf8",
    );
    expect(loadToolsSnapshotFromDataDir(cfg.dataDir)).not.toBeNull();

    const incremental = await runSync({
      upstreamUrlOrPath: upstream,
      dataDir: cfg.dataDir,
      provider: "mock",
      commitChanges: false,
      log: () => {},
    });
    expect(incremental.processedCommits).toBe(0);
    expect(incremental.translatedUnits).toBe(1);
    expect(incremental.hasRemaining).toBe(false);

    const idempotent = await runSync({
      upstreamUrlOrPath: upstream,
      dataDir: cfg.dataDir,
      provider: "mock",
      commitChanges: false,
      log: () => {},
    });
    expect(idempotent.processedCommits).toBe(0);
    expect(idempotent.translatedUnits).toBe(0);
    expect(idempotent.hasRemaining).toBe(false);
  }, 15_000);
});
