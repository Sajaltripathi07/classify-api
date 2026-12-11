# Classify API

A TypeScript/Express API that classifies D2C (direct-to-consumer) customer messages after an order is placed. It supports English, Hindi, and Hinglish, uses OpenAI for classification, and applies deterministic business rules after the model response is validated.

## Features

- `POST /classify` endpoint for customer message classification
- Seven classification categories
- English, Hindi, and Hinglish support
- Strict request and LLM response validation with Zod
- OpenAI structured JSON output support
- Automatic one-time retry for retryable failures
- Determinable `needs_human` and order ID handling in application code
- Consistent, non-sensitive JSON error responses
- Unit and HTTP-level test coverage with Vitest and Supertest

## Architecture

```text
Client
  |
  v
Express app (src/app.ts)
  |
  v
Route (src/routes/classify.routes.ts)
  |
  v
Controller (src/controllers/classify.controller.ts)
  | validates request
  v
Classifier service (src/services/classifier.service.ts)
  | calls LLM and retries
  v
LLM service (src/services/llm.service.ts)
  | OpenAI chat completion
  v
LLM output validator (src/validators/llmOutput.validator.ts)
  | strict Zod schema
  v
Business rules (src/rules/classificationRules.ts)
  |
  v
Classification result
```

The HTTP and server concerns are kept separate:

- `src/app.ts` creates and configures the Express app without starting a listener.
- `src/server.ts` validates required environment configuration and starts the server.
- `src/config.ts` owns environment variable parsing.
- `src/routes/` maps HTTP paths to controllers.
- `src/controllers/` handles request validation and HTTP responses.
- `src/services/` orchestrates classification and communication with OpenAI.
- `src/schemas/` defines the accepted category and JSON shapes.
- `src/validators/` validates untrusted model output.
- `src/rules/` applies deterministic business rules.
- `src/errors.ts` defines application errors and centralized HTTP error handling.
- `src/llm/prompt.ts` contains the system prompt and structured output schema.

## Classification Categories

| Category | Purpose |
| --- | --- |
| `ORDER_STATUS` | Delivery location, timing, or delay |
| `CANCELLATION` | Cancel an order |
| `RETURN_REFUND` | Return, exchange, replacement, or refund |
| `ADDRESS_CHANGE` | Change a delivery address or phone number |
| `PAYMENT_ISSUE` | Failed payment, duplicate charge, COD, or UPI issue |
| `PRODUCT_QUERY` | Question about product size, stock, features, and so on |
| `OTHER` | Greeting, unclear message, or no applicable category |

If a message matches multiple categories, the model is instructed to choose the customer's primary requested action.

## Requirements

- Node.js 20 or newer
- npm
- An OpenAI API key
- The exact model name supplied by your OpenAI-compatible provider

## Setup

1. Install dependencies:

```powershell
npm install
```

2. Create a local environment file:

```powershell
Copy-Item .env.example .env
```

3. Set the required values in `.env`:

```dotenv
OPENAI_API_KEY=paste-the-key-from-the-email
OPENAI_MODEL=paste-the-exact-model-name-from-the-email
LLM_TIMEOUT_MS=10000
LLM_RESPONSE_FORMAT=json_schema
PORT=3000
```

`OPENAI_API_KEY` and `OPENAI_MODEL` are required at server startup. Tests do not require live credentials.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | Yes for server startup | Empty | OpenAI API credential |
| `OPENAI_MODEL` | Yes for server startup | Empty | Exact model name, sent without modification |
| `LLM_TIMEOUT_MS` | No | `10000` | Timeout for one LLM attempt |
| `LLM_RESPONSE_FORMAT` | No | `json_schema` | Use `json_object` for models that reject strict schemas |
| `OPENAI_TEMPERATURE` | No | Unset | Optional sampling temperature |
| `PORT` | No | `3000` | HTTP server port |

Do not commit `.env`. It is already excluded by `.gitignore`.

## Running

Development mode with file watching:

```powershell
npm run dev
```

Build and run:

```powershell
npm run build
npm start
```

The default server URL is `http://localhost:3000`.

## API

### Classify a message

```http
POST /classify
Content-Type: application/json

{
  "message": "Mera order kab aayega? Order #GK12345 placed 5 days ago",
  "merchant_id": "m_001"
}
```

`message` is required and must contain 1 to 2000 Unicode code points after trimming. `merchant_id` is optional and, when provided, must be a string.

Successful response:

```json
{
  "category": "ORDER_STATUS",
  "confidence": 0.92,
  "order_id": "GK12345",
  "needs_human": false,
  "reason": "Customer is asking about delivery timing for an existing order"
}
```

Successful responses use HTTP `200`.

Example request:

```powershell
curl.exe -X POST "http://localhost:3000/classify" `
  -H "Content-Type: application/json" `
  -d '{\"message\":\"Where is my order #GK12345?\",\"merchant_id\":\"m_001\"}'
```

## Response Fields

| Field | Type | Description |
| --- | --- | --- |
| `category` | string | One of the seven categories |
| `confidence` | number | Model confidence from `0` to `1` |
| `order_id` | string or null | Verified order ID found in the customer's message |
| `needs_human` | boolean | Determined by application business rules |
| `reason` | string | Short English explanation, up to 200 characters |

## Business Rules

Business rules are not delegated to the model:

- `needs_human` is `true` when:
  - confidence is below `0.6`, or
  - category is `OTHER`.
- An exactly `0.6` confidence does not trigger the low-confidence rule.
- The model's `needs_human` value is ignored and recalculated.
- An order ID from the model is accepted only if it appears in the customer's original message.
- The application can recover an unambiguous order ID with a conservative fallback regex.
- Invented or partial order IDs are rejected.
- Leading `#` characters are removed from model-provided IDs.

## Validation and Error Handling

All request bodies are limited to 100 KB. Request validation returns HTTP `422` for invalid JSON bodies or field values.

Errors use one public shape:

```json
{
  "error": {
    "code": "INVALID_INPUT",
    "message": "message must be 1-2000 characters"
  }
}
```

| Status | Code | Meaning |
| --- | --- | --- |
| `400` | `INVALID_INPUT` | Malformed JSON or invalid body parser input |
| `404` | `NOT_FOUND` | Unknown route |
| `422` | `INVALID_INPUT` | Invalid or oversized request |
| `502` | `LLM_ERROR` | Invalid model output or unavailable LLM |
| `504` | `LLM_TIMEOUT` | LLM request timed out |
| `500` | `INTERNAL_ERROR` | Unexpected server error |

Server-side details are logged but never exposed to clients. API keys, prompts, raw model output, stacks, and internal messages are not included in HTTP responses.

## LLM Retry Behavior

The classifier allows at most two LLM attempts:

- Temporary network failures, HTTP `408`, `409`, `429` rate limits, and `5xx` responses are retryable.
- HTTP `400`, `401`, `403`, `404`, `422`, and insufficient OpenAI quota are not retried.
- Invalid model JSON or schema output is retryable once.
- Timeouts are retryable once.
- Unexpected application exceptions are rethrown and are not retried.
- The SDK is configured with `maxRetries: 0`; the application owns the single retry.
- The result of the last attempt determines the final error.

## Testing

Run the complete test suite:

```powershell
npm test
```

Run type checking:

```powershell
npm run typecheck
```

Build the TypeScript project:

```powershell
npm run build
```

The test suite covers:

- HTTP endpoint behavior
- Request validation and Unicode character limits
- Category and business-rule behavior
- Order ID extraction and verification
- Strict LLM output validation
- Temporary/permanent retry policy
- Timeout mapping
- Secret-safe error responses
- OpenAI SDK request construction using a local fake server

## Project Structure

```text
classify-api/
├── src/
│   ├── app.ts
│   ├── config.ts
│   ├── server.ts
│   ├── errors.ts
│   ├── controllers/
│   ├── llm/
│   ├── routes/
│   ├── rules/
│   ├── schemas/
│   ├── services/
│   └── validators/
├── tests/
├── .env.example
├── package.json
├── tsconfig.json
└── README.md
```
