import OpenAI from "openai";
import { config } from "../config";
import { AppError, LlmCallError, LlmTimeoutError } from "../errors";
import { responseFormatFor, SYSTEM_PROMPT } from "../llm/prompt";

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI({
      apiKey: config.openaiApiKey, // from env, never hardcoded
      timeout: config.llmTimeoutMs, // per-request timeout
      maxRetries: 0, // we do our own single retry in classifier.service.ts
    });
  }
  return client;
}

// Sends one message to the LLM and returns its RAW text reply.
// The reply is UNTRUSTED: it is not parsed or checked here
// (that is parseLlmOutput's job, in validators/).
// Throws LlmTimeoutError (504) or LlmCallError (502) if the call fails.
export async function getRawClassification(message: string): Promise<string> {
  try {
    const completion = await getClient().chat.completions.create({
      model: config.openaiModel,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: message },
      ],
      response_format: responseFormatFor(config.llmResponseFormat),
      ...(config.openaiTemperature !== undefined && {
        temperature: config.openaiTemperature,
      }),
    });

    // A refusal or empty reply comes back as null content. Return "" and let the
    // validator reject it, instead of guessing here.
    return completion.choices[0]?.message?.content ?? "";
  } catch (err) {
    throw toLlmError(err);
  }
}

// Is it worth trying the same request again?
//  - no HTTP response at all (network trouble)      -> yes
//  - 408 / 409 / 5xx (temporary server-side trouble) -> yes
//  - 429 rate limit                                  -> yes
//  - 429 "insufficient_quota" (out of credit)        -> NO: retrying cannot fix it
//  - other 4xx (400 bad request, 401 bad key, 403, 404, 422) -> NO: permanent
export function isRetryable(e: { status?: number; code?: string | null; type?: string }): boolean {
  if (e.status === undefined) return true;
  if (e.status === 429) {
    return e.code !== "insufficient_quota" && e.type !== "insufficient_quota";
  }
  return e.status === 408 || e.status === 409 || e.status >= 500;
}

// Converts SDK errors to our own errors.
// The detail has status/code/type only: the SDK's error MESSAGE is never logged,
// because for a 401 it can contain part of the API key.
function toLlmError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof OpenAI.APIConnectionTimeoutError) return new LlmTimeoutError();
  if (err instanceof OpenAI.APIError) {
    return new LlmCallError(
      `OpenAI API error: status=${err.status ?? "none"} code=${err.code ?? "none"} type=${err.type ?? "none"}`,
      isRetryable(err)
    );
  }
  // Not an SDK error at all (unexpected): treat as temporary.
  return new LlmCallError(`LLM call failed: ${err instanceof Error ? err.name : "unknown"}`, true);
}
