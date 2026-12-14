import React, { createContext, useContext, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUp, BookOpen, Check, ChevronRight, Copy, Link2 } from "lucide-react";
import type { AnchorTarget, ToolsCatalog, ToolsXlen } from "../../types";
import { formatHash, type Route } from "../../lib/route";
import { useI18n } from "../../lib/i18n";
import type { ReadingLang } from "../../lib/settings";
import {
  manualAnchorFallbackLink,
  manualEntry,
  manualSourceHref,
  primaryText,
  referenceHref,
  withArchitecture,
  type Architecture,
  type ManualAnchorLink,
  type ManualMatch,
} from "../../lib/reference";
import { compareCanonicalExtOrder } from "../../lib/tools/isaParser";
import type { SymbolIndex } from "../../lib/referenceSymbols";
import { Prose as Description, type ProseProps } from "./Prose";
import { scrollToElement } from "../../lib/anchors";
import { useScrollSpy } from "../../lib/scroll";
import { searchIndexQueryOptions } from "../../utils/dataClient";
import { PageToc } from "../Navigation";

export interface ReferenceProps {
  route: Route;
  catalog: ToolsCatalog;
  arch: Architecture;
  demoMode: boolean;
  dataVersion: string;
  lang: ReadingLang;
  manualVersion: string;
  historicalVersion?: string;
  manualHref: string;
  navKey: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenSearch: () => void;
  onUpdateRoute: (patch: Partial<Route>, replace?: boolean) => void;
  onCopyShareLink: () => void;
  onNotify: (msg: string) => void;
}

export const ReferenceContext = createContext<(ReferenceProps & { symbols: SymbolIndex }) | null>(null);

export function useReference() {
  const value = useContext(ReferenceContext);
  if (!value) throw new Error("Missing architecture reference");
  return value;
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useI18n();
  const { onNotify } = useReference();
  const [copied, setCopied] = React.useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className="ref-action" title={t.reference.copyItemTitle(label)} aria-label={t.reference.copyItemTitle(label)}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          onNotify(t.reference.copiedItemToast(label));
        } catch {
          onNotify(t.common.clipboardFallback);
        }
      }}>
      {copied ? <Check /> : <Copy />}
    </button>
  );
}

export function Breadcrumb({ name }: { name?: string }) {
  const { t } = useI18n();
  const { route, onCopyShareLink } = useReference();
  return (
    <div className="ref-breadcrumb">
      <nav aria-label={t.reference.breadcrumbAria}>
        <a href={referenceHref(route)}>{t.reference.overviewHeading}</a>
        {route.section && <>
          <ChevronRight />
          {name ? <a href={referenceHref(route, route.section)}>{t.reference.sections[route.section]}</a>
            : <span>{t.reference.sections[route.section]}</span>}
        </>}
        {name && <><ChevronRight /><code className="truncate">{name}</code></>}
      </nav>
      <button type="button" onClick={onCopyShareLink} className="ref-action" aria-label={t.reference.copyCurrentLinkAria} title={t.reference.copyCurrentLinkAria}>
        <Link2 /> <span className="hidden sm:inline">{t.reference.copyLinkText}</span>
      </button>
    </div>
  );
}

export function Status({ state }: { state?: string }) {
  const { t } = useI18n();
  if (!state) return null;
  return <span className="ref-status" data-state={state}>{t.common.referenceStates[state] ?? state}</span>;
}

export function ExtensionLinks({ names }: { names: string[] }) {
  const { route, catalog } = useReference();
  return <>{[...names].sort(compareCanonicalExtOrder).map((name) => catalog.extensions.some((ext) => ext.name === name)
    ? <a key={name} className="ref-token" href={referenceHref(route, "extensions", name)}>{name}</a>
    : <code className="ref-token" key={name}>{name}</code>)}</>;
}

export function Prose(props: Pick<ProseProps, "text" | "html" | "textZh" | "htmlZh" | "scope">) {
  const { route, symbols, lang } = useReference();
  return <Description {...props} lang={lang} route={route} symbols={symbols} />;
}

function ManualSource({ entry: excerpt, via }: ManualMatch) {
  const { t } = useI18n();
  const { lang, manualVersion } = useReference();
  const href = manualSourceHref(excerpt, manualVersion);
  const title = lang !== "en" && (excerpt.section_title_zh || excerpt.chapter_title_zh)
    || excerpt.section_title || excerpt.chapter_title;
  return (
    <div className="ref-source">
      <a href={href} className="ref-text-link">
        <BookOpen className="size-4 shrink-0" />
        <span>{manualVersion} · {title}</span>
        <ArrowRight className="size-4 shrink-0" />
      </a>
      {via === "title" && <p className="ref-match-note">{t.reference.manualMatchTitleNote}</p>}
      {excerpt.kind === "paragraph" && (
        <blockquote className={lang === "parallel" ? "grid gap-x-6 md:grid-cols-2" : ""}>
          {lang !== "en" && excerpt.zh && <p>{excerpt.zh}</p>}
          {(lang !== "zh" || !excerpt.zh) && <p lang="en">{excerpt.en}</p>}
        </blockquote>
      )}
    </div>
  );
}

function ManualAnchorSource({ link }: { link: ManualAnchorLink }) {
  const { t } = useI18n();
  return (
    <div className="ref-source">
      <a href={link.href} className="ref-text-link">
        <BookOpen className="size-4 shrink-0" />
        <span>{link.label}</span>
        <ArrowRight className="size-4 shrink-0" />
      </a>
      {link.isCrossSnapshot && (
        <p className="ref-match-note">{t.reference.manualCrossSnapshotNote(link.targetVersion)}</p>
      )}
    </div>
  );
}

export interface DocSection {
  id: string;
  title: string;
  content: React.ReactNode;
}

export function ReferenceDocument({
  name,
  subtitle,
  subtitleZh,
  meta,
  description,
  descriptionHtml,
  descriptionZh,
  descriptionZhHtml,
  sections,
  anchor,
  width,
  outsideScope,
  children,
}: {
  name: string;
  subtitle?: string;
  subtitleZh?: string;
  meta?: React.ReactNode;
  description?: string;
  descriptionHtml?: string;
  descriptionZh?: string;
  descriptionZhHtml?: string;
  sections: Array<DocSection | false | undefined | null>;
  anchor?: AnchorTarget;
  width?: ToolsXlen;
  outsideScope?: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const { route, navKey, demoMode, dataVersion, arch, lang, manualVersion } = useReference();
  const { section } = route;
  const search = useQuery({
    ...searchIndexQueryOptions(demoMode, dataVersion),
    enabled: !!anchor || section === "instructions" || section === "extensions" || section === "registers",
  });
  const source = useMemo(() => search.data && manualEntry(search.data, section, name, anchor, width ?? arch.width),
    [search.data, section, name, anchor, width, arch.width]);
  const fallbackLink = useMemo(
    () => (anchor && !source && (!search.isPending || anchor.snapshot_ref)
      ? manualAnchorFallbackLink(anchor, manualVersion, lang, search.data)
      : undefined),
    [source, search.isPending, search.data, anchor, manualVersion, lang],
  );
  const blocks = sections.filter((s): s is DocSection => !!s);
  if (source) {
    const title = source.entry.kind === "paragraph" ? t.reference.manualOriginalTitle : t.reference.manualRelatedSectionTitle;
    blocks.push({ id: "manual", title, content: <ManualSource {...source} /> });
  } else if (fallbackLink) {
    blocks.push({ id: "manual", title: t.reference.manualRelatedSectionTitle, content: <ManualAnchorSource link={fallbackLink} /> });
  }
  const toc = blocks.map(({ id, title }) => ({ id, title, level: 2, sectnum: null }));
  const idsKey = blocks.map((b) => b.id).join(" ");
  const ids = useMemo(() => idsKey.split(" ").filter(Boolean), [idsKey]);
  const activeId = useScrollSpy(ids, name);

  useEffect(() => {
    const at = route.at;
    if (!at) return;
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(at.startsWith("field-") ? at.toLowerCase() : at);
      if (el?.closest(".ref-article")) {
        const details = el.closest("details");
        if (details) details.open = true;
        scrollToElement(el, false);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [navKey, route.at, name, idsKey]);

  return (
    <div className="ref-document">
      <article className="ref-article">
        <Breadcrumb name={name} />
        <header className="ref-doc-head">
          <div className="ref-doc-title">
            <h1>{name}</h1>
            {meta && <div className="ref-meta">{meta}</div>}
          </div>
          {(() => {
            const cleanSubtitle = subtitle && subtitle !== name && subtitle !== "TODO" ? subtitle : undefined;
            const cleanSubtitleZh = subtitleZh && subtitleZh !== name && subtitleZh !== "TODO" ? subtitleZh : undefined;
            const activeSubtitle = primaryText(cleanSubtitle, cleanSubtitleZh, lang);
            if (!activeSubtitle) return null;
            return (
              <p className="ref-subtitle">
                {activeSubtitle}
                {(lang === "parallel" || lang === "interleave") && cleanSubtitle && cleanSubtitleZh && cleanSubtitleZh !== cleanSubtitle && (
                  <span className="opacity-70" lang="en"> ({cleanSubtitle})</span>
                )}
              </p>
            );
          })()}
          {outsideScope && (
            <div className="ref-note">
              {t.reference.outsideScopeNote} <a href={formatHash(withArchitecture(route, {}))}>{t.reference.viewAllArchitectures}</a>
            </div>
          )}
          {((description && description !== subtitle) || (descriptionZh && descriptionZh !== subtitleZh)) && (
            <Prose text={description} html={descriptionHtml} textZh={descriptionZh} htmlZh={descriptionZhHtml} />
          )}
          {children}
        </header>
        {blocks.map((block) => (
          <section key={block.id} id={block.id} className="ref-section">
            <h2>{block.title}</h2>
            {block.content}
          </section>
        ))}
      </article>
      <aside className="ref-rail">
        <div className="sticky top-[calc(var(--header-h)+2.5rem)]">
          <p className="mb-3 text-[13px] font-medium">{t.reference.onThisPage}</p>
          <PageToc sections={toc} activeId={activeId} sectionHref={(at) => formatHash({ ...route, at })}
            footer={<button type="button" className="ref-action" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
              <ArrowUp /> {t.common.backToTop}
            </button>} />
        </div>
      </aside>
    </div>
  );
}

export function MissingEntry() {
  const { t } = useI18n();
  const { route } = useReference();
  return (
    <div className="ref-index">
      <Breadcrumb />
      <h1>{t.reference.missingEntryTitle}</h1>
      <p className="ref-subtitle">
        {t.reference.missingEntryBodyBefore}<code>{route.entry}</code>{t.reference.missingEntryBodyAfter}
      </p>
      <a className="ref-text-link mt-5" href={referenceHref(route, route.section)}>{t.reference.browseCatalog} <ArrowRight /></a>
    </div>
  );
}
