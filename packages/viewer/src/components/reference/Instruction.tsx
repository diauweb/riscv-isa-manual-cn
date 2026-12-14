import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Minus, Plus, RotateCcw } from "lucide-react";
import { formatHash, referenceRoute } from "../../lib/route";
import { useI18n } from "../../lib/i18n";
import { findInstruction, referenceHref } from "../../lib/reference";
import {
  decodeInstruction, detectInstInput, encodeAssembly, formatRegister, instructionExample,
  packVariableIntoWord, type DecodedInstruction, type DecodedVariable,
} from "../../lib/tools";
import { toolsInstDetailsQueryOptions } from "../../utils/dataClient";
import { BitRuler } from "../tools/BitRuler";
import { ShikiCode } from "../ShikiCode";
import { Spinner } from "../ui";
import { CopyButton, ExtensionLinks, MissingEntry, ReferenceDocument, useReference } from "./Document";


export function EncodingExample() {
  const { locale, t } = useI18n();
  const { catalog, route, arch, demoMode, dataVersion } = useReference();
  const details = useQuery(toolsInstDetailsQueryOptions(demoMode, dataVersion));
  const [imm, setImm] = useState(-16);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const asm = "addi a0, a1, " + imm;
  if (!details.data) return details.isPending ? <div className="ref-sample-pending" /> : null;
  const result = encodeAssembly(asm, catalog, details.data, { xlen: arch.width, locale });
  if (!result.ok || !arch.includesInst(result.decoded.inst)) return null;
  const { decoded } = result;
  const href = formatHash({ ...referenceRoute(route, "instructions", decoded.inst.id), q: asm });
  const segment = decoded.segments.find((s) => (s.groupId ?? s.id) === (hovered ?? selected));
  return (
    <section className="ref-sample" aria-label={t.instruction.exampleAria}>
      <div className="ref-sample-line">
        <a href={href}><strong>addi</strong> a0, a1, <b>{imm}</b></a>
        <div className="ref-stepper">
          <button type="button" aria-label={t.instruction.decreaseImmAria} disabled={imm === -2048} onClick={() => setImm(imm - 1)}><Minus /></button>
          <button type="button" aria-label={t.instruction.increaseImmAria} disabled={imm === 2047} onClick={() => setImm(imm + 1)}><Plus /></button>
        </div>
        <code>{decoded.hex}</code>
      </div>
      <BitRuler width={32} segments={decoded.segments} value={decoded.word}
        selectedId={selected} hoveredId={hovered} onHoverChange={setHovered}
        onSelectSegment={(s) => setSelected(s.groupId ?? s.id)} />
      <div className="ref-sample-bottom">
        <span>{segment?.description ?? t.instruction.exampleHint}</span>
        <a className="ref-text-link" href={href}>{t.instruction.viewInstruction} <ArrowRight /></a>
      </div>
    </section>
  );
}


function Operand({ variable: v, onRaw }: { variable: DecodedVariable; onRaw: (raw: number) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const reg = v.regInfo;
  if (reg) {
    const start = v.value - v.rawValue;
    return (
      <select value={v.rawValue} aria-label={v.name} onChange={(e) => onRaw(Number(e.target.value))}>
        {Array.from({ length: Math.min(32, 2 ** v.bitWidth) }, (_, i) => {
          const r = formatRegister(reg.regFile, i + start);
          return <option key={i} value={i}>{r.abi}{r.canonical !== r.abi && " · " + r.canonical}</option>;
        })}
      </select>
    );
  }
  const shift = 2 ** v.leftShift;
  const bound = 2 ** (v.bitWidth - (v.signExtend ? 1 : 0));
  const min = v.signExtend ? -bound * shift : 0;
  const max = (bound - 1) * shift;
  const valid = (value: string) => value.trim() !== "" && Number.isInteger(Number(value) / shift)
    && Number(value) >= min && Number(value) <= max;
  return (
    <div>
      <input aria-label={v.name} type="text" spellCheck={false} value={draft ?? String(v.value)}
        aria-invalid={draft !== null && !valid(draft)}
        onFocus={(e) => e.currentTarget.select()} onBlur={() => setDraft(null)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onChange={(e) => {
          const value = e.target.value;
          setDraft(value);
          if (valid(value)) onRaw(Number(value) / shift);
        }} />
      {draft !== null && !valid(draft) && <small role="alert">{t.instruction.rangeError(min, max, shift)}</small>}
    </div>
  );
}

function Encoding({ decoded }: { decoded: DecodedInstruction }) {
  const { t } = useI18n();
  const { route, onUpdateRoute } = useReference();
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const { inst, variables, word, width, hex, binary, disassembly, disassemblyCanonical } = decoded;
  const littleEndian = Array.from({ length: width / 8 }, (_, i) =>
    ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, "0")).join(" ");
  const updateField = (v: DecodedVariable, raw: number) => {
    const packed = packVariableIntoWord(word, { name: v.name, location: v.location, left_shift: v.leftShift }, raw);
    onUpdateRoute({ q: "0x" + packed.toString(16).padStart(width / 4, "0") });
  };
  const segment = decoded.segments.find((s) => (s.groupId ?? s.id) === (hovered ?? selected));
  return (
    <>
      <div className="ref-encoding">
        <div className="ref-code-line">
          <ShikiCode language="riscv">{disassembly}</ShikiCode><CopyButton text={disassembly} label={t.instruction.copyAsm} />
          <div className="ml-auto flex items-center gap-1">
            <code>{hex}</code><CopyButton text={hex} label={t.instruction.copyMachineCode} />
          </div>
        </div>
        <BitRuler width={width} segments={decoded.segments} value={word}
          selectedId={selected} hoveredId={hovered} onHoverChange={setHovered}
          onSelectSegment={(s) => setSelected(s.groupId ?? s.id)} />
        <div className="ref-sample-bottom">
          <span>{segment?.description ?? t.instruction.encodingHint}</span>
          <button className="ref-action" type="button" onClick={() => { onUpdateRoute({ q: undefined }); setSelected(null); }}>
            <RotateCcw /> {t.instruction.resetExample}
          </button>
        </div>
        {variables.length > 0 && (
          <div className="ref-operand-list">
            {[...variables].sort((a, b) => inst.assembly.indexOf(a.name) - inst.assembly.indexOf(b.name)).map((v) => (
              <div key={v.name} data-active={v.name === (hovered ?? selected)}
                onMouseEnter={() => setHovered(v.name)} onMouseLeave={() => setHovered(null)}
                onFocus={() => setSelected(v.name)}>
                <span><strong>{v.name}</strong><small>[{v.location}]</small></span>
                <Operand variable={v} onRaw={(raw) => updateField(v, raw)} />
                {v.csrMatch && <a className="ref-text-link" href={referenceHref(route, "registers", v.csrMatch.id)}>{v.csrMatch.name} <ArrowRight /></a>}
                {v.violatedNot && <small className="text-[var(--del-line)]">{t.instruction.reservedValue}</small>}
              </div>
            ))}
          </div>
        )}
        {decoded.warnings.map((warning) => <p key={warning} className="ref-note">{warning}</p>)}
      </div>
      <dl className="ref-definitions ref-code-info">
        {disassembly !== disassemblyCanonical && <><dt>{t.instruction.canonicalRegsLabel}</dt><dd><ShikiCode language="riscv">{disassemblyCanonical}</ShikiCode></dd></>}
        <dt>{t.instruction.littleEndianLabel}</dt><dd><code>{littleEndian}</code><CopyButton text={littleEndian} label={t.instruction.littleEndianLabel} /></dd>
        <dt>{t.instruction.binaryLabel}</dt><dd><code>{binary.replace(/(.{4})(?=.)/g, "$1 ")}</code><CopyButton text={"0b" + binary} label={t.instruction.binaryLabel} /></dd>
      </dl>
      {variables.map((v) => v.immSteps && (
        <details key={v.name} className="ref-disclosure">
          <summary>{t.instruction.immDerivationTitle(v.name, v.value)}</summary>
          {v.immSteps.map((step) => <div key={step.title}><p>{step.title}</p><code>{step.detail}</code></div>)}
        </details>
      ))}
    </>
  );
}

export function InstructionPage() {
  const { locale, t } = useI18n();
  const { route, arch, catalog, demoMode, dataVersion } = useReference();
  const inst = findInstruction(catalog, route.entry!, arch.width);
  const query = useQuery(toolsInstDetailsQueryOptions(demoMode, dataVersion));
  if (!inst) return <MissingEntry />;
  if (query.isPending) return <Spinner label={t.instruction.loadingInst} />;
  if (query.error) return <p role="alert">{t.instruction.loadInstError(query.error.message)}</p>;
  const detail = query.data.instructions[inst.id];
  if (!detail) return <MissingEntry />;
  const xlen = inst.xlen ?? arch.width;
  const input = route.q && detectInstInput(route.q);
  const encoded = input && input.kind === "assembly" ? encodeAssembly(route.q!, catalog, query.data, { xlen, locale }) : null;
  const word = input && input.kind === "word" ? input.word : encoded?.ok ? encoded.word : instructionExample(inst, detail);
  const result = decodeInstruction(word, catalog, query.data, { xlen, width: inst.length, preferId: inst.id, locale });
  const matches = result.ok && result.decoded.inst.id === inst.id && (!input || input.kind !== "word" || input.width === inst.length);
  const decoded = matches && result.ok ? result.decoded : undefined;
  const variants = catalog.instructions.filter((i) => i.id !== inst.id && i.name === inst.name);
  return (
    <ReferenceDocument name={inst.name.toUpperCase()} subtitle={inst.long_name} subtitleZh={inst.long_name_zh} description={detail.description} descriptionHtml={detail.description_html} descriptionZh={detail.description_zh} descriptionZhHtml={detail.description_zh_html}
      anchor={inst.manual_anchor} width={xlen} outsideScope={!arch.includesInst(inst)} meta={<>
        <code>{t.instruction.bitWidthTag(inst.length)}</code>{inst.xlen && <code>RV{inst.xlen}</code>}
        <ExtensionLinks names={inst.exts} />
      </>}
      sections={[
        { id: "encoding", title: t.instruction.encodingSection, content: <>
          {encoded?.ok && encoded.pseudoExpanded && <p className="ref-note">{t.instruction.pseudoExpanded(encoded.pseudoExpanded)}</p>}
          {decoded && (!route.q || (input && input.kind === "word") || encoded?.ok)
            ? <Encoding decoded={decoded} />
            : <div className="ref-note">{t.instruction.inputMismatch} <a href={referenceHref(route, "instructions", inst.id)}>{t.instruction.resetInput}</a></div>}
        </> },
        !!detail.operation && { id: "operation", title: t.instruction.operationSection, content: (
          <div className="ref-code-block ref-operation">
            <CopyButton label={t.instruction.copyOperation} text={detail.operation} />
            <pre><ShikiCode language="riscv-idl">{detail.operation}</ShikiCode></pre>
          </div>
        ) },
        !!(variants.length || decoded?.alternatives.length) && { id: "related", title: t.instruction.relatedSection, content: (
          <div className="ref-members">
            {[...new Set([...variants, ...(decoded?.alternatives ?? [])])].map((item) => (
              <a key={item.id} className="ref-token" href={referenceHref(route, "instructions", item.id)}>
                {item.name}{item.xlen && " · RV" + item.xlen}
              </a>
            ))}
          </div>
        ) },
      ]}>
      <div className="ref-syntax">
        <span>{t.instruction.assemblySyntax}</span> <ShikiCode language="riscv">{[inst.name, inst.assembly].filter(Boolean).join(" ")}</ShikiCode>
        <a className="ref-text-link ml-auto" href={referenceHref(route, "instructions")}>{t.instruction.encodeOtherInst} <ArrowRight /></a>
      </div>
    </ReferenceDocument>
  );
}
