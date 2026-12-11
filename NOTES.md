# NOTES.md

## AI log

- **Retry policy was too broad:** the initial implementation retried
  every OpenAI error, including permanent failures such as `401`
  authentication errors. I added retry classification: retry timeouts,
  network/5xx and invalid model output once; stop on permanent 4xx and
  quota errors.
- **LLM business decisions were not safe to trust:** I enforce
  `needs_human` in application code
  (`confidence < 0.6 || category === "OTHER"`) instead of accepting
  the model's value. I also verify an LLM-proposed `order_id` against
  the original message and use a conservative regex fallback.
- **Oversized request handling was incomplete:** a very large body
  could fail in the JSON parser before normal request validation and
  return `500`. I mapped parser size errors to the standard
  `422 INVALID_INPUT` response.

## Trade-offs

- No database or persistence: the endpoint only classifies and returns
  a result; storing messages/results was outside the time limit.
- No authentication, per-merchant configuration or tenant-specific
  rules: `merchant_id` is accepted but not used for custom behaviour.
- No rate limiting, queue or batch endpoint: kept the service
  synchronous and focused on one message per request.
- No caching or advanced observability: skipped these until the
  required endpoint, validation, retry handling and tests worked.
- Retry is immediate with no backoff: simple for the assignment, but
  repeated rate limits may fail again quickly.
- No real OpenAI call was verified during implementation; integration
  was checked against a local fake endpoint. A real call with the
  assignment's configured key/model remains an end-to-end check.

## Scale: 1 million calls per week

- **Traffic is bursty:** the weekly average is only about 1.65
  requests/second, but merchant campaigns or incidents can create much
  higher peaks. Add rate limits, request-size limits and load testing.
- **LLM capacity and rate limits may fail first:** use bounded
  concurrency, per-provider rate-limit handling and a queue for
  traffic that can tolerate asynchronous processing.
- **Latency and availability depend on the LLM provider:** enforce
  timeouts, limited retries with exponential backoff/jitter, and a
  circuit breaker; consider a fallback model/provider.
- **Cost grows with message volume:** cap input length, keep prompts
  compact, track token usage and cost per merchant, and cache only
  where safe.
- **Operations and tenant isolation need strengthening:** add
  metrics/tracing, structured redacted logs, authentication,
  per-merchant quotas and secure secret management; scale API
  instances horizontally behind a load balancer.

## Quality

- Maintain a **human-labelled evaluation set** of real, anonymised
  messages and measure overall accuracy plus per-category precision,
  recall and macro-F1.
- Review the **confusion matrix** regularly to find categories that
  are commonly mixed up, especially high-impact cases such as payment
  issues, cancellations and refunds.
- Track **human-review rate and confidence calibration**: sample
  high-confidence predictions for manual audit, compare confidence
  with actual correctness, and monitor quality by merchant and
  language (including Hinglish).
