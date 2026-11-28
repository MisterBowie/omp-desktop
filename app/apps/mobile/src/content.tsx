import { registerPlugin } from "@capacitor/core";
import type { MobileCopy } from "@pi-desktop/i18n/mobile";
import type { UiMessage } from "@pi-desktop/shared";
import { memo, useState } from "react";
import Markdown from "react-markdown";
import sanitize from "rehype-sanitize";
import gfm from "remark-gfm";
import type { Item } from "./transcript";

const external = registerPlugin<{open(options: {url: string}): Promise<void>}>("ExternalLinks");
export function webAddress(raw?: string) {
  try {
    const url = new URL(raw ?? "");
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Relative paths and non-web URLs stay inert. */ }
}
export const SafeMarkdown = memo(function SafeMarkdown({text, copy}: {text: string; copy: MobileCopy}) {
  const [error, setError] = useState(false);
  return <div className="markdown"><Markdown skipHtml remarkPlugins={[gfm]} rehypePlugins={[sanitize]}
    components={{img: ({alt}) => <span>{alt}</span>, a: ({href, children}) => {
      const url = webAddress(href);
      return url ? <button className="external" onClick={() => {
        if (window.confirm(copy.openLink + "\n\n" + url)) void external.open({url}).catch(() => setError(true));
      }}>{children}</button> : <span>{children}</span>;
    }}}>{text}</Markdown>{error && <p role="alert">{copy.failedAction}</p>}</div>;
});

export function Structured({value, copy}: {value: unknown; copy: MobileCopy}) {
  if (value == null) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return <><pre>{text.slice(0, 32000)}</pre>{text.length > 32000 && <p>{copy.truncated}</p>}</>;
}
export const Entry = memo(function Entry({row, copy, detail}: {row: Item; copy: MobileCopy; detail?: (row: Item) => void}) {
  const data = (row.content ?? {}) as Partial<UiMessage> & {preview?: string; result?: unknown; args?: unknown; partialResult?: unknown};
  const tool = row.itemType === "tool";
  const label = tool ? data.toolName || copy.tool : row.agentName || (data.role ? copy[data.role] : copy.assistant);
  const text = typeof data.content === "string" ? data.content : data.preview;
  const result = data.toolResult ?? data.result ?? data.partialResult;
  return <li className="entry" data-item={row.id} data-kind={row.itemType}>
    <div className="entry-heading"><strong>{label}</strong>{row.agentName && tool && <span>{row.agentName}</span>}
      {row.parentToolCallId && <small>{row.parentToolCallId}</small>}
      {(data.isError || data.error) && <span className="error">{copy.error}</span>}</div>
    {text && <SafeMarkdown text={text} copy={copy}/>}
    {data.thinking && <details><summary>{copy.details}</summary><p>{data.thinking}</p></details>}
    {(tool || data.error || row.itemType === "compaction") && <details><summary>{copy.details}</summary>
      <Structured value={data.toolArgs ?? data.args} copy={copy}/>
      <Structured value={result ?? data.error ?? (!text ? row.content : undefined)} copy={copy}/>
    </details>}
    {row.truncated && <div><small>{copy.truncated}</small>{detail && <button className="minor" onClick={() => detail(row)}>{copy.readDetail}</button>}</div>}
  </li>;
});
