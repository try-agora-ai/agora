// Installed before the application loads; observes real EventSource, fetch and DOM.
export function browserProbe() {
  const w = window;
  const now = () => performance.timeOrigin + performance.now();
  const marks = [];
  w.lab = { marks, sources: [], seen: new Set() };
  const fetchOriginal = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, location.href).pathname;
    const start = now();
    const headers = new Headers(init?.headers);
    const traceId = crypto.randomUUID().replaceAll("-", "");
    headers.set("traceparent", `00-${traceId}-${traceId.slice(0, 16)}-01`);
    let eventId;
    if (typeof init?.body === "string" && path.endsWith("/messages")) eventId = JSON.parse(init.body).eventId;
    marks.push({ kind: "fetch-start", path, method: init?.method ?? "GET", at: start, eventId, traceId });
    const result = await fetchOriginal(input, { ...init, headers });
    marks.push({ kind: "fetch-end", path, at: now(), start, status: result.status, eventId, traceId });
    return result;
  };
  const Native = window.EventSource;
  class ProbedEventSource extends Native {
    constructor(url, options) {
      super(url, options);
      w.lab.sources.push(this);
      marks.push({ kind: "connect", at: now() });
      for (const type of ["ready", "room.event", "room.presence", "room.typing"]) {
        this.addEventListener(type, (event) => {
          const data = JSON.parse(event.data);
          if (type === "room.presence" || type === "room.typing")
            requestAnimationFrame(() => marks.push({ kind: `${type}-frame`, at: now() }));
          marks.push({
            kind: type,
            at: now(),
            eventId: data.event?.eventId,
            seq: data.event?.seq,
            present: data.present,
            typing: data.typing?.map((author) => author.id),
          });
        });
      }
    }
  }
  window.EventSource = ProbedEventSource;
  const observe = () => {
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('[data-testid="message-text"]')) {
        const id = el.textContent?.match(/LAB\d+/)?.[0];
        if (!id || w.lab.seen.has(id)) continue;
        w.lab.seen.add(id);
        const at = now();
        marks.push({ kind: "dom", id, at });
        requestAnimationFrame(() => marks.push({ kind: "frame", id, at: now(), domAt: at }));
      }
      // The first visible sign of the agent: its working line. The label beside the mention (#392) joins this
      // selector when it exists. Marked when it appears, not while it stays.
      const working = Boolean(document.querySelector('[role="status"][aria-label="Agents working"]'));
      if (working && !w.lab.working) {
        const at = now();
        marks.push({ kind: "agent-signal", at });
        requestAnimationFrame(() => marks.push({ kind: "agent-signal-frame", at: now(), domAt: at }));
      }
      w.lab.working = working;
      const log = document.querySelector('[role="log"][aria-label="Conversation"]');
      const box = document.querySelector('[aria-label="Message"]');
      if (log && box && document.querySelector('[data-testid="message-text"]') && !w.lab.useful) {
        w.lab.useful = now();
        requestAnimationFrame(() => marks.push({ kind: "useful-frame", at: now() }));
      }
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" && !event.shiftKey && event.target?.getAttribute("aria-label") === "Message")
          marks.push({ kind: "enter", at: now() });
      },
      true,
    );
  };
  if (document.documentElement) observe();
  else document.addEventListener("DOMContentLoaded", observe);
}
