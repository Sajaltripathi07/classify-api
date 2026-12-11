import { NextFunction, Request, Response } from "express";
import { classifyRequestSchema } from "../schemas/classifyRequest.schema";
import { classifyMessage } from "../services/classifier.service";
import { AppError } from "../errors";

// Controller: validate input -> call service -> send response.
// No LLM or business logic here.
export async function classifyController(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const parsed = classifyRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      // First issue only, so the client gets one clear message.
      const message = parsed.error.issues[0]?.message ?? "Invalid input";
      throw new AppError(422, "INVALID_INPUT", message);
    }

    // parsed.data.message is already trimmed.
    const result = await classifyMessage(parsed.data);
    res.status(200).json(result);
  } catch (err) {
    next(err); // handled by errorHandler
  }
}
