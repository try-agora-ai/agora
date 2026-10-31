import { expect, it } from "vitest";
import { createApiClient, postMessage, uploadAttachment } from "./api.ts";

// #709: the client of the attachments' route and of a message that names them, with the network faked by hand.
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const PLAN = { id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1", name: "Plan.md", kind: "md" as const, sizeBytes: 6 };

/** A client whose every call answers `reply`, keeping each request it sent. */
function clientAnswering(reply: Response | Error) {
  const sent: Request[] = [];
  const forms: unknown[] = [];
  const client = createApiClient({
    fetch: async (input, init) => {
      // The form as the client built it: read back through a Request, jsdom's File is not the runtime's.
      forms.push(init?.body);
      sent.push(new Request(new URL(String(input), "http://web.test"), init));
      if (reply instanceof Error) throw reply;
      return reply.clone();
    },
  });
  return { client, sent, forms };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const problem = (status: number, extra: Record<string, unknown>) =>
  json(status, { type: "about:blank", status, code: "forbidden", title: "Forbidden", ...extra });

// fails if: the file does not go in the form's part named `file`, or the kept attachment is not answered
it("sends the file in the form's file part to the Room, and answers the attachment kept", async () => {
  const { client, sent, forms } = clientAnswering(json(201, PLAN));

  const result = await uploadAttachment(client, ROOM, new File(["# Plan"], "Plan.md"));

  expect(result).toEqual({ ok: true, value: PLAN });
  const [request] = sent;
  expect(`${request?.method} ${new URL(request?.url ?? "").pathname}`).toBe(`POST /api/rooms/${ROOM}/attachments`);
  const [form] = forms;
  const file = form instanceof FormData ? form.get("file") : null;
  expect(file instanceof File ? [file.name, await file.text()] : null).toEqual(["Plan.md", "# Plan"]);
});

// fails if: a refusal is not said as the API said it, or keeps the form's field name in front
it.each([
  [413, { detail: "file: Send a file of at most 10 MB." }, "Send a file of at most 10 MB."],
  [415, { detail: "file: Send an image." }, "Send an image."],
  [415, { detail: "Rename the file: then send it." }, "Rename the file: then send it."],
  [403, { detail: "Join the Room to write in it." }, "Join the Room to write in it."],
  [409, { detail: "This Room is archived." }, "This Room is archived."],
  [403, {}, "Forbidden"],
  [400, { detail: "file: Use a file name of at most 255 characters." }, "Use a file name of at most 255 characters."],
])("a %i answer is a refusal that says why", async (status, extra, message) => {
  const { client } = clientAnswering(problem(status, extra));

  expect(await uploadAttachment(client, ROOM, new File(["x"], "a.md"))).toEqual({
    ok: false,
    failure: "refused",
    message,
  });
});

// fails if: a refusal whose body is not a problem leaves the person without a word
it("a refusal whose body is not a problem says the file was not sent", async () => {
  const { client } = clientAnswering(new Response("too large", { status: 413 }));

  expect(await uploadAttachment(client, ROOM, new File(["x"], "a.md"))).toEqual({
    ok: false,
    failure: "refused",
    message: "This file was not sent.",
  });
});

// fails if: a network failure is not told apart from a refusal
it("a call that does not reach the API is unreachable", async () => {
  const { client } = clientAnswering(new TypeError("offline"));

  expect(await uploadAttachment(client, ROOM, new File(["x"], "a.md"))).toEqual({ ok: false, failure: "unreachable" });
});

// fails if: a message names its files by anything but their ids, or one without files sends an empty list
it("a message names its files by id, and one without files sends none", async () => {
  const stored = json(201, {
    seq: 1,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    type: "message.posted",
    author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
    payload: { text: "hi" },
    createdAt: "2026-10-31T12:00:00.000Z",
  });
  const { client, sent } = clientAnswering(stored);
  const eventId = "0199e5c2-7f3a-7b4c-8d5e-000000000001";

  await postMessage(client, ROOM, { eventId, text: "hi", attachments: [PLAN] });
  await postMessage(client, ROOM, { eventId, text: "hi", attachments: [] });
  await postMessage(client, ROOM, { eventId, text: "hi" });

  const bodies = await Promise.all(sent.map((request) => request.json()));
  expect(bodies).toEqual([
    { eventId, text: "hi", attachments: [PLAN.id] },
    { eventId, text: "hi" },
    { eventId, text: "hi" },
  ]);
});
