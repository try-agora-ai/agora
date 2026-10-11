import { context, trace } from "@opentelemetry/api";
import { getRPCMetadata, RPCType } from "@opentelemetry/core";
import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { ATTR_AGORA_REQUEST_ID, ATTR_HTTP_ROUTE } from "./attributes.ts";

/**
 * Dá ao span da requisição o nome `MÉTODO padrão-da-rota` (`GET /rooms/:roomId`), nunca o caminho
 * com ids. Não cria span: o span SERVER já foi aberto pela instrumentação de `node:http`, e este
 * middleware só informa a ela qual rota casou. Registre-o antes de todas as rotas.
 */
export const routeSpan = (): MiddlewareHandler => async (c, next) => {
  try {
    await next();
  } finally {
    // -1 é o último handler que casou. Antes do `next()` a rota ainda é a do próprio middleware.
    const route = routePath(c, -1);
    // Sem rota casada sobra o padrão do middleware (`/*`): nesse caso o span fica só com o método.
    const matched = !(c.res.status === 404 && route.endsWith("*"));
    const span = trace.getActiveSpan();
    if (matched) {
      // A instrumentação HTTP lê este campo ao fechar o span e o usa no nome e em `http.route`.
      const rpc = getRPCMetadata(context.active());
      if (rpc?.type === RPCType.HTTP) rpc.route = route;
      span?.setAttribute(ATTR_HTTP_ROUTE, route);
    }
    const requestId = c.res.headers.get("x-request-id");
    if (requestId) span?.setAttribute(ATTR_AGORA_REQUEST_ID, requestId);
  }
};
