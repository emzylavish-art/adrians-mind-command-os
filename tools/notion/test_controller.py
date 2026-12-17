import io
import json
import os
import unittest
from unittest.mock import MagicMock, patch

from tools.notion import controller


class NotionControllerTests(unittest.TestCase):
    def test_missing_token_blocks_before_request(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(controller, "_open_url") as request:
            with self.assertRaisesRegex(controller.NotionControllerError, "NOTION_API_KEY or NOTION_TOKEN"):
                controller.search("my docs")
            request.assert_not_called()

    def test_notion_token_alias_is_used(self):
        response = MagicMock()
        response.read.return_value = json.dumps({"results": []}).encode()
        response.__enter__.return_value = response
        with patch.dict(os.environ, {"NOTION_TOKEN": "alias-secret"}, clear=True), patch.object(
            controller, "_open_url", return_value=response
        ) as request:
            controller.search("my docs")
        self.assertEqual(request.call_args.args[0].headers["Authorization"], "Bearer alias-secret")

    def test_invalid_page_id_is_rejected(self):
        with self.assertRaises(controller.NotionControllerError):
            controller.retrieve_page("not-a-page-id")

    def test_append_text_splits_into_safe_rich_text_chunks(self):
        response = MagicMock()
        response.read.return_value = json.dumps({"results": []}).encode()
        response.__enter__.return_value = response
        with patch.dict(os.environ, {"NOTION_API_KEY": "test-secret"}), patch.object(
            controller, "_open_url", return_value=response
        ) as request:
            controller.append_text("0123456789abcdef0123456789abcdef", "x" * 2000)
        body = json.loads(request.call_args.args[0].data.decode())
        self.assertEqual(len(body["children"]), 2)
        self.assertLessEqual(len(body["children"][0]["paragraph"]["rich_text"][0]["text"]["content"]), 1800)

    def test_append_text_rejects_over_100_blocks(self):
        with patch.dict(os.environ, {"NOTION_API_KEY": "test-secret"}), patch.object(controller, "_open_url") as request:
            with self.assertRaisesRegex(controller.NotionControllerError, "100-block"):
                controller.append_text("0123456789abcdef0123456789abcdef", "x" * (1800 * 101))
            request.assert_not_called()

    def test_redirect_handler_refuses_redirects(self):
        handler = controller._NoRedirect()
        with self.assertRaisesRegex(controller.NotionControllerError, "redirect"):
            handler.redirect_request(None, None, 302, "Found", {}, "https://evil.example/")


if __name__ == "__main__":
    unittest.main()
