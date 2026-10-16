// OpenAI's Responses API faked for the image smoke test (scripts/smoke-images.sh): every request gets the reply
// "pong", streamed as OpenAI streams it. No real key or model is ever called by the smoke test.
import { createServer } from "node:http";

const PORT = 8080;

const events = [
  { type: "response.created", response: { id: "resp_smoke", status: "in_progress" } },
  {
    type: "response.output_item.added",
    output_index: 0,
    item: { id: "msg_smoke", type: "message", role: "assistant", status: "in_progress", content: [] },
  },
  { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "pong" },
  {
    type: "response.output_item.done",
    output_index: 0,
    item: {
      id: "msg_smoke",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "pong", annotations: [] }],
    },
  },
  {
    type: "response.completed",
    response: {
      id: "resp_smoke",
      status: "completed",
      usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, total_tokens: 11 },
    },
  },
];

createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    console.log(`fake-openai: ${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
}).listen(PORT, "0.0.0.0", () => console.log(`fake-openai: listening on ${PORT}`));
