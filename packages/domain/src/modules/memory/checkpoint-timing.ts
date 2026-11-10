export type CheckpointTiming = {
  messages: number;
  tokens: number;
  firstAt: number;
  lastAt: number;
  publishedAt: number | null;
};
export function checkpointDelay(state: CheckpointTiming, now: number): number {
  if (state.messages === 0) return Infinity;
  const sizeDue =
    state.messages >= 60 || state.tokens >= 8_000 ? (state.publishedAt ?? state.firstAt) + 1_800_000 : Infinity;
  return Math.max(0, Math.min(sizeDue, state.lastAt + 600_000, state.firstAt + 86_400_000) - now);
}
