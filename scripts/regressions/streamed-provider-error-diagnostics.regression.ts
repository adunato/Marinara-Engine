import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import {
  extractStreamProviderErrorDiagnostic,
  StreamProviderError,
} from "../../packages/server/src/services/llm/stream-provider-error.js";
import { phoenixStreamErrorAttributes } from "../../packages/server/src/services/llm/phoenix-tracing-provider.js";
import { OpenAIProvider } from "../../packages/server/src/services/llm/providers/openai.provider.js";

function sse(...events: Array<Record<string, unknown>>): string {
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

const longCode = `${"x".repeat(200)}\nsecret`;
const longMessage = `${"message ".repeat(200)}\nsecret`;
const diagnostic = extractStreamProviderErrorDiagnostic(
  {
    choices: [{ finish_reason: "error" }],
    error: {
      status: 503,
      code: longCode,
      message: longMessage,
      request_id: "payload-request-id",
      secret: "must not be retained",
    },
    authorization: "must not be retained",
  },
  new Headers({ "X-Request-ID": "header-request-id", "Retry-After": "7", Authorization: "secret" }),
);
assert.ok(diagnostic);
assert.equal(diagnostic.kind, "stream_terminated_error");
assert.equal(diagnostic.status, 503);
assert.equal(diagnostic.code?.length, 128);
assert.equal(diagnostic.code?.includes("\n"), false);
assert.equal(diagnostic.message?.length, 1_024);
assert.equal(diagnostic.message?.includes("\n"), false);
assert.equal(diagnostic.requestId, "payload-request-id");
assert.equal(diagnostic.retryAfter, "7");
assert.equal("secret" in diagnostic, false);
assert.equal("authorization" in diagnostic, false);

const headerDiagnostic = extractStreamProviderErrorDiagnostic(
  { error: { message: "failed" } },
  new Headers({ "X-Request-ID": "header-request-id", "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" }),
);
assert.deepEqual(headerDiagnostic, {
  kind: "stream_terminated_error",
  message: "failed",
  requestId: "header-request-id",
  retryAfter: "Wed, 21 Oct 2026 07:28:00 GMT",
});
assert.equal(extractStreamProviderErrorDiagnostic({ choices: [{ finish_reason: "stop" }] }), null);
assert.deepEqual(extractStreamProviderErrorDiagnostic({ data: { error: { status: "700", code: 42 } } }), {
  kind: "stream_terminated_error",
});

const phoenixError = new StreamProviderError({
  kind: "stream_terminated_error",
  status: 503,
  code: "service_unavailable",
  message: "upstream unavailable",
  requestId: "req-123",
  retryAfter: "7",
});
assert.deepEqual(phoenixStreamErrorAttributes(phoenixError), {
  "llm.error.kind": "stream_terminated_error",
  "llm.error.status": 503,
  "llm.error.code": "service_unavailable",
  "llm.error.message": "upstream unavailable",
  "llm.error.request_id": "req-123",
  "llm.error.retry_after": "7",
});
assert.deepEqual(phoenixStreamErrorAttributes(new Error("ordinary error")), {});

const errorPayload = {
  choices: [{ finish_reason: "error" }],
  error: { status: 503, code: "service_unavailable", message: "NanoGPT stream failed" },
};
const noChoicesPayload = {
  error: { status: 502, code: "upstream_error", message: "upstream GLM failure" },
};

const errorServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream", "X-Request-ID": "stream-request-id" });
  response.end(sse(errorPayload));
});
const errorPort = await listen(errorServer);
try {
  const provider = new OpenAIProvider(
    `http://127.0.0.1:${errorPort}/v1`,
    "test",
    undefined,
    undefined,
    undefined,
    "nanogpt",
  );
  await assert.rejects(
    provider.chatComplete([{ role: "user", content: "test" }], { model: "glm-test", stream: true }),
    (error: unknown) => {
      assert.ok(error instanceof StreamProviderError);
      assert.deepEqual(error.diagnostic, {
        kind: "stream_terminated_error",
        status: 503,
        code: "service_unavailable",
        message: "NanoGPT stream failed",
        requestId: "stream-request-id",
      });
      return true;
    },
  );
} finally {
  await close(errorServer);
}

const noChoicesServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(sse(noChoicesPayload));
});
const noChoicesPort = await listen(noChoicesServer);
try {
  const provider = new OpenAIProvider(
    `http://127.0.0.1:${noChoicesPort}/v1`,
    "test",
    undefined,
    undefined,
    undefined,
    "nanogpt",
  );
  await assert.rejects(
    (async () => {
      let output = "";
      for await (const chunk of provider.chat([{ role: "user", content: "test" }], {
        model: "glm-test",
        stream: true,
      })) {
        output += chunk;
      }
      return output;
    })(),
    (error: unknown) => error instanceof StreamProviderError && error.diagnostic.status === 502,
  );
} finally {
  await close(noChoicesServer);
}

const emptyChoicesServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(sse({ choices: [], error: noChoicesPayload.error }));
});
const emptyChoicesPort = await listen(emptyChoicesServer);
try {
  const provider = new OpenAIProvider(
    `http://127.0.0.1:${emptyChoicesPort}/v1`,
    "test",
    undefined,
    undefined,
    undefined,
    "nanogpt",
  );
  await assert.rejects(
    provider.chatComplete([{ role: "user", content: "test" }], { model: "glm-test", stream: true }),
    (error: unknown) => error instanceof StreamProviderError && error.diagnostic.status === 502,
  );
} finally {
  await close(emptyChoicesServer);
}

const partialServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(sse({ choices: [{ delta: { content: "partial output" }, finish_reason: null }] }, errorPayload));
});
const partialPort = await listen(partialServer);
try {
  const provider = new OpenAIProvider(
    `http://127.0.0.1:${partialPort}/v1`,
    "test",
    undefined,
    undefined,
    undefined,
    "nanogpt",
  );
  const result = await provider.chatComplete([{ role: "user", content: "test" }], { model: "glm-test", stream: true });
  assert.equal(result.content, "partial output");
  assert.deepEqual(result.toolCalls, []);
  assert.equal(result.finishReason, "error");
} finally {
  await close(partialServer);
}

const toolServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    sse(
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: "lookup", arguments: "{" } }] } },
        ],
      },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ),
  );
});
const toolPort = await listen(toolServer);
try {
  const provider = new OpenAIProvider(
    `http://127.0.0.1:${toolPort}/v1`,
    "test",
    undefined,
    undefined,
    undefined,
    "nanogpt",
  );
  const result = await provider.chatComplete([{ role: "user", content: "test" }], {
    model: "glm-test",
    stream: true,
    tools: [
      {
        type: "function",
        function: { name: "lookup", description: "Look up data", parameters: { type: "object" } },
      },
    ],
  });
  assert.equal(result.content, null);
  assert.deepEqual(result.toolCalls, [
    { id: "call-1", type: "function", function: { name: "lookup", arguments: "{}" } },
  ]);
  assert.equal(result.finishReason, "tool_calls");
} finally {
  await close(toolServer);
}

console.log("Streamed provider error diagnostics regression passed");
