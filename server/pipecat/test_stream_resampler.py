import sys
from pathlib import Path

import numpy as np
import pytest

_HERE = Path(__file__).resolve().parent
for _p in (_HERE, _HERE.parent / "speak_state"):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

import ws_server as w  # noqa: E402


def _tone(sr, secs=1.0, f=1000.0):
    t = np.arange(int(sr * secs)) / sr
    return (8000 * np.sin(2 * np.pi * f * t)).astype(np.int16)


def _hf_db(x, sr, lo=4000.0):
    x = x.astype(np.float64)
    sp = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
    f = np.fft.rfftfreq(len(x), 1 / sr)
    return 10 * np.log10(sp[f >= lo].sum() + 1e-12)


def test_stream_8k_to_16k_length_and_low_imaging():
    x = _tone(8000)
    st = w.StreamResamplerPCM16(8000, 16000)
    out = b"".join(st.process(x[i:i + 160].tobytes()) for i in range(0, len(x), 160))
    y = np.frombuffer(out, np.int16)
    assert len(y) == 2 * len(x)
    pc = np.frombuffer(b"".join(w.resample_pcm16_mono(x[i:i + 160].tobytes(), 8000, 16000)
                                for i in range(0, len(x), 160)), np.int16)
    seg = slice(4000, 12000)
    assert _hf_db(y[seg], 16000) < _hf_db(pc[seg], 16000) - 20.0
    assert st.delay_ms < 3.0


def test_stream_16k_to_8k_length():
    x = _tone(16000)
    st = w.StreamResamplerPCM16(16000, 8000)
    out = b"".join(st.process(x[i:i + 320].tobytes()) for i in range(0, len(x), 320))
    assert len(out) // 2 == len(x) // 2


def test_odd_chunk_sizes_keep_phase():
    x = _tone(16000, 0.5)
    a = w.StreamResamplerPCM16(16000, 8000)
    b = w.StreamResamplerPCM16(16000, 8000)
    whole = np.frombuffer(a.process(x.tobytes()), np.int16)
    parts, i = [], 0
    for n in (37, 101, 3, 333, 64):
        while i < len(x):
            parts.append(b.process(x[i:i + n].tobytes()))
            i += n
            break
    parts.append(b.process(x[i:].tobytes()))
    assert np.array_equal(whole, np.frombuffer(b"".join(parts), np.int16))


def test_serializer_stream_default_on_and_opt_out(monkeypatch):
    ser = w.RawPcmSpeakSerializer(input_sample_rate=8000, pipeline_sample_rate=16000)
    chunk = _tone(8000, 0.02).tobytes()
    monkeypatch.setenv("VS_WIRE_STREAM_RESAMPLE", "0")
    ser._inbound_resample(chunk, 8000, 16000)
    assert ser._in_stream is None
    monkeypatch.delenv("VS_WIRE_STREAM_RESAMPLE", raising=False)
    out = ser._inbound_resample(chunk, 8000, 16000)
    assert ser._in_stream is not None and len(out) == 640
    ser.reset_session()
    assert ser._in_stream is None


def test_rejects_bad_rates():
    with pytest.raises(ValueError):
        w.StreamResamplerPCM16(0, 16000)


def test_outbound_stream_opt_in_and_reset_on_interrupt(monkeypatch):
    import asyncio
    from pipecat.frames.frames import InterruptionFrame, OutputAudioRawFrame
    ser = w.RawPcmSpeakSerializer(input_sample_rate=8000, pipeline_sample_rate=16000, output_sample_rate=8000)
    refs = []
    ser.on_audio_out = lambda b, sr: refs.append((len(b), sr))
    pcm = _tone(16000, 0.04).tobytes()
    monkeypatch.delenv("VS_WIRE_STREAM_RESAMPLE_OUT", raising=False)
    out = asyncio.run(ser.serialize(OutputAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1)))
    assert len(out) == len(pcm) // 2 and ser._out_stream is None
    monkeypatch.setenv("VS_WIRE_STREAM_RESAMPLE_OUT", "1")
    out = asyncio.run(ser.serialize(OutputAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1)))
    assert len(out) == len(pcm) // 2
    assert ser._out_stream is not None and ser._ref_stream is not None
    assert refs[-1] == (len(pcm), 16000)
    asyncio.run(ser.serialize(InterruptionFrame()))
    assert ser._out_stream is None and ser._ref_stream is None
