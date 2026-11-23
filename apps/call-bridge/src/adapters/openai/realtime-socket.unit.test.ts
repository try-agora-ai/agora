import { expect, it } from "vitest";
import { closedCode, vendorErrorCode } from "./realtime-socket.ts";

// #1219 (ADR-0014): the vendor's error code reaches the log only as one of our constants; any other text in its fields,
// which could quote what was said, becomes a generic code.

// fails if: a known code is not named, or text the vendor put in the code or type fields reaches the log's code
it("names a known vendor code or type, and turns any other text into VENDOR_ERROR", () => {
  expect(vendorErrorCode({ type: "error", error: { code: "invalid_api_key", message: "Incorrect key sk-1" } })).toBe(
    "INVALID_API_KEY",
  );
  expect(vendorErrorCode({ type: "error", error: { type: "invalid_request_error" } })).toBe("INVALID_REQUEST_ERROR");
  expect(vendorErrorCode({ type: "error", error: { code: "Frase canario privada", type: "outra frase" } })).toBe(
    "VENDOR_ERROR",
  );
  expect(vendorErrorCode({ type: "error", error: { code: "__proto__" } })).toBe("VENDOR_ERROR");
  expect(vendorErrorCode({ type: "response.done" })).toBeUndefined();
});

// fails if: a socket that closed without an error event is logged without its close code
it("names a closed socket by its close code", () => {
  expect(closedCode({ code: 1006 })).toBe("SOCKET_CLOSED_1006");
  expect(closedCode({})).toBe("SOCKET_CLOSED");
});
