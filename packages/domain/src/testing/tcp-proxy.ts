import net from "node:net";

/**
 * A TCP proxy in front of a server, to drop the network in a test: `cut` closes every connection and refuses new
 * ones until `resume`. Killing a client on the server (CLIENT KILL) cannot do this, because the client reconnects
 * at once, before the test can act while it is down.
 */
export async function tcpProxy(target: string) {
  const upstreamUrl = new URL(target);
  const sockets = new Set<net.Socket>();
  const server = net.createServer((downstream) => {
    const upstream = net.connect(Number(upstreamUrl.port || 6379), upstreamUrl.hostname);
    const drop = () => {
      downstream.destroy();
      upstream.destroy();
      sockets.delete(downstream);
      sockets.delete(upstream);
    };
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on("error", drop).on("close", drop);
    }
    downstream.pipe(upstream).pipe(downstream);
  });
  const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  await listen(0);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("tcpProxy: the proxy has no TCP port");
  const { port } = address;
  const proxied = new URL(target);
  proxied.hostname = "127.0.0.1";
  proxied.port = String(port);

  const cut = () =>
    new Promise<void>((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    });

  return {
    url: proxied.toString(),
    /** The network goes down: open connections drop and new ones are refused. */
    cut,
    /** The network is back, on the same address. */
    resume: () => listen(port),
    close: cut,
  };
}
