import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { LlmOutputError } from "../src/errors";

// The service is mocked: these tests are about request handling only.
vi.mock("../src/services/classifier.service", () => ({ classifyMessage: vi.fn() }));
import { classifyMessage } from "../src/services/classifier.service";

const mockedClassify = vi.mocked(classifyMessage);
const app = createApp();

const okResult = {
  category: "ORDER_STATUS" as const,
  confidence: 0.92,
  order_id: "GK12345",
  needs_human: false,
  reason: "Customer is asking about delivery timing for an existing order",
};

const MSG_ERROR = "message must be 1-2000 characters";

beforeEach(() => {
  mockedClassify.mockReset();
  mockedClassify.mockResolvedValue(okResult);
});

describe("POST /classify - valid requests", () => {
  it("accepts message + merchant_id and returns the service result", async () => {
    const res = await request(app)
      .post("/classify")
      .send({ message: "Where is my order #GK12345?", merchant_id: "m_001" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(okResult);
    expect(mockedClassify).toHaveBeenCalledWith({
      message: "Where is my order #GK12345?",
      merchant_id: "m_001",
    });
  });

  it("works without merchant_id", async () => {
    const res = await request(app).post("/classify").send({ message: "hi" });
    expect(res.status).toBe(200);
    expect(mockedClassify.mock.calls[0][0].merchant_id).toBeUndefined();
  });

  it("trims whitespace before it reaches the service", async () => {
    await request(app).post("/classify").send({ message: "   hello  \n" });
    expect(mockedClassify.mock.calls[0][0].message).toBe("hello");
  });

  it("accepts exactly 2000 characters", async () => {
    const res = await request(app).post("/classify").send({ message: "a".repeat(2000) });
    expect(res.status).toBe(200);
  });

  it("measures length AFTER trimming (2000 chars + spaces is fine)", async () => {
    const res = await request(app)
      .post("/classify")
      .send({ message: `   ${"a".repeat(2000)}   ` });
    expect(res.status).toBe(200);
  });

  it("counts an emoji as one character", async () => {
    const ok = await request(app).post("/classify").send({ message: "😀".repeat(2000) });
    expect(ok.status).toBe(200);
    const tooLong = await request(app).post("/classify").send({ message: "😀".repeat(2001) });
    expect(tooLong.status).toBe(422);
  });
});

describe("POST /classify - invalid requests (422)", () => {
  it.each([
    ["empty string", { message: "" }],
    ["whitespace only", { message: "   \n\t " }],
    ["missing message", { merchant_id: "m_001" }],
    ["empty body object", {}],
    ["message is null", { message: null }],
    ["message is a number", { message: 123 }],
    ["message is an array", { message: ["hi"] }],
    ["2001 characters", { message: "a".repeat(2001) }],
  ])("rejects %s", async (_name, body) => {
    const res = await request(app).post("/classify").send(body);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: { code: "INVALID_INPUT", message: MSG_ERROR } });
    expect(mockedClassify).not.toHaveBeenCalled();
  });

  it("rejects a non-string merchant_id", async () => {
    const res = await request(app).post("/classify").send({ message: "hi", merchant_id: 123 });
    expect(res.status).toBe(422);
    expect(res.body.error).toEqual({ code: "INVALID_INPUT", message: "merchant_id must be a string" });
    expect(mockedClassify).not.toHaveBeenCalled();
  });

  it("rejects a JSON array body", async () => {
    const res = await request(app).post("/classify").send([{ message: "hi" }]);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("INVALID_INPUT");
  });
});

describe("error handling", () => {
  it("returns 400 in the standard format for malformed JSON", async () => {
    const res = await request(app)
      .post("/classify")
      .set("Content-Type", "application/json")
      .send("{bad json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_INPUT");
  });

  it("returns 404 in the standard format for unknown routes", async () => {
    const res = await request(app).get("/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("returns a consistent 502 when the service rejects LLM output, without leaking details", async () => {
    mockedClassify.mockRejectedValueOnce(
      new LlmOutputError("secret detail: category [invalid_enum_value]")
    );
    const res = await request(app).post("/classify").send({ message: "hi" });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: { code: "LLM_ERROR", message: "The classifier returned an invalid response" },
    });
    expect(JSON.stringify(res.body)).not.toContain("secret detail");
  });
});
