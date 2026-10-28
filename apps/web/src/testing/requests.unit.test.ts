import { expect, it } from "vitest";
import { wasRead, writes } from "./requests.ts";

// fails if: a read is treated as a write, or any non-GET request is lost or reordered
it("keeps only writes in their original order without changing the request log", () => {
  const requests = Object.freeze([
    "GET /api/me",
    "POST /api/rooms",
    "GET /api/rooms",
    "PUT /api/collections/one",
    "PATCH /api/rooms/one",
    "DELETE /api/rooms/two",
    "POST /api/rooms",
  ]);
  expect(writes(requests)).toEqual([
    "POST /api/rooms",
    "PUT /api/collections/one",
    "PATCH /api/rooms/one",
    "DELETE /api/rooms/two",
    "POST /api/rooms",
  ]);
  expect(writes([])).toEqual([]);
  expect(requests).toHaveLength(7);
});

// fails if: a paginated read escapes a forbidden-resource check, or a write or another path counts as a read
it("finds a GET of the resource regardless of its query string", () => {
  const requests = ["POST /api/rooms/one/events", "GET /api/rooms/one/events?after=1", "GET /api/rooms/one"];
  expect(wasRead(requests, "/api/rooms/one")).toBe(true);
  expect(wasRead(requests, "/api/rooms/one/events")).toBe(true);
  expect(wasRead(["GET /api/rooms/one/events?after=0"], "/api/rooms/one/events")).toBe(true);
  expect(wasRead(["POST /api/rooms/one/events"], "/api/rooms/one/events")).toBe(false);
  expect(wasRead(requests, "/api/rooms/on")).toBe(false);
  expect(wasRead([], "/api/rooms/one")).toBe(false);
});
