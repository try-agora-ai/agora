// #1266: the lines of `two-agents.ts`, as raw PCM16 mono 24 kHz (OpenAI /v1/audio/speech): the same two questions,
// each calling either agent, so the name and the question can be told apart.
const out = process.argv[2];
if (out === undefined) throw new Error("usage: gen-two-agents.ts <output folder>");
const lines: Record<string, string> = {
  atlas_leap: "Atlas, quantos dias tem um ano bissexto?",
  iris_leap: "Iris, quantos dias tem um ano bissexto?",
  atlas_title: "Atlas, me dá um título curto para o lançamento do aplicativo novo.",
  iris_title: "Iris, me dá um título curto para o lançamento do aplicativo novo.",
};
for (const [name, text] of Object.entries(lines)) {
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini-tts",
      voice: "onyx",
      input: text,
      response_format: "pcm",
      instructions: "Português do Brasil, tom natural de reunião de trabalho.",
    }),
  });
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await Bun.write(`${out}/${name}.pcm`, buf);
  process.stdout.write(`${name} ${(buf.length / 48000).toFixed(2)} s\n`);
}
