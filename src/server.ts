import { createApp } from "./app";
import { assertLlmConfig, config } from "./config";

try {
  assertLlmConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

createApp().listen(config.port, () => {
  console.log(`Server listening on http://localhost:${config.port}`);
});
