import { describe, expect, it } from "vitest";
import {
  applyBusinessRules,
  computeNeedsHuman,
  extractOrderId,
  resolveOrderId,
} from "../src/rules/classificationRules";
import { LlmOutput } from "../src/schemas/llmOutput.schema";

describe("computeNeedsHuman", () => {
  it.each([
    ["ORDER_STATUS", 0.92, false],
    ["ORDER_STATUS", 0.6, false], // exactly on the threshold is NOT below it
    ["ORDER_STATUS", 0.59, true],
    ["ORDER_STATUS", 0, true],
    ["OTHER", 0.99, true], // OTHER always needs a human
    ["OTHER", 0.1, true],
    ["RETURN_REFUND", 1, false],
  ] as const)("%s @ %s -> %s", (category, confidence, expected) => {
    expect(computeNeedsHuman(category, confidence)).toBe(expected);
  });
});

describe("extractOrderId (fallback regex)", () => {
  it.each([
    ["Where is my order #GK98213? It's been a week", "GK98213"],
    ["Can I change the delivery address to my office? Order GK55102", "GK55102"],
    ["Mera order kab aayega? Order #GK12345 placed 5 days ago", "GK12345"],
    ["order id: AB-1234 not received", "AB-1234"],
    ["Order No. 45678 is late", "45678"],
    ["order#GK777 please cancel", "GK777"],
    ["my order #gk12345 is late", "gk12345"],
    ["मेरा ऑर्डर #GK123 कहाँ है", "GK123"],
  ])("finds the ID in: %s", (message, expected) => {
    expect(extractOrderId(message)).toBe(expected);
  });

  it.each([
    "Is this kurta available in XL?",
    "hi",
    "Please cancel my order, I ordered by mistake",
    "Paise kat gaye but order confirm nahi hua",
    "my order placed 5 days ago",
    "I ordered 3 shirts",
    "order 12 pieces",
    "order 100 pieces",
    "call me on 9876543210",
    "#hashtag",
  ])("returns null for: %s", (message) => {
    expect(extractOrderId(message)).toBeNull();
  });
});

describe("resolveOrderId", () => {
  it("keeps the LLM's ID when it really is in the message", () => {
    expect(resolveOrderId("Where is #GK12345?", "GK12345")).toBe("GK12345");
  });

  it("strips a leading # from the LLM's ID", () => {
    expect(resolveOrderId("Where is #GK12345?", "#GK12345")).toBe("GK12345");
  });

  it("returns the ID as the customer wrote it", () => {
    expect(resolveOrderId("where is gk12345", "GK12345")).toBe("gk12345");
  });

  it("discards an ID the LLM made up", () => {
    expect(resolveOrderId("Is this kurta available in XL?", "GK99999")).toBeNull();
  });

  it("does not accept a partial match inside a longer token", () => {
    expect(resolveOrderId("Order GK12345 is late", "GK123")).toBe("GK12345"); // falls back to regex
    expect(resolveOrderId("my code is XGK123Y", "GK123")).toBeNull();
  });

  it("falls back to the regex when the LLM missed an obvious ID", () => {
    expect(resolveOrderId("Please cancel order #GK55102", null)).toBe("GK55102");
  });

  it("replaces a made-up ID with the real one from the message", () => {
    expect(resolveOrderId("Order #GK12345 is late", "GK00000")).toBe("GK12345");
  });

  it("returns null when there is no ID anywhere", () => {
    expect(resolveOrderId("hi", null)).toBeNull();
  });
});

describe("applyBusinessRules", () => {
  const llm: LlmOutput = {
    category: "ORDER_STATUS",
    confidence: 0.92,
    order_id: "GK12345",
    needs_human: false,
    reason: "Customer asks about delivery",
  };

  it("passes category, confidence and reason through unchanged", () => {
    expect(applyBusinessRules("Where is #GK12345?", llm)).toEqual(llm);
  });

  it("overrides needs_human=false from the LLM when category is OTHER", () => {
    const out = applyBusinessRules("hi", { ...llm, category: "OTHER", order_id: null, needs_human: false });
    expect(out.needs_human).toBe(true);
  });

  it("overrides needs_human=false from the LLM when confidence is low", () => {
    expect(applyBusinessRules("hmm", { ...llm, confidence: 0.4, order_id: null }).needs_human).toBe(true);
  });

  it("overrides needs_human=true from the LLM when nothing requires a human", () => {
    expect(applyBusinessRules("Where is #GK12345?", { ...llm, needs_human: true }).needs_human).toBe(false);
  });
});
