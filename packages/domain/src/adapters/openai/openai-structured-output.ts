// #1307: reading a strict structured output of the Responses API, shared by the adapters that ask for one.

/** The parts of the response's messages. */
export function contentOf(body: unknown): unknown[] {
  const output = field(body, "output");
  if (!Array.isArray(output)) return [];
  return output.flatMap((item) => {
    const content = field(item, "content");
    return field(item, "type") === "message" && Array.isArray(content) ? content : [];
  });
}

export function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

/** The JSON of the answer; a model may still wrap it in a code fence, which is read past rather than refused. */
export function parse(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(unfenced);
  } catch {
    return undefined;
  }
}
