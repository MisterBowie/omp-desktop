import { useRef, useState } from "react";
import type { MobileCopy } from "@pi-desktop/i18n/mobile";
import type { Conversation } from "./conversation";

export function Composer({view, copy}: {view: Conversation; copy: MobileCopy}) {
  const [text, setText] = useState("");
  const composing = useRef(false);
  const busy = view.busy.has("write/composer");
  const turn = view.turnId;
  const send = async (target?: string) => {
    if (composing.current || !text.trim() || busy) return;
    if (await view.send(text, target)) setText(current => current === text ? "" : current);
  };
  return <fieldset className="composer" disabled={!view.ready}>
    <label>{copy.message}<textarea rows={2} value={text} autoComplete="off" onChange={e => setText(e.target.value)}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={e => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !composing.current) {
          e.preventDefault(); void send();
        }
      }}/></label>
    <div className="actions"><button data-action="send" disabled={!text.trim() || busy} onClick={() => void send()}>{turn ? copy.queue : copy.send}</button>
      {turn && <><button className="secondary" data-action="steer" disabled={!text.trim() || busy} onClick={() => void send(turn)}>{copy.steer}</button>
        <button className="secondary" data-action="stop" disabled={view.busy.has("write/stop")} onClick={() => void view.stop(turn)}>{copy.stop}</button></>}
    </div>
  </fieldset>;
}
