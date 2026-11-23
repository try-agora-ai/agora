import { expect, it } from "vitest";
import { spokenCommandOf } from "./spoken-command.ts";

// fails if: a spoken command of an external meeting is missed, or an ordinary line is taken for one (#1255): a line
// that only mentions leaving or transcribing must stay a line of the call
it.each<{ text: string; expected: ReturnType<typeof spokenCommandOf> }>([
  { text: "Atlas, sai.", expected: "leave" },
  { text: "Atlas, saia da reunião, por favor.", expected: "leave" },
  { text: "atlas pode sair", expected: "leave" },
  { text: "Atlas, leave.", expected: "leave" },
  { text: "Atlas Prime, sai!", expected: "leave" },
  { text: "Para de transcrever.", expected: "stop_transcribing" },
  { text: "Atlas, pare de transcrever, por favor.", expected: "stop_transcribing" },
  { text: "Stop transcribing, please.", expected: "stop_transcribing" },
  { text: "Sai.", expected: null },
  { text: "Bob, sai.", expected: null },
  { text: "Eu sai da reunião ontem mais cedo.", expected: null },
  { text: "O Atlas não para de transcrever tudo, que ótimo.", expected: null },
  { text: "Atlas, como a gente sai dessa?", expected: null },
])("$text: $expected", ({ text, expected }) => {
  expect(spokenCommandOf(text, ["Atlas", "Atlas Prime"])).toBe(expected);
});
