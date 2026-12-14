import { describe, expect, it } from "bun:test";
import {
  DEMO_SEARCH_ENTRIES as entries,
  DEMO_TOOLS_CATALOG as catalog,
  DEMO_TOOLS_INST_DETAILS as details,
} from "../src/demoData";
import {
  formatManualAnchorHref,
  manualAnchorTargetVersion,
  resolveAnchorNavigationVersion,
} from "../src/lib/anchors";
import { formatHash, parseHash, referenceRoute, resolveLegacyRoute, type Route } from "../src/lib/route";
import {
  findInstruction,
  findRegister,
  manualAnchorFallbackLink,
  manualEntry,
  manualSourceHref,
  primaryText,
  resolveArchitecture,
  withArchitecture,
} from "../src/lib/reference";
import { descriptionPreview } from "../src/components/reference/Prose";
import { referenceMatches } from "../src/lib/referenceSearch";
import { buildSymbolIndex, resolveInlineSymbol, symbolRoute } from "../src/lib/referenceSymbols";
import { extractCsrFields, summarizeAdocTooltip } from "../src/lib/tools/csrCodec";
import { decodeInstruction, instructionExample, packVariableIntoWord } from "../src/lib/tools/instCodec";
import type { AnchorTarget, SearchEntry, SiteVolume, ToolsCatalogInst } from "../src/types";

describe("interactive reference navigation", () => {
  it("keeps manual origin and architecture across entries without carrying over local state", () => {
    const field = parseHash("#/reference/registers/mstatus?v=20250112&at=field-mie&val=0x8&march=rv64gc");
    expect(field).toMatchObject({ section: "registers", entry: "mstatus", at: "field-mie", val: "0x8" });
    const instruction = referenceRoute(field, "instructions", "ld@rv64");
    expect(formatHash(instruction)).toBe("#/reference/instructions/ld%40rv64?v=20250112&march=rv64gc");
    expect(parseHash(formatHash(instruction))).toMatchObject(instruction);
    expect(formatHash(withArchitecture(field, { target: "RVA23U64" })))
      .toBe("#/reference/registers/mstatus?v=20250112&val=0x8&target=RVA23U64");
  });

  it("round-trips encoded path segments, filters, empty drafts and profile comparisons", () => {
    const routes: Route[] = [
      { page: "reference", section: "instructions", entry: "test/a+b", q: "addi a0, a1, -16", xlen: "32" },
      { page: "reference", section: "registers", ext: "Sm", filter: "csr", target: "RVA23U64" },
      { page: "reference", section: "configuration", march: "rv64gc", q: "", profile: "P1,P2", at: "matrix" },
      { page: "rules", vol: "priv", ch: "machine", q: "mstatus", v: "old" },
    ];
    for (const route of routes) expect(parseHash(formatHash(route))).toMatchObject(route);
    expect(formatHash(parseHash("#/reference/constructor/test?cmp=bad"))).toBe("#/reference");
    expect(formatHash(withArchitecture(routes[2], { xlen: "64" }))).toBe("#/reference/configuration?xlen=64&profile=P1%2CP2");
  });

  it("preserves old tool links, including register values and checklist filters", () => {
    const links = [
      ["#/tools", "#/reference"],
      ["#/tools/inst?q=0xff058513&xlen=32", "#/reference/instructions?q=0xff058513&xlen=32"],
      ["#/tools/csr?reg=mstatus&val=0x8&xlen=64", "#/reference/registers/mstatus?val=0x8&xlen=64"],
      ["#/tools/isa?march=rv64gc&profile=RVA23U64", "#/reference/configuration?march=rv64gc&profile=RVA23U64"],
      ["#/tools/normative?q=isa&vol=priv&ch=machine", "#/rules?q=isa&vol=priv&ch=machine"],
    ];
    for (const [old, current] of links) expect(formatHash(resolveLegacyRoute(parseHash(old)))).toBe(current);
  });
});

describe("architecture scope", () => {
  it("keeps all entries without a scope and distinguishes explicit variants from lookups", () => {
    const variants: ToolsCatalogInst[] = ([32, 64] as const).map((xlen) => ({
      ...catalog.instructions[0], name: "ld", id: "ld@rv" + xlen, xlen,
    }));
    const data = { ...catalog, instructions: [...catalog.instructions, ...variants] };
    expect(resolveArchitecture(data, {}).instructions).toHaveLength(data.instructions.length);
    const rv32 = resolveArchitecture(data, { xlen: "32" });
    expect(rv32.width).toBe(32);
    expect(rv32.includesInst(variants[0])).toBeTrue();
    expect(rv32.includesInst(variants[1])).toBeFalse();
    expect(findInstruction(data, "LD", 64)).toEqual(variants[1]);
    expect(findInstruction(data, "ld@rv32", 64)).toEqual(variants[0]);
    expect(findRegister(data, "0x300")?.id).toBe("mstatus");
  });

  it("orders the directory by ISA groups without changing the underlying catalog", () => {
    const names = ["U", "Smepmp", "Shgatpa", "Sstc", "S", "Zve32x", "Ztso", "Sv39", "Xfoo",
      "Zifencei", "Zicsr", "Zba", "Zaamo", "Q", "C", "D", "A", "B", "F", "H", "I", "M", "V"];
    const data = { ...catalog, extensions: names.map((name) => ({ ...catalog.extensions[0], name })) };
    expect(resolveArchitecture(data, {}).extensions.map((e) => e.name)).toEqual([
      "I", "M", "A", "F", "D", "Q", "C", "B", "V", "H", "Zicsr", "Zifencei", "Zaamo", "Zba", "Ztso",
      "Zve32x", "Sstc", "Sv39", "Shgatpa", "Smepmp", "Xfoo", "S", "U",
    ]);
    expect(data.extensions.map((e) => e.name)).toEqual(names);
  });

  it("applies extension dependencies to both explicit strings and Profile mandatory sets", () => {
    const base = resolveArchitecture(catalog, { march: "rv64i" });
    expect(base.instructions.map((i) => i.name)).not.toContain("c.addi");
    const compressed = resolveArchitecture(catalog, { march: "rv32imac" });
    const profile = resolveArchitecture(catalog, { target: "RVA23U64" });
    for (const scope of [compressed, profile]) {
      expect(scope.includesExt("Zca")).toBeTrue();
      expect(scope.instructions.map((i) => i.name)).toContain("c.addi");
      expect(scope.includesReg(catalog.csrs.find((c) => c.name === "mstatus")!)).toBeFalse();
    }
    expect(profile.width).toBe(64);
    expect(compressed.width).toBe(32);
  });

  it("reports a broken shared configuration and keeps a usable directory", () => {
    for (const selection of [{ march: "invalid" }, { target: "absent" }]) {
      const scope = resolveArchitecture(catalog, selection);
      expect(scope.error).toBeTruthy();
      expect(scope.instructions).toEqual(catalog.instructions);
    }
  });
});

describe("document lookup and encoding", () => {
  it("opens the matching entry from global search and keeps the example reproducible", () => {
    const from: Route = { page: "reference", section: "registers", val: "0xff", xlen: "32" };
    for (const q of ["addi a0, a1, -16", "0xff058513"]) {
      const [hit] = referenceMatches(q, catalog, from, details, 32);
      expect(hit.route).toMatchObject({ page: "reference", section: "instructions", entry: "addi", xlen: "32", q });
      expect(hit.route.val).toBeUndefined();
    }
    expect(referenceMatches("mstatus.MIE", catalog, from)[0].route)
      .toMatchObject({ section: "registers", entry: "mstatus", at: "field-mie" });
    expect(referenceMatches("0x300", catalog, from)[0].route.entry).toBe("mstatus");
    expect(referenceMatches("Zic", catalog, from)[0].route.entry).toBe("Zicsr");
    expect(referenceMatches("RVA23", catalog, from)[0].route.entry).toBe("RVA23U64");
  });

  it("round-trips every example and edits only the selected operand", () => {
    for (const inst of catalog.instructions) {
      const word = instructionExample(inst, details.instructions[inst.id]);
      const decoded = decodeInstruction(word, catalog, details, { width: inst.length, preferId: inst.id });
      expect(decoded.ok && decoded.decoded.inst.id).toBe(inst.id);
    }
    const inst = findInstruction(catalog, "addi", 64)!;
    const initial = instructionExample(inst, details.instructions.addi);
    expect(initial).toBe(0xff058513);
    const imm = details.instructions.addi.variables.find((v) => v.name === "imm")!;
    expect(packVariableIntoWord(initial, imm, 1)).toBe(0x00158513);
    expect(packVariableIntoWord(initial, imm, -1)).toBe(0xfff58513);
  });

  it("retains a register example across field links, but clears it when following an instruction", () => {
    const symbols = buildSymbolIndex(catalog);
    const from = parseHash("#/reference/registers/mstatus?val=0x8&march=rv64gc");
    const field = resolveInlineSymbol("mstatus.MPIE", symbols)!;
    expect(formatHash(symbolRoute(from, field))).toBe("#/reference/registers/mstatus?at=field-mpie&val=0x8&march=rv64gc");
    expect(formatHash(symbolRoute(from, resolveInlineSymbol("mret", symbols)!)))
      .toBe("#/reference/instructions/mret?march=rv64gc");
    expect(formatHash(symbolRoute(from, resolveInlineSymbol("mcause", symbols)!)))
      .toBe("#/reference/registers/mcause?march=rv64gc");
  });

  it("preserves the current document when another encoding overlaps", () => {
    const addi = findInstruction(catalog, "addi", 64)!;
    const alternative = { ...addi, id: "also-addi", name: "also-addi" };
    const data = { ...catalog, instructions: [addi, alternative] };
    const defs = { ...details, instructions: { ...details.instructions, [alternative.id]: details.instructions.addi } };
    const decoded = decodeInstruction(0xff058513, data, defs, { preferId: alternative.id });
    expect(decoded.ok && decoded.decoded.inst.id).toBe(alternative.id);
    expect(decoded.ok && decoded.decoded.alternatives.map((alt) => alt.id)).toContain(addi.id);
  });

  it("links a verified manual paragraph, never an ordinary English word in the same chapter", () => {
    const anchor = catalog.instructions[0].manual_anchor!;
    expect(manualEntry(entries, "instructions", "ADDI", anchor)).toMatchObject({
      entry: { kind: "paragraph" }, via: "anchor",
    });
    const ordinary: SearchEntry = {
      ...entries[1], anchor_id: undefined, extra_anchors: [], en: "Integer and floating point.",
    };
    const shared = { ...ordinary, section_id: "arith", extra_anchors: ["norm:and_or_xor_op"] };
    expect(manualEntry([ordinary], "instructions", "AND", anchor)).toBeUndefined();
    expect(manualEntry([ordinary, shared], "instructions", "AND", anchor)?.entry).toBe(shared);
    const renamed = { ...ordinary, extra_anchors: ["norm:mstatus_sz_acc"] };
    expect(manualEntry([renamed], "registers", "mstatus")?.entry).toBe(renamed);
    const ld = { ...ordinary, extra_anchors: ["norm:ld_op_rv64i"] };
    expect(manualEntry([ld], "instructions", "LD", undefined, 64)?.entry).toBe(ld);
    expect(manualEntry([ld], "instructions", "LD", undefined, 32)).toBeUndefined();
  });

  it("prefers the matching XLEN even when a namesake in another chapter appears first", () => {
    const c64 = { ...entries[1], anchor_id: undefined, extra_anchors: ["norm:c-ld_op"] };
    const c32 = { ...c64, anchor_id: "norm:Zilsd_c-ld_op", extra_anchors: [], chapter_id: "sec:zilsd" };
    expect(manualEntry([c64, c32], "instructions", "C.LD", undefined, 32)?.entry).toBe(c32);
    expect(manualEntry([c32, c64], "instructions", "C.LD", undefined, 64)?.entry).toBe(c64);
    expect(manualEntry([c64], "instructions", "C.LD", undefined, 32)).toBeUndefined();
    const am32 = { ...c32, anchor_id: "norm:Zacas_rv32_amocas-d_op" };
    const am64 = { ...c32, anchor_id: "norm:Zacas_rv64_amocas-d_op" };
    expect(manualEntry([am32, am64], "instructions", "AMOCAS.D", undefined, 64)?.entry).toBe(am64);
    const lw = { ...c32, anchor_id: "norm:lw_op" };
    const lw64 = { ...c32, anchor_id: "norm:lw_op_rv64i" };
    expect(manualEntry([lw, lw64], "instructions", "LW", undefined, 64)?.entry).toBe(lw64);
    expect(manualEntry([lw, lw64], "instructions", "LW", undefined, 32)?.entry).toBe(lw);
  });

  it("labels a unique title match and never trusts stale or ambiguous manual anchors", () => {
    const stale = { volume_id: "unpriv", chapter_id: "zi", anchor_id: "ext:m" } as const;
    const heading: SearchEntry = {
      ...entries[0], section_id: "mstandard", chapter_id: "mstandard", anchor_id: "mstandard",
      en: '"M" Extension for Integer Multiplication and Division, Version 2.0',
    };
    expect(manualEntry([heading], "extensions", "M", stale)).toEqual({ entry: heading, via: "title" });
    expect(manualSourceHref(heading, "20260120")).toBe("#/unpriv/mstandard?v=20260120");
    const addi = { ...entries[1], unit_id: "8d39a549834b23", anchor_id: undefined, extra_anchors: ["norm:addi_op"] };
    expect(manualSourceHref(addi, "20260120")).toBe("#/unpriv/rv32i?v=20260120&at=u-8d39a549834b");
    expect(manualEntry([heading], "extensions", "M", { ...stale, chapter_id: "mstandard", anchor_id: "mstandard" })?.via)
      .toBe("anchor");
    expect(manualEntry([heading, { ...heading, chapter_id: "other" }], "extensions", "M", stale)).toBeUndefined();
    expect(manualEntry(entries, "extensions", "M", stale)).toBeUndefined();
    expect(manualEntry([{ ...heading, kind: "paragraph" }], "extensions", "M", stale)).toBeUndefined();
    expect(manualAnchorFallbackLink(stale, "20260120", "zh", entries)).toBeUndefined();
  });

  it("resolves cross-snapshot manual_anchor links and in-manual cross-reference versions without hitting missing chapters", () => {
    const profileAnchor: AnchorTarget = {
      volume_id: "profiles",
      chapter_id: "rva23",
      anchor_id: "_rva23u64_profile",
      snapshot_ref: "3142f66f",
    };
    const debugAnchor: AnchorTarget = {
      volume_id: "debug",
      chapter_id: "chap:debug",
      anchor_id: "csr-dcsr",
      snapshot_ref: "3142f66f",
    };
    const frmAnchor: AnchorTarget = {
      volume_id: "unpriv",
      chapter_id: "zf",
      section_id: "sec:fcsr",
      anchor_id: "frm-csr",
      snapshot_ref: "3142f66f",
    };
    const defaultAnchor: AnchorTarget = {
      volume_id: "unpriv",
      chapter_id: "rv32i",
      anchor_id: "sec-intro",
    };

    expect(manualAnchorTargetVersion(profileAnchor, "20260120")).toBe("3142f66f");
    expect(manualAnchorTargetVersion(defaultAnchor, "20260120")).toBe("20260120");
    expect(formatManualAnchorHref(frmAnchor, "20260120")).toBe("#/unpriv/zf?v=3142f66f&at=frm-csr");
    expect(formatManualAnchorHref(defaultAnchor, "20260120")).toBe("#/unpriv/rv32i?v=20260120&at=sec-intro");

    const profFallback = manualAnchorFallbackLink(profileAnchor, "20260120", "zh", entries)!;
    expect(profFallback).toMatchObject({
      href: "#/profiles/rva23?v=3142f66f&at=_rva23u64_profile",
      targetVersion: "3142f66f",
      label: "3142f66f · 配置集 · rva23",
      isCrossSnapshot: true,
    });

    const debugFallback = manualAnchorFallbackLink(debugAnchor, "20260120", "en", entries)!;
    expect(debugFallback).toMatchObject({
      href: "#/debug/chap:debug?v=3142f66f&at=csr-dcsr",
      targetVersion: "3142f66f",
      label: "3142f66f · Debug and Trace · chap:debug",
      isCrossSnapshot: true,
    });

    const defaultFallback = manualAnchorFallbackLink(defaultAnchor, "20260120", "zh", entries)!;
    expect(defaultFallback.href).toBe("#/unpriv/rv32i?v=20260120&at=sec-intro");
    expect(defaultFallback.isCrossSnapshot).toBeFalse();

    const defaultVolumes: SiteVolume[] = [
      {
        id: "unpriv",
        title_en: "Unpriv",
        title_zh: "非特权",
        chapters: [{ id: "rv32i", sectname: "chapter", sectnum: "2", title_en: "RV32I", title_zh: "RV32I", struct_hash: "s1", pack_hash: "p1" }],
      },
    ];
    // Cross-volume xref from default snapshot into draft-only `profiles/rva23` switches `?v=` to `3142f66f`
    expect(
      resolveAnchorNavigationVersion(
        { volume: "profiles", chapter: "rva23", snapshotRef: "3142f66f" },
        undefined,
        defaultVolumes,
      ),
    ).toBe("3142f66f");
    // Same-snapshot xref keeps current `?v=`
    expect(
      resolveAnchorNavigationVersion(
        { volume: "unpriv", chapter: "rv32i" },
        "20260120",
        defaultVolumes,
      ),
    ).toBe("20260120");
    // Historical snapshot lacking a default-only chapter switches cleanly to default (`undefined`)
    expect(
      resolveAnchorNavigationVersion(
        { volume: "priv", chapter: "machine" },
        "20240411",
        defaultVolumes,
      ),
    ).toBeUndefined();
  });

  it("strips raw AsciiDoc !=== tables and metadata from BitRuler CSR segment tooltips", () => {
    const frmDesc = [
      "Rounding modes are encoded as follows:",
      "",
      "[[rm]]",
      ".Rounding mode encoding.",
      '[%autowidth,float="center",align="center",cols="^,^,<",options="header"]',
      "!===",
      "!Rounding Mode |Mnemonic |Meaning",
      "!000 !RNE !Round to Nearest, ties to Even",
      "!010 !RDN !Round Down (towards latexmath:[$-\\infty$])",
      "!===",
    ].join("\n");

    expect(summarizeAdocTooltip(frmDesc)).toBe("Rounding modes are encoded as follows:");

    const state = extractCsrFields(
      0b010n,
      64,
      {
        id: "frm",
        name: "frm",
        description: "Floating-point dynamic rounding mode.",
        fields: [
          {
            name: "ROUNDINGMODE",
            long_name: "Rounding Mode",
            location_rv32: "2-0",
            location_rv64: "2-0",
            type: "RW",
            description: frmDesc,
          },
        ],
      },
      { length: 32, writable: true },
    );
    expect(state.segments[0].description).toBe(
      "Rounding Mode — 可读可写 (RW) — Rounding modes are encoded as follows:",
    );
    expect(state.segments[0].description).not.toContain("!===");
    expect(state.segments[0].description).not.toContain("[[rm]]");
  });

  it("selects localized UDB titles, previews, and global search matches by ReadingLang", () => {
    expect(primaryText("English", "中文", "zh")).toBe("中文");
    expect(primaryText("English", "中文", "parallel")).toBe("中文");
    expect(primaryText("English", "中文", "interleave")).toBe("中文");
    expect(primaryText("English", "中文", "en")).toBe("English");
    expect(primaryText("EnglishOnly", undefined, "zh")).toBe("EnglishOnly");

    const paramItem = {
      description: "Powers up hart clock.",
      description_zh: "开启硬件线程时钟。",
    };
    expect(descriptionPreview(paramItem, "zh")).toBe("开启硬件线程时钟。");
    expect(descriptionPreview(paramItem, "en")).toBe("Powers up hart clock.");

    const from: Route = { page: "reference", section: "instructions" };
    const zhHits = referenceMatches("机器状态", catalog, from, details, 64, "zh");
    expect(zhHits.some((h) => h.name === "mstatus" && h.summary === "机器状态寄存器")).toBe(true);

    const enHits = referenceMatches("机器状态", catalog, from, details, 64, "en");
    expect(enHits.some((h) => h.name === "mstatus" && h.summary === "Machine Status")).toBe(true);

    const exactZh = referenceMatches("addi", catalog, from, details, 64, "zh");
    expect(exactZh[0]?.summary).toBe("加立即数");
    const exactEn = referenceMatches("addi", catalog, from, details, 64, "en");
    expect(exactEn[0]?.summary).toBe("Add immediate");
  });
});
