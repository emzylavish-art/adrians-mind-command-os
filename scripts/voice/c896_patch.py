p = "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py"
s = open(p).read()
assert "_voiced_onset_ms" not in s
anchor = "\n\ndef build_reverb_rir("
helper = '''


VOICED_ONSET_RMS = 1000.0  # cycle 896: ~-30 dBFS; 200 RMS (leading-silence) also catches probe_clip's 220 ms breath/noise floor


def _voiced_onset_ms(clip: np.ndarray, wire_sr: int, chunk_samples: int, thr: float = VOICED_ONSET_RMS) -> float:
    """Cycle 896: offset of the first chunk whose RMS >= thr (voiced speech), 0.0 if none."""
    _validate_pos_int("wire_sr", wire_sr)
    _validate_pos_int("chunk_samples", chunk_samples)
    arr = np.asarray(clip, dtype=np.float32)
    if arr.size > 0 and not np.all(np.isfinite(arr)):
        raise ValueError("clip contains non-finite samples")
    for off in range(0, len(arr) - chunk_samples + 1, chunk_samples):
        if float(np.sqrt(np.mean(arr[off : off + chunk_samples] ** 2))) >= thr:
            return round(off * 1000.0 / wire_sr, 2)
    return 0.0'''
assert s.count(anchor) == 1
s = s.replace(anchor, helper + anchor, 1)
old = """    b2_onset = round(b2_ms - c3_lead, 2) if b2_ms is not None else None
"""
assert s.count(old) == 1
s = s.replace(old, old + """    c2_voiced = _voiced_onset_ms(clip2, wire_sr, chunk_samples)
    c3_voiced = _voiced_onset_ms(clip3, wire_sr, chunk_samples)
    b1_voiced = round(b1_ms - c2_voiced, 2) if b1_ms is not None else None  # cycle 896: diagnostic only, not a pass criterion
    b2_voiced = round(b2_ms - c3_voiced, 2) if b2_ms is not None else None
""", 1)
old2 = """        "bargein2_from_speech_onset_ms": b2_onset,
"""
assert s.count(old2) == 1
s = s.replace(old2, old2 + """        "bargein1_from_voiced_onset_ms": b1_voiced,
        "bargein2_from_voiced_onset_ms": b2_voiced,
        "voiced_onset_rms": VOICED_ONSET_RMS,
""", 1)
open(p, "w").write(s)
print("ok")
