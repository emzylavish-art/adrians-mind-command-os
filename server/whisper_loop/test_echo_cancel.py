import numpy as np
from echo_cancel import PlaybackRef, EchoCancelIn
from echo_guard import SR


def test_playback_ref_clock_and_cut():
    ref = PlaybackRef(clock=lambda: 0.0)
    ref.write((np.ones(SR // 10, dtype=np.int16) * 1000).tobytes(), SR, now=1.0)   # plays 1.0-1.1
    ref.write((np.ones(SR // 10, dtype=np.int16) * 2000).tobytes(), SR, now=1.0)   # queued 1.1-1.2
    y = ref.read(1.2, int(0.3 * SR))   # 0.9-1.2
    assert y[: int(0.1 * SR)].max() == 0 and y[int(0.15 * SR)] == 1000 and y[-1] == 2000
    ref.cut(now=1.15)
    y = ref.read(1.2, int(0.3 * SR))
    assert y[-1] == 0 and y[int(0.15 * SR)] == 1000


def test_echo_cancel_removes_played_audio():
    clock = {"t": 0.0}
    ref = PlaybackRef(clock=lambda: clock["t"])
    rng = np.random.default_rng(3)
    bot = (rng.standard_normal(SR * 2) * 3000).astype(np.int16)
    ref.write(bot.tobytes(), SR, now=0.0)
    ec = EchoCancelIn(ref, taps_ms=20)
    echo = np.concatenate([np.zeros(80), bot[:-80].astype(np.float64)]) * 0.3
    # drive the core directly (avoid pipecat setup): same math the processor runs
    for i in range(0, SR * 2, 320):
        t = (i + 320) / SR
        r = ref.read(t, 320)
        e = ec.guard.process(echo[i:i + 320], r)
    assert np.sqrt((e ** 2).mean()) < 0.2 * np.sqrt((echo[-320:] ** 2).mean())
