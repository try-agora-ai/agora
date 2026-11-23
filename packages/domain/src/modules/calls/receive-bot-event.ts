// #1230 (ADR-0143): the meeting bot's webhooks (ADR-0118) are gone, and nothing writes these sets any more. The keys
// stay only while `take-call-turn` still reads them; #1217 drops that read, and this file goes with it.

/** Who is speaking in the call now, as the meeting bot told it. */
export const speakingKey = (callId: string) => `call-speaking:${callId}`;

/** Who is in the meeting, as the meeting bot told it. */
export const presentKey = (callId: string) => `call-present:${callId}`;
