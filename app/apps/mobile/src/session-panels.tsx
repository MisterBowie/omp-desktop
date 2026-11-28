import { useEffect, useState } from "react";
import type { MobileCopy } from "@pi-desktop/i18n/mobile";
import type { Conversation, Models } from "./conversation";
import { Entry } from "./content";

type Props = {view: Conversation; copy: MobileCopy};
export function ChildrenPanel({view, copy}: Props) {
  useEffect(() => { if (view.ready) void view.listChildren(); }, [view, view.ready, view.draftVersion]);
  return <div className="panel"><h2>{copy.agents}</h2>
    {view.children?.length === 0 && <p>{copy.noAgents}</p>}
    {view.children?.map(child => <button className="session-row" key={child.id} data-action="child"
      aria-pressed={child.id === view.child?.id} disabled={!view.ready} onClick={() => void view.readChild(child.id)}>
      <strong>{child.name}</strong><small>{child.status} · {child.parentToolCallId}</small></button>)}
    {view.nextChildren && <button className="minor" disabled={!view.ready} onClick={() => void view.listChildren(true)}>{copy.more}</button>}
    {view.child && <>{view.child.reset && <p role="status">{copy.reset}</p>}
      <ol className="entries">{view.child.items.map(row => <Entry key={row.id} row={row} copy={copy}/>)}</ol>
      {view.child.next && <button className="secondary" data-action="more-child" disabled={!view.ready}
        onClick={() => void view.readChild(view.child!.id, true)}>{copy.more}</button>}</>}
  </div>;
}
function ModelForm({view, copy, models}: Props & {models: Models}) {
  const {current, allowedModes, options} = models;
  const [index, select] = useState(options.findIndex(o => o.modelId === current.modelId && o.providerId === current.providerId));
  const [mode, setMode] = useState(current.mode);
  const [thinking, setThinking] = useState(current.thinkingLevel);
  const picked = options[index];
  const changed = !!picked && (picked.providerId !== current.providerId || picked.modelId !== current.modelId ||
    mode !== current.mode || thinking !== current.thinkingLevel);
  return <><p className="model-current" data-current-model={current.modelId}>{[current.providerLabel, current.label ?? current.modelId, current.mode, current.thinkingLevel].filter(Boolean).join(" · ")}</p>
    <fieldset disabled={!view.ready || view.busy.has("write/models")}>
      <label>{copy.model}<select value={index} data-field="model" onChange={e => {
        const n = Number(e.target.value); select(n);
        if (!options[n].thinkingLevels.includes(thinking)) setThinking(options[n].thinkingLevels[0]);
      }}>
        {index < 0 && <option value={-1}>{current.label ?? current.modelId ?? "—"}</option>}
        {options.map((o, i) => <option key={JSON.stringify([o.providerId, o.modelId])} value={i}>{o.providerLabel} · {o.label}</option>)}
      </select></label>
      <label>{copy.mode}<select data-field="mode" value={mode} onChange={e => setMode(e.target.value)}>
        {!allowedModes.includes(mode) && <option disabled>{mode}</option>}
        {allowedModes.map(m => <option key={m}>{m}</option>)}</select></label>
      <label>{copy.thinking}<select value={thinking} onChange={e => setThinking(e.target.value)}>
        {picked?.thinkingLevels.map(m => <option key={m}>{m}</option>)}</select></label>
      <button data-action="apply-model" disabled={!changed || !allowedModes.includes(mode)} onClick={() => picked && void view.configure(models,
        {providerId: picked.providerId, modelId: picked.modelId, mode, thinkingLevel: thinking})}>{copy.apply}</button>
    </fieldset></>;
}
export function ModelPanel({view, copy}: Props) {
  useEffect(() => { if (view.ready) void view.loadModels(); }, [view, view.ready, view.draftVersion]);
  return <div className="panel"><h2>{copy.model}</h2>{view.models &&
    <ModelForm key={view.models.revision} view={view} copy={copy} models={view.models}/>}</div>;
}
