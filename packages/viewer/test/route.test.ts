import { describe, expect, it } from "bun:test";
import { formatHash, parseHash, type Route } from "../src/lib/route";

describe("hash route parsing and formatting", () => {
  it("parses and formats home and chapter routes", () => {
    expect(parseHash("")).toEqual({ page: "home", v: undefined, cmp: undefined, at: undefined });
    expect(parseHash("#/")).toEqual({ page: "home", v: undefined, cmp: undefined, at: undefined });
    expect(formatHash({ page: "home" })).toBe("#/");

    const ch = parseHash("#/unpriv/rv32i?v=20250112&cmp=abc1234&at=norm:addi_op");
    expect(ch).toEqual({
      page: "chapter",
      volume: "unpriv",
      chapter: "rv32i",
      v: "20250112",
      cmp: "abc1234",
      at: "norm:addi_op",
    });
    expect(formatHash(ch)).toBe("#/unpriv/rv32i?v=20250112&cmp=abc1234&at=norm:addi_op");
  });

  it("parses and formats tools routes with shareable query parameters", () => {
    const csrRoute = parseHash("#/tools/csr?reg=mstatus&val=0x1800&xlen=64");
    expect(csrRoute).toMatchObject({
      page: "tools",
      tool: "csr",
      reg: "mstatus",
      val: "0x1800",
      xlen: "64",
    });
    expect(formatHash(csrRoute)).toBe("#/tools/csr?reg=mstatus&val=0x1800&xlen=64");

    const instRoute: Route = {
      page: "tools",
      tool: "inst",
      q: "addi a0, a1, -16",
      xlen: "32",
      v: "20250112",
    };
    const instHash = formatHash(instRoute);
    expect(instHash.startsWith("#/tools/inst?")).toBe(true);
    expect(parseHash(instHash)).toMatchObject(instRoute);

    const isaRoute: Route = {
      page: "tools",
      tool: "isa",
      march: "rv64gc_zba_zbb",
      profile: "RVA23U64",
    };
    expect(parseHash(formatHash(isaRoute))).toMatchObject(isaRoute);

    const normRoute: Route = {
      page: "tools",
      tool: "normative",
      vol: "priv",
      ch: "machine",
      q: "mstatus",
    };
    expect(parseHash(formatHash(normRoute))).toMatchObject(normRoute);
  });

  it("handles bare /tools, unknown tool tabs, and invalid xlen gracefully", () => {
    expect(parseHash("#/tools")).toMatchObject({ page: "tools", tool: undefined });
    expect(parseHash("#/tools/unknown?xlen=128")).toMatchObject({
      page: "tools",
      tool: undefined,
      xlen: undefined,
    });
    expect(formatHash({ page: "tools" })).toBe("#/tools");
  });

  it("omits tool-only params on non-tool routes and cmp on tool routes", () => {
    expect(
      formatHash({
        page: "home",
        q: "addi",
        reg: "mstatus",
      }),
    ).toBe("#/");
    expect(
      formatHash({
        page: "tools",
        tool: "csr",
        cmp: "abc",
        reg: "mstatus",
      }),
    ).toBe("#/tools/csr?reg=mstatus");
  });
});
