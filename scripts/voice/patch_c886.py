p = "server/whisper_loop/local_llm.py"
s = open(p).read()
assert "STREAM_CLAUSES" not in s
s = s.replace('''def _valid_cut_id(val: object) -> int | None:''', '''STREAM_CLAUSES = __import__("os").environ.get("VS_LLM_STREAM_CLAUSES", "").strip() == "1"


def _release_cut(buf: str, words: int) -> int | None:
    """Cycle 886 (opt-in VS_LLM_STREAM_CLAUSES=1): where to cut buf for TTS, or None.
    Punctuation releases everything; otherwise release only COMPLETE words: once word words+1 has
    started (it may be a partial token such as ' gener'), cut before it and keep it buffered."""
    st = buf.rstrip()
    if not st:
        return None
    if st[-1] in ".,!?;:":
        return len(buf)
    parts = buf.split()
    if buf[-1].isspace() and len(parts) >= words:
        return len(buf)
    if len(parts) >= words + 1:
        return len(st) - len(parts[-1])
    return None


def _valid_cut_id(val: object) -> int | None:''', 1)
old = '''                if first_clause and _clause_done(buf):
                    stage_mark("llm_first_clause", src_id)
                    self.first_clause_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                    await self.push_frame(self._reply(buf.strip(), src_id), direction)
                    buf, first_clause = "", False
'''
new = '''                if STREAM_CLAUSES:
                    # Cycle 886: c885 showed FIRST_CLAUSE_WORDS=3 alone leaves a silent gap after the short first
                    # chunk (the rest only went out at end of generation): stream every later clause as it completes.
                    cut = _release_cut(buf, FIRST_CLAUSE_WORDS if first_clause else 2 * CLAUSE_WORDS)
                    if cut and buf[:cut].strip():
                        if first_clause:
                            stage_mark("llm_first_clause", src_id)
                            self.first_clause_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                            first_clause = False
                        await self.push_frame(self._reply(buf[:cut].strip(), src_id), direction)
                        buf = buf[cut:]
                elif first_clause and _clause_done(buf):
                    stage_mark("llm_first_clause", src_id)
                    self.first_clause_ms.append(max(0.0, (time.perf_counter() - t0) * 1000.0))
                    await self.push_frame(self._reply(buf.strip(), src_id), direction)
                    buf, first_clause = "", False
'''
assert s.count(old) == 1
s = s.replace(old, new)
open(p, "w").write(s); print("patched")
