import { createClient } from "@redis/client";

/** A nossa interface para o Redis. Só este arquivo importa o cliente de terceiros. */
export type Redis = {
  /** Prefixo de chaves e de canais (canal de Pub/Sub ignora o número do banco). */
  readonly keyPrefix: string;
  ping(): Promise<void>;
  close(): Promise<void>;
};

export type CreateRedisOptions = {
  url: string;
  keyPrefix?: string;
  onError?: (error: Error) => void;
};

/**
 * Conecta em segundo plano e reconecta sozinho. Com o Redis fora, os comandos falham na hora
 * em vez de ficarem na fila, para que `GET /health` responda em vez de esperar.
 */
export function createRedis(options: CreateRedisOptions): Redis {
  const client = createClient({
    url: options.url,
    disableOfflineQueue: true,
    socket: { reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, 2_000) },
  });
  // Sem ouvinte, um erro de conexão derruba o processo.
  client.on("error", (error: Error) => options.onError?.(error));
  // A primeira tentativa termina em "ready" ou em "error"; quem chama `ping` espera por ela.
  const firstAttempt = new Promise<void>((resolve) => {
    client.once("ready", () => resolve());
    client.once("error", () => resolve());
  });
  client.connect().catch((error: Error) => options.onError?.(error));

  return {
    keyPrefix: options.keyPrefix ?? "",
    async ping() {
      await firstAttempt;
      if (!client.isReady) throw new Error("Redis is not connected");
      await client.ping();
    },
    async close() {
      if (client.isOpen) client.destroy();
    },
  };
}
