# Run from candidate root: python3 -B tests/release-transfer-offline.py (PyYAML available)
import io, json, zipfile, hashlib, yaml, pathlib, runpy
root=pathlib.Path(__file__).resolve().parents[1]
ns=runpy.run_path(str(root/'deploy/cloudflare/release-transfer.py'))
sha='a'*40; md='b'*64; paths=sorted(ns["REQUIRED"] | {"deploy/cloudflare/dist/assets/_open-artifacts/main.js"})
files={p:p.encode() for p in paths}
doc={"schema":1,"commit":sha,"sha256":md,"entries":[{"path":p,"bytes":len(b),"sha256":hashlib.sha256(b).hexdigest()} for p,b in files.items()]}
def make(mod=None, extra=None, changed=None, duplicate=False):
  out=io.BytesIO()
  d=json.loads(json.dumps(doc))
  if mod: mod(d)
  with zipfile.ZipFile(out,'w') as z:
    z.writestr('manifest.json',json.dumps(d))
    for p,b in files.items(): z.writestr(p,changed if p==paths[0] and changed is not None else b)
    if extra: z.writestr(extra,'bad')
    if duplicate: z.writestr(paths[0],files[paths[0]])
  return out.getvalue()
def reject(name, data, expected=md, commit=sha):
  try: ns['verified_inner'](data,commit,expected)
  except (ValueError,KeyError,TypeError,zipfile.BadZipFile): checks.append((name,True))
  else: checks.append((name,False))
checks=[]
raw, kept=ns["verified_inner"](make(),sha,md)
checks.append(("valid exact transfer",kept==files))
reject("wrong SHA",make(),commit='c'*40)
reject("wrong manifest digest",make(),expected='c'*64)
reject("mutated bytes",make(changed=b"wrong"))
reject("unexpected extra path",make(extra='other.html'))
reject("traversal manifest",make(mod=lambda d: d['entries'].append({"path":"../file","bytes":0,"sha256":'0'*64})))
reject("duplicate archive entry",make(duplicate=True))
reject("duplicate manifest entry",make(mod=lambda d:d['entries'].append(d['entries'][0])))
reject("required entry absent",make(mod=lambda d:d['entries'].pop(0)))
reject("secret path",make(mod=lambda d:d['entries'].append({"path":"deploy/cloudflare/.dev.vars","bytes":0,"sha256":'0'*64})))
reject("huge declared total",make(mod=lambda d:d['entries'][0].update({"bytes": 9999999999})))
z=io.BytesIO()
with zipfile.ZipFile(z,'w') as a:
  i=zipfile.ZipInfo("manifest.json");i.create_system=3;i.external_attr=0o120777<<16;a.writestr(i,b'x')
reject("symlink archive",z.getvalue())
workflow=yaml.safe_load((root/'.github/workflows/promote-hosted.yml').read_text())
jobs=workflow['jobs']; prepare=jobs['prepare']; promote=jobs['promote']; checks += [
 ("YAML parsed", set(jobs)=={"prepare","promote"}),
 ("prepare no Cloudflare secret", all('secrets.' not in str(step) for step in prepare['steps'])),
 ("only final step receives token",sum('CLOUDFLARE_API_TOKEN' in str(s) for s in promote['steps'])==1),
 ("protected production env",promote['environment']=='open-artifacts-production'),
 ("no production build",all('npm run build' not in str(s) and 'npm run check' not in str(s) for s in promote['steps'])),
 ("exact artifact id and digest", all(x in str(promote) for x in ['artifact_id','ARTIFACT_DIGEST','workflow_run.head_sha','sha256:'])),
 ("manual only gate", 'workflow_dispatch' in workflow[True]),
 ("artifact retention short",prepare['steps'][-1]['with']['retention-days']==1),
 ("first attempt gates",all('run_attempt == 1' in j['if'] for j in jobs.values())),
 ("requires explicit public artifact approval", 'OA_RELEASE_PUBLIC_ARTIFACT_APPROVED' in prepare['if']),
 ("disable automatic deploy overlap until cutover", 'OA_LEGACY_TRIGGER_PAUSE_VERIFIED' in promote['if'])
]
print(json.dumps(checks)); print(sum(v for _,v in checks), "/", len(checks))
assert all(v for _,v in checks)
