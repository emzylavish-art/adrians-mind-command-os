"""Cycle 886: opt-in VS_LLM_STREAM_CLAUSES: complete-word release cuts (no mid-token split) and streaming of later clauses."""
import local_llm as m


def test_release_cut_rules():
    assert m._release_cut("", 3) is None
    assert m._release_cut("The weather", 3) is None
    assert m._release_cut("The weather in", 3) is None            # 3rd word may still be partial
    b = "The weather in Lag"
    assert b[:m._release_cut(b, 3)] == "The weather in "           # keep the started 4th word
    assert m._release_cut("The weather in ", 3) == len("The weather in ")
    assert m._release_cut("Thank you,", 3) == len("Thank you,")
    b = "The weather in Lagos is gener"
    assert b[:m._release_cut(b, 3)].strip() == "The weather in Lagos is"


def test_no_mid_token_split_over_a_token_stream():
    toks = [" The", " weather", " in", " Lag", "os", " is", " generally", " warm", " and", " humid", " all", " year", " round", ".", " It", " rains"]
    out, buf, first = [], "", True
    for t in toks:
        buf += t
        cut = m._release_cut(buf, 3 if first else 12)
        if cut and buf[:cut].strip():
            out.append(buf[:cut].strip()); buf = buf[cut:]; first = False
    if buf.strip():
        out.append(buf.strip())
    assert out[0] == "The weather in"
    assert " ".join(out) == "The weather in Lagos is generally warm and humid all year round. It rains"
    assert all(not w.endswith("Lag") for w in out)


def test_default_on():
    assert m.STREAM_CLAUSES is True  # cycle 892 default
