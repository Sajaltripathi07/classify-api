import "dotenv/config";

// Reads a positive number from the environment; falls back if missing or invalid
// (so LLM_TIMEOUT_MS=abc or 0 can never disable the timeout).
function positiveNumber(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// All environment access lives here. Other files import `config`, never process.env.
// Nothing is hardcoded: the key and model name come ONLY from the environment.
export const config = {
  port: Number(process.env.PORT ?? 3000),
  openaiApiKey: process.env.OPENAI_API_KEY ?? "",
  openaiModel: process.env.OPENAI_MODEL ?? "", // used exactly as written, no default
  // 10s per attempt: the reply is a few dozen tokens (normally 1-3s), so 10s leaves
  // headroom. Worst case with the one retry is about 20s.
  llmTimeoutMs: positiveNumber(process.env.LLM_TIMEOUT_MS, 10000),
  llmResponseFormat:
    process.env.LLM_RESPONSE_FORMAT === "json_object"
      ? ("json_object" as const)
      : ("json_schema" as const),
  openaiTemperature: process.env.OPENAI_TEMPERATURE
    ? Number(process.env.OPENAI_TEMPERATURE)
    : undefined,
};

// Called once at startup (server.ts), so a missing key or model fails fast
// with a clear message. Tests don't call it, so they run without a key.
export function assertLlmConfig(): void {
  const missing: string[] = [];
  if (!config.openaiApiKey) missing.push("OPENAI_API_KEY");
  if (!config.openaiModel) missing.push("OPENAI_MODEL");
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}. Copy .env.example to .env and fill them in.`
    );
  }
}
