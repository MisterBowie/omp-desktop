import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { once } from "node:events";
import { IPC } from "@pi-desktop/shared";
import { until, stopped } from "./fixture.mjs";
import { askTurn, writeTurn, planTurn, settled } from "./session-seed.mjs";

/** Evaluate only this fixture's foreground document. Never include CDP arguments or content in errors. */
export async function connectPage(port, pageOrigin) {
  const origin = "http://127.0.0.1:" + Number(port);
  const target = await until(async () => {
    try {
      const targets = await (await fetch(origin + "/json/list")).json();
      return targets.find(t => t.type === "page" && new URL(t.url).origin === pageOrigin);
    } catch { return false; }
  }, "foreground fixture document", 60000);
  const endpoint = new URL(target.webSocketDebuggerUrl);
  assert.equal(endpoint.host, new URL(origin).host);
  const socket = new WebSocket(endpoint);
  await once(socket, "open");
  const pending = new Map();
  let next = 0;
  socket.onmessage = event => {
    const response = JSON.parse(event.data);
    const complete = pending.get(response.id);
    if (complete) { pending.delete(response.id); complete(response); }
  };
  async function rpc(method, params) {
    const id = ++next;
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error("CDP timeout")); }, 12000);
      pending.set(id, r => { clearTimeout(timer); resolve(r); });
      socket.send(JSON.stringify({id, method, params}));
    });
    assert.ok(!response.error, "CDP command rejected");
    return response.result;
  }
  async function evaluate(expression) {
    const result = await rpc("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true});
    const exceptionClass = result.exceptionDetails?.exception?.className;
    assert.ok(!result.exceptionDetails, "Fixture document rejected evaluation " +
      (/^[A-Za-z]{1,32}$/.test(exceptionClass ?? "") ? exceptionClass : ""));
    return result.result.value;
  }
  const query = s => "document.querySelector(" + JSON.stringify(s) + ")";
  const wait = (expr, label, ms) => until(() => evaluate(expr), label, ms);
  const click = async s => {
    await wait(query(s) + " && !" + query(s) + ".matches(':disabled')", "enabled " + s);
    await evaluate(query(s) + ".click()");
  };
  const fill = async (selector, value) => {
    await evaluate(`(() => {
      const el = ${query(selector)};
      const select = el.tagName === "SELECT";
      Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(select ? "change" : "input", {bubbles:true}));
    })()`);
  };
  return {rpc, evaluate, wait, click, fill, close: () => socket.close()};
}

export async function sessionJourney(f, ui, {input, log}) {
  const {wait, click, fill, evaluate} = ui;
  const dataFresh = "document.querySelector('[data-online=true][data-fresh=true]')";
  await wait("!!" + dataFresh, "fresh session list");
  await click("[data-session]");
  await wait("!!document.querySelector('[data-action=history]')", "native page");
  const count = "document.querySelectorAll('.entries [data-item]').length";
  const first = await evaluate(count);
  await click("[data-action=history]");
  await wait(count + " > " + first, "earlier native entries");
  await click("[data-kind=tool] summary");
  assert.ok(await evaluate("!!document.querySelector('[data-kind=tool] details[open] pre')"));
  await click("[data-tab=agents]");
  await click("[data-action=child]");
  await wait(count + " > 0", "child entry");
  const childCount = await evaluate(count);
  await click("[data-action=more-child]");
  await wait(count + " > " + childCount, "second child page");
  log("PASS_HISTORY_TOOL_CHILD");
  await click("[data-tab=model]");
  await wait("!!document.querySelector('[data-field=model]')", "current model");
  await fill("[data-field=model]", "1");
  await click("[data-action=apply-model]");
  await wait("!!document.querySelector('[data-current-model=local-second]')", "desktop model confirmation");
  await click("[data-tab=conversation]");
  f.provider.script([askTurn(), writeTurn(), stopped]);
  const before = f.terminal.length;
  await input(ui, f);
  await wait("!!document.querySelector('[data-card=input]')", "desktop received composed text");
  await fill("textarea", "Add guidance");
  await click("[data-action=steer]");
  await wait("document.querySelector('textarea').value === ''", "steer accepted");
  await click("[data-card=input] input[type=radio]");
  await click("[data-card=input] button");
  await click("[data-card=tool] button.secondary");
  await settled(f, before);
  await wait("!document.querySelector('[data-card]')", "settled decisions");
  log("PASS_SEND_STEER_ASK_TOOL");

  await click("[data-tab=model]");
  await wait("!!document.querySelector('[data-field=mode]')", "model controls");
  await fill("[data-field=mode]", "plan");
  await click("[data-action=apply-model]");
  await until(async () => (await f.host.call("session.get", {id:f.id})).session.mode === "plan", "desktop plan mode");
  await click("[data-tab=conversation]");
  f.provider.script([planTurn(), stopped]);
  const turn = f.terminal.length;
  await fill("textarea", "Make a plan"); await click("[data-action=send]");
  await click("[data-card=plan] button");
  await wait("!!document.querySelector('[data-card=plan] .markdown')", "verified plan body");
  assert.ok(await evaluate("document.querySelector('[data-card=plan] select').options.length === 1"));
  await click("[data-card=plan] button.secondary");
  await settled(f, turn);
  await wait("!document.querySelector('[data-card=plan]')", "plan settled");
  await click("[data-tab=model]");
  await wait("!!document.querySelector('[data-field=mode]')", "mode options");
  await fill("[data-field=mode]", "agent"); await click("[data-action=apply-model]");
  await until(async () => (await f.host.call("session.get", {id:f.id})).session.mode === "agent", "desktop agent mode");
  await click("[data-tab=conversation]");
  log("PASS_PLAN_MODEL_MODE");

  let finish;
  const waitFor = new Promise(resolve => { finish = resolve; });
  const previous = f.terminal.length;
  f.provider.script([{text:"Stream checkpoint", waitFor, finish:"stop"}]);
  try {
    await fill("textarea", "Stream"); await click("[data-action=send]");
    await wait("document.querySelector('.entries').textContent.includes('Stream checkpoint')", "streaming text");
    f.network(false);
    await wait("!!document.querySelector('[data-online=false] [data-gap]')", "offline and explicit gap");
    finish(); await settled(f, previous); f.network(true);
    await wait("!!" + dataFresh + " && document.querySelector('.entries').textContent.includes('Stream checkpoint')", "reconciled view", 60000);
  } finally { finish(); f.network(true); }
  f.provider.script([askTurn(), stopped]);
  const stopping = f.terminal.length;
  await fill("textarea", "Stop this turn"); await click("[data-action=send]");
  await wait("!!document.querySelector('[data-card=input]')", "active turn");
  await click("[data-action=stop]"); await settled(f, stopping);
  await wait("!document.querySelector('[data-action=stop]') && !document.querySelector('[data-card=input]')", "confirmed stop");
  assert.ok(await evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"));
  const stored = await evaluate("(async () => [localStorage.length,sessionStorage.length,(await indexedDB.databases()).length,(await caches.keys()).length,document.cookie.length])()");
  assert.ok(stored.every(n => n === 0), "Web storage must stay empty");
  const state = await f.invoke(IPC.invoke.sessionGet, [{id:f.id}]);
  assert.ok(state.session.messages.length);
  log("PASS_RECOVERY_STOP_STORAGE_LAYOUT");
}

export async function simulatedIme(ui, f) {
  const before = f.provider.requests.length;
  await ui.evaluate("document.querySelector('textarea').focus()");
  await ui.rpc("Input.imeSetComposition", {text:"中文",selectionStart:2,selectionEnd:2});
  await ui.evaluate("document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}))");
  await ui.click("[data-action=send]");
  await pause(150);
  assert.equal(f.provider.requests.length, before, "composing Enter and tap did not submit");
  await ui.rpc("Input.insertText", {text:"中文输入"});
  await ui.click("[data-action=send]");
}
