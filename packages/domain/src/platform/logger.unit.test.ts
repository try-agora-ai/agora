import { expect, it } from "vitest";
import { errorFields } from "./logger.ts";

// fails if: SQLSTATE or a short Node error code is discarded along with the private error fields
it.each(["23505", "22P02", "ECONNREFUSED", "ERR_SOCKET_CLOSED"])("preserves the short error code %s", (code) => {
  const error = Object.assign(new Error("private message"), {
    code,
    detail: "private detail",
    hint: "private hint",
    where: "private location",
    constraint: "private constraint",
    cause: new Error("private cause"),
  });
  error.stack = "Error: private message\nprivate continuation\n    at handler (app.ts:1:2)";

  expect(errorFields(error)).toEqual({
    errorName: "Error",
    errorCode: code,
    stack: "    at handler (app.ts:1:2)",
  });
});

// fails if: a mutable error name is treated as the class and leaks outside text
it("uses the error class rather than a name overwritten with private content", () => {
  const error = new TypeError("private message");
  error.name = "zzcanary-private-content";
  error.stack = "TypeError: private message\n    at handler (app.ts:1:2)";

  expect(errorFields(error)).toEqual({ errorName: "TypeError", stack: "    at handler (app.ts:1:2)" });
});

// fails if: a non-code value is copied to the log or coerced to a string
it.each([undefined, null, 23505, {}, "", "private message", "private\nmessage", "E".repeat(65)])(
  "omits an invalid error code (%j)",
  (code) => {
    const error = Object.assign(new Error("private message"), { code });
    error.stack = "Error: private message\n    at handler (app.ts:1:2)";

    expect(errorFields(error)).toEqual({ errorName: "Error", stack: "    at handler (app.ts:1:2)" });
  },
);

// fails if: arbitrary thrown values are serialized, including objects with private fields
it.each<{ value: unknown; expected: string }>([
  { value: "private text", expected: "string" },
  { value: 42, expected: "number" },
  { value: undefined, expected: "undefined" },
  { value: null, expected: "object" },
  { value: { message: "private text", code: "23505" }, expected: "object" },
  {
    value: {
      toString: () => {
        throw new Error("Must not stringify thrown objects");
      },
    },
    expected: "object",
  },
])("logs only the type of a thrown $expected", ({ value, expected }) => {
  expect(errorFields(value)).toEqual({ errorName: expected });
});

// fails if: ordinary errors log fields beyond the allowlist, or multiline messages survive filtering
it("an ordinary error logs only the class and stack frames", () => {
  const error = new Error("private message\nprivate continuation");
  error.stack = "Error: private message\nprivate continuation\n    at handler (app.ts:1:2)\n    at caller (app.ts:3:4)";

  expect(errorFields(error)).toEqual({
    errorName: "Error",
    stack: "    at handler (app.ts:1:2)\n    at caller (app.ts:3:4)",
  });
});

// fails if: a multiline message can disguise private text as a stack frame
it("removes the whole message even when a continuation looks like a frame", () => {
  const error = new Error("private message\n    at zzcanary-private-content");
  error.stack = "Error: private message\n    at zzcanary-private-content\n    at handler (app.ts:1:2)";

  expect(errorFields(error)).toEqual({ errorName: "Error", stack: "    at handler (app.ts:1:2)" });
});

// fails if: changing the name or message after V8 caches the stack lets a message line imitate a frame
it.each(["name", "message"] as const)("removes private message lines after the cached stack's %s changes", (field) => {
  const error = new Error("bad input\n    at ZZCANARY-PRIVATE-CONTENT");
  void error.stack;
  error[field] = `query failed: ${error[field]}`;

  const fields = errorFields(error);

  expect(JSON.stringify(fields).toLowerCase()).not.toContain("zzcanary-private-content");
  expect(fields.errorName).toBe("Error");
  expect(fields.stack).toMatch(/^\s*at /);
  expect(fields.stack).toContain("logger.unit.test.ts:");
  expect(fields.stack).not.toContain("bad input");
});
