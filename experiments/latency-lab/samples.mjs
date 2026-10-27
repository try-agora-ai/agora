import { randomUUID } from "node:crypto";
import { addRoomAgent, addRoomMember, createRoom, entryAccess } from "@agora/domain";
import { api, checked, waitMark } from "./browser.mjs";
import { browserProbe } from "./browser-probe.mjs";
import { delay, epoch, print, record } from "./common.mjs";
import {
  measureAgent,
  measureMessage,
  measureOpening,
  measureOptimistic,
  measurePlannedClose,
  measureReconnect,
  measureTyping,
} from "./measurements.mjs";
import { startDelayProxy } from "./proxy.mjs";

async function runSample(sample, steps) {
  let typingStart;
  for (const [step, measure] of [
    ["planned-close", measurePlannedClose],
    ["message", measureMessage],
    ["typing", measureTyping],
    ["reconnect", measureReconnect],
    ["optimistic", measureOptimistic],
    ["agent", measureAgent],
    ["opening", measureOpening],
  ]) {
    if (!steps.has(step)) continue;
    sample.state.scope.check();
    const result = await measure(sample);
    if (step === "typing") typingStart = result;
  }
  return typingStart;
}

export async function runMatrix(state, { output, rtts, counts, iterations, steps, streamLifetimeMs }) {
  const { stack, scope, deps, owner, people, agent, browser } = state;
  for (const rtt of rtts) {
    const proxy = await scope.acquire(
      () => startDelayProxy(stack.webUrl, rtt),
      (value) => value.close(),
      (value) => ({ address: new URL(value.url).host }),
    );
    for (let i = 0; i < 20; i++) {
      const began = epoch();
      const response = await fetch(`${proxy.url}/api/health`);
      await response.arrayBuffer();
      record(`${output}/network.jsonl`, { rtt, duration: epoch() - began });
    }
    for (const count of counts) {
      print(`Scenario: ${count} people, ${rtt} ms RTT`);
      const room = checked(await createRoom(deps, owner, { name: `Lab ${count} ${rtt}` }));
      for (const person of people.slice(1, count))
        checked(
          await addRoomMember(deps, owner, { roomId: room.id, eventId: randomUUID(), userId: person.id }, entryAccess),
        );
      checked(await addRoomAgent(deps, owner, { roomId: room.id, eventId: randomUUID(), agentId: agent.id }));
      const roomId = `room_${room.id}`;
      const contexts = [];
      const pages = [];
      for (const person of people.slice(0, count)) {
        const context = await browser.newContext({ baseURL: proxy.url, viewport: { width: 1000, height: 760 } });
        contexts.push(context);
        await context.addCookies(person.cookies);
        await context.addInitScript(browserProbe);
        const page = await context.newPage();
        pages.push(page);
        try {
          await page.goto(`/rooms/${roomId}`);
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes("ERR_NETWORK_CHANGED")) throw error;
          record(`${output}/setup-errors.jsonl`, {
            count,
            rtt,
            stage: "untimed initial navigation",
            error: "ERR_NETWORK_CHANGED",
          });
          await page.goto(`/rooms/${roomId}`);
        }
        await page.getByRole("log", { name: "Conversation" }).waitFor();
        await waitMark(page, "m => m.kind === 'ready'");
      }
      const sender = pages[0];
      const receiverPage = pages.at(-1);
      const base = { count, rtt };
      // Warm up the persisted message path; exclude it from measured samples.
      await api(sender, `/rooms/${roomId}/messages`, { eventId: randomUUID(), text: "Warmup" });
      for (let i = 0; i < iterations; i++) {
        scope.check();
        const typingStart = await runSample(
          { state, output, base, i, streamLifetimeMs, pages, sender, receiverPage, count, roomId, people, contexts },
          steps,
        );
        // Keep every signal of the single person's typing rate limit outside the next sample's two seconds.
        const elapsed = typingStart === undefined ? Number.POSITIVE_INFINITY : epoch() - typingStart;
        if (elapsed < 2050) await delay(2050 - elapsed);
        // Bound probe memory and evidence: measured marks have already been saved.
        // browserProbe holds the original array; clearing in place is required.
        for (const page of pages)
          await page.evaluate(() => {
            window.lab.marks.length = 0;
          });
        print(`Sample ${i + 1}/${iterations}: ${count} people, RTT ${rtt}`);
      }
      for (const context of contexts) await context.close();
    }
  }
}
