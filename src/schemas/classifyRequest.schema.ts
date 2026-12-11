import { z } from "zod";

const MESSAGE_ERROR = "message must be 1-2000 characters";
const BODY_ERROR = "request body must be a JSON object";

// Counts real characters (Unicode code points), not UTF-16 units,
// so one emoji counts as 1 character, not 2.
const charCount = (s: string) => [...s].length;

// Request body for POST /classify.
// Order matters: .trim() runs first, so "   " becomes "" and fails .min(1).
export const classifyRequestSchema = z.object(
  {
    message: z
      .string({ required_error: MESSAGE_ERROR, invalid_type_error: MESSAGE_ERROR })
      .trim()
      .min(1, MESSAGE_ERROR)
      .refine((s) => charCount(s) <= 2000, MESSAGE_ERROR),
    merchant_id: z
      .string({ invalid_type_error: "merchant_id must be a string" })
      .optional(),
  },
  { required_error: BODY_ERROR, invalid_type_error: BODY_ERROR }
);

export type ClassifyRequest = z.infer<typeof classifyRequestSchema>;
