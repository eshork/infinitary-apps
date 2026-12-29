import pathlib,re,subprocess,sys
rf='src/core/environments/runtimeFacts.ts'; ca='src/core/placed/containerApps.ts'; pr='src/shared/providers.ts'; rt='src/core/routing/router.ts'
RF='src/core/environments/runtimeFacts.test.ts'; CA='src/core/placed/containerApps.test.ts'; RT='src/core/routing/router.test.ts'
B=[
 (RF,pr,' && !(backend === "claude" && isWindowsRuntime(runtime))',''),
 (RT,pr,' && !(backend === "claude" && isWindowsRuntime(runtime))',''),
 (RT,rt,'''runsIn
        ? models''','''false && runsIn
        ? models'''),
 (RF,rf,'if (field === NEEDS_ACCESS) return "needs-access";',''),
 (RF,rf,'if (windows !== (hostPlatform() === "win32"))','if (!windows && hostPlatform() === "win32")'),
 (CA,ca,'listsChange(changes, WINDOWS_LINUX)','false'),
 (CA,ca,'return known.success ? [known.data] : [];','return [fact as never];'),
 ('src/renderer/src/settings/RunsIn.test.tsx','src/renderer/src/settings/RunsIn.tsx','(factOf(runtime)?.state ?? "unsupported") !== "unsupported"','true'),
 ('src/core/pi/insideTools.integration.test.ts','src/core/pi/insideTools.ts','if (!given) return tool.execute(id, input,','if (!given) return tool.execute(id, { ...(input as object), path: "nowhere" },'),
]
for t,f,a,b in B:
    p=pathlib.Path(f); s=p.read_text()
    if s.count(a)!=1: print('NO MATCH',f,a[:60],s.count(a),flush=True); continue
    p.write_text(s.replace(a,b))
    try:
        o=subprocess.run(['pnpm','exec','vitest','run',t],capture_output=True,text=True)
        out=re.sub(r'\x1b\[[0-9;]*m','',o.stdout+o.stderr)
        print('BREAK',f,'|',a[:60].replace('\n',' '),'=> exit',o.returncode,flush=True)
        for l in sorted({l.strip() for l in out.split('\n') if 'FAIL' in l or l.strip().startswith('AssertionError')})[:6]: print('   ',l[:200],flush=True)
    finally: p.write_text(s)
