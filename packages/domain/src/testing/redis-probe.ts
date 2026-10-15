import { once } from "node:events";
import { createConnection, createServer, type Socket } from "node:net";

/** Forwards to the real server and captures replies from only the connections opened through it. */
export async function probeRedis(url: string) {
  const target = new URL(url);
  const host = target.hostname;
  const port = Number(target.port || 6379);
  const sockets = new Set<Socket>();
  const replies: Buffer[] = [];
  const server = createServer((downstream) => {
    const upstream = createConnection({ host, port });
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {
        downstream.destroy();
        upstream.destroy();
      });
    }
    upstream.on("data", (data: Buffer) => replies.push(data));
    downstream.pipe(upstream).pipe(downstream);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The Redis probe did not get a TCP port");
  target.hostname = "127.0.0.1";
  target.port = String(address.port);

  return {
    url: target.toString(),
    // Handshake replies are RESP simple strings. Joining first also handles errors split across TCP packets.
    errors: () =>
      Buffer.concat(replies)
        .toString()
        .match(/^-.*\r$/gm) ?? [],
    async close() {
      const closed = once(server, "close");
      server.close();
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
