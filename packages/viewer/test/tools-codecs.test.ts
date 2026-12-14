import { describe, expect, test } from "bun:test";
import type {
  ToolsCatalog,
  ToolsCsrDetail,
  ToolsInstDetails,
  ToolsNormativeRule,
  ToolsParam,
} from "@riscv-cn/schema";
import {
  buildProfileMatrix,
  compareIsaWithProfile,
  decodeInstruction,
  decodeTrapCause,
  detectInstInput,
  encodeAssembly,
  escapeCsvCell,
  evaluateRequirementExpr,
  exportNormativeCsv,
  exportNormativeMarkdown,
  exportParamsCsv,
  exportParamsMarkdown,
  extractCsrFields,
  filterNormativeRules,
  filterParams,
  formatHexBigInt,
  formatRequirementExpr,
  generateCsrSnippets,
  parseBitLocation,
  parseHexBigInt,
  parseIsaString,
  parseRegister,
  setCsrFieldValue,
  toggleCsrBit,
} from "../src/lib/tools";
import {
  extractBitsString,
  sliceSegmentsForRow,
  type BitSegment,
} from "../src/components/tools/BitRuler";

// ============================================================================
// Deterministic Test Fixtures (conforming strictly to @riscv-cn/schema)
// ============================================================================

function patternToMatchMask(pattern: string): { match: number; mask: number } {
  let match = 0;
  let mask = 0;
  for (let i = 0; i < pattern.length; i++) {
    match = (match << 1) >>> 0;
    mask = (mask << 1) >>> 0;
    const ch = pattern[i];
    if (ch === "1") {
      match = (match | 1) >>> 0;
      mask = (mask | 1) >>> 0;
    } else if (ch === "0") {
      mask = (mask | 1) >>> 0;
    }
  }
  return { match, mask };
}

function makeInst(
  spec: Omit<ToolsCatalog["instructions"][number], "match" | "mask">,
): ToolsCatalog["instructions"][number] {
  const { match, mask } = patternToMatchMask(spec.pattern);
  return { ...spec, match, mask };
}

const TEST_CATALOG: ToolsCatalog = {
  meta: {
    generated_at: "2026-12-13T00:00:00Z",
    source_mode: "fixture",
    udb_ref: "fixture-v1",
    debug_spec_ref: "fixture-v1",
    counts: {
      instructions: 13,
      csrs: 3,
      debug_regs: 1,
      extensions: 14,
      profiles: 2,
      trap_causes: 4,
      normative_rules: 3,
      params: 2,
    },
  },
  instructions: [
    makeInst({
      id: "addi",
      name: "addi",
      long_name: "Add Immediate",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-----------------000-----0010011",
      assembly: "xd, xs1, imm",
      variables: ["imm", "xs1", "xd"],
    }),
    makeInst({
      id: "lw",
      name: "lw",
      long_name: "Load Word",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-----------------010-----0000011",
      assembly: "xd, imm(xs1)",
      variables: ["imm", "xs1", "xd"],
    }),
    makeInst({
      id: "beq",
      name: "beq",
      long_name: "Branch Equal",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-----------------000-----1100011",
      assembly: "xs1, xs2, imm",
      variables: ["imm", "xs2", "xs1"],
    }),
    makeInst({
      id: "jal",
      name: "jal",
      long_name: "Jump and Link",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-------------------------1101111",
      assembly: "xd, imm",
      variables: ["imm", "xd"],
    }),
    makeInst({
      id: "jalr",
      name: "jalr",
      long_name: "Jump and Link Register",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-----------------000-----1100111",
      assembly: "xd, imm(xs1)",
      variables: ["imm", "xs1", "xd"],
    }),
    makeInst({
      id: "lui",
      name: "lui",
      long_name: "Load Upper Immediate",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "-------------------------0110111",
      assembly: "xd, imm",
      variables: ["imm", "xd"],
    }),
    makeInst({
      id: "mret",
      name: "mret",
      long_name: "Machine-mode Exception Return",
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      length: 32,
      pattern: "00110000001000000000000001110011",
      assembly: "",
      variables: [],
    }),
    makeInst({
      id: "csrrs",
      name: "csrrs",
      long_name: "Atomic Read and Set Bits in CSR",
      exts: ["Zicsr"],
      defined_by: { kind: "ext", name: "Zicsr" },
      length: 32,
      pattern: "-----------------010-----1110011",
      assembly: "xd, csr, xs1",
      variables: ["csr", "xs1", "xd"],
    }),
    makeInst({
      id: "c.nop",
      name: "c.nop",
      long_name: "Compressed No Operation",
      exts: ["Zca"],
      defined_by: { kind: "ext", name: "Zca" },
      length: 16,
      pattern: "0000000000000001",
      assembly: "",
      variables: [],
    }),
    makeInst({
      id: "c.addi",
      name: "c.addi",
      long_name: "Compressed Add Immediate",
      exts: ["Zca"],
      defined_by: { kind: "ext", name: "Zca" },
      length: 16,
      pattern: "000-----------01",
      assembly: "xd, imm",
      variables: ["imm", "xd"],
    }),
    makeInst({
      id: "c.li",
      name: "c.li",
      long_name: "Compressed Load Immediate",
      exts: ["Zca"],
      defined_by: { kind: "ext", name: "Zca" },
      length: 16,
      pattern: "010-----------01",
      assembly: "xd, imm",
      variables: ["imm", "xd"],
    }),
    makeInst({
      id: "c.lw",
      name: "c.lw",
      long_name: "Compressed Load Word",
      exts: ["Zca"],
      defined_by: { kind: "ext", name: "Zca" },
      length: 16,
      pattern: "010-----------00",
      assembly: "xd', imm(xs1')",
      variables: ["imm", "xs1_p", "xd_p"],
    }),
    makeInst({
      id: "rev8@rv32",
      name: "rev8",
      long_name: "Byte-reverse Register (RV32)",
      exts: ["Zbb"],
      defined_by: {
        kind: "allOf",
        items: [
          { kind: "ext", name: "Zbb" },
          { kind: "xlen", xlen: 32 },
        ],
      },
      xlen: 32,
      length: 32,
      pattern: "011010011000-----101-----0010011",
      assembly: "xd, xs1",
      variables: ["xs1", "xd"],
    }),
    makeInst({
      id: "rev8@rv64",
      name: "rev8",
      long_name: "Byte-reverse Register (RV64)",
      exts: ["Zbb"],
      defined_by: {
        kind: "allOf",
        items: [
          { kind: "ext", name: "Zbb" },
          { kind: "xlen", xlen: 64 },
        ],
      },
      xlen: 64,
      length: 32,
      pattern: "011010111000-----101-----0010011",
      assembly: "xd, xs1",
      variables: ["xs1", "xd"],
    }),
  ],
  csrs: [
    {
      id: "mstatus",
      name: "mstatus",
      long_name: "Machine Status Register",
      address: 0x300,
      address_hex: "0x300",
      kind: "csr",
      priv_mode: "M",
      length: "MXLEN",
      writable: true,
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      field_count: 5,
    },
    {
      id: "satp",
      name: "satp",
      long_name: "Supervisor Address Translation and Protection",
      address: 0x180,
      address_hex: "0x180",
      kind: "csr",
      priv_mode: "S",
      length: "SXLEN",
      writable: true,
      exts: ["S"],
      defined_by: { kind: "ext", name: "S" },
      field_count: 3,
    },
    {
      id: "mcause",
      name: "mcause",
      long_name: "Machine Trap Cause",
      address: 0x342,
      address_hex: "0x342",
      kind: "csr",
      priv_mode: "M",
      length: "MXLEN",
      writable: true,
      exts: ["I"],
      defined_by: { kind: "ext", name: "I" },
      field_count: 2,
    },
    {
      id: "debug_dm:dmcontrol",
      name: "dmcontrol",
      long_name: "Debug Module Control",
      address: 0x10,
      address_hex: "0x10",
      kind: "debug_dm",
      priv_mode: "DM",
      length: 32,
      writable: true,
      exts: ["Sdext"],
      defined_by: { kind: "ext", name: "Sdext" },
      field_count: 2,
    },
  ],
  extensions: [
    { name: "I", long_name: "Base Integer ISA", type: "unprivileged", description: "", state: "ratified", version: "2.1", versions: [], implies: [], conflicts: ["E"] },
    { name: "E", long_name: "Embedded Base ISA", type: "unprivileged", description: "", state: "ratified", version: "2.0", versions: [], implies: [], conflicts: ["I"] },
    { name: "M", long_name: "Integer Multiply/Divide", type: "unprivileged", description: "", state: "ratified", version: "2.0", versions: [], implies: ["Zmmul"], conflicts: [] },
    { name: "A", long_name: "Atomic Instructions", type: "unprivileged", description: "", state: "ratified", version: "2.1", versions: [], implies: ["Zalrsc", "Zaamo"], conflicts: [] },
    { name: "F", long_name: "Single-Precision FP", type: "unprivileged", description: "", state: "ratified", version: "2.2", versions: [], implies: ["Zicsr"], conflicts: ["Zfinx"] },
    { name: "D", long_name: "Double-Precision FP", type: "unprivileged", description: "", state: "ratified", version: "2.2", versions: [], implies: ["F"], conflicts: [] },
    { name: "C", long_name: "Compressed Instructions", type: "unprivileged", description: "", state: "ratified", version: "2.0", versions: [], implies: ["Zca"], conflicts: [] },
    { name: "B", long_name: "Bit Manipulation", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: ["Zba", "Zbb", "Zbs"], conflicts: [] },
    { name: "Zicsr", long_name: "CSR Instructions", type: "unprivileged", description: "", state: "ratified", version: "2.0", versions: [], implies: [], conflicts: [] },
    { name: "Zifencei", long_name: "Instruction-Fetch Fence", type: "unprivileged", description: "", state: "ratified", version: "2.0", versions: [], implies: [], conflicts: [] },
    { name: "Zca", long_name: "Compressed Base", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: [], conflicts: [] },
    {
      name: "Zcf",
      long_name: "Compressed Single-Precision FP",
      type: "unprivileged",
      description: "",
      state: "ratified",
      version: "1.0",
      versions: [],
      requirements: {
        kind: "allOf",
        items: [
          { kind: "ext", name: "Zca" },
          { kind: "ext", name: "F" },
          { kind: "xlen", xlen: 32 },
        ],
      },
      implies: ["Zca", "F"],
      conflicts: [],
    },
    { name: "Zcd", long_name: "Compressed Double-Precision FP", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: ["Zca", "D"], conflicts: ["Zcmp"] },
    { name: "Zba", long_name: "Address Generation", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: [], conflicts: [] },
    { name: "Zbb", long_name: "Basic Bit-Manipulation", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: [], conflicts: [] },
    { name: "Zbs", long_name: "Single-Bit Instructions", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: [], conflicts: [] },
    { name: "Zfinx", long_name: "FP in Integer Registers", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: ["Zicsr"], conflicts: ["F"] },
    { name: "V", long_name: "Vector Extension", type: "unprivileged", description: "", state: "ratified", version: "1.0", versions: [], implies: [], conflicts: [] },
    { name: "S", long_name: "Supervisor Mode", type: "privileged", description: "", state: "ratified", version: "1.12", versions: [], implies: ["Zicsr"], conflicts: [] },
  ],
  profiles: [
    {
      name: "RVA22U64",
      long_name: "RVA22U64 Application Profile",
      release: "RVA22",
      base: 64,
      mode: "U",
      extensions: [
        { name: "I", presence: "mandatory" },
        { name: "M", presence: "mandatory" },
        { name: "A", presence: "mandatory" },
        { name: "F", presence: "mandatory" },
        { name: "D", presence: "mandatory" },
        { name: "C", presence: "mandatory" },
        { name: "Zba", presence: "mandatory" },
        { name: "Zbb", presence: "mandatory" },
        { name: "Zbs", presence: "mandatory" },
        { name: "V", presence: "optional" },
      ],
    },
    {
      name: "RVA23U64",
      long_name: "RVA23U64 Application Profile",
      release: "RVA23",
      base: 64,
      mode: "U",
      extensions: [
        { name: "I", presence: "mandatory" },
        { name: "M", presence: "mandatory" },
        { name: "A", presence: "mandatory" },
        { name: "F", presence: "mandatory" },
        { name: "D", presence: "mandatory" },
        { name: "C", presence: "mandatory" },
        { name: "B", presence: "mandatory" },
        { name: "V", presence: "mandatory" },
      ],
    },
  ],
  trap_causes: [
    { code: 7, interrupt: true, name: "Machine timer interrupt", label_en: "Machine timer interrupt", label_zh: "机器模式定时器中断", exts: ["I"] },
    { code: 9, interrupt: true, name: "Supervisor external interrupt", label_en: "Supervisor external interrupt", label_zh: "监管者外部中断", exts: ["S"] },
    { code: 2, interrupt: false, name: "Illegal instruction", label_en: "Illegal instruction", label_zh: "非法指令", exts: ["I"] },
    { code: 13, interrupt: false, name: "Load page fault", label_en: "Load page fault", label_zh: "加载缺页异常", exts: ["S"] },
  ],
};

const TEST_INST_DETAILS: ToolsInstDetails = {
  instructions: {
    addi: {
      id: "addi",
      name: "addi",
      description: "Adds sign-extended 12-bit immediate to xs1.",
      variables: [
        { name: "imm", location: "31-20", sign_extend: true },
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
    lw: {
      id: "lw",
      name: "lw",
      description: "Loads a 32-bit value from memory into xd.",
      variables: [
        { name: "imm", location: "31-20", sign_extend: true },
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
    beq: {
      id: "beq",
      name: "beq",
      description: "Branch if xs1 == xs2.",
      variables: [
        { name: "imm", location: "31|7|30-25|11-8", left_shift: 1, sign_extend: true },
        { name: "xs2", location: "24-20" },
        { name: "xs1", location: "19-15" },
      ],
    },
    jal: {
      id: "jal",
      name: "jal",
      description: "Jump and link.",
      variables: [
        { name: "imm", location: "31|19-12|20|30-21", left_shift: 1, sign_extend: true },
        { name: "xd", location: "11-7" },
      ],
    },
    jalr: {
      id: "jalr",
      name: "jalr",
      description: "Jump and link register.",
      variables: [
        { name: "imm", location: "31-20", sign_extend: true },
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
    lui: {
      id: "lui",
      name: "lui",
      description: "Load upper immediate.",
      variables: [
        { name: "imm", location: "31-12", left_shift: 12, sign_extend: true },
        { name: "xd", location: "11-7" },
      ],
    },
    mret: {
      id: "mret",
      name: "mret",
      description: "Return from M-mode trap.",
      variables: [],
    },
    csrrs: {
      id: "csrrs",
      name: "csrrs",
      description: "Read and set bits in CSR.",
      variables: [
        { name: "csr", location: "31-20" },
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
    "c.nop": {
      id: "c.nop",
      name: "c.nop",
      description: "Compressed NOP.",
      variables: [],
    },
    "c.addi": {
      id: "c.addi",
      name: "c.addi",
      description: "Compressed add immediate.",
      variables: [
        { name: "imm", location: "12|6-2", sign_extend: true, not: [0] },
        { name: "xd", location: "11-7", not: [0] },
      ],
    },
    "c.li": {
      id: "c.li",
      name: "c.li",
      description: "Compressed load immediate.",
      variables: [
        { name: "imm", location: "12|6-2", sign_extend: true },
        { name: "xd", location: "11-7", not: [0] },
      ],
    },
    "c.lw": {
      id: "c.lw",
      name: "c.lw",
      description: "Compressed load word.",
      variables: [
        { name: "imm", location: "5|12-10|6", left_shift: 2 },
        { name: "xs1_p", location: "9-7" },
        { name: "xd_p", location: "4-2" },
      ],
    },
    "rev8@rv32": {
      id: "rev8@rv32",
      name: "rev8",
      description: "Byte-reverse 32-bit register.",
      variables: [
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
    "rev8@rv64": {
      id: "rev8@rv64",
      name: "rev8",
      description: "Byte-reverse 64-bit register.",
      variables: [
        { name: "xs1", location: "19-15" },
        { name: "xd", location: "11-7" },
      ],
    },
  },
};

const MSTATUS_DETAIL: ToolsCsrDetail = {
  id: "mstatus",
  name: "mstatus",
  description: "Machine status register",
  fields: [
    { name: "SD", location_rv32: "31", location_rv64: "63", type: "RO", description: "State Dirty summary" },
    { name: "SXL", location_rv64: "35-34", type: "WARL", description: "Supervisor XLEN" },
    { name: "UXL", location_rv64: "33-32", type: "WARL", description: "User XLEN" },
    {
      name: "MPP",
      location_rv32: "12-11",
      location_rv64: "12-11",
      type: "WARL",
      values: [
        { value: "0", name: "U", description: "User mode" },
        { value: "1", name: "S", description: "Supervisor mode" },
        { value: "3", name: "M", description: "Machine mode" },
      ],
    },
    { name: "MIE", location_rv32: "3", location_rv64: "3", type: "RW", description: "Machine Interrupt Enable" },
  ],
};

const SATP_DETAIL: ToolsCsrDetail = {
  id: "satp",
  name: "satp",
  description: "Supervisor address translation and protection",
  fields: [
    {
      name: "MODE",
      location_rv32: "31",
      location_rv64: "63-60",
      type: "WARL",
      values: [
        { value: "0", name: "Bare", description: "No translation" },
        { value: "8", name: "Sv39", description: "Page-based 39-bit virtual addressing" },
        { value: "9", name: "Sv48", description: "Page-based 48-bit virtual addressing" },
      ],
    },
    { name: "ASID", location_rv32: "30-22", location_rv64: "59-44", type: "WARL" },
    { name: "PPN", location_rv32: "21-0", location_rv64: "43-0", type: "WARL" },
  ],
};

// ============================================================================
// 1. Instruction Codec Tests
// ============================================================================

describe("instCodec: input detection & bit location parser", () => {
  test("detectInstInput distinguishes hex/binary words, assembly, and search queries", () => {
    expect(detectInstInput("")).toEqual({ kind: "empty" });

    const mret = detectInstInput("0x30200073");
    expect(mret).toEqual({
      kind: "word",
      word: 0x30200073,
      width: 32,
      format: "hex",
      normalized: "0x30200073",
    });

    const compressed = detectInstInput("0x4501");
    expect(compressed).toEqual({
      kind: "word",
      word: 0x4501,
      width: 16,
      format: "hex",
      normalized: "0x4501",
    });

    const bin16 = detectInstInput("0b0000_0000_0000_0001");
    expect(bin16).toEqual({
      kind: "word",
      word: 0x0001,
      width: 16,
      format: "bin",
      normalized: "0x0001",
    });

    const bareHex = detectInstInput("30200073");
    expect(bareHex.kind).toBe("word");

    expect(detectInstInput("addi a0, a1, -16")).toEqual({
      kind: "assembly",
      mnemonic: "addi",
      operandsRaw: "a0, a1, -16",
      normalized: "addi a0, a1, -16",
    });
    expect(detectInstInput("lw x1, 8(sp)").kind).toBe("assembly");
    expect(detectInstInput("beq t0, t1, 16").kind).toBe("assembly");

    // Plain single-token mnemonic or Chinese query routes to search
    expect(detectInstInput("addi")).toEqual({ kind: "search", query: "addi" });
    expect(detectInstInput("加载指令")).toEqual({ kind: "search", query: "加载指令" });
  });

  test("parseBitLocation handles single, contiguous, and scattered B/J-type specs", () => {
    const bSlices = parseBitLocation("31|7|30-25|11-8", 1);
    expect(bSlices).toEqual([
      { msb: 31, lsb: 31, width: 1, destMsb: 12, destLsb: 12 },
      { msb: 7, lsb: 7, width: 1, destMsb: 11, destLsb: 11 },
      { msb: 30, lsb: 25, width: 6, destMsb: 10, destLsb: 5 },
      { msb: 11, lsb: 8, width: 4, destMsb: 4, destLsb: 1 },
    ]);

    expect(parseRegister("fp", "x")?.index).toBe(8);
    expect(parseRegister("a0", "x")?.canonical).toBe("x10");
    expect(parseRegister("fa0", "f")?.canonical).toBe("f10");
    expect(parseRegister("v31", "v")?.canonical).toBe("v31");
  });
});

describe("instCodec: decoding 32-bit and 16-bit instructions", () => {
  test("decodes mret (0x30200073)", () => {
    const res = decodeInstruction(0x30200073, TEST_CATALOG, TEST_INST_DETAILS);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.decoded.inst.name).toBe("mret");
    expect(res.decoded.disassembly).toBe("mret");
    expect(res.decoded.width).toBe(32);
  });

  test("decodes addi a0, a1, -16 (0xff058513) with sign extension and step-by-step derivation", () => {
    const res = decodeInstruction(0xff058513, TEST_CATALOG, TEST_INST_DETAILS);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.decoded.inst.name).toBe("addi");
    expect(res.decoded.disassembly).toBe("addi a0, a1, -16");
    expect(res.decoded.disassemblyCanonical).toBe("addi x10, x11, -16");

    const imm = res.decoded.variables.find((v) => v.name === "imm");
    expect(imm?.value).toBe(-16);
    expect(imm?.signExtend).toBe(true);
    expect(imm?.immSteps?.length).toBeGreaterThanOrEqual(2);
    expect(imm?.immSteps?.some((s) => s.detail.includes("-16"))).toBe(true);

    // BitRuler segments cover all 32 bits without gaps
    const covered = res.decoded.segments.reduce((acc, s) => acc + (s.msb - s.lsb + 1), 0);
    expect(covered).toBe(32);
  });

  test("decodes B-type negative branch beq t0, t1, -8 (0xfe628ce3) across scattered slices", () => {
    const res = decodeInstruction(0xfe628ce3, TEST_CATALOG, TEST_INST_DETAILS);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.decoded.inst.name).toBe("beq");
    expect(res.decoded.disassembly).toBe("beq t0, t1, -8");
    const imm = res.decoded.variables.find((v) => v.name === "imm");
    expect(imm?.value).toBe(-8);
    expect(imm?.slices.length).toBe(4);
    expect(imm?.immSteps?.length).toBe(3); // scatter concat + left_shift + sign_extend
  });

  test("decodes J-type jal ra, 20 (0x014000ef) and U-type lui a0, 0x12345 (0x12345537)", () => {
    const jal = decodeInstruction(0x014000ef, TEST_CATALOG, TEST_INST_DETAILS);
    expect(jal.ok).toBe(true);
    if (jal.ok) {
      expect(jal.decoded.disassembly).toBe("jal ra, 20");
    }

    const lui = decodeInstruction(0x12345537, TEST_CATALOG, TEST_INST_DETAILS);
    expect(lui.ok).toBe(true);
    if (lui.ok) {
      expect(lui.decoded.disassembly).toBe("lui a0, 0x12345");
      const imm = lui.decoded.variables.find((v) => v.name === "imm");
      expect(imm?.value).toBe(0x12345000);
    }
  });

  test("decodes CSR instruction csrrs a0, mstatus, zero (0x30002573)", () => {
    const res = decodeInstruction(0x30002573, TEST_CATALOG, TEST_INST_DETAILS);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.decoded.disassembly).toBe("csrrs a0, mstatus, zero");
    const csrVar = res.decoded.variables.find((v) => v.name === "csr");
    expect(csrVar?.csrMatch?.name).toBe("mstatus");
  });

  test("disambiguates 16-bit compressed c.nop (0x0001) vs c.addi (0x0505) via specificity & not rules", () => {
    const nop = decodeInstruction(0x0001, TEST_CATALOG, TEST_INST_DETAILS);
    expect(nop.ok).toBe(true);
    if (nop.ok) {
      expect(nop.decoded.width).toBe(16);
      expect(nop.decoded.inst.name).toBe("c.nop");
      expect(nop.decoded.warnings).toHaveLength(0);
    }

    const caddi = decodeInstruction(0x0505, TEST_CATALOG, TEST_INST_DETAILS);
    expect(caddi.ok).toBe(true);
    if (caddi.ok) {
      expect(caddi.decoded.width).toBe(16);
      expect(caddi.decoded.inst.name).toBe("c.addi");
      expect(caddi.decoded.disassembly).toBe("c.addi a0, 1");
    }

    const cli = decodeInstruction(0x4501, TEST_CATALOG, TEST_INST_DETAILS);
    expect(cli.ok).toBe(true);
    if (cli.ok) {
      expect(cli.decoded.inst.name).toBe("c.li");
      expect(cli.decoded.disassembly).toBe("c.li a0, 0");
    }
  });

  test("respects XLEN when decoding RV32 vs RV64 split encodings (rev8)", () => {
    const rv32 = decodeInstruction(0x6985d513, TEST_CATALOG, TEST_INST_DETAILS, { xlen: 32 });
    expect(rv32.ok).toBe(true);
    if (rv32.ok) expect(rv32.decoded.inst.id).toBe("rev8@rv32");

    const rv64 = decodeInstruction(0x6b85d513, TEST_CATALOG, TEST_INST_DETAILS, { xlen: 64 });
    expect(rv64.ok).toBe(true);
    if (rv64.ok) expect(rv64.decoded.inst.id).toBe("rev8@rv64");
  });
});

describe("instCodec: assembly encoding & validation errors", () => {
  test("round-trips standard, branch, load, CSR, compressed, and pseudo assembly", () => {
    const cases: Array<[string, number]> = [
      ["addi a0, a1, -16", 0xff058513],
      ["lw ra, 8(sp)", 0x00812083],
      ["beq t0, t1, -8", 0xfe628ce3],
      ["jal ra, 20", 0x014000ef],
      ["lui a0, 0x12345", 0x12345537],
      ["csrrs a0, mstatus, zero", 0x30002573],
      ["mret", 0x30200073],
      ["c.addi a0, 1", 0x0505],
      ["c.lw a0, 4(s0)", 0x4048],
    ];

    for (const [asm, expectedWord] of cases) {
      const enc = encodeAssembly(asm, TEST_CATALOG, TEST_INST_DETAILS);
      expect(enc.ok).toBe(true);
      if (enc.ok) {
        expect(enc.word).toBe(expectedWord);
      }
    }

    // Pseudoinstructions
    const nop = encodeAssembly("nop", TEST_CATALOG, TEST_INST_DETAILS);
    expect(nop.ok).toBe(true);
    if (nop.ok) {
      expect(nop.word).toBe(0x00000013);
      expect(nop.pseudoExpanded).toContain("addi");
    }

    const ret = encodeAssembly("ret", TEST_CATALOG, TEST_INST_DETAILS);
    expect(ret.ok).toBe(true);
    if (ret.ok) {
      expect(ret.word).toBe(0x00008067);
    }

    const csrr = encodeAssembly("csrr a0, mstatus", TEST_CATALOG, TEST_INST_DETAILS);
    expect(csrr.ok).toBe(true);
    if (csrr.ok) {
      expect(csrr.word).toBe(0x30002573);
    }
  });

  test("reports clear Chinese errors for range, alignment, register, and not constraints", () => {
    const overflow = encodeAssembly("addi a0, a1, 2048", TEST_CATALOG, TEST_INST_DETAILS);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.error).toContain("超出");

    const misalign = encodeAssembly("beq t0, t1, 3", TEST_CATALOG, TEST_INST_DETAILS);
    expect(misalign.ok).toBe(false);
    if (!misalign.ok) expect(misalign.error).toContain("对齐");

    const badReg = encodeAssembly("addi a9, a1, 1", TEST_CATALOG, TEST_INST_DETAILS);
    expect(badReg.ok).toBe(false);
    if (!badReg.ok) expect(badReg.error).toContain("无法识别寄存器");

    const badPrime = encodeAssembly("c.lw ra, 4(s0)", TEST_CATALOG, TEST_INST_DETAILS);
    expect(badPrime.ok).toBe(false);
    if (!badPrime.ok) expect(badPrime.error).toContain("x8-x15");

    const badNot = encodeAssembly("c.addi zero, 1", TEST_CATALOG, TEST_INST_DETAILS);
    expect(badNot.ok).toBe(false);
    if (!badNot.ok) expect(badNot.error).toContain("不允许");
  });
});

// ============================================================================
// 2. CSR Codec & Trap Cause Tests (BigInt 64-bit safety)
// ============================================================================

describe("csrCodec: BigInt 32/64-bit extraction, packing, snippets, and trap cause", () => {
  test("parseHexBigInt and formatHexBigInt preserve all 64 bits accurately", () => {
    const parsed = parseHexBigInt("0x8000_0000_0000_1808", 64);
    expect(parsed).toEqual({
      ok: true,
      value: 0x8000000000001808n,
      clamped: false,
    });

    expect(formatHexBigInt(0x8000000000001808n, 64, { pad: true })).toBe("0x8000000000001808");
    expect(formatHexBigInt(0x1800n, 32, { pad: true })).toBe("0x00001800");

    // Overflow clamping
    const clamped = parseHexBigInt("0x1_0000_0001", 32);
    expect(clamped).toEqual({ ok: true, value: 1n, clamped: true });

    // Negative rejected
    const neg = parseHexBigInt("-1", 64);
    expect(neg.ok).toBe(false);
  });

  test("extractCsrFields & setCsrFieldValue handle RV32 vs RV64 bits 32..63 safely", () => {
    const val64 = 0x8000000a00001808n; // SD=1 (bit 63), SXL=2 (35:34), UXL=2 (33:32), MPP=3 (12:11), MIE=1 (3)
    const state64 = extractCsrFields(val64, 64, MSTATUS_DETAIL, TEST_CATALOG.csrs[0]);
    expect(state64.width).toBe(64);
    expect(state64.fields.find((f) => f.field.name === "SD")?.value).toBe(1n);
    expect(state64.fields.find((f) => f.field.name === "SXL")?.value).toBe(2n);
    expect(state64.fields.find((f) => f.field.name === "UXL")?.value).toBe(2n);
    expect(state64.fields.find((f) => f.field.name === "MPP")?.value).toBe(3n);
    expect(state64.fields.find((f) => f.field.name === "MPP")?.matchedEnum?.name).toBe("M");
    expect(state64.fields.find((f) => f.field.name === "MIE")?.value).toBe(1n);

    // RV32 satp vs RV64 satp (Sv39 MODE=8 in bits 63..60)
    const satpVal64 = setCsrFieldValue(0n, { location: "63-60" }, 8n, 64);
    const satpWithAsid = setCsrFieldValue(satpVal64, { location: "59-44" }, 0x123n, 64);
    const satpWithPpn = setCsrFieldValue(satpWithAsid, { location: "43-0" }, 0x80000n, 64);
    expect(satpWithPpn).toBe(0x8012300000080000n);

    const satpExtracted = extractCsrFields(satpWithPpn, 64, SATP_DETAIL, TEST_CATALOG.csrs[1]);
    expect(satpExtracted.fields.find((f) => f.field.name === "MODE")?.matchedEnum?.name).toBe("Sv39");
    expect(satpExtracted.fields.find((f) => f.field.name === "ASID")?.value).toBe(0x123n);
    expect(satpExtracted.fields.find((f) => f.field.name === "PPN")?.value).toBe(0x80000n);

    // RV32 hides RV64-only fields (SXL/UXL)
    const state32 = extractCsrFields(0x80001808n, 32, MSTATUS_DETAIL, TEST_CATALOG.csrs[0]);
    expect(state32.fields.some((f) => f.field.name === "SXL")).toBe(false);
    expect(state32.fields.find((f) => f.field.name === "SD")?.value).toBe(1n);

    // Toggle bit 63 cleanly
    expect(toggleCsrBit(0n, 63, 64)).toBe(0x8000000000000000n);
    expect(toggleCsrBit(0x8000000000000000n, 63, 64)).toBe(0n);
  });

  test("generateCsrSnippets emits C macros and csrr/csrw/csrrs/csrrc assembly", () => {
    const snippets = generateCsrSnippets(
      TEST_CATALOG.csrs[0],
      MSTATUS_DETAIL,
      0x1808n,
      64,
      0x0008n,
    );
    expect(snippets.cMacros).toContain("#define CSR_MSTATUS 0x300");
    expect(snippets.cMacros).toContain("#define MSTATUS_MPP_SHIFT 11U");
    expect(snippets.cMacros).toContain("ULL");
    expect(snippets.asmSnippet).toContain("csrr  t0, mstatus");
    expect(snippets.asmSnippet).toContain("csrw  mstatus, t1");
    expect(snippets.asmSnippet).toContain("csrrs x0, mstatus, t1");

    // Debug DM register emits DMI note instead of csrw instruction
    const dmSnippets = generateCsrSnippets(TEST_CATALOG.csrs[3], undefined, 0x1n, 64);
    expect(dmSnippets.asmSnippet).toContain("DMI");
    expect(dmSnippets.asmSnippet).not.toContain("csrw  dmcontrol");
  });

  test("decodeTrapCause handles RV32/RV64 interrupts, exceptions, custom, and reserved codes", () => {
    const rv32Mti = decodeTrapCause(0x80000007n, 32, TEST_CATALOG.trap_causes);
    expect(rv32Mti.interrupt).toBe(true);
    expect(rv32Mti.code).toBe(7n);
    expect(rv32Mti.titleZh).toContain("定时器中断");

    const rv64Sei = decodeTrapCause(0x8000000000000009n, 64, TEST_CATALOG.trap_causes);
    expect(rv64Sei.interrupt).toBe(true);
    expect(rv64Sei.code).toBe(9n);
    expect(rv64Sei.titleEn).toBe("Supervisor external interrupt");

    const loadPf = decodeTrapCause(13n, 64, TEST_CATALOG.trap_causes);
    expect(loadPf.interrupt).toBe(false);
    expect(loadPf.code).toBe(13n);
    expect(loadPf.titleZh).toContain("加载缺页");

    const customInt = decodeTrapCause(0x8000000000000010n, 64, TEST_CATALOG.trap_causes);
    expect(customInt.isCustom).toBe(true);

    const reservedExc = decodeTrapCause(14n, 64, TEST_CATALOG.trap_causes);
    expect(reservedExc.isReserved).toBe(true);
  });
});

// ============================================================================
// 3. ISA `-march` Parser & Profile Matrix Tests
// ============================================================================

describe("isaParser: -march parsing, dependency evaluation, and Profile comparison", () => {
  test("expands rv64gc, implies transitive dependencies, and counts enabled insts/CSRs", () => {
    const res = parseIsaString("rv64gc", TEST_CATALOG);
    expect(res.ok).toBe(true);
    expect(res.xlen).toBe(64);
    expect(res.base).toBe("I");
    expect(res.usedGShortcut).toBe(true);
    expect(res.effectiveExts).toContain("I");
    expect(res.effectiveExts).toContain("M");
    expect(res.effectiveExts).toContain("A");
    expect(res.effectiveExts).toContain("F");
    expect(res.effectiveExts).toContain("D");
    expect(res.effectiveExts).toContain("C");
    expect(res.effectiveExts).toContain("Zicsr");
    expect(res.effectiveExts).toContain("Zifencei");
    expect(res.impliedExts).toContain("Zca");
    expect(res.impliedExts).toContain("Zcd");
    expect(res.canonicalString).toBe("rv64imafdc_zicsr_zifencei");
    // Should include RV64 base + Zicsr + Zca insts, but NOT rev8@rv32 or rev8@rv64 (no Zbb)
    expect(res.enabledInstructionIds).toContain("addi");
    expect(res.enabledInstructionIds).toContain("csrrs");
    expect(res.enabledInstructionIds).toContain("c.addi");
    expect(res.enabledInstructionIds).not.toContain("rev8@rv64");
    expect(res.enabledCsrIds).toContain("mstatus");
    expect(res.enabledCsrIds).not.toContain("satp"); // S not enabled
  });

  test("parses version suffixes, detects non-canonical order & duplicates", () => {
    const versioned = parseIsaString("rv64i2p1_m2p0_a2p1_zba1p0", TEST_CATALOG);
    expect(versioned.ok).toBe(true);
    expect(versioned.effectiveExts).toContain("Zba");
    expect(versioned.tokens.find((t) => t.name === "I")?.version).toBe("2p1");
    expect(versioned.tokens.find((t) => t.name === "Zba")?.version).toBe("1p0");

    const unordered = parseIsaString("rv64icma", TEST_CATALOG);
    expect(unordered.ok).toBe(true);
    expect(unordered.canonicalString).toBe("rv64imac");
    expect(unordered.diagnostics.some((d) => d.code === "non_canonical_order")).toBe(true);

    const dup = parseIsaString("rv64imam", TEST_CATALOG);
    expect(dup.diagnostics.some((d) => d.code === "duplicate")).toBe(true);
  });

  test("detects conflicts and XLEN mismatches", () => {
    const ie = parseIsaString("rv32ie", TEST_CATALOG);
    expect(ie.ok).toBe(false);
    expect(ie.conflicts.length).toBeGreaterThan(0);

    const fZfinx = parseIsaString("rv64if_zfinx", TEST_CATALOG);
    expect(fZfinx.ok).toBe(false);
    expect(fZfinx.conflicts.some((c) => c.reason.includes("Zfinx"))).toBe(true);

    const zcfOnRv64 = parseIsaString("rv64i_zcf", TEST_CATALOG);
    expect(zcfOnRv64.ok).toBe(false);
    expect(zcfOnRv64.missingDependencies.some((m) => m.reason.includes("RV32"))).toBe(true);

    // RV32 + Zcf is valid
    const zcfOnRv32 = parseIsaString("rv32i_zcf", TEST_CATALOG);
    expect(zcfOnRv32.ok).toBe(true);
    expect(zcfOnRv32.impliedExts).toContain("F");
    expect(zcfOnRv32.impliedExts).toContain("Zca");
  });

  test("evaluates complex ToolsRequirementExpr AST (anyOf, oneOf, not, idl)", () => {
    const ctx = { xlen: 64 as const, activeExts: new Set(["i", "m"]) };
    expect(
      evaluateRequirementExpr(
        {
          kind: "anyOf",
          items: [
            { kind: "ext", name: "F" },
            { kind: "ext", name: "Zfinx" },
          ],
        },
        ctx,
      ).satisfied,
    ).toBe(false);

    expect(
      evaluateRequirementExpr(
        {
          kind: "oneOf",
          items: [
            { kind: "ext", name: "I" },
            { kind: "ext", name: "E" },
          ],
        },
        ctx,
      ).satisfied,
    ).toBe(true);

    expect(
      evaluateRequirementExpr({ kind: "not", item: { kind: "ext", name: "M" } }, ctx).satisfied,
    ).toBe(false);

    const idlReq = {
      kind: "idl" as const,
      expr: "MXLEN == 64",
      reason: "RV64 only",
      reason_zh: "仅支持 RV64",
    };
    expect(formatRequirementExpr(idlReq, "zh")).toBe("仅支持 RV64");
    expect(formatRequirementExpr(idlReq, "en")).toBe("RV64 only");
    expect(evaluateRequirementExpr(idlReq, ctx, "zh").notes).toEqual(["仅支持 RV64"]);
    expect(evaluateRequirementExpr(idlReq, ctx, "en").notes).toEqual(["RV64 only"]);
  });

  test("compares parsed ISA against Profiles and builds diff-only Profile matrix", () => {
    const rv64gcb = parseIsaString("rv64gcb", TEST_CATALOG);
    const rva22 = compareIsaWithProfile(rv64gcb, TEST_CATALOG.profiles[0]);
    expect(rva22.compatible).toBe(true);
    expect(rva22.missingMandatory).toHaveLength(0);
    expect(rva22.missingOptional.map((e) => e.name)).toContain("V");

    const rva23 = compareIsaWithProfile(rv64gcb, TEST_CATALOG.profiles[1]);
    expect(rva23.compatible).toBe(false);
    expect(rva23.missingMandatory.map((e) => e.name)).toEqual(["V"]);

    // RV32 cannot satisfy 64-bit RVA22U64
    const rv32gcb = parseIsaString("rv32gcb", TEST_CATALOG);
    expect(compareIsaWithProfile(rv32gcb, TEST_CATALOG.profiles[0]).compatible).toBe(false);

    // Side-by-side matrix diffOnly
    const allRows = buildProfileMatrix(TEST_CATALOG.profiles, { diffOnly: false });
    const diffRows = buildProfileMatrix(TEST_CATALOG.profiles, { diffOnly: true });
    expect(allRows.length).toBeGreaterThan(diffRows.length);
    expect(diffRows.map((r) => r.extName)).toContain("V");
    expect(diffRows.map((r) => r.extName)).not.toContain("I");
  });
});

// ============================================================================
// 4. Normative Rules & Parameters Filtering / Export Tests
// ============================================================================

describe("normativeExport: filtering, Markdown checklist, and RFC-4180 CSV", () => {
  const RULES: ToolsNormativeRule[] = [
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
      tags: ["rv32i", "alu"],
      summary: "ADDI sign-extends 12-bit immediate",
      en_text: 'ADDI adds the sign-extended 12-bit immediate, ignoring "overflow".',
      zh_text: 'ADDI 将符号扩展的 12 位立即数相加，忽略"溢出"。',
      status: "approved",
    },
    {
      id: "mstatus_mie",
      anchor_id: "norm:mstatus_mie",
      volume_id: "priv",
      chapter_id: "machine",
      chapter_title_en: "Machine-Level ISA",
      chapter_title_zh: "机器模式架构",
      section_id: "mstatus",
      unit_id: "00000000000000000000000000000002",
      scope: "block",
      tags: ["csr", "trap"],
      summary: "MIE globally enables M-mode interrupts",
      en_text: "Line 1\nLine 2 with, comma",
      zh_text: "第一行\n第二行，包含逗号",
      status: "machine",
    },
  ];

  const PARAMS: ToolsParam[] = [
    {
      name: "CACHE_BLOCK_SIZE",
      long_name: "Cache Block Size",
      long_name_zh: "缓存块大小",
      description: "Power-of-two | cache block size in bytes",
      description_zh: "2 的幂 | 缓存块字节大小",
      exts: ["Zicbom"],
      schema_type: "integer",
      schema_summary: "integer (enum: 64, 128, ...)",
    },
  ];

  test("filters normative rules and params accurately", () => {
    const checked = new Set(["addi_op"]);
    expect(filterNormativeRules(RULES, { volume: "priv" })).toHaveLength(1);
    expect(filterNormativeRules(RULES, { status: "approved" })).toHaveLength(1);
    expect(filterNormativeRules(RULES, { checkFilter: "checked", checkedIds: checked })).toHaveLength(1);
    expect(filterNormativeRules(RULES, { checkFilter: "unchecked", checkedIds: checked })).toHaveLength(1);
    expect(filterNormativeRules(RULES, { query: "符号扩展" })).toHaveLength(1);
    expect(filterNormativeRules(RULES, { tag: "trap" })).toHaveLength(1);

    expect(filterParams(PARAMS, { ext: "zicbom" })).toHaveLength(1);
    expect(filterParams(PARAMS, { ext: "rv32i" })).toHaveLength(0);
    expect(filterParams(PARAMS, { query: "cache block" })).toHaveLength(1);
    expect(filterParams(PARAMS, { query: "缓存块" })).toHaveLength(1);
  });

  test("serializes Markdown checklist and table cleanly", () => {
    const md = exportNormativeMarkdown(RULES, { checkedIds: new Set(["addi_op"]) });
    expect(md).toContain("- [x] **`addi_op`**");
    expect(md).toContain("- [ ] **`mstatus_mie`**");
    expect(md).toContain("[已审校]");
    expect(md).toContain("[机翻]");

    const pmdZh = exportParamsMarkdown(PARAMS);
    expect(pmdZh).toContain("`CACHE_BLOCK_SIZE`");
    expect(pmdZh).toContain("2 的幂 \\| 缓存块字节大小");

    const pmdEn = exportParamsMarkdown(PARAMS, { lang: "en" });
    expect(pmdEn).toContain("Power-of-two \\| cache block size in bytes");
  });

  test("serializes RFC-4180 CSV with proper quote doubling, newline quoting, and CRLF", () => {
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell('a, "b"')).toBe('"a, ""b"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');

    const csv = exportNormativeCsv(RULES, { checkedIds: new Set(["addi_op"]) });
    expect(csv).toContain("\r\n");
    expect(csv).toContain('"ADDI adds the sign-extended 12-bit immediate, ignoring ""overflow""."');
    expect(csv).toContain('"Line 1\nLine 2 with, comma"');

    const pcsv = exportParamsCsv(PARAMS, { bom: true });
    expect(pcsv.startsWith("\uFEFF")).toBe(true);
    expect(pcsv).toContain("CACHE_BLOCK_SIZE");
  });
});

// ============================================================================
// 5. BitRuler pure row-slicing & BigInt bit extraction helpers
// ============================================================================

describe("BitRuler helpers: 64-bit cross-boundary slicing & gap filling", () => {
  test("splits cross-boundary segment cleanly across 63..32 and 31..0 rows", () => {
    const segs: BitSegment[] = [
      { id: "mode", msb: 63, lsb: 60, label: "MODE", bits: "1000" },
      { id: "ppn", msb: 43, lsb: 0, label: "PPN" },
    ];

    const hi = sliceSegmentsForRow(segs, 63, 32);
    const lo = sliceSegmentsForRow(segs, 31, 0);

    // Every row sums strictly to 32 bits
    expect(hi.reduce((acc, s) => acc + s.span, 0)).toBe(32);
    expect(lo.reduce((acc, s) => acc + s.span, 0)).toBe(32);

    // High row has MODE(63..60), gap(59..44), PPN(43..32)
    expect(hi.map((s) => [s.segment?.id ?? "gap", s.msb, s.lsb])).toEqual([
      ["mode", 63, 60],
      ["gap", 59, 44],
      ["ppn", 43, 32],
    ]);

    // Low row has PPN(31..0)
    expect(lo.map((s) => [s.segment?.id ?? "gap", s.msb, s.lsb])).toEqual([["ppn", 31, 0]]);

    expect(extractBitsString(0x8000000000000001n, 63, 60)).toBe("1000");
    expect(extractBitsString(0x8000000000000001n, 3, 0)).toBe("0001");
  });
});
