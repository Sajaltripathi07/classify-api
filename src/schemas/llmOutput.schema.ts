import { z } from "zod";
import { categorySchema } from "./category.schema";

const notBlank = (s: string) => s.trim().length > 0;

// What we accept from the LLM. Deliberately strict:
//  - every field is required (a missing field is an error, never defaulted)
//  - no transforms, no coercion ("0.9" is NOT accepted as 0.9)
//  - unknown extra fields are rejected
export const llmOutputSchema = z
  .object({
    category: categorySchema,
    confidence: z.number().min(0).max(1),
    order_id: z.string().refine(notBlank, "order_id must not be blank").nullable(),
    needs_human: z.boolean(),
    reason: z
      .string()
      .max(200, "reason must be a short sentence")
      .refine(notBlank, "reason must not be blank"),
  })
  .strict();

export type LlmOutput = z.infer<typeof llmOutputSchema>;

// The API response has the same shape as the LLM output.
// (needs_human and order_id get re-checked by business rules in the service later.)
export type ClassifyResult = LlmOutput;
