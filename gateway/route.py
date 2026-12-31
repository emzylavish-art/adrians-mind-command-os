#!/usr/bin/env python3
import argparse
import json
import urllib.request
import urllib.error
import base64
import os
import re
import time
import sys
import socket

# Configuration
DEFAULT_SECRETS_DIR = "/home/box/.config/adrian-secrets"
USER_AGENT = "mind-os-blood/1.0"

PROVIDER_TABLE = {
    "gemini": {"url": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "key": "GEMINI_API_KEY"},
    "groq": {"url": "https://api.groq.com/openai/v1/chat/completions", "key": "GROQ_API_KEY"},
    "openrouter": {"url": "https://openrouter.ai/api/v1/chat/completions", "key": "OPENROUTER_API_KEY"},
    "nvidia": {"url": "https://integrate.api.nvidia.com/v1/chat/completions", "key": "NVIDIA_API_KEY"},
    "pollinations": {"url": "https://text.pollinations.ai/openai", "key": None}
}

DEFAULT_ORDERS = {
    "code": ["groq:openai/gpt-oss-120b", "gemini:gemini-flash-latest", "openrouter:z-ai/glm-5.3:free", "nvidia:nvidia/nemotron-3-ultra-550b-a55b", "groq:qwen/qwen3.8-27b", "pollinations:openai-fast"],
    "reasoning": ["nvidia:nvidia/nemotron-3-ultra-550b-a55b", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", "gemini:gemini-flash-latest", "groq:openai/gpt-oss-120b", "openrouter:z-ai/glm-5.3:free", "pollinations:openai-fast"],
    "chat": ["gemini:gemini-flash-latest", "groq:openai/gpt-oss-120b", "openrouter:google/gemma-4-31b-it:free", "pollinations:openai-fast", "nvidia:nvidia/nemotron-3-ultra-550b-a55b"],
    "vision": ["gemini:gemini-3-flash-preview", "gemini:gemini-flash-latest", "openrouter:google/gemma-4-31b-it:free"]
}

def classify(text, has_images):
    if has_images:
        return "vision", ["images detected"]
    
    reasons = []
    scores = {"code": 0, "reasoning": 0, "chat": 0}
    code_matches = set()
    
    code_signals = [r"```", r"\bcode\b", r"\bcoding\b", r"\bfunction\b", r"\bdebug\b", r"\bfix the\b", r"\bapi\b", r"\bjavascript\b", r"\breact\b", r"\bcss\b", r"\bhtml\b", r"\bbash\b", r"\balgorithm\b", r"\bunit test\b", r"\bsnippet\b", r"\bdef\b", r"\bclass\b", r"\btypescript\b", r"\bpython\b", r"\bcompile\b", r"\bregex\b", r"\bsql\b", r"\bimplement\b", r"script", r"\.ts\b", r"\.py\b"]
    reasoning_signals = [r"\btrade-offs\b", r"\btradeoffs\b", r"\bexplain why\b", r"\bpros and cons\b", r"\bdecide\b", r"\breasoning\b", r"\bprove\b", r"\bwhy\b", r"\banalyze\b", r"\bcompare\b", r"\bplan\b", r"step by step", r"\blogic\b", r"\bderive\b", r"\bevaluate\b", r"\bstrategy\b", r"[\+\-\*\/=]{2,}", r"\bmath\b"]
    chat_signals = [r"\bhello\b", r"\bthanks\b", r"\btell me\b", r"summarize short", r"\bcasual\b", r"\bhi\b"]

    for p in code_signals:
        if re.search(p, text, re.I):
            scores["code"] += 1
            if "sql" in p.lower(): code_matches.add("sql")
            else: code_matches.add("other")
    for p in reasoning_signals:
        if re.search(p, text, re.I): scores["reasoning"] += 1
    for p in chat_signals:
        if re.search(p, text, re.I): scores["chat"] += 1

    # Special handling: "sql" alone should not outweigh reasoning
    if scores["reasoning"] > 0 and scores["code"] > 0 and code_matches == {"sql"}:
        scores["code"] = 0

    if scores["code"] > 0: reasons.append(f"code score: {scores['code']}")
    if scores["reasoning"] > 0: reasons.append(f"reasoning score: {scores['reasoning']}")
    if scores["chat"] > 0: reasons.append(f"chat score: {scores['chat']}")

    if scores["code"] >= scores["reasoning"] and scores["code"] >= scores["chat"] and scores["code"] > 0:
        return "code", reasons
    if scores["reasoning"] >= scores["chat"] and scores["reasoning"] > 0:
        return "reasoning", reasons
    return "chat", reasons if reasons else ["default"]

def load_keys(secrets_dir):
    keys = {}
    if not os.path.isdir(secrets_dir):
        return keys
    for provider, info in PROVIDER_TABLE.items():
        key_name = info["key"]
        if not key_name: continue
        path = os.path.join(secrets_dir, key_name)
        if os.path.exists(path):
            with open(path, 'r') as f:
                val = f.read().strip()
                if val: keys[key_name] = val
    return keys

def redact(text, keys):
    if not text: return text
    for k in keys.values():
        if k and len(k) > 5: text = text.replace(k, "[redacted]")
    return text

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("prompt", nargs="?", default="")
    parser.add_argument("--file", type=str)
    parser.add_argument("--category", choices=["code", "reasoning", "chat", "vision"])
    parser.add_argument("--image", action="append", default=[])
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--timeout", type=int, default=60)
    parser.add_argument("--max-attempts", type=int, default=8)
    parser.add_argument("--secrets-dir", default=DEFAULT_SECRETS_DIR)
    parser.add_argument("--log", type=str)
    args = parser.parse_args()

    prompt_text = args.prompt
    if args.file:
        with open(args.file, 'r') as f: prompt_text = f.read()
    elif not prompt_text and not sys.stdin.isatty():
        prompt_text = sys.stdin.read()

    images = []
    for img_path in args.image:
        if os.path.exists(img_path):
            with open(img_path, "rb") as f:
                b64 = base64.b64encode(f.read()).decode()
                ext = os.path.splitext(img_path)[1].lower().replace('.', '')
                if ext == 'jpg': ext = 'jpeg'
                images.append(f"data:image/{ext};base64,{b64}")
        elif img_path.startswith("data:image/"):
            images.append(img_path)

    category, reasons = classify(prompt_text, len(images) > 0)
    if args.category: category = args.category

    env_override = os.environ.get(f"ROUTE_{category.upper()}_ORDER")
    if env_override:
        candidates = [c for c in env_override.split() if c.split(':', 1)[0] in PROVIDER_TABLE]
    else:
        candidates = DEFAULT_ORDERS[category]
    
    keys = load_keys(args.secrets_dir)

    if args.dry_run:
        plan = []
        for c in candidates:
            p_name, m_name = c.split(':', 1)
            key_name = PROVIDER_TABLE[p_name]["key"]
            has_key = (not key_name) or (key_name in keys)
            plan.append({"provider": p_name, "model": m_name, "has_key": has_key})
        out = {"category": category, "reasons": reasons, "candidates": plan}
        print(json.dumps(out, indent=2))
        return

    attempts = []
    success_text = None
    winner_provider = None
    winner_model = None
    start_time = time.time()

    for i, cand in enumerate(candidates):
        if len(attempts) >= args.max_attempts: break
        p_name, m_name = cand.split(':', 1)
        provider_info = PROVIDER_TABLE[p_name]
        key_name = provider_info["key"]
        api_key = keys.get(key_name) if key_name else None
        
        if key_name and not api_key:
            attempts.append({"provider": p_name, "model": m_name, "status": "skipped_no_key", "http": None, "ms": 0})
            continue

        attempt_start = time.time()
        status = "error"
        http_code = None
        
        try:
            content = [{"type": "text", "text": prompt_text}]
            for img_url in images:
                content.append({"type": "image_url", "image_url": {"url": img_url}})
            
            body = json.dumps({
                "model": m_name,
                "messages": [{"role": "user", "content": content if len(content) > 1 else prompt_text}]
            }).encode()

            headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
            if api_key: headers["Authorization"] = f"Bearer {api_key}"

            req = urllib.request.Request(provider_info["url"], data=body, headers=headers)
            with urllib.request.urlopen(req, timeout=args.timeout) as resp:
                res_body = json.loads(resp.read().decode())
                txt = res_body.get("choices", [{}])[0].get("message", {}).get("content")
                if txt:
                    success_text = txt
                    winner_provider = p_name
                    winner_model = m_name
                    status = "success"
                    http_code = resp.getcode()
                else:
                    status = "empty_content"
        except urllib.error.HTTPError as e:
            http_code = e.code
            status = f"http_{e.code}"
        except (socket.timeout, urllib.error.URLError) as e:
            if isinstance(e, socket.timeout) or "timed out" in str(e).lower():
                status = "timeout"
            else:
                status = "network_error"
        except Exception as e:
            status = redact(str(e), keys)

        ms = int((time.time() - attempt_start) * 1000)
        attempts.append({"provider": p_name, "model": m_name, "status": status, "http": http_code, "ms": ms})
        if success_text: break

    latency_ms = int((time.time() - start_time) * 1000)
    ok = success_text is not None

    result = {
        "ok": ok,
        "category": category,
        "reasons": reasons,
        "provider": winner_provider,
        "model": winner_model,
        "attempts": attempts,
        "latencyMs": latency_ms,
        "text": success_text
    }

    if args.log:
        try:
            with open(args.log, 'a') as f:
                log_entry = {k: v for k, v in result.items() if k != 'text'}
                log_entry['timestamp'] = time.time()
                f.write(redact(json.dumps(log_entry), keys) + "\n")
        except: pass

    if args.json:
        print(json.dumps(result, indent=2))
    elif ok:
        print(success_text)
    
    if not ok:
        if not args.json: print("Error: All providers failed.", file=sys.stderr)
        sys.exit(2)

if __name__ == "__main__":
    main()
