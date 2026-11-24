import type { AgentUsage } from "./agent-runtime.ts";

// #1043: the notes of a call, written from its transcript when it ends: what it was about, what was decided, the tasks
// with their owner and deadline, and what was left open. The first implementation is an OpenAI model.

export type MeetingNotes = {
  summary: string;
  decisions: string[];
  /** `owner` is a name the call said, as it said it; `due` is the deadline as it was said ("Thursday"). */
  tasks: Array<{ title: string; owner: string | null; due: string | null }>;
  openQuestions: string[];
};

export type MeetingNotesWriter = {
  readonly model: string;
  /** #1338: `usage`, beside the notes, is what the call cost by Agora's price table. */
  write(
    input: { lines: Array<{ speaker: string; text: string }>; people: string[] },
    options: { signal?: AbortSignal },
  ): Promise<MeetingNotes & { usage?: AgentUsage | undefined }>;
};

export class MeetingNotesWriterError extends Error {
  readonly status: number | null;
  /**
   * #1338: what the call cost when the provider answered and was charged, but the answer was refused (a refusal, off
   * the schema): counts only (ADR-0014), for the caller to record.
   */
  usage?: AgentUsage | undefined;

  constructor(status: number | null) {
    super(`The meeting notes writer failed${status === null ? "" : ` (status ${status})`}`);
    this.name = "MeetingNotesWriterError";
    this.status = status;
  }
}
