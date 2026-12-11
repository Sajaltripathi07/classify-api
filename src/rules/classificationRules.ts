import { Category } from "../schemas/category.schema";
import { ClassifyResult, LlmOutput } from "../schemas/llmOutput.schema";

// ---------------------------------------------------------------------------
// Business rules. Plain deterministic code: the LLM cannot override any of this.
// ---------------------------------------------------------------------------

export const CONFIDENCE_THRESHOLD = 0.6;

// Rule: needs_human is true if confidence < 0.6 OR category is OTHER, else false.
// (Exactly 0.6 is NOT below the threshold, so it is false.)
export function computeNeedsHuman(category: Category, confidence: number): boolean {
  return confidence < CONFIDENCE_THRESHOLD || category === "OTHER";
}

// ---------------------------------------------------------------------------
// Order ID handling
// ---------------------------------------------------------------------------

// Safe fallback extraction. Only looks right after an explicit marker:
//   "#GK12345"   "order GK12345"   "order id: GK12345"   "order no. 45678"
// A token is only accepted if it looks like an ID (see isPlausible).
// We would rather return null than a wrong ID.
const MARKER_THEN_TOKEN =
  /(?:#|\border\b(?:\s+(?:id|no|number|num)\b\.?)?\s*[:#-]?)\s*([A-Za-z0-9][A-Za-z0-9_-]{2,29})\b/gi;

function isPlausible(token: string, strict: boolean): boolean {
  if (!/\d/.test(token)) return false; // must contain a digit ("placed", "kab" are not IDs)
  if (strict && /^\d+$/.test(token) && token.length < 4) return false; // "order 100 pieces"
  return true;
}

export function extractOrderId(message: string): string | null {
  for (const match of message.matchAll(MARKER_THEN_TOKEN)) {
    if (isPlausible(match[1], true)) return match[1];
  }
  return null;
}

// Finds `id` in the message as a whole token (case-insensitive) and returns it exactly
// as the customer wrote it. "GK123" does not match inside "GK12345".
function findInMessage(message: string, id: string): string | null {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = message.match(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i"));
  return match ? match[0] : null;
}

// Decides the final order_id:
//  1. LLM gave an ID AND it really appears in the message -> use it (as written in the message)
//  2. LLM gave an ID that is NOT in the message (made up)  -> discard it
//  3. LLM gave null or a discarded ID                      -> try the safe regex
//  4. nothing found                                        -> null
export function resolveOrderId(message: string, llmOrderId: string | null): string | null {
  if (llmOrderId !== null) {
    const cleaned = llmOrderId.trim().replace(/^#/, "");
    if (cleaned && isPlausible(cleaned, false)) {
      const found = findInMessage(message, cleaned);
      if (found) return found;
    }
  }
  return extractOrderId(message);
}

// ---------------------------------------------------------------------------
// Puts it together: validated LLM output + original message -> final API response.
// category, confidence and reason are the LLM's judgement (already validated).
// order_id and needs_human are decided here.
// ---------------------------------------------------------------------------
export function applyBusinessRules(message: string, llm: LlmOutput): ClassifyResult {
  return {
    category: llm.category,
    confidence: llm.confidence,
    order_id: resolveOrderId(message, llm.order_id),
    needs_human: computeNeedsHuman(llm.category, llm.confidence), // LLM's value is ignored
    reason: llm.reason,
  };
}
