import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CATEGORIES } from "../src/schemas/category.schema";
import { responseFormatFor, SYSTEM_PROMPT } from "../src/llm/prompt";

// These tests use the REAL OpenAI SDK, pointed at a tiny local fake server
// (the SDK reads OPENAI_BASE_URL). No real OpenAI call, no real key.

type Req = { url?: string; headers: http.IncomingHttpHeaders; body: any };
let server: http.Server;
let requests: Req[] = [];
let respond: (res: http.ServerResponse) => void = () => {};
let getRawClassification: typeof import("../src/services/llm.service").getRawClassification;
let errors: typeof import("../src/errors");
let isRetryable: typeof import("../src/services/llm.service").isRetryable;

const completion = (content: string | null) =>
  JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 0,
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content, refusal: null }, finish_reason: "stop" }],
  });

const sendJson = (res: http.ServerResponse, status: number, body: string) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body);
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      requests.push({ url: req.url, headers: req.headers, body: JSON.parse(data) });
      respond(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;

  // Must be set BEFORE the service (and config) are imported.
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.OPENAI_API_KEY = "sk-test-key-123";
  process.env.OPENAI_MODEL = "my-test-model";
  process.env.LLM_TIMEOUT_MS = "300";
  delete process.env.OPENAI_TEMPERATURE;
  delete process.env.LLM_RESPONSE_FORMAT;

  errors = await import("../src/errors");
  // Imported dynamically (not at the top) so the env vars above are set before config loads.
  ({ getRawClassification, isRetryable } = await import("../src/services/llm.service"));
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  requests = [];
});

describe("getRawClassification (OpenAI SDK call)", () => {
  it("sends the exact model, the prompt, the message and a strict JSON schema", async () => {
    respond = (res) => sendJson(res, 200, completion('{"hello":"world"}'));

    const raw = await getRawClassification("Where is my order #GK12345?");

    expect(raw).toBe('{"hello":"world"}'); // returned untouched
    expect(requests).toHaveLength(1);
    const { url, headers, body } = requests[0];
    expect(url).toBe("/v1/chat/completions");
    expect(headers.authorization).toBe("Bearer sk-test-key-123"); // key comes from env
    expect(body.model).toBe("my-test-model");
    expect(body.messages).toEqual([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: "Where is my order #GK12345?" },
    ]);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.properties.category.enum).toEqual([...CATEGORIES]);
    expect(body.response_format.json_schema.schema.required).toEqual([
      "category", "confidence", "order_id", "needs_human", "reason",
    ]);
    expect(body.temperature).toBeUndefined();
  });

  it("returns an empty string when the model returns no content (e.g. a refusal)", async () => {
    respond = (res) => sendJson(res, 200, completion(null));
    expect(await getRawClassification("hi")).toBe("");
  });

  it("maps a 500 to LlmCallError (502) with no SDK-level retries", async () => {
    respond = (res) => sendJson(res, 500, JSON.stringify({ error: { message: "boom", type: "server_error" } }));
    const err = await getRawClassification("hi").catch((e) => e);
    expect(err).toBeInstanceOf(errors.LlmCallError);
    expect(err.status).toBe(502);
    expect(err.retryable).toBe(true); // 5xx = temporary
    expect(requests).toHaveLength(1); // maxRetries: 0, so only ONE request was made
  });

  it("marks 429 rate limit as retryable, but 429 insufficient_quota as permanent", async () => {
    respond = (res) => sendJson(res, 429, JSON.stringify({ error: { message: "slow down", code: "rate_limit_exceeded", type: "requests" } }));
    expect(((await getRawClassification("hi").catch((e) => e)) as any).retryable).toBe(true);

    respond = (res) => sendJson(res, 429, JSON.stringify({ error: { message: "no credit", code: "insufficient_quota", type: "insufficient_quota" } }));
    expect(((await getRawClassification("hi").catch((e) => e)) as any).retryable).toBe(false);
  });

  it("marks a dropped connection as retryable", async () => {
    respond = (res) => res.destroy(); // server hangs up without answering
    const err = await getRawClassification("hi").catch((e) => e);
    expect(err).toBeInstanceOf(errors.LlmCallError);
    expect(err.retryable).toBe(true);
  });

  it("never puts the API key in the error, even if OpenAI echoes it back", async () => {
    respond = (res) =>
      sendJson(res, 401, JSON.stringify({ error: { message: "Incorrect API key provided: sk-test-key-123", code: "invalid_api_key", type: "invalid_request_error" } }));
    const err = await getRawClassification("hi").catch((e) => e);
    expect(err).toBeInstanceOf(errors.LlmCallError);
    expect(err.message).not.toContain("sk-test");
    expect(err.detail).not.toContain("sk-test");
    expect(err.detail).toContain("401");
    expect(err.retryable).toBe(false); // bad key is permanent: retrying cannot help
  });

  it("maps a slow response to LlmTimeoutError (504)", async () => {
    respond = () => {}; // never answers
    const err = await getRawClassification("hi").catch((e) => e);
    expect(err).toBeInstanceOf(errors.LlmTimeoutError);
    expect(err.status).toBe(504);
    expect(err.code).toBe("LLM_TIMEOUT");
    expect(err.retryable).toBe(true);
  });
});

describe("isRetryable (retry policy)", () => {
  it.each([
    [undefined, undefined, true], // network error: no HTTP response
    [408, undefined, true],
    [409, undefined, true],
    [429, "rate_limit_exceeded", true],
    [429, "insufficient_quota", false],
    [500, undefined, true],
    [502, undefined, true],
    [503, undefined, true],
    [400, undefined, false],
    [401, "invalid_api_key", false],
    [403, undefined, false],
    [404, "model_not_found", false],
    [422, undefined, false],
  ])("status %s code %s -> retryable: %s", (status, code, expected) => {
    expect(isRetryable({ status, code })).toBe(expected);
  });
});

describe("prompt", () => {
  it.each(CATEGORIES)("mentions category %s", (c) => {
    expect(SYSTEM_PROMPT).toContain(c);
  });

  it("json_object mode sends plain JSON mode", () => {
    expect(responseFormatFor("json_object")).toEqual({ type: "json_object" });
  });
});
