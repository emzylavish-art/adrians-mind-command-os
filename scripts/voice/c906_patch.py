F="server/whisper_loop/vad_trace.py"
s=open(F).read()
reps=[
("""def traced(base):""",
'''ZF_MIN_RUN = 64  # cycle 906: exact-zero runs this long (4 ms at 16 kHz) are treated as seq-gap zero fill


def zero_fill_share(audio: bytes, min_run: int = ZF_MIN_RUN) -> float:
    """Cycle 906 (pure, unit-tested): share of PCM16 samples in runs of >= min_run exact zeros.
    ws_server._seq_unwrap fills lost uplink chunks with exact silence; real (noisy) speech almost never
    holds exact zero that long, so this marks windows the 3g UL drops chopped."""
    a = np.frombuffer(audio[: len(audio) // 2 * 2], dtype=np.int16)
    if a.size == 0:
        return 0.0
    z = np.concatenate(([0], (a == 0).astype(np.int8), [0]))
    d = np.diff(z)
    starts, ends = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
    runs = ends - starts
    return float(runs[runs >= min_run].sum()) / float(a.size)


def traced(base):'''),
("""            self.vs_win = 0
""","""            self.vs_win = 0
            self.vs_zf = collections.deque(maxlen=TRACE_LEN)  # cycle 906: zero-fill share per window
"""),
("""            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, fv))
""","""            self.vs_trace.append((time.perf_counter(), self.vs_last_conf, fv))
            try:
                self.vs_zf.append(zero_fill_share(audio))
            except Exception:  # noqa: BLE001
                self.vs_zf.append(float("nan"))
"""),
("""trace(conf/vol)={_fmt(rows)}")
            elif before == VADState.STOPPING""","""trace(conf/vol)={_fmt(rows)} zf={' '.join(f'{z:.2f}' for z in list(self.vs_zf)[-len(rows):])}")
            elif before == VADState.STOPPING"""),
]
for a,b in reps:
    assert s.count(a)==1,(a[:50],s.count(a))
    s=s.replace(a,b)
open(F,"w").write(s)
T="server/whisper_loop/test_vad_trace.py"
open(T,"a").write('''

def test_cycle906_zero_fill_share():
    import numpy as np
    from vad_trace import zero_fill_share
    rng = np.random.default_rng(0)
    speech = rng.integers(-3000, 3000, 512).astype(np.int16)
    speech[speech == 0] = 1
    assert zero_fill_share(speech.tobytes()) == 0.0
    chopped = speech.copy(); chopped[100:420] = 0  # one 20 ms 8 kHz chunk upsampled to 16 kHz = 320 samples
    assert abs(zero_fill_share(chopped.tobytes()) - 320 / 512) < 1e-9
    short = speech.copy(); short[10:40] = 0  # 30-sample run: not zero fill
    assert zero_fill_share(short.tobytes()) == 0.0
    assert zero_fill_share(b"") == 0.0
''')
print("ok")
