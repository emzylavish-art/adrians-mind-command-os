# Model provider architecture

The model router supports explicit Grok (xAI), Groq, OpenAI, Anthropic,
Gemini, OpenRouter, owner-saved compatible providers and Ollama routes.
Provider selection is explicit: an unavailable provider or missing model/key
fails closed, and another provider is never silently substituted.

For Groq, configure both `GROQ_API_KEY` and `GROQ_MODEL` in the server
environment. The Connections model catalogue uses the authenticated Groq
`/openai/v1/models` endpoint for metadata discovery. Discovery is not an
inference test and does not mark a model as inference-verified. The standard
Chat adapter and bounded Agent adapter use Groq's OpenAI-compatible
`/openai/v1/chat/completions` endpoint.

Tool schemas are sent only when the selected model's current, owner-scoped
catalogue explicitly declares tool support. The bounded Agent path retains
the existing emergency-stop, context revalidation, budget reservation and
per-round dispatch/receipt controls. Groq routes are text-only in the current
image workflow; image attachments are rejected rather than rerouted.

Keys stay on the server. The browser never receives provider credentials.
