import { randomUUID } from "node:crypto";
import { api, marks, waitMark } from "./browser.mjs";
import { delay, epoch, record } from "./common.mjs";

// Enough for every stream's last read after delivering the message.
const SETTLE_MS = 250;

export async function measurePlannedClose(sample) {
  const { output, base, i, streamLifetimeMs, receiverPage, count, people } = sample;
  // The server closes this tab's stream when its shortened lifetime ends; the client opens the next one.
  const before = (await marks(receiverPage)).length;
  const start = epoch();
  await receiverPage.waitForFunction(
    ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "ready"),
    { index: before },
    { timeout: streamLifetimeMs + 30000, polling: 10 },
  );
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "planned-close",
    i,
    start,
    userId: `user_${people[count - 1].id}`,
    marks: (await marks(receiverPage)).slice(before),
  });
}

export async function measureMessage(sample) {
  const { state, output, base, i, pages, sender, roomId } = sample;
  const allMarks = () => Promise.all(pages.map((page) => marks(page)));
  const token = `LAB${++state.sequence}`;
  const eventId = randomUUID();
  const start = epoch();
  await api(sender, `/rooms/${roomId}/messages`, { eventId, text: token });
  await Promise.all(pages.map((page) => waitMark(page, `m => m.kind === 'frame' && m.id === '${token}'`)));
  const snapshot = await allMarks();
  const end = epoch();
  // Each stream reads once more after delivering, to find the end of the log: the count of the statements
  // behind this message ends here, before the next step makes the subscriber read for something else.
  await delay(SETTLE_MS);
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "message",
    i,
    token,
    eventId,
    start,
    sender: snapshot[0],
    recipients: snapshot.map((list) => list.filter((m) => m.eventId === eventId || m.id === token)),
    end,
    settled: epoch(),
  });
}

export async function measureTyping(sample) {
  const { output, base, i, pages, receiverPage, count, roomId } = sample;
  const typingPage = pages[count > 1 ? 1 : 0];
  const typingBefore = (await marks(receiverPage)).length;
  const typingStart = epoch();
  await api(typingPage, "/realtime/typing", { roomId, typing: true });
  if (count > 1 && typingPage !== receiverPage) {
    await receiverPage.waitForFunction(
      ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "room.typing" && m.typing.length > 0),
      { index: typingBefore },
    );
  }
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "typing",
    i,
    start: typingStart,
    marks: (await marks(receiverPage)).slice(typingBefore),
    observed: count > 1 && typingPage !== receiverPage,
  });
  await api(typingPage, "/realtime/typing", { roomId, typing: false });

  return typingStart;
}

export async function measureReconnect(sample) {
  const { state, output, base, i, sender, receiverPage, roomId } = sample;
  // Force the actual application's reconnection path, retaining its seq and one-second retry.
  const reconnectBefore = (await marks(receiverPage)).length;
  const reconnectStart = await receiverPage.evaluate(() => {
    const source = window.lab.sources.at(-1);
    const start = performance.timeOrigin + performance.now();
    source.close();
    source.onerror?.(new Event("error"));
    return start;
  });
  const missedToken = `LAB${++state.sequence}`;
  const missedId = randomUUID();
  await api(sender, `/rooms/${roomId}/messages`, { eventId: missedId, text: missedToken });
  await receiverPage.waitForFunction(({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "ready"), {
    index: reconnectBefore,
  });
  await waitMark(receiverPage, `m => m.kind === 'frame' && m.id === '${missedToken}'`);
  await receiverPage.waitForFunction(
    ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "room.presence" && m.present.length > 0),
    { index: reconnectBefore },
  );
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "reconnect",
    i,
    start: reconnectStart,
    token: missedToken,
    eventId: missedId,
    marks: (await marks(receiverPage)).slice(reconnectBefore),
  });
}

export async function measureOptimistic(sample) {
  const { state, output, base, i, sender } = sample;
  // Actual UI Enter -> existing optimistic pending bubble -> confirmed message.
  const optimisticToken = `LAB${++state.sequence}`;
  const optimisticBefore = (await marks(sender)).length;
  await sender.getByRole("textbox", { name: "Message", exact: true }).fill(optimisticToken);
  await sender.getByRole("textbox", { name: "Message", exact: true }).press("Enter");
  await waitMark(sender, `m => m.kind === 'frame' && m.id === '${optimisticToken}'`);
  await sender.waitForFunction(
    ({ index }) => window.lab.marks.slice(index).some((m) => m.kind === "fetch-end" && m.eventId),
    { index: optimisticBefore },
  );
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "optimistic",
    i,
    token: optimisticToken,
    marks: (await marks(sender)).slice(optimisticBefore),
  });
}

export async function measureAgent(sample) {
  const { state, output, base, i, sender, receiverPage, roomId } = sample;
  const { stack, agent } = state;
  // Zero-wait fake at the provider network edge, all real scheduling, activities and output gate.
  state.answerId = `LAB${++state.sequence}`;
  state.modelCallAt = 0;
  const agentBefore = (await marks(receiverPage)).length;
  const agentStart = epoch();
  const requestId = randomUUID();
  const response = await api(sender, `/rooms/${roomId}/messages`, {
    eventId: requestId,
    text: `@Atlas probe ${i}`,
    mentions: [{ type: "agent", id: `agent_${agent.id}` }],
    mentionSpans: [{ type: "agent", id: `agent_${agent.id}`, start: 0, end: 6 }],
  });
  await waitMark(receiverPage, `m => m.kind === 'frame' && m.id === '${state.answerId}'`, 60000);
  // The returned message's next event is queued; find the run by reading real events.
  const history = await api(sender, `/rooms/${roomId}/events?after=${response.seq}&limit=20`);
  const queued = history.events.find(
    (event) => event.type === "run.state_changed" && event.payload.status === "queued",
  );
  const runId = queued?.payload.runId;
  let workflow;
  if (runId) {
    const history = await stack.temporal.client.workflow.getHandle(runId).fetchHistory();
    workflow = history.events
      ?.filter(
        (event) => event.eventType === 1 || event.eventType === 6 || event.eventType === 11 || event.eventType === 12,
      )
      .map((event) => ({
        type: event.eventType,
        at: Number(event.eventTime.seconds) * 1000 + Number(event.eventTime.nanos) / 1e6,
      }));
  }
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "agent",
    i,
    start: agentStart,
    requestId,
    modelCallAt: state.modelCallAt,
    runId,
    workflow,
    token: state.answerId,
    marks: (await marks(receiverPage)).slice(agentBefore),
  });
}

export async function measureOpening(sample) {
  const { output, base, i, receiverPage, contexts } = sample;
  // Cold document navigation with a warm HTTP asset cache: mounted conversation + composer + first frame.
  const cdp = await contexts.at(-1).newCDPSession(receiverPage);
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  const navigationStart = epoch();
  await receiverPage.reload();
  await waitMark(receiverPage, "m => m.kind === 'useful-frame'");
  await waitMark(receiverPage, "m => m.kind === 'ready'");
  record(`${output}/baseline.jsonl`, {
    ...base,
    kind: "opening",
    i,
    start: navigationStart,
    marks: await marks(receiverPage),
  });
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  await cdp.detach();
}
