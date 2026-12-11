import { ClassifyRequest } from "../schemas/classifyRequest.schema";
import { ClassifyResult } from "../schemas/llmOutput.schema";
import { LlmError } from "../errors";
import { getRawClassification } from "./llm.service";
import { parseLlmOutput } from "../validators/llmOutput.validator";
import { applyBusinessRules } from "../rules/classificationRules";

const MAX_ATTEMPTS = 2; // first try + ONE retry

// The whole pipeline:  LLM call -> strict validation -> business rules.
//
// Retry flow:
//   attempt 1 fails with a TEMPORARY LLM error (timeout, network, 429, 5xx, invalid output)
//       -> attempt 2 (immediately, no delay)
//   attempt 1 fails with a PERMANENT error (bad key 401, bad request 400, out of credit, ...)
//       -> stop now: a retry would fail the same way and only waste time
//   attempt 2 fails -> stop; the LAST error decides the response (504 for a timeout, else 502)
//   anything that is not an LlmError is a bug in our code -> rethrown, never retried
export async function classifyMessage(input: ClassifyRequest): Promise<ClassifyResult> {
  let lastError: LlmError | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const raw = await getRawClassification(input.message); // untrusted text
      const llmOutput = parseLlmOutput(raw); // throws LlmOutputError if not exactly right
      return applyBusinessRules(input.message, llmOutput); // our rules have the final word
    } catch (err) {
      if (!(err instanceof LlmError)) throw err; // a bug: don't hide it, don't retry it
      if (!err.retryable) {
        console.warn(`[classifier] permanent LLM error, not retrying: ${err.code}`);
        throw err;
      }
      lastError = err;
      console.warn(`[classifier] attempt ${attempt}/${MAX_ATTEMPTS} failed: ${err.code}`);
    }
  }

  throw lastError; // 502 or 504, formatted by the error middleware
}
