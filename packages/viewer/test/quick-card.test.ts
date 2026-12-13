import { describe, expect, it } from "bun:test";
import { DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS } from "../src/demoData";
import { buildSymbolIndex, resolveInlineSymbol } from "../src/components/tools/QuickCard";
import { resolveSearchInstantMatch } from "../src/components/SearchDialog";

describe("inline symbol quick-card resolution", () => {
  const index = buildSymbolIndex(DEMO_TOOLS_CATALOG);

  it("resolves bare CSR names and csr.field references case-insensitively", () => {
    const mstatus = resolveInlineSymbol("mstatus", index);
    expect(mstatus?.kind).toBe("csr");
    if (mstatus?.kind === "csr") {
      expect(mstatus.csr.name).toBe("mstatus");
      expect(mstatus.fieldName).toBeUndefined();
    }

    const tsr = resolveInlineSymbol("mstatus.TSR", index);
    expect(tsr?.kind).toBe("csr");
    if (tsr?.kind === "csr") {
      expect(tsr.csr.name).toBe("mstatus");
      expect(tsr.fieldName).toBe("TSR");
    }

    const dcsrStep = resolveInlineSymbol("dcsr.step", index);
    expect(dcsrStep?.kind).toBe("csr");
    if (dcsrStep?.kind === "csr") {
      expect(dcsrStep.csr.name).toBe("dcsr");
      expect(dcsrStep.fieldName).toBe("step");
    }
  });

  it("resolves standard and compressed instruction mnemonics", () => {
    const addi = resolveInlineSymbol("ADDI", index);
    expect(addi?.kind).toBe("inst");
    if (addi?.kind === "inst") {
      expect(addi.inst.name).toBe("addi");
    }

    const cAddi = resolveInlineSymbol("c.addi", index);
    expect(cAddi?.kind).toBe("inst");
    if (cAddi?.kind === "inst") {
      expect(cAddi.inst.name).toBe("c.addi");
    }
  });

  it("ignores prose phrases, registers, and unknown identifiers", () => {
    expect(resolveInlineSymbol("ADDI rd, rs1, 0", index)).toBeNull();
    expect(resolveInlineSymbol("x0", index)).toBeNull();
    expect(resolveInlineSymbol("unknown_sym", index)).toBeNull();
    expect(resolveInlineSymbol("mstatus.123bad", index)).toBeNull();
  });
});

describe("SearchDialog instant quick-card matching", () => {
  it("matches CSR hex addresses, CSR names, and csr.field", () => {
    const byAddr = resolveSearchInstantMatch("0x300", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(byAddr?.kind).toBe("csr");
    if (byAddr?.kind === "csr") {
      expect(byAddr.csr.name).toBe("mstatus");
      expect(byAddr.matchedBy).toBe("address");
    }

    const byName = resolveSearchInstantMatch("satp", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(byName?.kind).toBe("csr");
    if (byName?.kind === "csr") {
      expect(byName.csr.address_hex).toBe("0x180");
    }

    const byField = resolveSearchInstantMatch("mstatus.TSR", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(byField?.kind).toBe("csr");
    if (byField?.kind === "csr") {
      expect(byField.csr.name).toBe("mstatus");
      expect(byField.fieldName).toBe("TSR");
    }
  });

  it("matches 32-bit/16-bit machine words, assembly statements, and exact mnemonics", () => {
    const mret = resolveSearchInstantMatch("0x30200073", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(mret?.kind).toBe("decoded_inst");
    if (mret?.kind === "decoded_inst") {
      expect(mret.decoded.inst.name).toBe("mret");
    }

    const cAddi = resolveSearchInstantMatch("0x0505", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(cAddi?.kind).toBe("decoded_inst");
    if (cAddi?.kind === "decoded_inst") {
      expect(cAddi.decoded.inst.name).toBe("c.addi");
    }

    const asm = resolveSearchInstantMatch("addi a0, a1, -16", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(asm?.kind).toBe("encoded_inst");
    if (asm?.kind === "encoded_inst") {
      expect(asm.encoded.hex).toBe("0xff058513");
    }

    const mnem = resolveSearchInstantMatch("beq", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS);
    expect(mnem?.kind).toBe("inst");
    if (mnem?.kind === "inst") {
      expect(mnem.inst.name).toBe("beq");
    }
  });

  it("returns null for ordinary prose queries", () => {
    expect(resolveSearchInstantMatch("虚拟内存页表", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS)).toBeNull();
    expect(resolveSearchInstantMatch("privilege mode", DEMO_TOOLS_CATALOG, DEMO_TOOLS_INST_DETAILS)).toBeNull();
  });
});
