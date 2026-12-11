import { ZodIssue } from "zod";
import { LlmOutputError } from "../errors";
import { LlmOutput, llmOutputSchema } from "../schemas/llmOutput.schema";

// Turns the LLM's raw text into a trusted LlmOutput, or throws LlmOutputError (502).
//
// It never repairs anything: no stripping ```json fences, no trimming, no defaults,
// no type coercion. If the output is not exactly right, it is rejected.
export function parseLlmOutput(raw: unknown): LlmOutput {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new LlmOutputError("LLM output was empty or not text");
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new LlmOutputError("LLM output was not valid JSON");
  }

  const result = llmOutputSchema.safeParse(json);
  if (!result.success) {
    throw new LlmOutputError(describeIssues(result.error.issues));
  }
  return result.data;
}

// Builds a log line from field names + error codes only.
// It deliberately leaves out the actual values, so customer text or
// raw model output never ends up in logs.
function describeIssues(issues: ZodIssue[]): string {
  const parts = issues.map((i) => `${i.path.join(".") || "(root)"} [${i.code}]`);
  return `LLM output failed validation: ${parts.join(", ")}`;
}
