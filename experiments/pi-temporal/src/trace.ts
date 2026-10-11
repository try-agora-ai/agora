// Linha de evidência com tempo relativo ao início do cenário. O experimento usa prompts sintéticos;
// no produto, conteúdo de mensagem não vai para log.
type Listener = (source: string, message: string, data: unknown) => void;

const listeners = new Set<Listener>();

export function onTrace(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function trace(source: string, message: string, data?: unknown): void {
  const t0 = Number(process.env.TRACE_T0 ?? Date.now());
  const elapsed = ((Date.now() - t0) / 1000).toFixed(2).padStart(6);
  const suffix = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  process.stdout.write(`[+${elapsed}s] ${source}: ${message}${suffix}\n`);
  for (const listener of listeners) listener(source, message, data);
}

export function resetTraceClock(): void {
  process.env.TRACE_T0 = String(Date.now());
}
