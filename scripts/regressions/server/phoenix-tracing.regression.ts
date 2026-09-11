// ──────────────────────────────────────────────
// Regression: opt-in Phoenix tracing of text-generation requests (CR090)
// ──────────────────────────────────────────────
// Pinned here: no wrapper when tracing is off; connection headers and Custom Parameters still reach
// the backend through the wrapper; completions, streams, abandoned streams and failures are each
// reported; attachment bodies and API keys stay out of traces; a dead collector never breaks a request.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

for (const key of ["PHOENIX_LLM_TRACING_ENABLED", "PHOENIX_COLLECTOR_ENDPOINT", "PHOENIX_API_KEY", "PHOENIX_PROJECT"])
  delete process.env[key];

const { createLLMProvider } = await import("../../../packages/server/src/services/llm/provider-registry.js");
const { isPhoenixLlmTracingEnabled } =
  await import("../../../packages/server/src/services/llm/phoenix-tracing-provider.js");

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

const requests: Array<{ header: unknown; body: Record<string, unknown> }> = [];
const backend = createServer(async (req, res) => {
  const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
  requests.push({ header: req.headers["x-proxy-token"], body });
  if (body.model === "broken-model") {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "BACKEND_REFUSED" } }));
    return;
  }
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const content of ["STREAM_ONE ", "STREAM_TWO"])
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content: "COMPLETE_REPLY" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    }),
  );
});

// Traces arrive as OTLP protobuf; its strings are plain UTF-8, so a text search is enough.
const traces: string[] = [];
const collector = createServer(async (req, res) => {
  traces.push((await readBody(req)).toString("utf8"));
  res.writeHead(200).end();
});
async function nextTrace(): Promise<string> {
  for (let i = 0; i < 200 && traces.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  const received = traces.shift();
  assert.ok(received, "a trace reaches the collector");
  return received;
}

const backendUrl = `${await listen(backend)}/v1`;
const collectorUrl = await listen(collector);
const defaults = {
  customParameters: { tracing_marker: "MERGED_PARAM" },
  customHeaders: { "X-Proxy-Token": "HEADER_SECRET" },
};
const build = () => createLLMProvider("custom", backendUrl, "API_KEY_SECRET", null, null, null, false, false, defaults);
const ask = (content: string) => [{ role: "user" as const, content }];

try {
  // ── 1) Off by default: requests run and nothing is traced ──
  assert.equal(isPhoenixLlmTracingEnabled(), false);
  assert.equal((await build().chatComplete(ask("UNTRACED"), { model: "m", stream: false })).content, "COMPLETE_REPLY");

  process.env.PHOENIX_COLLECTOR_ENDPOINT = "http://localhost:6007";
  assert.equal(isPhoenixLlmTracingEnabled(), false, "the example's default endpoint alone does not opt in");

  process.env.PHOENIX_LLM_TRACING_ENABLED = "true";
  process.env.PHOENIX_COLLECTOR_ENDPOINT = collectorUrl;
  const provider = build();

  // ── 2) Completion: defaults still reach the backend, and the trace holds the final request ──
  requests.length = 0;
  const result = await provider.chatComplete(
    [{ role: "user", content: "PROMPT_TEXT", images: ["data:image/png;base64,SU1BR0VfQk9EWQ=="] }],
    { model: "trace-model", stream: false },
  );
  assert.equal(result.content, "COMPLETE_REPLY");
  assert.equal(requests[0]?.header, "HEADER_SECRET", "connection headers reach the backend");
  assert.equal(requests[0]?.body.tracing_marker, "MERGED_PARAM", "Custom Parameters reach the backend");
  const completed = await nextTrace();
  for (const expected of ["PROMPT_TEXT", "COMPLETE_REPLY", "trace-model", "MERGED_PARAM", "1 image(s)"])
    assert.ok(completed.includes(expected), `the trace includes ${expected}`);
  for (const secret of ["UNTRACED", "HEADER_SECRET", "API_KEY_SECRET", "SU1BR0VfQk9EWQ"])
    assert.ok(!completed.includes(secret), `the trace leaves out ${secret}`);

  // ── 3) A finished stream is recorded whole and passes through unchanged ──
  let streamed = "";
  for await (const chunk of provider.chat(ask("S"), { model: "m", stream: true })) streamed += chunk;
  assert.equal(streamed, "STREAM_ONE STREAM_TWO");
  const finished = await nextTrace();
  assert.ok(finished.includes("STREAM_ONE STREAM_TWO"));
  assert.ok(!finished.includes("llm.stream.cancelled"));

  // ── 4) A stream its reader abandons is marked cancelled ──
  for await (const _chunk of provider.chat(ask("S"), { model: "m", stream: true })) break;
  const abandoned = await nextTrace();
  assert.ok(abandoned.includes("llm.stream.cancelled") && abandoned.includes("STREAM_ONE"));

  // ── 5) A failure reaches the caller and the trace, and is not called a cancellation ──
  await assert.rejects(async () => {
    for await (const _chunk of provider.chat(ask("S"), { model: "broken-model", stream: true }));
  }, /BACKEND_REFUSED/);
  const failed = await nextTrace();
  assert.ok(failed.includes("BACKEND_REFUSED"));
  assert.ok(!failed.includes("llm.stream.cancelled"));

  // ── 6) Phoenix going away never breaks a request ──
  await close(collector);
  assert.equal((await provider.chatComplete(ask("S"), { model: "m", stream: false })).content, "COMPLETE_REPLY");
} finally {
  await close(backend);
  if (collector.listening) await close(collector);
}
console.log("Phoenix tracing regression passed.");
process.exit(0);
