import { createHighlighterCoreSync, type LanguageRegistration } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import dark from "shiki/themes/github-dark-default.mjs";
import light from "shiki/themes/github-light-default.mjs";

// TextMate grammar for instruction bodies in riscv-unified-db. In particular,
// '#' starts a comment, '?' can be part of a function name, and widths can
// be symbolic (MXLEN'1) as well as numeric (32'hffff_ffff).
const idl: LanguageRegistration = {
  name: "riscv-idl",
  scopeName: "source.riscv-idl",
  repository: {},
  patterns: [
    { name: "comment.line.number-sign", match: "#.*$" },
    { name: "string.quoted.double", match: '"(?:[^"\\\\]|\\\\.)*"' },
    { name: "constant.numeric", match: "\\b(?:\\d+|[A-Z_]\\w*)'[sS]?[bBoOdDhH]?[a-fA-F0-9_]+\\b" },
    { name: "constant.numeric", match: "\\b(?:0[xX][a-fA-F0-9_]+|0[bB][01_]+|[0-9][0-9_]*)\\b" },
    { name: "keyword.control", match: "\\b(?:if|else|for|while|return|break|continue|raise|match|case)\\b" },
    { name: "constant.language", match: "\\b(?:true|false)\\b" },
    { name: "support.function", match: "\\$\\w+\\??" },
    { name: "entity.name.function", match: "\\b[A-Za-z_]\\w*\\??(?=\\s*\\()" },
    { name: "constant.other", match: "(?<=::)\\w+|\\b[A-Z][A-Z_0-9]*\\b" },
    { name: "entity.name.type", match: "\\b[A-Z]\\w*\\b" },
    { name: "variable.parameter", match: "\\b(?:[xfv](?:d|s[1-3])|[uzs]?imm|csr|rm|shamt|aq|rl)\\b" },
    { name: "keyword.operator", match: "[=+*/%&|^~!<>?-]+" },
  ],
};

const languages = {
  "riscv-idl": async () => [idl],
  riscv: async () => {
    const [riscv] = (await import("shiki/langs/riscv.mjs")).default;
    // UDB includes mnemonics newer than the bundled grammar, e.g. amomax.b.rl.
    // The first word of a generated instruction line is always a mnemonic.
    return [{
      ...riscv,
      patterns: [{ name: "support.function.riscv", match: "^[a-z][a-z0-9_.]*(?=\\s|$)" }, ...riscv.patterns],
    }];
  },
  c: async () => (await import("shiki/langs/c.mjs")).default,
  asciidoc: async () => (await import("shiki/langs/asciidoc.mjs")).default,
  shellscript: async () => (await import("shiki/langs/shellscript.mjs")).default,
};
export type CodeLanguage = keyof typeof languages;

// Match the build-time highlighter used by the manual without loading the
// manual's full set of grammars or a WASM runtime into the reader.
const highlighter = createHighlighterCoreSync({
  themes: [light, dark],
  engine: createJavaScriptRegexEngine({ forgiving: true }),
  langs: [],
});

export async function loadTokenizer(lang: CodeLanguage) {
  const grammar = await languages[lang]();
  highlighter.loadLanguageSync(grammar);
  return (text: string) => highlighter.codeToTokens(text, {
    lang, themes: { light: "github-light-default", dark: "github-dark-default" }, defaultColor: false,
  }).tokens;
}
