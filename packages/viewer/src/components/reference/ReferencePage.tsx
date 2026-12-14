import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, Binary, Blocks, BookOpen, ChevronRight, ClipboardCheck,
  Database, FileSliders, Layers, LibraryBig, ListTree, Search, SlidersHorizontal, X, Zap,
} from "lucide-react";
import { formatHash, type ReferenceSection } from "../../lib/route";
import { useI18n } from "../../lib/i18n";
import { primaryText, referenceHref, withArchitecture } from "../../lib/reference";
import { buildSymbolIndex } from "../../lib/referenceSymbols";
import { Directory } from "../Navigation";
import { IconButton, Kbd } from "../ui";
import { IsaProfileTool } from "../tools/IsaProfileTool";
import { NormativeTool } from "../tools/NormativeTool";
import { Breadcrumb, ReferenceContext, useReference, type ReferenceProps } from "./Document";
import { CatalogIndex, ExtensionPage, ProfilePage, ParameterPage, TrapIndex } from "./Catalog";
import { InstructionPage, EncodingExample } from "./Instruction";
import { RegisterPage } from "./Register";
import "./reference.css";

const sections = [
  { id: "extensions", icon: Blocks },
  { id: "instructions", icon: Binary },
  { id: "registers", icon: SlidersHorizontal },
  { id: "traps", icon: Zap },
  { id: "profiles", icon: Layers },
  { id: "parameters", icon: FileSliders },
] as const;

function useCounts() {
  const { catalog, arch } = useReference();
  return {
    extensions: arch.extensions.length, instructions: arch.instructions.length,
    registers: arch.registers.length, traps: catalog.trap_causes.length,
    profiles: catalog.profiles.length, parameters: catalog.meta.counts.params,
  };
}

function SectionList({ mobile }: { mobile: boolean }) {
  const { t } = useI18n();
  const { arch, catalog, route, lang, onCloseMobile } = useReference();
  const { section, entry } = route;
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(80);
  const list = useRef<HTMLDivElement>(null);
  const entries = useMemo(() => {
    switch (section) {
      case "instructions": return arch.instructions.map((i) => ({
        id: i.id, name: i.name, suffix: i.xlen ? "RV" + i.xlen : i.exts[0],
        text: primaryText(i.long_name, i.long_name_zh, lang), altText: i.long_name_zh ?? i.long_name,
      }));
      case "registers": return arch.registers.map((c) => ({
        id: c.id, name: c.name, suffix: c.address_hex,
        text: primaryText(c.long_name, c.long_name_zh, lang), altText: c.long_name_zh ?? c.long_name,
      }));
      case "extensions": return arch.extensions.map((e) => ({
        id: e.name, name: e.name, suffix: e.version,
        text: primaryText(e.long_name, e.long_name_zh, lang), altText: e.long_name_zh ?? e.long_name,
      }));
      case "profiles": return catalog.profiles.map((p) => ({
        id: p.name, name: p.name, suffix: p.mode + " · RV" + p.base,
        text: primaryText(p.long_name, p.long_name_zh, lang), altText: p.long_name_zh ?? p.long_name,
      }));
      default: return [];
    }
  }, [section, arch, catalog, lang]);
  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    return q ? entries.filter((e) => [e.name, e.suffix, e.text, e.altText].some((t) => t?.toLowerCase().includes(q))) : entries;
  }, [entries, query]);
  const active = filtered.findIndex((e) => e.id.toLowerCase() === entry?.toLowerCase());
  const page = Math.floor(Math.max(active, 0) / 80) * 80;
  const start = Math.max(0, page - limit);
  const end = page + limit;
  useEffect(() => {
    const box = list.current;
    const current = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (box && current) {
      const top = current.getBoundingClientRect().top - box.getBoundingClientRect().top;
      if (top < 0 || top + current.offsetHeight > box.clientHeight) {
        box.scrollTop += top - box.clientHeight / 2;
      }
    }
  }, [active, mobile]);
  if (!section || !entries.length) return null;
  return (
    <div className="ref-local-nav">
      <label className="ref-search">
        <Search />
        <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(80); }}
          placeholder={t.reference.filterCurrentPlaceholder(t.reference.sections[section])} aria-label={t.reference.filterCurrentAria} />
      </label>
      <div ref={list} className="scroll-quiet ref-nav-scroll">
        {start > 0 && (
          <button className="ref-action my-1" type="button" onClick={() => setLimit(limit + 80)}>
            {t.reference.loadPrevEntries}
          </button>
        )}
        {filtered.slice(start, end).map((e) => (
          <a key={e.id} href={referenceHref(route, section, e.id)}
            aria-current={filtered[active] === e ? "page" : undefined} title={e.text} onClick={onCloseMobile}>
            <code className="truncate">{e.name}</code><small>{e.suffix}</small>
          </a>
        ))}
        {!filtered.length && <div className="ref-empty">{t.reference.noMatchingEntries}</div>}
        {filtered.length > end && (
          <button className="ref-action my-2" type="button" onClick={() => setLimit(limit + 80)}>
            {t.reference.loadMoreRemaining(filtered.length - end)}
          </button>
        )}
      </div>
    </div>
  );
}

function ReferenceNav({ mobile }: { mobile: boolean }) {
  const { t } = useI18n();
  const { route, onCloseMobile } = useReference();
  const counts = useCounts();
  const current = (section?: ReferenceSection) => route.section === section ? "page" : undefined;
  return (
    <nav className="ref-nav scroll-quiet" aria-label={t.reference.navAria}>
      <div className="ref-nav-start">
        <a href={referenceHref(route)} aria-current={current()} onClick={onCloseMobile}><LibraryBig /> {t.reference.overviewLink}</a>
        {mobile && <IconButton aria-label={t.nav.closeDirectoryAria} onClick={onCloseMobile}><X className="size-4" /></IconButton>}
      </div>
      <div className="ref-nav-label">{t.reference.archDirectoryLabel}</div>
      {sections.map(({ id, icon: Icon }) => (
        <a key={id} href={referenceHref(route, id)} aria-current={current(id)} onClick={onCloseMobile}>
          <Icon /> {t.reference.sections[id]} <small>{counts[id].toLocaleString("en")}</small>
        </a>
      ))}
      <a href={referenceHref(route, "configuration")} aria-current={current("configuration")} onClick={onCloseMobile}>
        <ListTree /> {t.reference.sections.configuration}
      </a>
      {route.entry ? <SectionList key={route.section} mobile={mobile} /> : (
        <>
          <div className="ref-nav-label">{t.reference.manualSectionLabel}</div>
          <a href={formatHash({ page: "rules", v: route.v })} onClick={onCloseMobile}><ClipboardCheck /> {t.reference.rulesLink}</a>
        </>
      )}
    </nav>
  );
}

function Overview() {
  const { t } = useI18n();
  const { route, arch, catalog, onOpenSearch } = useReference();
  const counts = useCounts();
  const examples = {
    extensions: arch.extensions.map((e) => e.name),
    instructions: arch.instructions.map((i) => i.id),
    registers: arch.registers.map((c) => c.id),
    profiles: catalog.profiles.map((p) => p.name),
  };
  const picks = {
    extensions: ["I", "M", "C", "V", "Zicsr", "Sm"],
    instructions: ["addi", "lw", "beq", "csrrw", "mret"],
    registers: ["mstatus", "mcause", "satp", "dcsr"],
    profiles: ["RVA23U64", "RVA23S64", "RVB23U64"],
  };
  return (
    <div className="ref-overview">
      <h1>{t.reference.overviewHeading}</h1>
      <p className="ref-subtitle">{t.reference.overviewSubtitle}</p>
      <button className="ref-launch" type="button" onClick={onOpenSearch}>
        <Search /><span className="flex-1">{t.reference.overviewSearchPlaceholder}</span><span className="hidden sm:block"><Kbd>/</Kbd></span>
      </button>
      <EncodingExample />
      <h2 className="ref-index-heading">{t.reference.browseByCategory}</h2>
      <div className="ref-overview-list">
        {sections.map(({ id, icon: Icon }) => {
          const ids = id === "parameters" || id === "traps" ? [] :
            picks[id].filter((name) => examples[id].includes(name));
          return (
            <div key={id}>
              <a href={referenceHref(route, id)}><Icon />{t.reference.sections[id]} <small>{counts[id].toLocaleString("en")}</small></a>
              <div className="ref-examples">
                {id === "traps" ? <a href={referenceHref(route, id)}>{t.reference.trapCodesExample}</a> :
                  id === "parameters" ? <a href={referenceHref(route, id)}>{t.reference.paramsExample}</a> :
                  (ids.length ? ids : examples[id].slice(0, 3)).map((name) => (
                    <a key={name} href={referenceHref(route, id, name)}><code>{name}</code></a>
                  ))}
              </div>
              <a href={referenceHref(route, id)} aria-label={t.reference.browseSectionAria(t.reference.sections[id])}><ChevronRight /></a>
            </div>
          );
        })}
      </div>
      <div className="mt-6 flex flex-wrap gap-x-6 gap-y-3">
        <a className="ref-text-link" href={referenceHref(route, "configuration")}><ListTree /> {t.reference.configureMarchLink} <ArrowRight /></a>
        <a className="ref-text-link" href={formatHash({ page: "rules", v: route.v })}><BookOpen /> {t.reference.browseRulesLink} <ArrowRight /></a>
      </div>
    </div>
  );
}

function ReferenceContent() {
  const { t } = useI18n();
  const props = useReference();
  const { route } = props;
  switch (route.section) {
    case "instructions": return route.entry ? <InstructionPage /> : <CatalogIndex section="instructions" />;
    case "registers": return route.entry ? <RegisterPage /> : <CatalogIndex section="registers" />;
    case "extensions": return route.entry ? <ExtensionPage /> : <CatalogIndex section="extensions" />;
    case "profiles": return route.entry ? <ProfilePage /> : <CatalogIndex section="profiles" />;
    case "traps": return <TrapIndex />;
    case "parameters": return route.entry ? <ParameterPage /> : (
      <div className="ref-index">
        <Breadcrumb /><h1>{t.reference.paramsHeading}</h1>
        <NormativeTool {...props} vParam={props.manualVersion} />
      </div>
    );
    case "configuration": return (
      <div className="ref-index">
        <Breadcrumb /><h1>{t.reference.configHeading}</h1>
        <IsaProfileTool {...props} />
      </div>
    );
    default: return <Overview />;
  }
}

export default function ReferencePage(props: ReferenceProps) {
  const { t } = useI18n();
  const { route, arch, catalog: { meta }, historicalVersion, manualHref, mobileOpen, onCloseMobile } = props;
  const clear = formatHash(withArchitecture(route, {}));
  const symbols = useMemo(() => buildSymbolIndex(props.catalog, arch.width), [props.catalog, arch.width]);
  return (
    <ReferenceContext.Provider value={{ ...props, symbols }}>
      <div className="ref-shell">
        <Directory title={t.reference.directoryTitle} mobileOpen={mobileOpen} onCloseMobile={onCloseMobile}>
          {(mobile) => <ReferenceNav mobile={mobile} />}
        </Directory>
        <main className="ref-main">
          {historicalVersion && (
            <div className="ref-note">
              {t.reference.historicalNote(historicalVersion)} <a href={manualHref}>{t.reference.backToSelectedManual}</a>
            </div>
          )}
          {meta.source_mode !== "live" && <div className="ref-note">{t.reference.demoDataNote}</div>}
          {arch.error && <div className="ref-note">{t.reference.filterNotApplied(arch.error)} <a href={clear}>{t.reference.clearConfig}</a></div>}
          {!route.entry && route.section !== "configuration" && !arch.error && (arch.active || route.xlen) && (
            <div className="ref-scope">
              <span>{t.reference.currentScope}</span>
              <code>{arch.profile ? t.reference.scopeProfileMandatory(arch.profile.name) : route.march || "RV" + route.xlen}</code>
              <a href={clear} aria-label={t.reference.clearScopeAria}><X className="size-3.5" /></a>
            </div>
          )}
          <ReferenceContent key={route.section + "/" + route.entry} />
          <footer className="ref-footer">
            <Database className="size-3.5" />
            <span>Unified DB <code>{meta.udb_ref}</code></span>
            <span>Debug Spec <code>{meta.debug_spec_ref}</code></span>
            <span>{t.reference.builtOn(meta.generated_at.slice(0, 10))}</span>
          </footer>
        </main>
      </div>
    </ReferenceContext.Provider>
  );
}
