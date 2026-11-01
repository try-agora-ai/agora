import { ROOM_A, ROOM_B, roomDetail, SIGNED_IN } from "../apps/web/src/testing/web-fixtures.ts";

export { ROOM_A, ROOM_B };
export const PEER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";

export function message(seq) {
  const agent = seq % 3 === 0;
  return {
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
    type: "message.posted",
    author: { type: agent ? "agent" : "user", id: agent ? AGENT : PEER },
    payload: {
      text: agent
        ? `Message ${seq}\n\n## Launch review\n\nThe **brief** is ready. Check the [plan](https://example.com).\n\n- Confirm the scope\n- Review the timeline\n\n\`\`\`ts\nconst ready = true;\n\`\`\``
        : `Message ${seq}: The brief is ready for review.`,
    },
    createdAt: "2026-10-02T10:00:00.000Z",
  };
}

export async function fakeApi(page, rtt, signedIn = true) {
  const state = { reads: 0, errors: [], lastSeq: 500 };
  const events = Array.from({ length: 500 }, (_, i) => message(i + 1));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(4);
    let body;
    let status = 200;
    if (path === "/me") {
      status = signedIn ? 200 : 401;
      body = signedIn
        ? SIGNED_IN.body
        : { type: "about:blank", title: "Unauthenticated", status: 401, code: "unauthorized" };
    } else if (path === "/rooms") body = { rooms: [ROOM_A, ROOM_B] };
    else if (path === `/rooms/${ROOM_A.id}` || path === `/rooms/${ROOM_B.id}`) {
      body = roomDetail(path.endsWith(ROOM_A.id) ? ROOM_A : ROOM_B).body;
      body.members.push({ userId: PEER, name: "Bea Souza", role: "member" });
      body.agents = [{ agentId: AGENT, name: "Atlas", archived: false }];
    } else if (path.endsWith("/events")) {
      const before = Number(url.searchParams.get("before") ?? 501);
      const after = Number(url.searchParams.get("after") ?? 0);
      const candidates = events.filter((event) => event.seq < before && event.seq > after);
      body = { events: candidates.slice(-50), lastSeq: state.lastSeq };
    } else if (path.endsWith("/runs/attention")) body = { runs: [] };
    // Read since the script was written: the runs behind the agents' replies (#666), and the Collections and the Tools
    // of Room settings (#420, #422). The fixtures have none.
    else if (path.endsWith("/replies")) body = { replies: [] };
    else if (path.endsWith("/collections")) body = { collections: [] };
    else if (path.endsWith("/tools")) body = { tools: [], canManageTools: false };
    else if (path.endsWith("/read") && request.method() === "POST") {
      state.reads++;
      status = 204;
      body = undefined;
    } else if (path === "/realtime/heartbeat") body = { status: "kept" };
    // #468: the keys typed in the composer tell the others the person is typing.
    else if (path === "/realtime/typing" && request.method() === "POST") {
      status = 204;
      body = undefined;
    } else {
      state.errors.push(`${request.method()} ${path}`);
      await route.abort();
      return;
    }
    // Intercepted requests bypass CDP network emulation; apply exactly one API RTT here.
    await new Promise((resolve) => setTimeout(resolve, rtt));
    await route.fulfill({
      status,
      contentType: "application/json",
      body: body === undefined ? "" : JSON.stringify(body),
    });
  });
  return state;
}

// Runs before app scripts; only the browser transport is replaced, never the realtime client.
export function browserProbe() {
  window.measure = { sources: [], lastSeq: 500, lcp: 0, cls: 0, interactions: [] };
  let windowStart = 0;
  let previousShift = 0;
  let windowScore = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) window.measure.lcp = entry.startTime;
  }).observe({ type: "largest-contentful-paint", buffered: true });
  const recordShifts = (entries) => {
    for (const entry of entries) {
      if (entry.hadRecentInput) continue;
      if (entry.startTime - previousShift > 1000 || entry.startTime - windowStart > 5000) {
        windowStart = entry.startTime;
        windowScore = 0;
      }
      previousShift = entry.startTime;
      windowScore += entry.value;
      window.measure.cls = Math.max(window.measure.cls, windowScore);
    }
  };
  const shifts = new PerformanceObserver((list) => recordShifts(list.getEntries()));
  shifts.observe({ type: "layout-shift", buffered: true });
  window.measure.resetCls = () => {
    // Drain the outgoing phase before resetting; observer delivery may still be queued after a frame.
    recordShifts(shifts.takeRecords());
    const score = window.measure.cls;
    windowStart = 0;
    previousShift = 0;
    windowScore = 0;
    window.measure.cls = 0;
    return score;
  };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.interactionId) window.measure.interactions.push(entry.duration);
    }
  }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  window.EventSource = class {
    listeners = new Map();
    closed = false;
    onerror = null;
    constructor(url) {
      this.url = url;
      window.measure.sources.push(this);
      setTimeout(() => {
        const rooms = new URL(url, "http://localhost").searchParams.getAll("room").map((subscription) => ({
          roomId: subscription.split(":")[0],
          lastSeq: window.measure.lastSeq,
        }));
        this.emit("ready", { rooms });
      }, 0);
    }
    addEventListener(type, listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    emit(type, data) {
      if (this.closed) return;
      for (const listener of this.listeners.get(type) ?? [])
        listener(new MessageEvent(type, { data: JSON.stringify(data) }));
    }
    close() {
      this.closed = true;
    }
  };
}
