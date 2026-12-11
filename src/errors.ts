import { NextFunction, Request, Response } from "express";

// The single error shape used everywhere:
// { "error": { "code": "...", "message": "..." } }
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string, // safe to show to the client
    public readonly detail?: string // server-side log only, NEVER sent to the client
  ) {
    super(message);
    this.name = "AppError";
  }
}

// ---------------------------------------------------------------------------
// Failures of the LLM step. `retryable` tells the classifier whether trying
// again can help: true for temporary problems, false for permanent ones.
// ---------------------------------------------------------------------------
export class LlmError extends AppError {
  constructor(
    status: number,
    code: string,
    message: string,
    detail: string,
    public readonly retryable: boolean
  ) {
    super(status, code, message, detail);
    this.name = "LlmError";
  }
}

// The LLM replied, but the reply cannot be trusted (bad JSON, wrong fields, ...).
// Retryable: the model is non-deterministic, so a second try often works.
export class LlmOutputError extends LlmError {
  constructor(detail: string) {
    super(502, "LLM_ERROR", "The classifier returned an invalid response", detail, true);
    this.name = "LlmOutputError";
  }
}

// The LLM call itself failed (network, 429, 5xx, bad key, ...).
// Retryable only for temporary problems (see isRetryable in llm.service.ts).
export class LlmCallError extends LlmError {
  constructor(detail: string, retryable: boolean) {
    super(502, "LLM_ERROR", "The classifier is unavailable", detail, retryable);
    this.name = "LlmCallError";
  }
}

// The LLM call took longer than LLM_TIMEOUT_MS. Retryable.
export class LlmTimeoutError extends LlmError {
  constructor() {
    super(504, "LLM_TIMEOUT", "The classifier timed out", "LLM request timed out", true);
    this.name = "LlmTimeoutError";
  }
}

// Unknown route -> 404 in the standard format.
export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({
    error: { code: "NOT_FOUND", message: "Route not found" },
  });
}

// Central error handler. Must have 4 params so Express treats it as an error handler.
// The client only ever gets { code, message }: never stack traces, prompts,
// raw LLM output or keys. Details go to the server log only.
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof AppError) {
    if (err.status >= 500 && err.detail) {
      console.error(`[${err.code}] ${err.detail}`); // server log only
    }
    return res
      .status(err.status)
      .json({ error: { code: err.code, message: err.message } });
  }

  // Errors raised by express.json() before our code runs.
  const { type, status } = err as { type?: string; status?: number };

  // Malformed JSON body
  if (err instanceof SyntaxError && "body" in err) {
    return res.status(400).json({
      error: { code: "INVALID_INPUT", message: "Request body must be valid JSON" },
    });
  }

  // Body bigger than the parser limit: this is bad input too, so 422 like an over-long message.
  if (type === "entity.too.large") {
    return res.status(422).json({
      error: { code: "INVALID_INPUT", message: "Request body is too large" },
    });
  }

  // Any other client error from the body parser (e.g. unsupported charset): never a 500.
  if (typeof status === "number" && status >= 400 && status < 500) {
    return res.status(400).json({
      error: { code: "INVALID_INPUT", message: "Invalid request" },
    });
  }

  // Anything unexpected: log a short message on the server only (no stack to the client).
  console.error("Unexpected error:", err instanceof Error ? err.message : "unknown");
  return res.status(500).json({
    error: { code: "INTERNAL_ERROR", message: "Something went wrong" },
  });
}
