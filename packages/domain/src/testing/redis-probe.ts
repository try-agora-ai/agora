import { once } from "node:events";
import { createConnection, createServer, type Socket } from "node:net";

/** Forwards to the real server and captures replies from only the connections opened through it. */
export async function probeRedis(url: string) {
  const target = new URL(url);
  const host = target.hostname;
  const port = Number(target.port || 6379);
  const sockets = new Set<Socket>();
  const replies: Buffer[] = [];
  const requests: Buffer[][] = [];
  const server = createServer((downstream) => {
    const upstream = createConnection({ host, port });
    const chunks: Buffer[] = [];
    requests.push(chunks);
    downstream.on("data", (data: Buffer) => chunks.push(data));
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
    /** Command names only, parsed after joining chunks of each connection; never arguments or content. */
    commands: () => requests.flatMap((chunks) => commandNames(Buffer.concat(chunks))),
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

/** RESP request arrays contain bulk strings; byte lengths keep script bodies from looking like commands. */
function commandNames(wire: Buffer): string[] {
  const commands: string[] = [];
  let offset = 0;
  while (offset < wire.length) {
    const lineEnd = wire.indexOf("\r\n", offset);
    if (lineEnd === -1) break;
    const count = Number(wire.toString("utf8", offset + 1, lineEnd));
    offset = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const end = wire.indexOf("\r\n", offset);
      if (end === -1) return commands;
      const length = Number(wire.toString("utf8", offset + 1, end));
      offset = end + 2;
      if (offset + length + 2 > wire.length) return commands;
      if (i === 0) commands.push(wire.toString("utf8", offset, offset + length).toUpperCase());
      offset += length + 2;
    }
  }
  return commands;
}
