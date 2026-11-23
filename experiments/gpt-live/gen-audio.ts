// Generates the pt-BR test lines as raw PCM16 mono 24 kHz (OpenAI /v1/audio/speech, response_format pcm).
const out = process.argv[2];
if (out === undefined) throw new Error("usage: gen-audio.ts <output folder>");
const A = "onyx"; // "Gabriel"
const B = "coral"; // "Marina"
const lines: Record<string, [string, string]> = {
  smalltalk: [A, "Oi Dara, tudo bem? Você está me ouvindo?"],
  decided: [A, "Dara, você consegue me lembrar o que a gente decidiu sobre a data de lançamento do aplicativo novo?"],
  long: [
    A,
    "Dara, me explica com calma, passo a passo, como você ajuda o time a preparar uma reunião de planejamento.",
  ],
  stop: [A, "Dara, espera, para um pouquinho."],
  g1: [A, "Marina, você viu o relatório de vendas de outubro?"],
  g2: [B, "Vi sim, Gabriel. As vendas subiram uns doze por cento em relação a setembro."],
  g3: [A, "Boa. E você acha que dá pra manter esse ritmo em novembro?"],
  g4: [B, "Acho que sim, se a campanha de Black Friday funcionar. Mas eu queria ver os números do marketing antes."],
  g5: [A, "Faz sentido. Alguém sabe quando sai o relatório de marketing?"],
  g6: [B, "Acho que sai na sexta. Depois eu te mando."],
  g7: [A, "Fechado. Então a gente volta nisso na próxima semana."],
  h1: [A, "Marina, a Dara já mandou o resumo da reunião de ontem?"],
  h2: [B, "Mandou sim, tá lá na Room. Ela listou as pendências também."],
  h3: [A, "Alguém lembra qual é a data do lançamento do app?"],
  h4: [B, "Acho que é dois de dezembro, né?"],
  h5: [A, "Isso. Então tá certo, vamos seguir."],
  gcall: [A, "Dara, você pode anotar que o relatório de marketing sai na sexta?"],
};
const only = process.argv[3]?.split(",");
for (const [name, [voice, text]] of Object.entries(lines)) {
  if (only && !only.includes(name)) continue;
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini-tts",
      voice,
      input: text,
      response_format: "pcm",
      instructions: "Português do Brasil, tom natural de reunião de trabalho.",
    }),
  });
  if (!r.ok) throw new Error(`${name}: ${r.status} ${await r.text()}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await Bun.write(`${out}/${name}.pcm`, buf);
  process.stdout.write(`${name} ${(buf.length / 48000).toFixed(2)} s\n`);
}
