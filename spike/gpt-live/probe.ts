// Probe: can this key open a gpt-live-1 session?
const key = process.env.OPENAI_API_KEY!;
const ws = new WebSocket("wss://api.openai.com/v1/live/sessions", { headers: { Authorization: `Bearer ${key}` } } as any);
const t0 = performance.now();
ws.onopen = () => {
  console.log("open", Math.round(performance.now() - t0));
  ws.send(JSON.stringify({ type: "session.start", event_id: "s", session: { model: process.argv[2] ?? "gpt-live-1", instructions: "Fale português.", audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "bossa" } }, delegation: { type: "client" } } }));
};
ws.onmessage = (m) => {
  const e = JSON.parse(String(m.data));
  console.log(Math.round(performance.now() - t0), e.type, e.type === "error" ? JSON.stringify(e.error) : e.type === "session.started" ? JSON.stringify(e.session).slice(0, 600) : "");
  if (e.type === "session.started") ws.send(JSON.stringify({ type: "session.close" }));
  if (e.type === "session.closed") { console.log(JSON.stringify(e).slice(0, 400)); ws.close(); }
};
ws.onerror = (e: any) => console.log("ws error", e?.message ?? e);
ws.onclose = (e) => { console.log("close", e.code, e.reason); process.exit(0); };
setTimeout(() => { console.log("timeout"); process.exit(1); }, 20000);
