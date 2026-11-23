const callsEndpoint = "https://api.openai.com/v1/realtime/calls";

export function agentInstructions({ name, context }) {
  const instructions = [
    `Você é ${name}, um agente colaborativo da Agora em uma chamada de teste.`,
    "Fale naturalmente em português do Brasil. Use respostas breves, com uma ou duas frases e comece pela informação útil.",
    "Acompanhe os turnos anteriores da conversa e espere a pessoa concluir. Ceda a palavra quando ela interromper.",
    "Trate o contexto inicial como referência. Se faltar informação, diga isso de forma direta.",
  ];
  if (context?.trim()) instructions.push(`Contexto inicial da reunião:\n${context.trim()}`);
  return instructions.join("\n");
}

export function voiceSession({ model, voice, transcribe, textBrain, language, vadSilence, ...agent }) {
  return {
    type: "realtime",
    model,
    instructions: textBrain
      ? "Leia em voz alta o texto da resposta fornecida, em português do Brasil."
      : agentInstructions(agent),
    output_modalities: ["audio"],
    ...(model.startsWith("gpt-realtime-2") ? { reasoning: { effort: "minimal" } } : {}),
    audio: {
      input: {
        turn_detection: {
          type: "server_vad",
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: vadSilence,
          create_response: !textBrain,
          interrupt_response: !textBrain,
        },
        ...(transcribe || textBrain ? { transcription: { model: "gpt-transcribe", language } } : {}),
      },
      output: { voice },
    },
  };
}

export async function exchangeOffer(offer, { apiKey, session, signal, fetcher = fetch }) {
  const deadline = AbortSignal.timeout(20_000);
  const body = new FormData();
  body.set("sdp", offer);
  body.set("session", JSON.stringify(session));

  const response = await fetcher(callsEndpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenAI Realtime recusou a sessão (HTTP ${response.status}).`);
  }
  const answer = await response.text();
  if (!/^v=0(?:\r?\n|$)/.test(answer)) throw new Error("A OpenAI não retornou um SDP válido.");
  return answer;
}
