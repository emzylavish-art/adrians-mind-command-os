import unittest
import urllib.error
import socket
from unittest.mock import patch, MagicMock
import json
import os
import tempfile
import shutil
import io
import sys
from gateway.route import classify, load_keys, redact, main

class TestGateway(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp()
        self.keys = {"GEMINI_API_KEY": "sk-gemini-123", "GROQ_API_KEY": "sk-groq-456"}
        for k, v in self.keys.items():
            with open(os.path.join(self.tmpdir, k), 'w') as f:
                f.write(v)

    def tearDown(self):
        shutil.rmtree(self.tmpdir)

    def test_classification(self):
        # Code signals
        self.assertEqual(classify("fix the bug in this function", False)[0], "code")
        self.assertEqual(classify("how to use react hooks", False)[0], "code")
        # Reasoning signals
        self.assertEqual(classify("Compare the trade-offs of SQL vs NoSQL.", False)[0], "reasoning")
        self.assertEqual(classify("Explain why this strategy works pros and cons", False)[0], "reasoning")
        # SQL edge case (SQL + reasoning = reasoning)
        self.assertEqual(classify("Compare SQL vs NoSQL", False)[0], "reasoning")
        # Chat
        self.assertEqual(classify("Hi there", False)[0], "chat")
        # Vision
        self.assertEqual(classify("Describe this", True)[0], "vision")

    def test_redaction(self):
        msg = "Error: Invalid key sk-gemini-123 encountered"
        self.assertIn("[redacted]", redact(msg, self.keys))
        self.assertNotIn("sk-gemini-123", redact(msg, self.keys))

    @patch('urllib.request.urlopen')
    @patch('sys.stdout', new_callable=io.StringIO)
    def test_cli_full_flow(self, mock_stdout, mock_urlopen):
        # Setup: 429 then success
        err_429 = urllib.error.HTTPError("url", 429, "Too Many Requests", {}, io.BytesIO(b""))
        
        resp_ok = MagicMock()
        resp_ok.getcode.return_value = 200
        resp_ok.read.return_value = json.dumps({
            "choices": [{"message": {"content": "Final Answer"}}]
        }).encode()
        resp_ok.__enter__.return_value = resp_ok
        
        mock_urlopen.side_effect = [err_429, resp_ok]

        with patch('sys.argv', ['route.py', 'test prompt', '--secrets-dir', self.tmpdir, '--json']):
            main()
        
        output = json.loads(mock_stdout.getvalue())
        self.assertTrue(output['ok'])
        self.assertEqual(len(output['attempts']), 2)
        self.assertEqual(output['attempts'][0]['status'], 'http_429')
        self.assertEqual(output['text'], "Final Answer")
        
        # Verify User-Agent
        sent_args, sent_kwargs = mock_urlopen.call_args
        headers = sent_args[0].headers
        self.assertEqual(headers['User-agent'], "mind-os-blood/1.0")

    @patch('urllib.request.urlopen')
    def test_timeout_mapping(self, mock_urlopen):
        mock_urlopen.side_effect = socket.timeout("timed out")
        with patch('sys.stdout', new_callable=io.StringIO), \
             patch('sys.stderr', new_callable=io.StringIO), \
             patch('sys.argv', ['route.py', 'test', '--secrets-dir', self.tmpdir, '--json', '--max-attempts', '1']), \
             self.assertRaises(SystemExit) as cm:
            main()
        self.assertEqual(cm.exception.code, 2)

    @patch('urllib.request.urlopen')
    def test_vision_payload(self, mock_urlopen):
        resp = MagicMock()
        resp.getcode.return_value = 200
        resp.read.return_value = json.dumps({"choices": [{"message": {"content": "saw image"}}]}).encode()
        resp.__enter__.return_value = resp
        mock_urlopen.return_value = resp

        img_data = "data:image/png;base64,abc"
        with patch('sys.stdout', new_callable=io.StringIO), \
             patch('sys.argv', ['route.py', 'what is this', '--image', img_data, '--secrets-dir', self.tmpdir, '--json']):
            main()
        
        sent_req = mock_urlopen.call_args[0][0]
        body = json.loads(sent_req.data.decode())
        content = body['messages'][0]['content']
        self.assertEqual(content[1]['image_url']['url'], img_data)

    def test_model_name_preservation(self):
        # Verify split behavior on strings like "openrouter:z-ai/glm-5.3:free"
        cand = "openrouter:z-ai/glm-5.3:free"
        p, m = cand.split(':', 1)
        self.assertEqual(p, "openrouter")
        self.assertEqual(m, "z-ai/glm-5.3:free")

if __name__ == '__main__':
    unittest.main()
