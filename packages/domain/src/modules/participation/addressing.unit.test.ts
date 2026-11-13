import { expect, it } from "vitest";
import { asksToBeQuiet, callsByName, isQuestion } from "./addressing.ts";

// #1045: live captions lose accents and gain or drop a letter; the agent is called at the start of a line, at its
// end, or by its name followed by a comma. A name in the middle of a sentence talks about the agent, not to it.

// fails if: a way people call an agent in a call is missed, or a sentence about the agent counts as a call
it.each([
  { text: "Atlas, qual foi o valor que fechamos com a gráfica?", name: "Atlas", calls: true },
  { text: "Átlas qual o prazo?", name: "Atlas", calls: true },
  { text: "atlass, você lembra do contrato?", name: "Atlas", calls: true },
  { text: "Oi Atlas, tudo bem?", name: "Atlas", calls: true },
  { text: "e o prazo da entrega, Atlas?", name: "Atlas", calls: true },
  { text: "Então, Atlas, o que a gente decidiu?", name: "Atlas", calls: true },
  { text: "Hey Atlas what did we agree on?", name: "Atlas", calls: true },
  { text: "o Atlas disse ontem que o prazo era sexta", name: "Atlas", calls: false },
  { text: "vamos olhar o atlas de vendas da região", name: "Atlas", calls: false },
  { text: "Bom dia a todos", name: "Atlas", calls: false },
  { text: "Ana, qual foi o valor?", name: "Atlas", calls: false },
  { text: "Ivo, tudo certo?", name: "Ivo", calls: true },
  { text: "Iva, tudo certo?", name: "Ivo", calls: false },
  { text: "Scout Bot, qual a meta?", name: "Scout Bot", calls: true },
])("$text calls $name: $calls", ({ text, name, calls }) => {
  expect(callsByName(text, name)).toBe(calls);
});

// fails if: a request to be quiet is missed, or an ordinary sentence silences the agent
it.each([
  { text: "Atlas, fica quieto", quiet: true },
  { text: "Atlas, fique quieto por favor", quiet: true },
  { text: "Atlas, silêncio agora", quiet: true },
  { text: "Atlas, para de falar", quiet: true },
  { text: "Atlas, deixa a gente conversar", quiet: true },
  { text: "Atlas, be quiet", quiet: true },
  { text: "Atlas, stop talking please", quiet: true },
  { text: "Atlas, o cliente ficou quieto na reunião?", quiet: false },
  { text: "Atlas, qual o prazo?", quiet: false },
])("$text asks to be quiet: $quiet", ({ text, quiet }) => {
  expect(asksToBeQuiet(text)).toBe(quiet);
});

// fails if: a question as people say it in a call, often without a question mark, is not watched, or a statement is
it.each([
  { text: "qual foi o valor que fechamos?", question: true },
  { text: "quando é a entrega do material", question: true },
  { text: "alguém lembra quando a gráfica entrega os folhetos", question: true },
  { text: "vocês lembram quem aprovou o orçamento", question: true },
  { text: "alguém sabe o prazo", question: true },
  { text: "does anyone remember who approved the budget", question: true },
  { text: "anyone know when the files are due", question: true },
  { text: "o fornecedor vai entregar na terça", question: false },
  { text: "beleza então a gráfica vai cobrar quinze mil", question: false },
  { text: "so for the launch ads we have sixty thousand to spend", question: false },
])("$text is a question: $question", ({ text, question }) => {
  expect(isQuestion(text)).toBe(question);
});
