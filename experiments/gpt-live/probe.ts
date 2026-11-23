// Probe: can this key open a gpt-live-1 session?
const key = process.env.OPENAI_API_KEY ?? "";
const print = (...parts: unknown[]) => process.stdout.write(`${parts.join(" ")}\n`);
const ws = new WebSocket("wss://api.openai.com/v1/live/sessions", {
  headers: { Authorization: `Bearer ${key}` },
} as unknown as string[]);
const t0 = performance.now();
ws.onopen = () => {
  print("open", Math.round(performance.now() - t0));
  ws.send(
    JSON.stringify({
      type: "session.start",
      event_id: "s",
      session: {
        model: process.argv[2] ?? "gpt-live-1",
        instructions: "Fale português.",
        audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "bossa" } },
        delegation: { type: "client" },
      },
    }),
  );
};
ws.onmessage = (m) => {
  const e = JSON.parse(String(m.data));
  print(
    Math.round(performance.now() - t0),
    e.type,
    e.type === "error"
      ? JSON.stringify(e.error)
      : e.type === "session.started"
        ? JSON.stringify(e.session).slice(0, 600)
        : "",
  );
  if (e.type === "session.started") ws.send(JSON.stringify({ type: "session.close" }));
  if (e.type === "session.closed") {
    print(JSON.stringify(e).slice(0, 400));
    ws.close();
  }
};
ws.onerror = (e: Event) => print("ws error", "message" in e ? e.message : e.type);
ws.onclose = (e) => {
  print("close", e.code, e.reason);
  process.exit(0);
};
setTimeout(() => {
  print("timeout");
  process.exit(1);
}, 20000);
