"""Cycle 867: for each dt_n=0 VAD barge-in emit, compare the next STT turn text with the bot's
recent TTS text (VS_TTS_TEXT_TRACE=1) and measure emit -> STT-text delay.
usage: python c867_content_check.py <probe.out> ...   (labels via c862_vad_dtn0 rule: emit after turn 3 => ECHO)"""
import re, sys
from datetime import datetime

TS = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})")
W = re.compile(r"[a-z']+")


def words(s):
    return set(W.findall(s.lower()))


def sim(a, b):
    a, b = words(a), words(b)
    return len(a & b) / max(len(a), 1) if a else 0.0


def ts(line):
    m = TS.match(line)
    return datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f") if m else None


def analyse(path):
    lines = open(path, errors="replace").read().splitlines()
    out = []
    tts, turns = [], 0
    for i, ln in enumerate(lines):
        if "VS-TTS text" in ln:
            m = re.search(r"text=(['\"])(.*)\1", ln)
            if m:
                tts.append(m.group(2))
        elif "VS-STT turn text" in ln:
            turns += 1
        elif "emit trig=vad" in ln and "dt_n=0 " in ln:
            t_emit = ts(ln)
            nxt, dly = None, None
            for ln2 in lines[i + 1:]:
                if "VS-STT turn text" in ln2:
                    m = re.search(r"text=(['\"])(.*?)\1 stt_ms", ln2)
                    nxt = m.group(2) if m else ""
                    t2 = ts(ln2)
                    dly = (t2 - t_emit).total_seconds() * 1000 if (t2 and t_emit) else None
                    break
            bot = " ".join(tts[-3:])
            label = "ECHO" if turns >= 3 else "real"
            if "forcedvad" in path or "live_since_bot" in path:
                label = "real" if turns < 3 else "ECHO"
            out.append((label, nxt, bot, sim(nxt or "", bot), dly))
    return out


for p in sys.argv[1:]:
    for label, nxt, bot, s, dly in analyse(p):
        print(f"{p.split('/')[-1]} {label} sim={s:.2f} stt_delay_ms={'na' if dly is None else f'{dly:.0f}'} stt={nxt!r} bot={bot[-80:]!r}")
