import { createServer, request as upstreamRequest } from "node:http";

// Each direction is delayed RTT/2, including every chunk of an established SSE stream.
// Timers run independently: propagation delay does not become a per-chunk bandwidth cap.
export async function startDelayProxy(target, rtt) {
  const sockets = new Set();
  const requests = new Set();
  const timers = new Set();
  const later = (fn) => {
    if (!rtt) {
      fn();
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, rtt / 2);
    timers.add(timer);
  };
  const server = createServer((incoming, outgoing) => {
    const remote = upstreamRequest(new URL(incoming.url ?? "/", target), {
      method: incoming.method,
      headers: {
        ...incoming.headers,
        host: new URL(target).host,
        ...(incoming.headers.origin ? { origin: target } : {}),
      },
    });
    requests.add(remote);
    remote.on("close", () => requests.delete(remote));
    remote.on("error", () => outgoing.destroy());
    incoming.on("data", (data) => later(() => remote.write(data)));
    incoming.on("end", () => later(() => remote.end()));
    outgoing.on("close", () => remote.destroy());
    remote.on("response", (response) => {
      later(() => {
        if (!outgoing.destroyed) {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          outgoing.flushHeaders();
        }
      });
      response.on("data", (data) =>
        later(() => {
          if (!outgoing.destroyed) outgoing.write(data);
        }),
      );
      response.on("end", () => later(() => outgoing.end()));
      response.on("error", () => outgoing.destroy());
    });
    // Sending headers starts the request before a request body is available.
    later(() => remote.flushHeaders());
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://localhost:${address.port}`,
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      for (const request of requests) request.destroy();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
