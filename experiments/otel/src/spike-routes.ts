import { trace } from "@opentelemetry/api";
import type { Client } from "@temporalio/client";
import { factory } from "../../../apps/api/src/http/factory.ts";
import type { Deps } from "../../../packages/domain/src/index.ts";
import { CANARIES, TASK_QUEUE } from "./canaries.ts";

type SpikeDeps = Deps & { temporal: Client };

/** Rotas que só existem no experimento: exercitam Postgres, Redis, Temporal e os casos de vazamento. */
export const spikeRoutes = (deps: SpikeDeps) =>
  factory
    .createApp()
    // Rota com parâmetro: o nome do span tem de ser `GET /spike/items/:itemId`.
    .get("/items/:itemId", async (c) => {
      const result = await deps.db.$client.query("select $1::text as item_id", [c.req.param("itemId")]);
      c.get("logger").info("item loaded");
      return c.json({ itemId: result.rows[0]?.item_id }, 200);
    })
    // O que acontece quando alguém monta SQL com o valor dentro do texto.
    .get("/unsafe-sql", async (c) => {
      await deps.db.$client.query(`select '${CANARIES.sqlLiteral}' as inline_value`);
      return c.json({ ok: true }, 200);
    })
    // Erro do banco que ecoa a entrada na mensagem.
    .get("/db-error", async (c) => {
      try {
        await deps.db.$client.query("select $1::int as n", [CANARIES.errorMessage]);
      } catch {
        return c.json({ ok: false }, 400);
      }
      return c.json({ ok: true }, 200);
    })
    // Erro não tratado: passa pelo `onError` da API.
    .get("/boom", () => {
      throw new Error(`unexpected: ${CANARIES.errorMessage}`);
    })
    // O caminho do produto em miniatura: grava (consulta) no Postgres, usa o Redis e inicia o workflow.
    .post("/rooms/:roomId/runs", async (c) => {
      const roomId = c.req.param("roomId");
      const body = (await c.req.json()) as { text: string };
      await deps.db.$client.query("select $1::text as room_id, length($2::text) as text_length", [roomId, body.text]);
      await deps.redis.ping();

      const runId = crypto.randomUUID();
      const handle = await deps.temporal.workflow.start("spikeRun", {
        taskQueue: TASK_QUEUE,
        workflowId: `spike-run-${runId}`,
        args: [{ roomId, runId }],
      });
      c.get("logger").info("run started", { runId, workflowId: handle.workflowId });
      const result = c.req.query("wait") ? await handle.result() : undefined;
      return c.json({ runId, traceId: trace.getActiveSpan()?.spanContext().traceId, result }, 202);
    });
