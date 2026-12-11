import { z } from "zod";

// The seven categories allowed by the assignment. Defined once, used everywhere.
export const CATEGORIES = [
  "ORDER_STATUS",
  "CANCELLATION",
  "RETURN_REFUND",
  "ADDRESS_CHANGE",
  "PAYMENT_ISSUE",
  "PRODUCT_QUERY",
  "OTHER",
] as const;

export const categorySchema = z.enum(CATEGORIES);
export type Category = z.infer<typeof categorySchema>;
