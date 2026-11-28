import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MobileCopy } from "@pi-desktop/i18n/mobile";
import { Cards } from "./cards";
import { Composer } from "./composer";
import { Entry } from "./content";
import type { Conversation } from "./conversation";
import type { RemoteSessions } from "./remote-sessions";
import { ChildrenPanel, ModelPanel } from "./session-panels";

function Timeline({view, copy}: {view: Conversation; copy: MobileCopy}) {
  const pane = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const anchor = useRef<{id: string; top: number} | undefined>(undefined);
  useLayoutEffect(() => {
    const el = pane.current;
    if (!el) return;
    if (anchor.current && !view.busy.has("history")) {
      const node = el.querySelector('[data-item="' + CSS.escape(anchor.current.id) + '"]');
      if (node) el.scrollTop += node.getBoundingClientRect().top - anchor.current.top;
      anchor.current = undefined;
    } else if (follow.current && !anchor.current) el.scrollTop = el.scrollHeight;
  });
  return <><div className="transcript" ref={pane} onScroll={e => {
    const el = e.currentTarget; follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
  }}>
    {view.older && <button className="minor" data-action="history" disabled={!view.ready || view.busy.has("history")} onClick={() => {
      const first = pane.current?.querySelector<HTMLElement>("[data-item]");
      if (first?.dataset.item) anchor.current = {id: first.dataset.item, top: first.getBoundingClientRect().top};
      follow.current = false;
      void view.history();
    }}>{copy.older}</button>}
    <ol className="entries">{view.rows.map(row => <Entry key={row.id} row={row} copy={copy} detail={r => void view.detail(r)}/>)}</ol>
    <Cards key={view.draftVersion} view={view} copy={copy}/>
  </div><Composer key={view.draftVersion} view={view} copy={copy}/></>;
}
function Session({view, copy}: {view: Conversation; copy: MobileCopy}) {
  const [tab, setTab] = useState<"conversation" | "agents" | "model">("conversation");
  return <><nav className="tabs">{(["conversation", "agents", "model"] as const).map(k =>
    <button className="tab" aria-current={k === tab ? "page" : undefined} key={k} data-tab={k} onClick={() => setTab(k)}>{copy[k]}</button>)}</nav>
    {view.gap && <p className="notice" data-gap>{copy.gap}</p>}
    {view.notice && <p role="alert" className="notice">{copy[view.notice]}</p>}
    {tab === "conversation" ? <Timeline view={view} copy={copy}/> : tab === "agents" ?
      <ChildrenPanel view={view} copy={copy}/> : <ModelPanel view={view} copy={copy}/>}</>;
}
export function SessionScreen({remote, copy, lock}: {remote: RemoteSessions; copy: MobileCopy; lock: () => void}) {
  useSyncExternalStore(remote.listen, remote.versionOf);
  const view = remote.selected, selected = remote.rows.find(s => s.id === view?.id);
  const fresh = remote.fresh && (!view || view.ready);
  return <article className="workspace" data-page="connected" data-online={remote.online} data-fresh={fresh}>
    <header><span>OMP Remote</span><button className="minor" onClick={lock}>{copy.lock}</button></header>
    <div className="health" role="status"><span>{remote.online ? copy.connected : copy.offline}</span><span>{fresh ? copy.current : copy.syncing}</span></div>
    {view && <button className="back minor" onClick={() => remote.select()}>‹ {copy.list}</button>}
    <h1>{view ? selected?.title || copy.conversation : copy.list}</h1>
    {view ? <Session key={view.id} view={view} copy={copy}/> :
      <div className="session-list">{remote.fresh && !remote.rows.length && <p>{copy.empty}</p>}
        {remote.rows.map(row => <button key={row.id} className="session-row" data-session={row.id} disabled={!remote.fresh} onClick={() => void remote.select(row.id)}>
          <span>{row.workspaceLabel || row.projectId}</span><strong>{row.title || copy.conversation}</strong>
          <small>{copy[row.planningState === "awaiting_approval" ? "waiting_permission" : row.status]}{row.queuedTurnIds.length > 0 && " · " + copy.queued + " " + row.queuedTurnIds.length}</small>
        </button>)}</div>}
  </article>;
}
