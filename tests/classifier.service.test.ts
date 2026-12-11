import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, LlmCallError, LlmOutputError, LlmTimeoutError } from "../src/errors";

// The LLM is mocked: no real OpenAI calls.
vi.mock("../src/services/llm.service", () => ({ getRawClassification: vi.fn() }));
import { getRawClassification } from "../src/services/llm.service";
import { classifyMessage } from "../src/services/classifier.service";

const mockedLlm = vi.mocked(getRawClassification);

const llmJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    category: "ORDER_STATUS",
    confidence: 0.92,
    order_id: "GK12345",
    needs_human: false,
    reason: "Customer is asking about delivery timing for an existing order",
    ...overrides,
  });

beforeEach(() => {
  // mockClear() first: in vitest 2.1.9, mockReset() alone on a never-called mock makes
  // later rejected promises fail the test even when the code under test catches them.
  mockedLlm.mockClear();
  mockedLlm.mockReset();
});

describe("classifyMessage - valid classification", () => {
  it("returns the validated result", async () => {
    mockedLlm.mockResolvedValueOnce(llmJson());
    const result = await classifyMessage({ message: "Where is my order #GK12345?" });
    expect(result).toEqual({
      category: "ORDER_STATUS",
      confidence: 0.92,
      order_id: "GK12345",
      needs_human: false,
      reason: "Customer is asking about delivery timing for an existing order",
    });
    expect(mockedLlm).toHaveBeenCalledWith("Where is my order #GK12345?");
  });

  it("sets needs_human=true for OTHER even if the LLM says false", async () => {
    mockedLlm.mockResolvedValueOnce(
      llmJson({ category: "OTHER", confidence: 0.95, order_id: null, needs_human: false })
    );
    expect((await classifyMessage({ message: "hi" })).needs_human).toBe(true);
  });

  it("sets needs_human=true for low confidence even if the LLM says false", async () => {
    mockedLlm.mockResolvedValueOnce(llmJson({ confidence: 0.45, order_id: null, needs_human: false }));
    expect((await classifyMessage({ message: "hmm" })).needs_human).toBe(true);
  });

  it("extracts the order ID when the LLM misses it", async () => {
    mockedLlm.mockResolvedValueOnce(llmJson({ order_id: null }));
    const result = await classifyMessage({ message: "Where is my order #GK98213? It's been a week" });
    expect(result.order_id).toBe("GK98213");
  });

  it("drops an order ID the LLM invented", async () => {
    mockedLlm.mockResolvedValueOnce(llmJson({ category: "PRODUCT_QUERY", order_id: "GK99999" }));
    const result = await classifyMessage({ message: "Is this kurta available in XL?" });
    expect(result.order_id).toBeNull();
  });
});

describe("classifyMessage - bad LLM output and retry", () => {
  it("retries once when the output is invalid, and succeeds", async () => {
    mockedLlm.mockResolvedValueOnce("not json at all").mockResolvedValueOnce(llmJson());
    const result = await classifyMessage({ message: "Where is #GK12345?" });
    expect(result.category).toBe("ORDER_STATUS");
    expect(mockedLlm).toHaveBeenCalledTimes(2);
  });

  it("retries once when the LLM call fails, and succeeds", async () => {
    mockedLlm.mockRejectedValueOnce(new LlmCallError("status=500", true)).mockResolvedValueOnce(llmJson());
    await expect(classifyMessage({ message: "Where is #GK12345?" })).resolves.toBeDefined();
    expect(mockedLlm).toHaveBeenCalledTimes(2);
  });

  it("throws a 502 after the output is invalid twice (never a third try)", async () => {
    mockedLlm.mockResolvedValue(llmJson({ category: "SHIPPING" }));
    const err = await classifyMessage({ message: "hello there" }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmOutputError);
    expect(err.status).toBe(502);
    expect(mockedLlm).toHaveBeenCalledTimes(2);
  });

  it("throws a 502 after the LLM call fails twice", async () => {
    mockedLlm.mockRejectedValue(new LlmCallError("status=500", true));
    const err = await classifyMessage({ message: "hello there" }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(mockedLlm).toHaveBeenCalledTimes(2);
  });

  it("throws a 504 after two timeouts", async () => {
    mockedLlm.mockRejectedValue(new LlmTimeoutError());
    const err = await classifyMessage({ message: "hello there" }).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(504);
    expect(err.code).toBe("LLM_TIMEOUT");
    expect(mockedLlm).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry a permanent error (e.g. bad API key) and fails right away", async () => {
    mockedLlm.mockRejectedValue(new LlmCallError("status=401", false));
    const err = await classifyMessage({ message: "hello there" }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(mockedLlm).toHaveBeenCalledTimes(1);
  });

  it("the last error decides the status (timeout first, invalid output second -> 502)", async () => {
    mockedLlm.mockRejectedValueOnce(new LlmTimeoutError()).mockResolvedValueOnce("not json");
    const err = await classifyMessage({ message: "hello there" }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(mockedLlm).toHaveBeenCalledTimes(2);
  });

  it("does not retry unexpected (non-LLM) errors", async () => {
    mockedLlm.mockRejectedValue(new TypeError("bug"));
    await expect(classifyMessage({ message: "hello" })).rejects.toThrow(TypeError);
    expect(mockedLlm).toHaveBeenCalledTimes(1);
  });
});
