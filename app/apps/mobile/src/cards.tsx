import { useEffect, useState } from "react";
import type { MobileCopy } from "@pi-desktop/i18n/mobile";
import type { RacpInputRequest, RacpPendingPlan, RacpPermissionMode } from "@pi-desktop/shared/racp";
import type { Conversation } from "./conversation";
import { SafeMarkdown, Structured } from "./content";
import { validAnswers } from "./decisions";

type Props = {view: Conversation; copy: MobileCopy};

function QuestionCard({view, copy, card}: Props & {card: RacpInputRequest}) {
  const [choices, setChoices] = useState<(string[] | null)[]>(() => card.questions.map(() => []));
  const [custom, setCustom] = useState<string[]>(() => card.questions.map(() => ""));
  function change(index: number, value: string[] | null, own = "") {
    setChoices(old => old.map((entry, i) => i === index ? value : entry));
    setCustom(old => old.map((entry, i) => i === index ? own : entry));
  }
  const answers = choices.map((items, i) => items && custom[i].trim() ? [...items, custom[i].trim()] : items);
  return <fieldset className="decision" data-card="input" disabled={!view.ready || view.busy.has("write/card/" + card.id)}>
    {card.questions.map((q, i) => <fieldset key={q.id}><legend>{q.question}</legend>
      {q.options.map(option => <label className="choice" key={option}><input type={q.multiSelect ? "checkbox" : "radio"}
        name={q.id} checked={choices[i]?.includes(option) ?? false} onChange={e => {
          const rest = (choices[i] ?? []).filter(v => v !== option);
          change(i, q.multiSelect ? e.target.checked ? [...rest, option] : rest : [option], q.multiSelect ? custom[i] : "");
        }}/>{option}</label>)}
      {q.allowCustom && <label>{copy.custom}<input autoComplete="off" value={custom[i]} onChange={e =>
        change(i, q.multiSelect ? choices[i] ?? [] : [], e.target.value)}/></label>}
      <label className="choice"><input type="checkbox" checked={choices[i] === null}
        onChange={e => change(i, e.target.checked ? null : [])}/>{copy.skip}</label>
    </fieldset>)}
    <button disabled={!validAnswers(card, answers) || card.revision === undefined} onClick={() => void view.answer(card, answers)}>{copy.answer}</button>
  </fieldset>;
}
function PlanCard({view, copy, card}: Props & {card: RacpPendingPlan}) {
  const body = view.reviewed.get(card.id);
  const [mode, setMode] = useState<RacpPermissionMode>();
  const selected = mode && body?.allowedPermissionModes.includes(mode) ? mode : body?.allowedPermissionModes[0];
  return <fieldset className="decision" data-card="plan" disabled={!view.ready || view.busy.has("write/card/" + card.id)}>
    <legend>{card.title}</legend><p>{card.question}</p>
    {body ? <><SafeMarkdown text={body.markdown} copy={copy}/>
      {selected && <label>{copy.permission}<select value={selected} onChange={e => setMode(e.target.value as RacpPermissionMode)}>
        {body.allowedPermissionModes.map(m => <option key={m} value={m}>{m}</option>)}</select></label>}
      <div className="actions"><button disabled={!selected} onClick={() => void view.decide(body, "approve", selected)}>{copy.approve}</button>
        <button className="secondary" onClick={() => void view.decide(body, "reject")}>{copy.reject}</button></div></> :
      <button onClick={() => void view.review(card)} disabled={view.busy.has("plan/" + card.id)}>{copy.review}</button>}
  </fieldset>;
}

export function Cards({view, copy}: Props) {
  const [now, setNow] = useState(Date.now);
  const deadlines = [...view.approvals, ...view.inputs, ...view.plans].flatMap(c => c.expiresAt ? [Date.parse(c.expiresAt)] : []);
  const deadline = Math.min(...deadlines.filter(t => t > now));
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(1000, Math.max(1, deadline - Date.now())));
    return () => clearTimeout(timer);
  }, [now, deadline]);
  const visible = (c: {expiresAt?: string}) => !c.expiresAt || Date.parse(c.expiresAt) > Math.max(now, Date.now());
  return <div className="cards">{view.approvals.filter(visible).map(c =>
    <fieldset className="decision" key={c.id} data-card="tool" disabled={!view.ready || view.busy.has("write/card/" + c.id)}>
      <legend>{c.toolName || copy.waiting_permission}</legend><p>{c.summary}</p>
      <Structured value={c.argsPreview} copy={copy}/><small>{new Intl.NumberFormat(undefined, {style: "unit", unit: "second",
        unitDisplay: "long"}).format(Math.min(120, Math.max(0, Math.ceil((Date.parse(c.expiresAt) - Date.now()) / 1000))))}</small>
      <div className="actions">{c.allowedDecisions.includes("allow-once") && <button onClick={() => void view.tool(c, "allow-once")}>{copy.allow}</button>}
        {c.allowedDecisions.includes("deny") && <button className="secondary" onClick={() => void view.tool(c, "deny")}>{copy.deny}</button>}</div>
    </fieldset>)}
    {view.inputs.filter(visible).map(card => <QuestionCard key={card.id + "/" + card.revision} card={card} view={view} copy={copy}/>)}
    {view.plans.filter(visible).map(card => <PlanCard key={card.id + "/" + card.version} card={card} view={view} copy={copy}/>)}
  </div>;
}
