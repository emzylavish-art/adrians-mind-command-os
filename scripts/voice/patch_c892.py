"""Cycle 892: flip clause defaults: FIRST_CLAUSE_WORDS 6 -> 3, STREAM_CLAUSES off -> on.
Evidence (real CPU models, simulated network, handoff_wifi_to_3g_8k): c886 43/44 excl box stall, c888 45/48 (load-confounded),
c890 48/48, c891 48/48; v2v p90 377-446 ms vs c882 653 ms. Escape hatches: VS_LLM_FIRST_CLAUSE_WORDS=6, VS_LLM_STREAM_CLAUSES=0."""
p = "server/whisper_loop/local_llm.py"
s = open(p).read()
a = '''    raw = os.environ.get("VS_LLM_FIRST_CLAUSE_WORDS", "").strip()
    try:
        v = int(raw)
    except ValueError:
        return CLAUSE_WORDS
    return v if 2 <= v <= CLAUSE_WORDS else CLAUSE_WORDS'''
assert s.count(a) == 1
s = s.replace(a, '''    raw = os.environ.get("VS_LLM_FIRST_CLAUSE_WORDS", "").strip()
    try:
        v = int(raw)
    except ValueError:
        return DEFAULT_FIRST_CLAUSE_WORDS
    return v if 2 <= v <= CLAUSE_WORDS else DEFAULT_FIRST_CLAUSE_WORDS''')
s = s.replace("def _first_clause_words() -> int:", "DEFAULT_FIRST_CLAUSE_WORDS = 3  # cycle 892 default (was CLAUSE_WORDS=6)\n\n\ndef _first_clause_words() -> int:", 1)
b = 'STREAM_CLAUSES = __import__("os").environ.get("VS_LLM_STREAM_CLAUSES", "").strip() == "1"'
assert s.count(b) == 1
s = s.replace(b, '# cycle 892: default on; VS_LLM_STREAM_CLAUSES=0 restores the old end-of-generation remainder\nSTREAM_CLAUSES = __import__("os").environ.get("VS_LLM_STREAM_CLAUSES", "1").strip() != "0"')
open(p, "w").write(s)
for t, old, new in [
    ("server/whisper_loop/test_c886_stream_clauses.py", "def test_default_off():\n    assert m.STREAM_CLAUSES is False", "def test_default_on():\n    assert m.STREAM_CLAUSES is True  # cycle 892 default"),
]:
    x = open(t).read(); assert old in x, t; open(t, "w").write(x.replace(old, new))
print("patched")
