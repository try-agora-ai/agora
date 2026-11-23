import { agentInstructions } from "./openai.mjs";

export async function answerWithText(
  { apiKey, textModel, textEffort, name, context },
  messages,
  { signal, fetcher = fetch, onSearch, onUsage } = {},
) {
  const effort = textEffort ?? (textModel === "gpt-6-luna" ? "low" : undefined);
  const deadline = AbortSignal.timeout(25_000);
  const instructions = [
    agentInstructions({ name, context }),
    "Use busca na web para fatos atuais ou quando pedirem uma consulta. Busque apenas termos públicos e preserve dados privados da reunião.",
    "Ao usar resultados da web, diga o nome da fonte principal de forma natural. Se a fonte não confirmar um fato, diga isso.",
  ].join("\n");
  const response = await fetcher("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: textModel,
      instructions,
      input: messages,
      tools: [{ type: "web_search", search_context_size: "low" }],
      tool_choice: "auto",
      max_tool_calls: 2,
      max_output_tokens: 900,
      store: false,
      ...(effort ? { reasoning: { effort } } : {}),
    }),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error("Resposta textual recusada."), { status: response.status });
  }
  const result = await response.json();
  // Spike #1229: the usage counters price the text brain per minute.
  if (onUsage && result.usage) onUsage({ model: result.model ?? textModel, usage: result.usage });
  const output = result.output ?? [];
  const parts = output
    .filter((item) => item.type === "message" && item.role === "assistant")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text");
  const usedSearch = output.some((item) => item.type === "web_search_call" && item.status === "completed");
  const combined = parts.map((part) => part.text).join("\n");
  const text = (usedSearch ? combined.replace(/[ \t]*\(\[[^\]\r\n]+\]\(https?:\/\/[^\s)]+\)\)/g, "") : combined).trim();
  if (result.status !== "completed" || !text) throw new Error("Resposta textual incompleta ou vazia.");
  if (onSearch && usedSearch) {
    const urls = parts
      .flatMap((part) => part.annotations ?? [])
      .filter((annotation) => annotation.type === "url_citation" && typeof annotation.url === "string")
      .map((annotation) => annotation.url)
      .filter((url) => /^https?:\/\/[^\s\p{C}]+$/u.test(url));
    onSearch([...new Set(urls)]);
  }
  return text;
}

export function createTextBrain({ config, answer, acknowledge, speak, report }) {
  let history = [];
  let active;

  function cancel() {
    if (!active) return;
    clearTimeout(active.timer);
    active.controller.abort();
    active = undefined;
  }

  async function reply({ id, text }) {
    cancel();
    const controller = new AbortController();
    const { signal } = controller;
    let cue;
    const timer = setTimeout(() => {
      cue = acknowledge(id, text).catch(() => {});
    }, 2000);
    const request = { controller, timer };
    active = request;
    const input = [...history, { role: "user", content: text }];
    const start = performance.now();
    try {
      const result = await answer(config, input, {
        signal,
        onSearch: (sources) => {
          if (!signal.aborted) report({ type: "web-search", sources });
        },
        onUsage: ({ model, usage }) => report({ type: "usage", source: "responses", model, usage }),
      });
      clearTimeout(timer);
      if (signal.aborted) return;
      report({ type: "text-answer", ms: Math.round(performance.now() - start) });
      await cue;
      if (!signal.aborted && (await speak(id, result)) && !signal.aborted) {
        history = [...input, { role: "assistant", content: result }].slice(-12);
      }
    } catch (error) {
      if (!signal.aborted) report({ type: "text-answer-error", status: error.status });
    } finally {
      clearTimeout(timer);
      if (active === request) active = undefined;
    }
  }

  return { cancel, reply };
}
