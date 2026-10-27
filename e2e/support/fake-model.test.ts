import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { createOpenAiOutputChecker } from "@agora/domain";
import { FakeModel } from "./fake-model.ts";
import { answers, freePort, startService, stopService, waitUntil } from "./processes.ts";

// fails if: a request the client drops before its body ends rejects inside the fake model and nobody handles it,
// which stops `bun run demo:model` with exit code 1 (review of #236)
test("the demo model keeps answering after a client drops a request before its body ends", async () => {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const model = startService("demo model", ".", ["e2e/demo-model.ts"], {
    DEMO_MODEL_PORT: String(port),
    DEMO_MODEL_DELAY_MS: "0",
  });
  try {
    await waitUntil(model, answers(baseUrl), 10_000);
    const dropped = request(`${baseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "1000" },
    });
    const dropErrors: Error[] = []; // the client's own reset when it drops the request
    dropped.on("error", (error) => dropErrors.push(error));
    dropped.write('{"model":');
    await new Promise<void>((resolve) => dropped.once("socket", (socket) => socket.once("connect", resolve)));
    dropped.destroy();

    const next = await fetch(`${baseUrl}/responses`, { method: "POST", body: "{}" }).then(
      (response) => response.status,
      () => "unreachable",
    );

    assert.equal(next, 200);
    assert.equal(model.process.exitCode, null);
  } finally {
    await stopService(model);
  }
});

/** The events of a streamed answer, in order. */
async function eventsOf(response: Response): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((block) => block.startsWith("data: "))
    .map((block) => JSON.parse(block.slice("data: ".length)));
}

// fails if: concurrent agents cannot choose their own scripted turn from the real provider request.
test("a scripted turn reads the offered tools and replies from the returned run", async () => {
  const model = new FakeModel();
  const url = await model.start();
  try {
    model.willAnswer((body: unknown) => ({
      kind: "reply",
      text: JSON.stringify(body).includes("The number is 731") ? "The report uses 731." : "Missing run reply.",
    }));
    const response = await fetch(`${url}/responses`, {
      method: "POST",
      body: JSON.stringify({ input: [{ type: "function_call_output", output: "The number is 731." }] }),
    }).then(eventsOf, () => []);
    assert.equal(response.find((event) => event.type === "response.output_text.delta")?.delta, "The report uses 731.");
  } finally {
    await model.stop();
  }
});

// fails if: the fake cannot ask for the agent's search, or writes its reply without the chunks the search returned
test("the fake model asks for a tool, then replies from the chunks the tool returned", async () => {
  const model = new FakeModel();
  const url = await model.start();
  try {
    model.willAnswer(
      { kind: "tool_call", name: "search_library", args: { query: "partner discount" } },
      {
        kind: "reply",
        text: (chunks) =>
          chunks.map((chunk) => `${chunk.title} (${chunk.source}): ${chunk.text} :cite[${chunk.ref}]`).join(" "),
      },
    );
    const asked = await eventsOf(await fetch(`${url}/responses`, { method: "POST", body: "{}" }));
    const call = asked.find((event) => event.type === "response.output_item.done")?.item;
    assert.deepEqual(call, {
      id: "fc_fake",
      type: "function_call",
      call_id: "call_1",
      name: "search_library",
      arguments: '{"query":"partner discount"}',
      status: "completed",
    });

    // #319: the tag also says when the document changed and where it is.
    const output =
      '<chunk ref="k3x" title="Partner terms" source="google_drive" updated="2026-10-20T10:00:00.000Z" ' +
      'connection="Google Drive (admin@acme.test)" path="Sales">\nPartners get a 10% discount.\n</chunk>';
    const body = {
      input: [
        { type: "function_call", call_id: "call_1" },
        { type: "function_call_output", call_id: "call_1", output },
      ],
    };
    const replied = await eventsOf(await fetch(`${url}/responses`, { method: "POST", body: JSON.stringify(body) }));
    const done = replied.find((event) => event.type === "response.output_item.done")?.item;

    assert.deepEqual(done, {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: "Partner terms (google_drive): Partners get a 10% discount. :cite[k3x]",
          annotations: [],
        },
      ],
    });
  } finally {
    await model.stop();
  }
});

// fails if: a `>` in a Connection or a path ends the tag early and the chunk is lost, or a value is read still escaped
// (review of #343)
test("the fake model reads a chunk whose Connection and path hold `>`, quotes and ampersands", async () => {
  const model = new FakeModel();
  const url = await model.start();
  try {
    model.willAnswer({
      kind: "reply",
      text: (chunks) => chunks.map((chunk) => `${chunk.ref}|${chunk.connection}|${chunk.path}|${chunk.text}`).join(" "),
    });
    // As the tool gateway writes it: `&` and `"` escaped, `>` left as it is.
    const output =
      '<chunk ref="k3x" title="Partner terms" source="google_drive" updated="2026-10-20T10:00:00.000Z" ' +
      'connection="Drive &quot;Sales&quot; &amp; Ops > EMEA" path="Sales > Enterprise / Q4 &amp; Q1">\n' +
      "Partners get a 10% discount.\n</chunk>";
    const body = { input: [{ type: "function_call_output", call_id: "call_1", output }] };
    const replied = await eventsOf(await fetch(`${url}/responses`, { method: "POST", body: JSON.stringify(body) }));
    const done = replied.find((event) => event.type === "response.output_item.done")?.item;

    assert.deepEqual(done, {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: 'k3x|Drive "Sales" & Ops > EMEA|Sales > Enterprise / Q4 & Q1|Partners get a 10% discount.',
          annotations: [],
        },
      ],
    });
  } finally {
    await model.stop();
  }
});

// fails if: the Output Checker's call, which goes to the same provider as the agents' (#302), takes a turn of the
// script, or does not get the verdict the test chose in the format the real adapter reads (#312)
test("the fake model gives the Output Checker the verdict the test chose, apart from the script", async () => {
  const model = new FakeModel();
  const url = await model.start();
  try {
    model.willCheck((reply) => (reply.includes("10%") ? "unsupported" : "supported"));
    model.willAnswer({ kind: "reply", text: "The next reply of the script." });
    const checker = createOpenAiOutputChecker({ apiKey: "fake", baseUrl: url, model: "gpt-4.1-mini" });
    const signal = AbortSignal.timeout(5_000);

    const flagged = await checker.check({ reply: "Partners get a 10% discount.", sources: ["a"] }, { signal });
    const passed = await checker.check({ reply: "Holidays are in the calendar.", sources: ["b"] }, { signal });
    const replied = await eventsOf(await fetch(`${url}/responses`, { method: "POST", body: "{}" }));

    assert.deepEqual([flagged.verdict, passed.verdict], ["unsupported", "supported"]);
    assert.equal(
      replied.find((event) => event.type === "response.output_text.delta")?.delta,
      "The next reply of the script.",
    );
  } finally {
    await model.stop();
  }
});
