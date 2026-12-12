import pytest
from fastapi import HTTPException
from app import require_api_token


def test_voice_api_token_accepts_matching_bearer(monkeypatch):
    monkeypatch.setenv("VOICE_CLONE_API_TOKEN", "x" * 40)
    assert require_api_token("Bearer " + "x" * 40) is None


def test_voice_api_token_rejects_missing_or_wrong_token(monkeypatch):
    monkeypatch.setenv("VOICE_CLONE_API_TOKEN", "x" * 40)
    with pytest.raises(HTTPException) as wrong:
        require_api_token("Bearer " + "y" * 40)
    assert wrong.value.status_code == 401
    with pytest.raises(HTTPException) as missing:
        require_api_token(None)
    assert missing.value.status_code == 401


def test_voice_api_token_requires_host_secret(monkeypatch):
    monkeypatch.delenv("VOICE_CLONE_API_TOKEN", raising=False)
    with pytest.raises(HTTPException) as result:
        require_api_token("Bearer " + "x" * 40)
    assert result.value.status_code == 503
