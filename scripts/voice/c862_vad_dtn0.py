"""Cycle 862: for every VAD emit with dt_n=0 in the given probe .out files, print the span's dt_span_why tally,
ms since the last 'Bot started speaking', whether an STT turn follows before the next emit (real) or not (echo)."""
import re, sys
from datetime import datetime
TS = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})")
def ts(l):
    m = TS.match(l); return datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f") if m else None
for f in sys.argv[1:]:
    L = open(f).read().splitlines(); last_start = None; turns = 0
    for i, l in enumerate(L):
        if "Bot started speaking" in l: last_start = ts(l)
        if "VS-STT turn text=" in l: turns += 1
        if "emit trig=vad" in l and "dt_n=0" in l:
            why = next((x.split("dt_span_why ",1)[1].split(" t=")[0] for x in L[i:i+6] if "dt_span_why" in x), "na")
            real = False
            for x in L[i+1:]:
                if "emit trig" in x: break
                if "VS-STT turn text=" in x: real = True; break
            if turns >= 3: real = False  # cycle 864: after turn 3 the probe user is silent, so any emit is echo
            gap = round((ts(l) - last_start).total_seconds()*1000) if last_start and ts(l) else None
            print(f.split("/")[-1], "real" if real else "ECHO", f"since_bot_start_ms={gap}", why)
