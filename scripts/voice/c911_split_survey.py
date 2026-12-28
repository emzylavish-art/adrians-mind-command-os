import glob,re,json,collections
res=collections.defaultdict(lambda:[0,0,[]])
for f in sorted(glob.glob("docs/voice/probe-runs/cycle9[01][0-9]_lane*_r*.out"))+sorted(glob.glob("docs/voice/probe-runs/cycle8[89][0-9]_lane*_r*.out")):
    cyc=f.split("/")[-1].split("_")[0]
    turns=[]
    for line in open(f, errors="ignore"):
        if "VS-STT turn text=" in line:
            m=re.search(r"text='([^']*)'",line); turns.append(m[1] if m else "?")
        elif line.startswith('{"profile"'):
            try: d=json.loads(line)
            except Exception: turns=[]; continue
            name=d.get("profile","?")+("_3turn" if d.get("handoff_net") else "_amb")
            if d.get("handoff_net"):
                k=(cyc,name); res[k][0]+=1
                if len(turns)>3:
                    res[k][1]+=1; res[k][2].append((f.split("_",1)[1][:-4],turns))
            turns=[]
tot=[0,0]
for k,(n,s,ex) in sorted(res.items()):
    tot[0]+=n; tot[1]+=s
    if s: print(k,n,s,[(r,t) for r,t in ex][:3])
print("total 3turn cases",tot[0],"split",tot[1])
print({c:sum(v[0] for k,v in res.items() if k[0]==c) for c in sorted({k[0] for k in res})})
