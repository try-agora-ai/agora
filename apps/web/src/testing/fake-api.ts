type Reply = { status: number; body: unknown } | Error;

/**
 * A API simulada na borda de rede: um `fetch` que responde por caminho.
 * O cliente tipado e a validação pelos contratos rodam de verdade por cima dele.
 */
export function fakeApiFetch(routes: Record<string, Reply>) {
  const requests: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://web.test");
    const path = url.pathname + url.search;
    requests.push(path);
    const reply = routes[path];
    if (reply === undefined) throw new Error(`fakeApiFetch: chamada sem roteiro: ${path}`); // falha alto
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fetchFn, requests };
}
