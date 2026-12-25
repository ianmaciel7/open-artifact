#!/usr/bin/env python3
"""Offline candidate: transfer only the release manifest and its exact allowlisted inputs."""
import hashlib, io, json, pathlib, re, stat, sys, zipfile

MAX_ARCHIVE = 128 * 1024 * 1024
MAX_FILES_BYTES = 256 * 1024 * 1024
MAX_ENTRIES = 10000
REQUIRED = {
    "package-lock.json", "deploy/cloudflare/package-lock.json",
    "deploy/cloudflare/wrangler.jsonc", "deploy/cloudflare/dist/site/worker.js",
    "deploy/cloudflare/dist/site/sheets.wasm", "deploy/cloudflare/dist/assets/_headers",
}

def digest(data):
    return hashlib.sha256(data).hexdigest()

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def allowed(path):
    return isinstance(path, str) and all(
        part not in ("", ".", "..") and not part.startswith(".")
        and re.fullmatch(r"[A-Za-z0-9_.@+ -]+", part) is not None
        for part in path.split("/")
    ) and (path in REQUIRED or path.startswith(("deploy/cloudflare/dist/site/", "deploy/cloudflare/dist/assets/")))

def safe_target(root, path):
    require(allowed(path), "unapproved path")
    here = root
    for part in path.split("/"):
        here = here / part
        require(not here.is_symlink(), "symbolic link")
    return here

def read_manifest(raw, sha, expected):
    doc = json.loads(raw)
    require(isinstance(doc, dict) and list(doc) == ["schema", "commit", "entries", "sha256"],
            "wrong manifest shape")
    require(type(doc.get("schema")) is int and doc["schema"] == 1 and doc.get("commit") == sha and doc.get("sha256") == expected,
            "wrong manifest identity")
    require(re.fullmatch(r"[0-9a-f]{40}", sha) is not None and re.fullmatch(r"[0-9a-f]{64}", expected) is not None, "bad SHA")
    entries = doc.get("entries")
    require(isinstance(entries, list) and 0 < len(entries) <= MAX_ENTRIES, "manifest count")
    files = {}
    for item in entries:
        require(isinstance(item, dict) and list(item) == ["path", "bytes", "sha256"], "wrong manifest entry shape")
        path = item.get("path")
        require(allowed(path) and path not in files, "unsafe/duplicate manifest entry")
        require(type(item.get("bytes")) is int and item["bytes"] >= 0 and isinstance(item.get("sha256"), str)
                and re.fullmatch(r"[0-9a-f]{64}", item["sha256"]) is not None, "invalid manifest entry")
        files[path] = item
    require(REQUIRED <= files.keys() and any(x.startswith("deploy/cloudflare/dist/assets/_open-artifacts/") for x in files),
            "missing required files")
    require(sum(x["bytes"] for x in files.values()) <= MAX_FILES_BYTES, "bundle exceeds byte cap")
    require(list(files) == sorted(files), "manifest paths out of order")
    # release-manifest.mjs hashes JSON.stringify({schema, commit, entries}). The validated
    # path alphabet and integer byte cap make this serialization identical to Node's.
    body = {"schema": 1, "commit": sha, "entries": entries}
    canonical = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    require(digest(canonical) == expected, "manifest content digest mismatch")
    return files

def zip_entries(archive):
    infos = archive.infolist()
    require(len(infos) <= MAX_ENTRIES + 1, "archive count")
    names = {}
    for info in infos:
        mode = info.external_attr >> 16
        require(not info.is_dir() and not info.flag_bits & 1 and stat.S_IFMT(mode) in (0, stat.S_IFREG),
                "archive directory/encrypted/special entry")
        require(info.filename not in names, "duplicate archive entry")
        names[info.filename] = info
    require(sum(i.file_size for i in infos) <= MAX_FILES_BYTES + 4*1024*1024, "expanded byte cap")
    return names

def verified_inner(data, sha, expected):
    require(len(data) <= MAX_ARCHIVE, "archive size cap")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = zip_entries(archive)
        require("manifest.json" in names and names["manifest.json"].file_size <= 4*1024*1024, "manifest missing/large")
        raw = archive.read("manifest.json")
        entries = read_manifest(raw, sha, expected)
        require(set(names) == set(entries) | {"manifest.json"}, "archive paths mismatch")
        output = {}
        for path, item in entries.items():
            require(names[path].file_size == item["bytes"], "size mismatch")
            content = archive.read(path)
            require(digest(content) == item["sha256"], "content mismatch")
            output[path] = content
        return raw, output

def pack(root, manifest, destination, sha, expected):
    raw = manifest.read_bytes()
    entries = read_manifest(raw, sha, expected)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        archive.writestr("manifest.json", raw)
        for path, item in entries.items():
            data = safe_target(root, path).read_bytes()
            require(len(data) == item["bytes"] and digest(data) == item["sha256"], "input changed")
            archive.writestr(path, data)
    data = buffer.getvalue()
    verified_inner(data, sha, expected)
    with destination.open("xb") as out:
        out.write(data)

def unpack(root, wrapper, manifest, sha, expected, outer_digest):
    require(wrapper.stat().st_size <= MAX_ARCHIVE + 4*1024*1024, "outer archive cap")
    raw = wrapper.read_bytes()
    require(digest(raw) == outer_digest, "outer GitHub artifact digest mismatch")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        names = zip_entries(archive)
        require(set(names) == {"release.zip"} and names["release.zip"].file_size <= MAX_ARCHIVE, "unexpected wrapper")
        data = archive.read("release.zip")
    raw_manifest, files = verified_inner(data, sha, expected)
    # All archive bytes were verified before writing. Existing tracked input copies must agree.
    targets = [(safe_target(root, path), body) for path, body in files.items()]
    for path, body in targets:
        require(not path.exists() or (path.is_file() and path.read_bytes() == body), "existing input differs")
    for path, body in targets:
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                out.write(body)
    with manifest.open("xb") as out:
        out.write(raw_manifest)

if __name__ == "__main__":
    action, root, manifest, archive, sha, expected, *rest = sys.argv[1:]
    root, manifest, archive = map(pathlib.Path, (root, manifest, archive))
    if action == "pack" and not rest:
        pack(root, manifest, archive, sha, expected)
    elif action == "unpack" and len(rest) == 1:
        unpack(root, archive, manifest, sha, expected, rest[0])
    else:
        raise SystemExit("invalid transfer arguments")
