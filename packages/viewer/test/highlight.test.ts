import { describe, expect, it } from "bun:test";
import { loadTokenizer } from "../src/lib/highlight";

describe("Shiki code blocks", () => {
  it("preserves IDL and highlights its literals, builtins, predicates and comments", async () => {
    const tokenize = await loadTokenizer("riscv-idl");
    const source = [
      "if (implemented?(ExtensionName::A)) {",
      "  X[xd] = sext(amo(8, X[xs1], X[xs2][7:0], AmoOperation::Max, 1'b0, 1'b1, $encoding), 8);",
      "  X[xd] = (X[xs1] + $signed(imm)) & ~MXLEN'1;",
      "}",
      "",
      "# preserve comment and final newline",
      "",
    ].join("\n");
    const lines = tokenize(source);
    expect(lines.map((line) => line.map((t) => t.content).join("")).join("\n")).toBe(source);
    const all = lines.flat();
    const tokens = ["implemented?", "X", "xd", "amo", "1'b0", "$signed", "MXLEN'1", "# preserve comment and final newline"];
    for (const theme of ["--shiki-light", "--shiki-dark"]) {
      const colors = tokens.map((text) => all.find((token) => token.content === text)?.htmlStyle?.[theme]);
      expect(colors).not.toContain(undefined);
      expect(new Set(colors).size).toBeGreaterThanOrEqual(4);
    }
  });

  it("supports live CSR snippets and raw source views with both reader themes", async () => {
    for (const [lang, code] of [
      ["riscv", "csrr t0, mstatus"],
      ["c", "#define MSTATUS_MIE_MASK (0x8ULL)"],
      ["asciidoc", "= Introduction"],
      ["shellscript", "echo 'test'"],
    ] as const) {
      const tokenize = await loadTokenizer(lang);
      const tokens = tokenize(code).flat();
      expect(tokens.map((t) => t.content).join("")).toBe(code);
      expect(tokens.some((t) => t.htmlStyle?.["--shiki-light"] && t.htmlStyle?.["--shiki-dark"])).toBeTrue();
      if (lang === "riscv") {
        const amo = tokenize("amomax.b.rl a0, a2, (a1)")[0][0];
        expect(amo.content).toBe("amomax.b.rl");
        expect(amo.htmlStyle).toEqual(tokens[0].htmlStyle);
      }
    }
  });
});
