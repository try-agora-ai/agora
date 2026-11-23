/**
 * #1255: what someone in an external meeting may say to the agents there (the decisions of the epic #1228): "<agent>,
 * leave" takes them out of the meeting, and "stop transcribing" stops writing the meeting's lines until the call ends.
 * Only the whole line counts, so a line that mentions leaving or transcribing stays a line; leaving asks for an agent
 * of the call by name, as "sai" alone is too common in Portuguese to be taken for a command.
 */
export type SpokenCommand = "leave" | "stop_transcribing";

const LEAVE = ["sai", "saia", "pode sair", "sai da reuniao", "saia da reuniao", "leave", "leave the meeting"];
const STOP = ["para de transcrever", "pare de transcrever", "parar de transcrever", "stop transcribing"];
const POLITE = ["", " por favor", " please"];

/** Lower case, no accents, words separated by one space: as a transcriber may write the same words. */
function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function spokenCommandOf(text: string, agentNames: readonly string[]): SpokenCommand | null {
  const said = normalize(text);
  const names = agentNames.map(normalize).filter((name) => name !== "");
  const lines = (verbs: string[], callers: string[]) =>
    callers.flatMap((caller) => verbs.flatMap((verb) => POLITE.map((polite) => `${caller}${verb}${polite}`)));
  if (
    lines(
      LEAVE,
      names.map((name) => `${name} `),
    ).includes(said)
  )
    return "leave";
  if (lines(STOP, ["", ...names.map((name) => `${name} `)]).includes(said)) return "stop_transcribing";
  return null;
}
