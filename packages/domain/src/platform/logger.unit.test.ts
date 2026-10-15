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

  expect(errorFields(error)).toEqual({
    errorName: "Error",
    errorCode: code,
    stack: expect.stringContaining("logger.unit.test.ts:"),
  });
});

// fails if: a mutable error name is treated as the class and leaks outside text
it("uses the error class rather than a name overwritten with private content", () => {
  const error = new TypeError("private message");
  error.name = "zzcanary-private-content";
  error.stack = "TypeError: private message\n    at handler (app.ts:1:2)";

  expect(errorFields(error)).toEqual({ errorName: "TypeError", stack: undefined });
});

// fails if: a non-code value is copied to the log or coerced to a string
it.each([undefined, null, 23505, {}, "", "private message", "private\nmessage", "E".repeat(65)])(
  "omits an invalid error code (%j)",
  (code) => {
    const error = Object.assign(new Error("private message"), { code });

    expect(errorFields(error)).toEqual({ errorName: "Error", stack: expect.stringContaining("logger.unit.test.ts:") });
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
  const fields = errorFields(error);

  expect(fields).toEqual({
    errorName: "Error",
    stack: expect.stringContaining("logger.unit.test.ts:"),
  });
  expect(fields.stack).toMatch(/^\s*at /);
  expect(fields.stack).not.toContain("private");
});

// fails if: a multiline message can disguise private text as a stack frame
it("removes the whole message even when a continuation looks like a frame", () => {
  const error = new Error("private message\n    at zzcanary-private-content");

  const fields = errorFields(error);

  expect(fields).toEqual({ errorName: "Error", stack: expect.stringContaining("logger.unit.test.ts:") });
  expect(JSON.stringify(fields)).not.toContain("zzcanary-private-content");
});

// fails if: changing the name or message after V8 caches the stack lets a message line imitate a frame
it.each(["name", "message"] as const)("removes private message lines after the cached stack's %s changes", (field) => {
  const error = new Error("bad input\n    at ZZCANARY-PRIVATE-CONTENT");
  void error.stack;
  error[field] = `query failed: ${error[field]}`;

  const fields = errorFields(error);

  expect(JSON.stringify(fields).toLowerCase()).not.toContain("zzcanary-private-content");
  expect(fields.errorName).toBe("Error");
  expect(fields.stack).toBeUndefined();
});

// fails if: a message line with a source location is mistaken for a captured stack frame
it.each(["name", "message"] as const)("removes a fake source frame after the cached stack's %s changes", (field) => {
  const error = new Error("bad input\n    at ZZCANARY-PRIVATE-CONTENT (x.ts:1:2)");
  void error.stack;
  error[field] = `query failed: ${error[field]}`;

  expect(JSON.stringify(errorFields(error)).toLowerCase()).not.toContain("zzcanary-private-content");
});

// fails if: shortening the message makes a cached heading prefix look safe to strip
it("omits a cached stack when the new message is a prefix of the original", () => {
  const error = new Error("bad input\n    at ZZCANARY-PRIVATE-CONTENT (x.ts:1:2)");
  void error.stack;
  error.message = "bad input";

  expect(errorFields(error)).toEqual({ errorName: "Error", stack: undefined });
});

// fails if: logging an error twice discards frames that the logger already captured safely
it("preserves safe frames across repeated logs without changing the stack formatter", () => {
  const prepare = Error.prepareStackTrace;
  const error = new Error("bad input\n    at ZZCANARY-PRIVATE-CONTENT (x.ts:1:2)");
  const first = errorFields(error);
  const second = errorFields(error);

  expect(second.stack).toContain("logger.unit.test.ts:");
  expect(second.stack).toBe(first.stack);
  expect(JSON.stringify(second).toLowerCase()).not.toContain("zzcanary-private-content");
  expect(Error.prepareStackTrace).toBe(prepare);
  expect(error.stack).toContain("Error: bad input\n    at ZZCANARY-PRIVATE-CONTENT (x.ts:1:2)");
});

// fails if: collecting safe frames replaces the previous formatter's result for other stack consumers
it("keeps the previous formatter's result on the original error", () => {
  const prepare = Error.prepareStackTrace;
  const formatter = () => "previous formatter output";
  try {
    Error.prepareStackTrace = formatter;
    const error = new Error("private message");

    const fields = errorFields(error);

    expect(error.stack).toBe("previous formatter output");
    expect(fields.stack).toContain("logger.unit.test.ts:");
    expect(fields.stack).not.toContain("previous formatter output");
    expect(Error.prepareStackTrace).toBe(formatter);
  } finally {
    Error.prepareStackTrace = prepare;
  }
});

// fails if: a stack getter that formats its cause makes the logger capture another error's frames
it("omits frames from a cause formatted by the error's stack getter", () => {
  const cause = new Error("private cause");
  const error = new Error("private message", { cause });
  Object.defineProperty(error, "stack", {
    get() {
      void cause.stack;
      return "Error: private message";
    },
  });

  expect(errorFields(error)).toEqual({ errorName: "Error", stack: undefined });
});
