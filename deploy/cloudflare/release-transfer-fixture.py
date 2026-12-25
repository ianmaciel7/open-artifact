# Standard-library fixture, invoked from node:test.
import io, json, zipfile, hashlib, pathlib, runpy, tempfile
ns=runpy.run_path(str(pathlib.Path(__file__).with_name('release-transfer.py')))
sha='a'*40; paths=sorted(ns["REQUIRED"] | {"deploy/cloudflare/dist/assets/_open-artifacts/main.js"})
files={p:p.encode() for p in paths}
body={"schema":1,"commit":sha,"entries":[{"path":p,"bytes":len(b),"sha256":hashlib.sha256(b).hexdigest()} for p,b in files.items()]}
md=hashlib.sha256(json.dumps(body,ensure_ascii=False,separators=(",",":")).encode("utf-8")).hexdigest()
doc={**body,"sha256":md}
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
forged=b"changed and rehashed"
reject("changed manifest entries with copied digest",make(mod=lambda d:d["entries"][0].update({"bytes":len(forged),"sha256":hashlib.sha256(forged).hexdigest()}),changed=forged))
reject("reordered manifest entries",make(mod=lambda d:d["entries"].reverse()))
reject("extra manifest entry field",make(mod=lambda d:d["entries"][0].update({"untrusted":True})))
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
# Actual filesystem round-trip and tampered outer wrapper, all in an isolated temporary directory.
with tempfile.TemporaryDirectory(prefix='oa-transfer-test-') as temp:
  root=pathlib.Path(temp)
  source=root/'source'; target=root/'target'; target.mkdir()
  for p,b in files.items():
    path=source/p; path.parent.mkdir(parents=True,exist_ok=True); path.write_bytes(b)
  manifest=root/'manifest.json'; manifest.write_text(json.dumps(doc),encoding='utf8')
  archive=root/'release.zip'; ns['pack'](source,manifest,archive,sha,md)
  wrapper=root/'wrapper.zip'
  with zipfile.ZipFile(wrapper,'w') as z: z.write(archive,'release.zip')
  received=root/'received.json'
  ns['unpack'](target,wrapper,received,sha,md,hashlib.sha256(wrapper.read_bytes()).hexdigest())
  checks.append(('real pack/unpack', received.read_bytes()==manifest.read_bytes() and all((target/p).read_bytes()==b for p,b in files.items())))
  rejected=root/'rejected'; rejected.mkdir()
  try: ns['unpack'](rejected,wrapper,root/'refused.json',sha,md,'0'*64)
  except ValueError: checks.append(('wrong outer digest leaves no files',not list(rejected.iterdir()) and not (root/'refused.json').exists()))
  else: checks.append(('wrong outer digest leaves no files',False))
  forged_wrapper=root/'forged-wrapper.zip'
  with zipfile.ZipFile(forged_wrapper,'w') as z:
    z.writestr('release.zip',make(mod=lambda d:d["entries"][0].update({"bytes":len(forged),"sha256":hashlib.sha256(forged).hexdigest()}),changed=forged))
  untouched=root/'untouched'; untouched.mkdir()
  try: ns['unpack'](untouched,forged_wrapper,root/'forged.json',sha,md,hashlib.sha256(forged_wrapper.read_bytes()).hexdigest())
  except ValueError: checks.append(('forged manifest digest leaves no files',not list(untouched.iterdir()) and not (root/'forged.json').exists()))
  else: checks.append(('forged manifest digest leaves no files',False))
print(json.dumps(checks))
assert all(v for _,v in checks)
