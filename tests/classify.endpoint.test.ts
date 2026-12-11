import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { LlmCallError, LlmTimeoutError } from "../src/errors";
import { SYSTEM_PROMPT } from "../src/llm/prompt";

// ---------------------------------------------------------------------------
// HTTP-level tests for POST /classify.
//
// The ONLY thing mocked is the LLM service (no real OpenAI call).
// Everything else runs for real: route, controller, request validation,
// retry logic, LLM-output validator and the business rules.
// ---------------------------------------------------------------------------
vi.mock("../src/services/llm.service", () => ({ getRawClassification: vi.fn() }));
import { getRawClassification } from "../src/services/llm.service";

const mockLlm = vi.mocked(getRawClassification);
const app = createApp();

// What a well-behaved LLM would return. Override fields to simulate mistakes.
const llmJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    category: "ORDER_STATUS",
    confidence: 0.92,
    order_id: "GK12345",
    needs_human: false,
    reason: "Customer is asking about delivery timing for an existing order",
    ...overrides,
  });

const classify = (body: unknown) => request(app).post("/classify").send(body as object);

const MSG_ERROR = "message must be 1-2000 characters";

beforeEach(() => {
  // mockClear() before mockReset(): works around a vitest 2.1.9 quirk with rejected mocks.
  mockLlm.mockClear();
  mockLlm.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {}); // keep test output clean
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// ---------------------------------------------------------------------------
// 1. Valid classification
// ---------------------------------------------------------------------------
describe("valid ORDER_STATUS classification", () => {
  it("returns 200 with the exact response shape", async () => {
    mockLlm.mockResolvedValueOnce(llmJson());

    const res = await classify({ message: "Mera order kab aayega? Order #GK12345 placed 5 days ago", merchant_id: "m_001" });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({
      category: "ORDER_STATUS",
      confidence: 0.92,
      order_id: "GK12345",
      needs_human: false,
      reason: "Customer is asking about delivery timing for an existing order",
    });
    expect(mockLlm).toHaveBeenCalledTimes(1);
  });

  it("sends the trimmed message to the LLM", async () => {
    mockLlm.mockResolvedValueOnce(llmJson());
    await classify({ message: "   Where is my order #GK12345?  " });
    expect(mockLlm).toHaveBeenCalledWith("Where is my order #GK12345?");
  });

  it("fills in order_id from the message when the LLM missed it", async () => {
    mockLlm.mockResolvedValueOnce(llmJson({ order_id: null }));
    const res = await classify({ message: "Where is my order #GK98213? It's been a week" });
    expect(res.status).toBe(200);
    expect(res.body.order_id).toBe("GK98213");
  });

  it("returns order_id null when the message has none (and drops an invented one)", async () => {
    mockLlm.mockResolvedValueOnce(llmJson({ category: "PRODUCT_QUERY", order_id: "GK99999" }));
    const res = await classify({ message: "Is this kurta available in XL?" });
    expect(res.status).toBe(200);
    expect(res.body.category).toBe("PRODUCT_QUERY");
    expect(res.body.order_id).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2. Invalid input
// ---------------------------------------------------------------------------
describe("invalid input -> 422", () => {
  it("rejects an empty message", async () => {
    const res = await classify({ message: "" });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: { code: "INVALID_INPUT", message: MSG_ERROR } });
    expect(mockLlm).not.toHaveBeenCalled(); // never spend an LLM call on bad input
  });

  it.each([
    ["whitespace only", { message: "   \n " }],
    ["missing message", { merchant_id: "m_001" }],
    ["message is a number", { message: 42 }],
    ["2001 characters", { message: "a".repeat(2001) }],
  ])("rejects %s", async (_name, body) => {
    const res = await classify(body);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: { code: "INVALID_INPUT", message: MSG_ERROR } });
    expect(mockLlm).not.toHaveBeenCalled();
  });

  it("returns 422 (not 500) for a huge request body", async () => {
    const res = await classify({ message: "a".repeat(300_000) });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: { code: "INVALID_INPUT", message: "Request body is too large" } });
    expect(mockLlm).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed JSON", async () => {
    const res = await request(app).post("/classify").set("Content-Type", "application/json").send("{oops");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { code: "INVALID_INPUT", message: "Request body must be valid JSON" } });
  });
});

// ---------------------------------------------------------------------------
// 3. Invalid LLM output
// ---------------------------------------------------------------------------
describe("invalid LLM output -> 502", () => {
  it("rejects an unknown category and returns a clean 502", async () => {
    mockLlm.mockResolvedValue(llmJson({ category: "SHIPPING_DELAY" }));

    const res = await classify({ message: "Where is my order #GK12345?" });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: { code: "LLM_ERROR", message: "The classifier returned an invalid response" },
    });
    expect(JSON.stringify(res.body)).not.toContain("SHIPPING_DELAY"); // raw output never leaks
    expect(mockLlm).toHaveBeenCalledTimes(2); // first try + exactly one retry
  });

  it.each([
    ["not JSON", "Sure! It is ORDER_STATUS."],
    ["JSON wrapped in markdown fences", "```json\n" + llmJson() + "\n```"],
    ["confidence above 1", llmJson({ confidence: 1.5 })],
    ["order_id is a number", llmJson({ order_id: 12345 })],
    ["needs_human is a string", llmJson({ needs_human: "false" })],
    ["empty reason", llmJson({ reason: "" })],
    ["empty reply", ""],
  ])("returns 502 for: %s", async (_name, raw) => {
    mockLlm.mockResolvedValue(raw);
    const res = await classify({ message: "Where is my order #GK12345?" });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("LLM_ERROR");
  });

  it("recovers when the retry returns valid output", async () => {
    mockLlm.mockResolvedValueOnce(llmJson({ category: "NOPE" })).mockResolvedValueOnce(llmJson());
    const res = await classify({ message: "Where is my order #GK12345?" });
    expect(res.status).toBe(200);
    expect(res.body.category).toBe("ORDER_STATUS");
    expect(mockLlm).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// 4 + 5. Business rules are enforced in code, whatever the LLM says
// ---------------------------------------------------------------------------
describe("needs_human is decided by code, not by the LLM", () => {
  it.each([
    ["confidence 0.59 (below threshold)", { confidence: 0.59 }, true],
    ["confidence 0.45", { confidence: 0.45 }, true],
    ["confidence 0", { confidence: 0 }, true],
    ["confidence exactly 0.6 (not below)", { confidence: 0.6 }, false],
    ["confidence 0.92", { confidence: 0.92 }, false],
  ])("%s -> needs_human %s (even though the LLM said false)", async (_name, fields, expected) => {
    mockLlm.mockResolvedValueOnce(llmJson({ ...fields, needs_human: false }));
    const res = await classify({ message: "Where is my order #GK12345?" });
    expect(res.status).toBe(200);
    expect(res.body.needs_human).toBe(expected);
  });

  it("forces needs_human=true for OTHER, even with 0.97 confidence and the LLM saying false", async () => {
    mockLlm.mockResolvedValueOnce(
      llmJson({ category: "OTHER", confidence: 0.97, order_id: null, needs_human: false })
    );
    const res = await classify({ message: "hi" });
    expect(res.status).toBe(200);
    expect(res.body.category).toBe("OTHER");
    expect(res.body.confidence).toBe(0.97);
    expect(res.body.needs_human).toBe(true);
  });

  it("forces needs_human=true for OTHER with low confidence too", async () => {
    mockLlm.mockResolvedValueOnce(llmJson({ category: "OTHER", confidence: 0.3, order_id: null }));
    const res = await classify({ message: "asdf" });
    expect(res.body.needs_human).toBe(true);
  });

  it("forces needs_human=false when nothing requires a human, even if the LLM said true", async () => {
    mockLlm.mockResolvedValueOnce(llmJson({ category: "CANCELLATION", confidence: 0.9, needs_human: true }));
    const res = await classify({ message: "Please cancel my order #GK12345" });
    expect(res.body.needs_human).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// LLM failures: timeout, retry, permanent errors
// ---------------------------------------------------------------------------
describe("LLM failures", () => {
  const message = "Where is my order #GK12345?";

  it("retries once after a temporary failure and then succeeds", async () => {
    mockLlm.mockRejectedValueOnce(new LlmCallError("status=503", true)).mockResolvedValueOnce(llmJson());
    const res = await classify({ message });
    expect(res.status).toBe(200);
    expect(mockLlm).toHaveBeenCalledTimes(2);
  });

  it("returns 502 when the LLM keeps failing (one retry, no more)", async () => {
    mockLlm.mockRejectedValue(new LlmCallError("status=503", true));
    const res = await classify({ message });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: { code: "LLM_ERROR", message: "The classifier is unavailable" } });
    expect(mockLlm).toHaveBeenCalledTimes(2);
  });

  it("returns 504 when both attempts time out", async () => {
    mockLlm.mockRejectedValue(new LlmTimeoutError());
    const res = await classify({ message });
    expect(res.status).toBe(504);
    expect(res.body).toEqual({ error: { code: "LLM_TIMEOUT", message: "The classifier timed out" } });
    expect(mockLlm).toHaveBeenCalledTimes(2);
  });

  it("recovers when the first attempt times out and the retry works", async () => {
    mockLlm.mockRejectedValueOnce(new LlmTimeoutError()).mockResolvedValueOnce(llmJson());
    const res = await classify({ message });
    expect(res.status).toBe(200);
    expect(mockLlm).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry a permanent error such as a bad API key", async () => {
    mockLlm.mockRejectedValue(new LlmCallError("OpenAI API error: status=401 code=invalid_api_key", false));
    const res = await classify({ message });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("LLM_ERROR");
    expect(mockLlm).toHaveBeenCalledTimes(1); // no pointless second call
  });

  it("returns a generic 500 for an unexpected bug, and does not retry it", async () => {
    mockLlm.mockRejectedValue(new TypeError("secret internal detail"));
    const res = await classify({ message });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: "INTERNAL_ERROR", message: "Something went wrong" } });
    expect(JSON.stringify(res.body)).not.toContain("secret internal detail");
    expect(mockLlm).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Errors never leak secrets, prompts or stack traces, and always use one format
// ---------------------------------------------------------------------------
describe("error responses are safe and consistently shaped", () => {
  const secretDetail = "status=401 key=sk-SECRET-KEY-123 prompt=" + SYSTEM_PROMPT.slice(0, 30);

  const scenarios: [string, () => Promise<request.Response>][] = [
    ["invalid input", () => classify({ message: "" })],
    ["malformed JSON", () => request(app).post("/classify").set("Content-Type", "application/json").send("{x")],
    ["unknown route", () => request(app).get("/nope")],
    ["LLM invalid output", async () => { mockLlm.mockResolvedValue("garbage sk-SECRET-KEY-123"); return classify({ message: "hello" }); }],
    ["LLM failure with secrets in the detail", async () => { mockLlm.mockRejectedValue(new LlmCallError(secretDetail, false)); return classify({ message: "hello" }); }],
    ["LLM timeout", async () => { mockLlm.mockRejectedValue(new LlmTimeoutError()); return classify({ message: "hello" }); }],
    ["unexpected bug", async () => { mockLlm.mockRejectedValue(new Error("boom " + secretDetail)); return classify({ message: "hello" }); }],
  ];

  it.each(scenarios)("%s", async (_name, run) => {
    const res = await run();
    expect(res.status).toBeGreaterThanOrEqual(400);

    // exactly { error: { code, message } } and nothing else
    expect(Object.keys(res.body)).toEqual(["error"]);
    expect(Object.keys(res.body.error).sort()).toEqual(["code", "message"]);
    expect(typeof res.body.error.code).toBe("string");
    expect(typeof res.body.error.message).toBe("string");

    // nothing sensitive anywhere in the response
    const text = JSON.stringify(res.body) + JSON.stringify(res.headers);
    expect(text).not.toContain("sk-SECRET");
    expect(text).not.toContain(SYSTEM_PROMPT.slice(0, 30));
    expect(text).not.toMatch(/stack|node_modules|\.ts:\d+/i);
  });
});
