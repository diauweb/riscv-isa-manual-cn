import React, { lazy, Suspense, useMemo } from "react";
import type { CodeLanguage } from "../lib/highlight";

function languageTokens(language: CodeLanguage) {
  return lazy(async () => {
    const { loadTokenizer } = await import("../lib/highlight");
    const tokenize = await loadTokenizer(language);
    return {
      default: function Tokens({ source }: { source: string }) {
        const lines = useMemo(() => tokenize(source), [source]);
        return lines.map((line, i) => (
          <React.Fragment key={i}>
            {i > 0 && "\n"}
            {line.map((token) => token.htmlStyle && token.content.trim()
              ? <span key={token.offset} style={token.htmlStyle as React.CSSProperties}>{token.content}</span>
              : token.content)}
          </React.Fragment>
        ));
      },
    };
  });
}

const tokens = {
  "riscv-idl": languageTokens("riscv-idl"),
  riscv: languageTokens("riscv"),
  c: languageTokens("c"),
  asciidoc: languageTokens("asciidoc"),
  shellscript: languageTokens("shellscript"),
};

export function ShikiCode({ language, children }: { language: CodeLanguage; children: string }) {
  const Tokens = tokens[language];
  return (
    <code className="shiki-code" data-lang={language}>
      <Suspense fallback={children}><Tokens source={children} /></Suspense>
    </code>
  );
}
