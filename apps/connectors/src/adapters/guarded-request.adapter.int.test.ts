import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, expect, it } from "vitest";
import { guardedRequest, NoAnswer } from "./guarded-request.ts";

// #316: the one way a request leaves for Notion or Drive, its redirects followed through the removal's guard.

type Seen = { method: string; path: string; authorization: string | undefined; body: string };

/** A server that records each request and answers it by `answer`. */
async function server(answer: (request: IncomingMessage, response: ServerResponse) => void) {
  const seen: Seen[] = [];
  const http: Server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    seen.push({
      method: request.method ?? "",
      path: request.url ?? "",
      authorization: request.headers.authorization,
      body,
    });
    answer(request, response);
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("not listening on a TCP port");
  servers.push(http);
  return { url: `http://127.0.0.1:${address.port}`, seen };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const http of servers.splice(0)) {
    http.closeAllConnections();
    http.close();
    await once(http, "close");
  }
});

const redirect = (response: ServerResponse, status: number, location: string) =>
  response.writeHead(status, { location }).end();

const request = (beforeEachCall: () => Promise<void>, init: { method?: "GET" | "POST"; body?: string } = {}) => ({
  method: init.method ?? "GET",
  headers: { authorization: "Bearer the-connection-token", "content-type": "application/json" },
  ...(init.body === undefined ? {} : { body: init.body }),
  signal: AbortSignal.timeout(5_000),
  beforeEachCall,
});

// fails if: a redirect is followed without the guard, or the guard that throws at the second request lets it leave
it("checks the guard before each request a redirect sends, and sends none once it throws", async () => {
  const target = await server((request, response) => {
    if (request.url === "/start") return redirect(response, 307, "/next");
    response.writeHead(200).end("content");
  });
  let checks = 0;
  const counted = async () => {
    checks++;
  };

  const followed = await guardedRequest(`${target.url}/start`, request(counted));
  const content = await followed.text();
  const checksOfTheFirst = checks;
  const stopped = await guardedRequest(
    `${target.url}/start`,
    request(async () => {
      checks++;
      if (checks > checksOfTheFirst + 1) throw new Error("the Connection was removed");
    }),
  ).catch((error: unknown) => error);

  expect([followed.status, content, checksOfTheFirst]).toEqual([200, "content", 2]);
  expect(String(stopped)).toBe("Error: the Connection was removed");
  expect(target.seen.map((seen) => seen.path)).toEqual(["/start", "/next", "/start"]);
});

// fails if: the Connection's token goes to the origin a redirect points to
it("a redirect to another origin goes without the token, and one to the same origin keeps it", async () => {
  const elsewhere = await server((_, response) => {
    response.writeHead(200).end("content");
  });
  const origin = await server((request, response) => {
    if (request.url === "/start") return redirect(response, 302, "/same");
    redirect(response, 307, `${elsewhere.url}/content`);
  });

  const followed = await guardedRequest(
    `${origin.url}/start`,
    request(() => Promise.resolve()),
  );

  expect(followed.status).toBe(200);
  expect(origin.seen.map((seen) => seen.authorization)).toEqual([
    "Bearer the-connection-token",
    "Bearer the-connection-token",
  ]);
  expect(elsewhere.seen.map((seen) => seen.authorization)).toEqual([undefined]);
});

// fails if: a 303 of a POST sends its body again, or a 307 of a POST drops it
it("a 303 goes on as a GET without the body, and a 307 repeats the POST with it", async () => {
  const target = await server((request, response) => {
    if (request.url === "/see-other") return redirect(response, 303, "/answer");
    if (request.url === "/temporary") return redirect(response, 307, "/answer");
    response.writeHead(200).end("{}");
  });
  const body = JSON.stringify({ page_size: 100 });

  await guardedRequest(
    `${target.url}/see-other`,
    request(() => Promise.resolve(), { method: "POST", body }),
  );
  await guardedRequest(
    `${target.url}/temporary`,
    request(() => Promise.resolve(), { method: "POST", body }),
  );

  expect(target.seen.map(({ method, path, body }) => `${method} ${path} ${body}`)).toEqual([
    `POST /see-other ${body}`,
    "GET /answer ",
    `POST /temporary ${body}`,
    `POST /answer ${body}`,
  ]);
});

// fails if: a redirect that leads back to itself is followed forever, or past the limit is taken as an answer
it("gives no answer after five redirects", async () => {
  const target = await server((_, response) => redirect(response, 307, "/again"));

  const failed = await guardedRequest(
    `${target.url}/start`,
    request(() => Promise.resolve()),
  ).catch((error: unknown) => error);

  expect(failed).toBeInstanceOf(NoAnswer);
  expect(target.seen.length).toBe(6);
});
