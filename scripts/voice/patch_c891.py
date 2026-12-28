"""Cycle 891: opt-in VS_ACOUSTIC_DT_RELEASES_ECHO_TURN=1 (default off).
c888 D r9 (seed 16846) lost turn 3: the user's VAD start came 255 ms after a TTS chunk restart (STREAM_CLAUSES chunk
boundary re-arms _bot_start_t), so vad_empty_dt_suppressed held it as an echo turn; dt_fast then confirmed real
speech 426 ms later, but the held turn was still discarded at its VAD stop (echo_turn_dropped)."""
p = "server/pipecat/ws_server.py"
s = open(p).read()
a = '        self.fast_dt_refractory_held: int = 0\n'
assert s.count(a) == 1
s = s.replace(a, a + '        # Cycle 891 (opt-in): a dt_fast emit inside an echo-held VAD turn means real near-end speech: un-hold it.\n'
    '        self.dt_releases_echo_turn: bool = os.environ.get("VS_ACOUSTIC_DT_RELEASES_ECHO_TURN", "").strip() == "1"\n'
    '        self.echo_turns_released: int = 0\n')
b = '                        _bargein_log(f"emit trig=dt_fast id={inter.id}")\n'
assert s.count(b) == 1
s = s.replace(b, b + '''                        if self.dt_releases_echo_turn and self._echo_turn_open:
                            self._echo_turn_open = False
                            self.echo_turns_released += 1
                            _bargein_log(f"echo_turn_released_by_dt_fast n={self.echo_turns_released}")
''')
if "\nimport os" not in s:
    s = "import os\n" + s
open(p, "w").write(s)
print("patched")
