// Import padrão de propósito: com `import { request }` a instrumentação de saída não pega quando
// uma dependência CommonJS (o gRPC do Temporal) carrega `http` antes. Veja src/probe/.
import http from "node:http";
import { CANARIES } from "../canaries.ts";

function httpPost(url: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: "POST", headers: { "content-type": "application/json" } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Faz o papel da chamada ao provedor de modelos: duas requisições de saída, uma por `fetch`
 * (undici) e outra por `node:http`, levando um "prompt" no corpo e na query string.
 */
export async function callDownstream(input: { runId: string }): Promise<{ fetchStatus: number; httpStatus: number }> {
  const base = process.env.SPIKE_DOWNSTREAM_URL;
  if (!base) throw new Error("SPIKE_DOWNSTREAM_URL is required");
  const body = JSON.stringify({ prompt: CANARIES.outboundBody });
  const query = `prompt=${CANARIES.outboundQuery}`;

  const response = await fetch(`${base}/v1/fetch/${input.runId}?${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  await response.arrayBuffer();
  const httpStatus = await httpPost(`${base}/v1/http/${input.runId}?${query}`, body);
  return { fetchStatus: response.status, httpStatus };
}
