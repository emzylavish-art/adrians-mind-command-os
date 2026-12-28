"""Cycle 885: opt-in VS_LLM_FIRST_CLAUSE_WORDS (first clause release word count). No module reload (keeps other tests' references intact)."""
import local_llm as m


def test_default_is_clause_words(monkeypatch):
    monkeypatch.delenv("VS_LLM_FIRST_CLAUSE_WORDS", raising=False)
    assert m._first_clause_words() == m.DEFAULT_FIRST_CLAUSE_WORDS == 3 and m.CLAUSE_WORDS == 6  # cycle 892 default
    assert not m._clause_done("The weather in Lagos is", 6)
    assert m._clause_done("The weather in Lagos is generally", 6)


def test_opt_in_three(monkeypatch):
    monkeypatch.setenv("VS_LLM_FIRST_CLAUSE_WORDS", "3")
    assert m._first_clause_words() == 3
    monkeypatch.setattr(m, "FIRST_CLAUSE_WORDS", 3)
    assert not m._clause_done("The weather")
    assert m._clause_done("The weather in")
    assert m._clause_done("Thank you,")  # punctuation still releases early


def test_invalid_values_fall_back(monkeypatch):
    for v in ("", "abc", "1", "0", "9", "-3"):
        monkeypatch.setenv("VS_LLM_FIRST_CLAUSE_WORDS", v)
        assert m._first_clause_words() == m.DEFAULT_FIRST_CLAUSE_WORDS == 3


def test_escape_hatch_six(monkeypatch):
    monkeypatch.setenv("VS_LLM_FIRST_CLAUSE_WORDS", "6")
    assert m._first_clause_words() == 6
