import { expect, it } from "vitest";
import { GreetingQuery } from "./example.ts";

// falha se: o contrato aceitar um nome vazio ou feito só de espaços
it.each([
  { name: "nome simples", input: { name: "Ada" }, want: true },
  { name: "nome vazio", input: { name: "" }, want: false },
  { name: "só espaços", input: { name: "   " }, want: false },
  { name: "sem o campo", input: {}, want: false },
  { name: "campo desconhecido", input: { name: "Ada", extra: 1 }, want: false },
  { name: "nome com 81 caracteres", input: { name: "a".repeat(81) }, want: false },
])("GreetingQuery: $name", ({ input, want }) => {
  expect(GreetingQuery.safeParse(input).success).toBe(want);
});

it("GreetingQuery remove os espaços das pontas", () => {
  expect(GreetingQuery.parse({ name: "  Ada  " })).toEqual({ name: "Ada" });
});
