p = "server/whisper_loop/local_llm.py"
s = open(p).read()
assert "FIRST_CLAUSE_WORDS" not in s
s = s.replace("CLAUSE_WORDS = 6\n", '''CLAUSE_WORDS = 6


def _first_clause_words() -> int:
    """Cycle 885 (opt-in VS_LLM_FIRST_CLAUSE_WORDS=2..6): word count that releases the first clause to TTS.
    c885 tail analysis (c880+c882, 190 turns): first_tok -> first_clause p50 221 ms / max 403 ms, corr 0.85 with v2v;
    the slowest turns are unpunctuated 6-word openers. Default (unset/invalid) keeps CLAUSE_WORDS."""
    import os

    raw = os.environ.get("VS_LLM_FIRST_CLAUSE_WORDS", "").strip()
    try:
        v = int(raw)
    except ValueError:
        return CLAUSE_WORDS
    return v if 2 <= v <= CLAUSE_WORDS else CLAUSE_WORDS


FIRST_CLAUSE_WORDS = _first_clause_words()
''', 1)
s = s.replace('''def _clause_done(text: str) -> bool:
    s = text.rstrip()
    return bool(s) and (s[-1] in ".,!?;:" or len(s.split(None, CLAUSE_WORDS)) >= CLAUSE_WORDS)''', '''def _clause_done(text: str, words: int | None = None) -> bool:
    w = FIRST_CLAUSE_WORDS if words is None else words
    s = text.rstrip()
    return bool(s) and (s[-1] in ".,!?;:" or len(s.split(None, w)) >= w)''')
assert "FIRST_CLAUSE_WORDS if words is None" in s
open(p, "w").write(s); print("patched")
