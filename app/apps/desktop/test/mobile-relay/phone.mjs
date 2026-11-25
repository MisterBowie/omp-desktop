import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import { MAX_WIRE_BYTES, ProtectedChannel } from "@pi-desktop/mobile-relay";
import { RacpClient } from "@pi-desktop/racp";

export async function openPhone({ relayUrl, serverId, desktopKey, token, binary = true, intercept, preface, onRpc, maxReceiveBytes }) {
  const connectionId = randomBytes(16).toString("base64url");
  const url = new URL(relayUrl);
  url.search = new URLSearchParams({ v: "2", role: "client", serverId, connectionId }).toString();
  const socket = new WebSocket(url, "omp-relay.v1", { perMessageDeflate: false, maxPayload: MAX_WIRE_BYTES });
  const closed = once(socket, "close").then(([code]) => code);
  closed.catch(() => {});
  await once(socket, "open");
  assert.equal(socket.protocol, "omp-relay.v1");
  const auth = Promise.withResolvers();
  let messages, closeHandler, errorHandler, accepted = false, credentialsSent = 0;
  let sent, received;
  const channel = new ProtectedChannel({ role: "phone", desktopKey }, {
    send(frame) {
      sent = frame;
      const out = intercept ? intercept(frame, socket) : frame;
      if (out !== undefined) socket.send(out);
    },
    close: (code, reason) => socket.close(code, reason),
    ready() {
      credentialsSent++;
      channel.send(JSON.stringify({ type: "auth", v: 1, relayUrl, serverId, connectionId, token, ...preface }));
    },
    record(text) {
      if (accepted) { onRpc?.(text); messages?.(text); return; }
      assert.deepEqual(JSON.parse(text), { type: "auth_ok", v: 1 });
      accepted = true;
      auth.resolve();
    },
  }, binary);
  socket.on("message", (data, isBinary) => {
    received = isBinary ? data : data.toString();
    channel.receive(received);
  });
  socket.on("error", error => { auth.reject(error); errorHandler?.(error); });
  socket.on("close", code => {
    auth.reject(Error("phone closed before authentication"));
    channel.dispose();
    closeHandler?.({ code, reason: "closed" });
  });
  auth.promise.catch(() => {});
  const events = [];
  let onDelivery;
  const client = new RacpClient({
    maxReceiveBytes, client: { name: "mobile-test", version: "1" }, reconnect: { enabled: false }, onEvent: e => { events.push(e); onDelivery?.(e); },
    transport: async () => {
      await auth.promise;
      return {
        send: text => channel.send(text), close: () => socket.close(),
        onMessage: fn => { messages = fn; }, onClose: fn => { closeHandler = fn; }, onError: fn => { errorHandler = fn; },
      };
    },
  });
  return { onDelivery(fn) { onDelivery = fn; }, auth: auth.promise, socket, channel, closed, client, events, sent: () => sent, received: () => received,
    credentialsSent: () => credentialsSent, async call(method, params) {
      const caller = new Error(method);
      try { return await client.request(method, params); }
      catch (error) { error.message = method + " — " + error.message; error.stack += "\\n" + caller.stack; throw error; }
    } };
}
