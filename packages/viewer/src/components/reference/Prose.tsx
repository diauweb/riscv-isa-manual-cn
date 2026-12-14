import React, { useMemo } from "react";
import { decode } from "he";
import { useI18n } from "../../lib/i18n";
import { formatHash, type Route } from "../../lib/route";
import { primaryText } from "../../lib/reference";
import { resolveInlineSymbol, symbolRoute, type SymbolIndex } from "../../lib/referenceSymbols";
import type { ReadingLang } from "../../lib/settings";
import { summarizeAdocTooltip } from "../../lib/tools/csrCodec";

const elements = new Set([
  "div", "p", "span", "strong", "em", "sub", "sup", "mark", "kbd", "blockquote", "pre",
  "ul", "ol", "li", "dl", "dt", "dd", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
  "math", "semantics", "mrow", "mo", "mi", "mn", "msub", "msup", "msubsup", "mfrac", "mtext",
  "msqrt", "mroot", "mover", "munder", "munderover", "mtable", "mtr", "mtd",
  "mspace", "mstyle", "mpadded", "menclose", "merror", "mphantom",
]);

function fragment(html: string) {
  // Parse in an inert template. Only the elements and properties below are rendered.
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

/** Short, unformatted excerpts for popovers and the parameter list. */
export function descriptionPreview(
  item: { description?: string; description_html?: string; description_zh?: string; description_zh_html?: string },
  lang: ReadingLang = "zh",
) {
  const useZh = lang !== "en" && Boolean(item.description_zh_html || item.description_zh);
  const html = useZh ? item.description_zh_html : (item.description_html || item.description_zh_html);
  const raw = useZh ? item.description_zh : primaryText(item.description, item.description_zh, lang);
  if (!html || typeof document === "undefined") return summarizeAdocTooltip(raw, 240);
  const body = fragment(html);
  for (const hidden of body.querySelectorAll(".katex-html, annotation, script, style")) {
    hidden.remove();
  }
  return (body.querySelector(".paragraph p") ?? body).textContent?.replace(/\s+/g, " ").trim();
}

export interface ProseProps {
  text?: string;
  html?: string;
  textZh?: string;
  htmlZh?: string;
  lang?: ReadingLang;
  scope?: string;
  route: Route;
  symbols: SymbolIndex;
}

function proseBlocks({ text = "", html, scope = "description", route, symbols }: {
  text?: string;
  html?: string;
  scope?: string;
  route: Route;
  symbols: SymbolIndex;
}) {
  function symbolHref(name: string) {
    const match = resolveInlineSymbol(name, symbols);
    const target = match && symbolRoute(route, match);
    if (target && (target.entry !== route.entry || target.at)) return formatHash(target);
  }
  function code(name: string, key: number) {
    const href = symbolHref(name);
    return href ? <a key={key} href={href}><code>{name}</code></a> : <code key={key}>{name}</code>;
  }
  // Plain paragraphs, demo data and catalogs built before HTML was available.
  if (!html) {
    const clean = decode(text).replace(/\s*(?:--\s*)?TODO\s*$/i, "").trim();
    return clean ? clean.split(/\n{2,}/).map((part, i) => (
      <p key={i}>{part.split(/(`[^`\n]+`)/g).map((s, j) => j % 2 ? code(s.slice(1, -1), j) : s)}</p>
    )) : [];
  }
  const body = fragment(html);
  const prefix = "prose-" + scope + "-";
  // A chapter-length introduction should not push the interactive example off screen.
  const intro = body.firstElementChild?.querySelector(":scope > p");
  if (intro && intro.textContent.length > 360) {
    const walker = document.createTreeWalker(intro, NodeFilter.SHOW_TEXT);
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const content = node.textContent ?? "";
      const start = Math.max(0, 100 - offset);
      const end = content.slice(start).search(/[。！？]|\.\s/);
      if (end >= 0) {
        const range = document.createRange();
        range.setStart(intro, 0);
        range.setEnd(node, start + end + 1);
        const lead = document.createElement("p");
        lead.append(range.extractContents());
        body.prepend(lead);
        break;
      }
      offset += content.length;
    }
  }
  function render(node: Node, key: number): React.ReactNode {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement?.matches("table, thead, tbody, tfoot, tr")) return null;
      return node.textContent;
    }
    if (!(node instanceof Element)) return null;
    const tag = node.localName;
    const id = node.id ? prefix + node.id : undefined;
    const children = () => Array.from(node.childNodes, render);
    if (node.matches(".katex-html, script, style, annotation, colgroup")) return null;
    if (node.matches(".admonitionblock")) {
      const content = node.querySelector("td.content");
      return <aside key={key} id={id}>
        <strong>{node.querySelector(".icon .title")?.textContent}</strong>
        {content && Array.from(content.childNodes, render)}
      </aside>;
    }
    // Preserve the manual renderer's Shiki tokens, never arbitrary inline CSS.
    if (tag === "code" && node.closest("pre")) return <code className="shiki-code" key={key}>{children()}</code>;
    if (tag === "span" && node.closest("pre code")) {
      const style = (node as HTMLElement).style;
      const colors: Record<string, string> = {};
      for (const name of ["--shiki-light", "--shiki-dark"]) {
        const value = style.getPropertyValue(name).trim();
        if (/^#[0-9a-f]{6}$/i.test(value)) colors[name] = value;
      }
      return <span key={key} style={colors}>{children()}</span>;
    }
    if (tag === "code") return node.closest("a")
      ? <code key={key}>{node.textContent}</code> : code(node.textContent ?? "", key);
    if (tag === "a") {
      const raw = node.getAttribute("href") ?? "";
      let href: string | undefined;
      if (raw.startsWith("#")) {
        const target = raw.slice(1);
        const local = body.getElementById(target);
        href = local ? formatHash({ ...route, at: prefix + target }) : symbolHref(target);
        const caption = local?.querySelector(":scope > caption")?.textContent;
        if (caption && caption.endsWith(". " + node.textContent)) {
          return <a key={key} href={href}>{caption.slice(0, caption.indexOf(". "))}</a>;
        }
      } else if (/^https?:\/\//i.test(raw)) href = raw;
      const external = Boolean(href && /^https?:\/\//i.test(href));
      return href
        ? <a key={key} href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{children()}</a>
        : <span key={key}>{children()}</span>;
    }
    if (tag === "table") return (
      <div className="ref-prose-table" id={id} key={key} tabIndex={0}>
        <table>{children()}</table>
      </div>
    );
    if (tag === "br" || tag === "hr") return React.createElement(tag, { key });
    if (/^h[1-6]$/.test(tag)) return React.createElement("h" + Math.min(6, Number(tag[1]) + 1), { key, id }, children());
    if (tag === "math") {
      return React.createElement("math", { key, id, display: node.getAttribute("display") || undefined }, children());
    }
    if (tag === "td" || tag === "th") {
      const cell = node as HTMLTableCellElement;
      const attrCol = Number(node.getAttribute("colspan"));
      const attrRow = Number(node.getAttribute("rowspan"));
      const colSpan = attrCol > 1 ? attrCol : cell.colSpan > 1 ? cell.colSpan : undefined;
      const rowSpan = attrRow > 1 ? attrRow : cell.rowSpan > 1 ? cell.rowSpan : undefined;
      const className = [
        node.classList.contains("halign-center")
          ? "text-center"
          : node.classList.contains("halign-right")
            ? "text-right"
            : "",
        node.classList.contains("valign-bottom")
          ? "align-bottom"
          : node.classList.contains("valign-middle")
            ? "align-middle"
            : "",
      ].filter(Boolean).join(" ") || undefined;
      return React.createElement(tag, { key, id, colSpan, rowSpan, className }, children());
    }
    if (elements.has(tag)) return React.createElement(tag, { key, id }, children());
    return <React.Fragment key={key}>{children()}</React.Fragment>;
  }
  return Array.from(body.children, render);
}

function ProseBlock({ text, html, blockLang, scope, route, symbols }: {
  text?: string;
  html?: string;
  blockLang: "zh-CN" | "en";
  scope?: string;
  route: Route;
  symbols: SymbolIndex;
}) {
  const { locale, t } = useI18n();
  const blocks = useMemo(() => proseBlocks({ text, html, scope, route, symbols }), [text, html, scope, route, symbols]);
  if (!blocks.length) return null;
  return (
    <div className="ref-prose" lang={blockLang}>
      {blocks[0]}
      {blocks.length > 1 && <details><summary lang={locale === "en" ? "en" : "zh-CN"}>{t.reference.moreDetails}</summary>{blocks.slice(1)}</details>}
    </div>
  );
}

export function Prose(props: ProseProps) {
  const { text, html, textZh, htmlZh, lang = "zh", scope, route, symbols } = props;
  const hasEn = Boolean(text || html);
  const hasZh = Boolean(textZh || htmlZh);
  if (!hasEn && !hasZh) return null;

  if (lang === "en" || !hasZh) {
    return <ProseBlock text={text ?? textZh} html={html ?? htmlZh} blockLang={hasEn || lang === "en" ? "en" : "zh-CN"} scope={scope} route={route} symbols={symbols} />;
  }
  if (lang === "zh" || !hasEn) {
    return <ProseBlock text={textZh} html={htmlZh} blockLang="zh-CN" scope={scope} route={route} symbols={symbols} />;
  }
  if (lang === "parallel") {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <ProseBlock text={textZh} html={htmlZh} blockLang="zh-CN" scope={scope ? `${scope}-zh` : "description-zh"} route={route} symbols={symbols} />
        <ProseBlock text={text} html={html} blockLang="en" scope={scope ? `${scope}-en` : "description-en"} route={route} symbols={symbols} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ProseBlock text={textZh} html={htmlZh} blockLang="zh-CN" scope={scope ? `${scope}-zh` : "description-zh"} route={route} symbols={symbols} />
      <div className="border-l-2 border-[var(--line)] pl-3 opacity-85">
        <ProseBlock text={text} html={html} blockLang="en" scope={scope ? `${scope}-en` : "description-en"} route={route} symbols={symbols} />
      </div>
    </div>
  );
}
