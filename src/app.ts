import express from "express";
import classifyRoutes from "./routes/classify.routes";
import { errorHandler, notFoundHandler } from "./errors";

// Builds the Express app without starting a server, so tests can import it.
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.use(classifyRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
