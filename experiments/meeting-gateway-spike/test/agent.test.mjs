import assert from "node:assert/strict";
import test from "node:test";
import { runAgent } from "../src/agent.mjs";

const config = { name: "Agora", model: "gpt-realtime-2.1", language: "pt", voice: "marin", vadSilence: 450 };

test("the controller opens one voice session across turns and stops on hangup", async () => {
  const actions = [];
  const timings = [];
  const call = {
    state: "in-call",
    mic: {
      async setMuted(muted) {
        actions.push(["muted", muted]);
      },
    },
  };
  let ticks = 0;
  const bridge = {
    async read() {
      ticks += 1;
      const events = ticks > 1 ? [{ type: "response", ms: 100 + ticks }] : [];
      return { connection: "connected", channel: "open", audio: true, events };
    },
    async setEnabled(enabled) {
      actions.push(["enabled", enabled]);
    },
    async close() {
      actions.push("voice-closed");
    },
  };

  await runAgent(config, {
    open: async () => ({
      call,
      async close() {
        actions.push("meet-closed");
      },
    }),
    connect: async () => {
      actions.push("voice-open");
      return bridge;
    },
    pause: async () => {
      if (ticks === 3) call.state = "left";
    },
    report: (event) => {
      if (event.type === "response") timings.push(event.ms);
    },
  });

  assert.deepEqual(timings, [102, 103]);
  assert.deepEqual(actions, [["muted", false], "voice-open", ["enabled", true], "voice-closed", "meet-closed"]);
});

test("meeting is released if the OpenAI handshake fails", async () => {
  let closed = false;
  await assert.rejects(
    runAgent(config, {
      open: async () => ({
        call: { mic: { async setMuted() {} } },
        close: async () => {
          closed = true;
        },
      }),
      connect: async () => {
        throw new Error("handshake refused");
      },
    }),
    /handshake refused/,
  );
  assert.equal(closed, true);
});

test("separate reasoning keeps context and does not speak an interrupted answer", async () => {
  const turns = [
    [],
    [{ type: "transcript", id: "one", text: "Anote abacaxi." }],
    [{ type: "transcript", id: "two", text: "Qual era a palavra?" }],
    [{ type: "speech-started" }],
    [{ type: "transcript", id: "three", text: "Repita a palavra." }],
  ];
  const call = { state: "in-call", mic: { async setMuted() {} } };
  const spoken = [];
  let interrupted;
  let tick = 0;
  await runAgent(
    { ...config, textBrain: true, textModel: "test-text" },
    {
      open: async () => ({ call, async close() {} }),
      connect: async () => ({
        async read() {
          return { connection: "connected", channel: "open", audio: true, events: turns[tick++] };
        },
        async setEnabled() {},
        async close() {},
        async speak(id, text) {
          spoken.push([id, text]);
          return true;
        },
      }),
      answer: async (_config, messages, { signal }) => {
        if (messages.at(-1).content === "Qual era a palavra?") {
          interrupted = signal;
          return new Promise((resolve) =>
            signal.addEventListener("abort", () => resolve("resposta antiga"), { once: true }),
          );
        }
        if (messages.length > 1)
          assert.deepEqual(
            messages.slice(0, 2).map((m) => m.content),
            ["Anote abacaxi.", "Anotei abacaxi."],
          );
        return messages.length > 1 ? "Abacaxi." : "Anotei abacaxi.";
      },
      pause: async () => {
        await new Promise((resolve) => setImmediate(resolve));
        if (tick === turns.length) call.state = "left";
      },
    },
  );
  assert.equal(interrupted?.aborted, true);
  assert.deepEqual(spoken, [
    ["one", "Anotei abacaxi."],
    ["three", "Abacaxi."],
  ]);
});
