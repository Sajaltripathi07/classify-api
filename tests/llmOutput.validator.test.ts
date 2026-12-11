import { describe, expect, it } from "vitest";
import { parseLlmOutput } from "../src/validators/llmOutput.validator";
import { LlmOutputError } from "../src/errors";
import { CATEGORIES } from "../src/schemas/category.schema";

const valid = {
  category: "ORDER_STATUS",
  confidence: 0.92,
  order_id: "GK12345",
  needs_human: false,
  reason: "Customer is asking about delivery timing for an existing order",
};
const json = (o: unknown) => JSON.stringify(o);
const without = (key: string) => {
  const { [key]: _removed, ...rest } = valid as Record<string, unknown>;
  return rest;
};

describe("parseLlmOutput - accepts valid output", () => {
  it("returns the parsed object", () => {
    expect(parseLlmOutput(json(valid))).toEqual(valid);
  });

  it.each(CATEGORIES)("accepts category %s", (category) => {
    expect(parseLlmOutput(json({ ...valid, category })).category).toBe(category);
  });

  it("accepts order_id null", () => {
    expect(parseLlmOutput(json({ ...valid, order_id: null })).order_id).toBeNull();
  });

  it.each([0, 1, 0.6])("accepts confidence %s", (confidence) => {
    expect(parseLlmOutput(json({ ...valid, confidence })).confidence).toBe(confidence);
  });

  it("does not fix anything: needs_human is returned exactly as the LLM sent it", () => {
    // Business rules (confidence < 0.6 / OTHER) belong to the service, not the validator.
    const out = parseLlmOutput(json({ ...valid, category: "OTHER", needs_human: false }));
    expect(out.needs_human).toBe(false);
  });
});

describe("parseLlmOutput - rejects bad output with a 502 LlmOutputError", () => {
  const badRaw: [string, unknown][] = [
    ["empty string", ""],
    ["whitespace only", "   "],
    ["not text (undefined)", undefined],
    ["plain text", "Sure! This is an order status message."],
    ["truncated JSON", '{"category": "ORDER_STATUS", "confid'],
    ["JSON in markdown fences", "```json\n" + json(valid) + "\n```"],
    ["JSON with text around it", "Here you go: " + json(valid)],
    ["JSON null", "null"],
    ["JSON array", json([valid])],
    ["JSON string", json("ORDER_STATUS")],
  ];

  const badFields: [string, unknown][] = [
    ["unknown category", { ...valid, category: "SHIPPING" }],
    ["lowercase category", { ...valid, category: "order_status" }],
    ["category null", { ...valid, category: null }],
    ["missing category", without("category")],
    ["confidence above 1", { ...valid, confidence: 1.2 }],
    ["confidence below 0", { ...valid, confidence: -0.1 }],
    ["confidence as string", { ...valid, confidence: "0.9" }],
    ["confidence null", { ...valid, confidence: null }],
    ["missing confidence", without("confidence")],
    ["order_id is a number", { ...valid, order_id: 12345 }],
    ["order_id is empty string", { ...valid, order_id: "" }],
    ["order_id is blank", { ...valid, order_id: "   " }],
    ["missing order_id", without("order_id")],
    ["needs_human as string", { ...valid, needs_human: "false" }],
    ["needs_human null", { ...valid, needs_human: null }],
    ["missing needs_human", without("needs_human")],
    ["empty reason", { ...valid, reason: "" }],
    ["blank reason", { ...valid, reason: "   " }],
    ["reason too long", { ...valid, reason: "x".repeat(201) }],
    ["reason not a string", { ...valid, reason: 42 }],
    ["missing reason", without("reason")],
    ["unexpected extra field", { ...valid, extra: "hello" }],
  ];

  const cases: [string, unknown][] = [
    ...badRaw,
    ...badFields.map(([name, obj]): [string, unknown] => [name, json(obj)]),
  ];

  it.each(cases)("rejects: %s", (_name, raw) => {
    let thrown: unknown;
    try {
      parseLlmOutput(raw);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(LlmOutputError);
    const err = thrown as LlmOutputError;
    expect(err.status).toBe(502);
    expect(err.code).toBe("LLM_ERROR");
  });

  it("keeps field names (not values) in the server-side detail", () => {
    try {
      parseLlmOutput(json({ ...valid, category: "SHIPPING", confidence: 5 }));
      expect.unreachable();
    } catch (e) {
      const detail = (e as LlmOutputError).detail!;
      expect(detail).toContain("category");
      expect(detail).toContain("confidence");
      expect(detail).not.toContain("SHIPPING");
    }
  });
});
