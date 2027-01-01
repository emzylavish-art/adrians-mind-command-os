import unittest

from nyx.gemini_adapter import (
    GeminiMappingError,
    StreamingRetryBoundary,
    build_generate_content_request,
    normalize_generate_content_response,
)


class GeminiRequestMappingTests(unittest.TestCase):
    def test_maps_text_chat_to_documented_rest_shape_without_credentials(self):
        url, body = build_generate_content_request(
            "gemini-helium",
            [
                {"role": "system", "content": "Be concise."},
                {"role": "user", "content": "Hi"},
                {"role": "assistant", "content": "Hello"},
                {"role": "user", "content": "Again"},
            ],
            temperature=0.2,
            max_tokens=200,
        )
        self.assertEqual(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent")
        self.assertEqual(body["systemInstruction"], {"parts": [{"text": "Be concise."}]})
        self.assertEqual([c["role"] for c in body["contents"]], ["user", "model", "user"])
        self.assertEqual(body["generationConfig"], {"temperature": 0.2, "maxOutputTokens": 200})
        self.assertNotIn("key", url.lower())

    def test_rejects_system_instruction_reordering_and_unsupported_streaming(self):
        with self.assertRaises(GeminiMappingError):
            build_generate_content_request("model", [{"role": "user", "content": "x"}, {"role": "system", "content": "y"}])
        with self.assertRaises(GeminiMappingError):
            build_generate_content_request("model", [{"role": "user", "content": "x"}], stream=True)

    def test_rejects_unknown_message_fields_and_bad_generation_values(self):
        with self.assertRaises(GeminiMappingError):
            build_generate_content_request("model", [{"role": "user", "content": "x", "name": "n"}])
        for kwargs in ({"temperature": float("nan")}, {"temperature": 2.1}, {"max_tokens": True}, {"max_tokens": 0}):
            with self.subTest(kwargs=kwargs), self.assertRaises(GeminiMappingError):
                build_generate_content_request("model", [{"role": "user", "content": "x"}], **kwargs)

    def test_model_identifier_cannot_inject_another_path(self):
        with self.assertRaises(GeminiMappingError):
            build_generate_content_request("../../models/other", [{"role": "user", "content": "x"}])
        with self.assertRaises(GeminiMappingError):
            build_generate_content_request("model", [{"role": [], "content": "x"}])


class GeminiResponseMappingTests(unittest.TestCase):
    def test_normalizes_text_finish_reason_and_token_usage(self):
        result = normalize_generate_content_response({
            "responseId": "resp-1",
            "modelVersion": "gemini-helium-001",
            "candidates": [{
                "content": {"parts": [{"text": "Hello "}, {"text": "world"}]},
                "finishReason": "MAX_TOKENS",
            }],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 4, "totalTokenCount": 14},
        }, "gemini-helium")
        self.assertEqual(result["id"], "chatcmpl_resp-1")
        self.assertEqual(result["model"], "gemini-helium-001")
        self.assertEqual(result["choices"][0]["message"]["content"], "Hello world")
        self.assertEqual(result["choices"][0]["finish_reason"], "length")
        self.assertEqual(result["usage"]["total_tokens"], 14)

    def test_blocked_prompt_maps_to_content_filter(self):
        result = normalize_generate_content_response({"candidates": [], "promptFeedback": {"blockReason": "SAFETY"}}, "model")
        self.assertEqual(result["choices"][0]["finish_reason"], "content_filter")
        self.assertEqual(result["choices"][0]["message"]["content"], "")

    def test_malformed_empty_response_fails_closed(self):
        with self.assertRaises(GeminiMappingError):
            normalize_generate_content_response({"candidates": []}, "model")
        with self.assertRaises(GeminiMappingError):
            normalize_generate_content_response({"candidates": [{"content": {}, "finishReason": "STOP"}], "usageMetadata": {"promptTokenCount": -1}}, "model")
        with self.assertRaises(GeminiMappingError):
            normalize_generate_content_response({"candidates": [{"content": {}, "finishReason": []}]}, "model")
        with self.assertRaises(GeminiMappingError):
            normalize_generate_content_response({"candidates": [{"content": {}}]}, "bad/model")


class StreamingBoundaryTests(unittest.TestCase):
    def test_retry_ends_at_first_sse_event_not_after_stream_bytes(self):
        state = StreamingRetryBoundary()
        self.assertTrue(state.retry_allowed)
        self.assertEqual(state.failure_disposition, "retry_or_failover_may_be_considered")
        state.note_event()
        self.assertFalse(state.retry_allowed)
        self.assertEqual(state.failure_disposition, "terminate_stream_with_protocol_error")


if __name__ == "__main__":
    unittest.main()
