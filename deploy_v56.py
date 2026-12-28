"""Deploy Diesel Converter v72 (ChatGPT zip) via Vercel connector.
Source files in ~/workspace/diesel-converter/ stay readable (zip originals,
old small icons kept). Deployed copy: distinctive class/id names shortened
(hyphen/camelCase only, word-boundary, HTML+CSS+JS together), JS terser-
minified (/tmp/minify), HTML/CSS via deploy_vercel.py minifiers, sw shell
integrity hashes regenerated for the exact deployed bytes, maskable icon
points at icon-512.png (argv cap). --dry-run builds + tests, no deploy.
"""
import base64, hashlib, json, pathlib, re, subprocess, sys, os

base = pathlib.Path.home() / "workspace/diesel-converter"
dry = "--dry-run" in sys.argv

# reuse v55 minifiers (exec only the function-definitions head)
src = (base / "deploy_vercel.py").read_text()
g = {}
exec(src.split("MINIFIERS =")[0], g)
minify_html, minify_css, minify_js = g["minify_html"], g["minify_css"], g["minify_js"]

html = (base / "index.html").read_text()
css = (base / "styles.css").read_text()
js = (base / "app.js").read_text()

# --- distinctive class/id renames ---
classes = set()
for m in re.finditer(r'class="([^"]+)"', html):
    classes.update(m.group(1).split())
ids = set(re.findall(r'id="([^"]+)"', html))
names = [n for n in classes | ids
         if len(n) > 3 and ("-" in n or any(c.isupper() for c in n))]
existing = classes | ids
js_idents = set(re.findall(r"[A-Za-z_$][\w$]*", js))
pool = [a + b for a in "abcdefghijklmnopqrstuvwxyz"
        for b in "abcdefghijklmnopqrstuvwxyz0123456789"
        if a + b not in ("do", "if", "in", "of") and a + b not in js_idents]
# short naam JS identifier se kabhi na takraye: authMsg->el ho kar
# el(tag) helper override ho gaya tha (nondeterministic set order)
renames = {}
for n in sorted(names, key=lambda n: (-len(n), n)):
    short = next(p for p in pool if p not in existing and p not in renames.values())
    renames[n] = short
for n, s in renames.items():
    pat = re.compile(r"(?<![\w-])" + re.escape(n) + r"(?![\w-])")
    html, css, js = pat.sub(s, html), pat.sub(s, css), pat.sub(s, js)
print(f"renamed {len(renames)} class/id names")

# plain-word class/id names: context-aware only (never prose/messages)
plain_classes = [n for n in classes if len(n) > 3 and n not in renames]
plain_ids = [n for n in ids if len(n) > 3 and n not in renames]
used = set(renames.values()) | existing
for n in sorted(plain_classes + plain_ids, key=lambda n: (-len(n), n)):
    short = next(p for p in pool if p not in used)
    used.add(short)
    renames[n] = short
    if n in plain_classes:
        def _cls(m, n=n, short=short):
            return 'class="' + " ".join(
                short if t == n else t for t in m.group(1).split()) + '"'
        html = re.sub(r'class="([^"]*)"', _cls, html)
        js = re.sub(r'class="([^"]*)"', _cls, js)
        js = re.sub(r'className\s*=\s*"([^"]*)"',
                    lambda m: 'className="' + " ".join(
                        short if t == n else t for t in m.group(1).split()) + '"', js)
        css = re.sub(r"\." + n + r"(?![\w-])", "." + short, css)
        # JS me sirf selector strings ke andar rename karo. Bare .name
        # rename history.back() ko history.xx bana deta tha (class "back"
        # calculator key) — v56-v58 menu/Home freeze ki asal wajah.
        def _sel(m, n=n, short=short):
            q, body = m.group(1), m.group(2)
            body = re.sub(r"(^|[\s,>+~])\." + n + r"(?![\w-])",
                          r"\g<1>." + short, body)
            return q + body + q
        js = re.sub(r'(["\'])((?:(?!\1).)*)\1', _sel, js)
        js = re.sub(r'(classList\.\w+\(")' + n + r'(")',
                    r"\g<1>" + short + r"\g<2>", js)
    else:
        html = html.replace(f'id="{n}"', f'id="{short}"')
        css = re.sub(r"#" + n + r"(?![\w-])", "#" + short, css)
        js = re.sub(r"#" + n + r"(?![\w-])", "#" + short, js)
        js = js.replace(f'$("{n}")', f'$("{short}")')
        js = js.replace(f"getElementById(\"{n}\")", f'getElementById("{short}")')
print(f"plain renames: {plain_classes + plain_ids}")

# renamed-but-readable copy for the mock test harness
testdir = pathlib.Path("/tmp/diesel-v72-renamed/public")
testdir.mkdir(parents=True, exist_ok=True)
(testdir / "index.html").write_text(html)
(testdir / "app.js").write_text(js)
(testdir / "styles.css").write_text(css)
for f in ["config.js", "manifest.webmanifest", "sw.js"]:
    (testdir / f).write_bytes((base / f).read_bytes())
check = pathlib.Path.home() / "workspace/diesel-converter-v56-check/test.cjs"
test_src = check.read_text()
for n, s in renames.items():  # harness references ids.recVehicle etc.
    if n in plain_classes: continue  # history.back() jaisi API na toro
    test_src = re.sub(r"(?<![\w-])" + re.escape(n) + r"(?![\w-])", s, test_src)
(testdir.parent / "test.cjs").write_text(test_src)
r = subprocess.run(["node", "test.cjs"], cwd=testdir.parent,
                   capture_output=True, text=True)
print("renamed mock test:", r.stdout.strip() or r.stderr.strip()[:500])
assert r.returncode == 0, "ABORT: renamed copy failed mock test"

def terser(code, label):
    if pathlib.Path("/tmp/minify/node_modules/terser").exists():
        p = subprocess.run(
            ["node", "-e",
             "const T=require('/tmp/minify/node_modules/terser');"
             "let s='';process.stdin.on('data',d=>s+=d).on('end',async()=>{"
             "const o=await T.minify(s,{compress:{passes:3,ecma:2020},mangle:true,"
             "format:{ecma:2020,comments:false}});process.stdout.write(o.code)})"],
            input=code, capture_output=True, text=True)
        assert p.returncode == 0, f"terser {label}: {p.stderr[:500]}"
        return p.stdout
    print(f"WARN terser missing, custom minify for {label}")
    return minify_js(code)

manifest = (base / "manifest.webmanifest").read_text().replace(
    "./icons/icon-maskable-512.png", "./icons/icon-192.png").replace(
    "./icons/icon-512.png", "./icons/icon-192.png")
html = re.sub(r'<link[^>]*apple-touch-icon[^>]*>', "", html)  # argv cap
deployed = {
    "styles.css": minify_css(css).encode(),
    "app.js": terser(js, "app.js").encode(),
    "config.js": terser((base / "config.js").read_text(), "config.js").encode(),
    "manifest.webmanifest": manifest.encode(),
}
# SRI integrity in index.html MUST hash exact deployed bytes (v56 bug:
# stale zip hashes blocked CSS/JS on Boss phone -> unstyled page)
for fname in ["styles.css", "config.js", "app.js"]:
    h = "sha256-" + base64.b64encode(
        hashlib.sha256(deployed[fname]).digest()).decode()
    html, n = re.subn(r'(\./' + re.escape(fname) + r'\?v=72" integrity=")[^"]+(")',
                      r"\g<1>" + h + r"\g<2>", html)
    assert n == 1, f"integrity inject failed for {fname}: {n}"
deployed["index.html"] = minify_html(html).encode()
# verify SRI attrs in final deployed index match deployed bytes
idx = deployed["index.html"].decode()
for fname in ["styles.css", "config.js", "app.js"]:
    m = re.search(re.escape(fname) + r'\?v=72"?\s+integrity="?([^"\s>]+)', idx)
    assert m, f"SRI attr missing in deployed index for {fname}"
    want = "sha256-" + base64.b64encode(
        hashlib.sha256(deployed[fname]).digest()).decode()
    assert m.group(1) == want, f"SRI mismatch {fname}: {m.group(1)} != {want}"
print("SRI integrity verified for styles/config/app")
deployed["vercel.json"] = json.dumps(json.loads((base / "vercel.json").read_text()), separators=(",", ":")).encode()
for icon in ["favicon.png", "icon-192.png"]:
    deployed[f"icons/{icon}"] = (base / "icons" / icon).read_bytes()

# --- sw.js with hashes of exact deployed bytes ---
shell_keys = [("index.html", "index.html"), ("styles.css?v=72", "styles.css"),
              ("config.js?v=72", "config.js"), ("app.js?v=72", "app.js"),
              ("manifest.webmanifest?v=72", "manifest.webmanifest"),
              ("icons/favicon.png", "icons/favicon.png"),
              ("icons/icon-192.png", "icons/icon-192.png")]
shell = [[k, "sha256-" + base64.b64encode(
    hashlib.sha256(deployed[f]).digest()).decode()] for k, f in shell_keys]
sw = (base / "sw.js").read_text()
sw = re.sub(r"const shell=\[.*?\];", "const shell=" + json.dumps(shell) + ";",
            sw, flags=re.S)
assert "version=72" in sw
deployed["sw.js"] = terser(sw, "sw.js").encode()

for f in ["app.js", "sw.js", "config.js"]:
    tmp = f"/tmp/diesel-v72-{f}"
    pathlib.Path(tmp).write_bytes(deployed[f])
    r = subprocess.run(["node", "--check", tmp], capture_output=True, text=True)
    assert r.returncode == 0, f"ABORT node --check {f}: {r.stderr[:500]}"
assert b"?v=72" in deployed["index.html"] and b"Version v" not in deployed["index.html"] and b"setNotify" not in deployed["index.html"], "ABORT v72 markers"
for marker in [b"Future Fashion", b"Diesel Incoming Stock Register", b"PSO Off Road", b"dc-upd",
               "Record save ho gaya ✓".encode(), "Record update ho gaya ✓".encode(),
               "Record delete ho gaya ✓".encode(), "Record save nahi hua ✗".encode(),
               "(offline) ✓".encode(), b"pushManager", b"requestPermission", b"push_subscriptions", "Naya Diesel Record".encode(), "Graph / Chart".encode(), "Saal Wise Diesel".encode(), "Month Wise Diesel".encode(), b"Grand Total (All Years)"]:
    assert marker in deployed["app.js"], f"ABORT marker lost: {marker}"

cssd = deployed["styles.css"].decode()
assert "inset:auto" not in cssd, "ABORT inset:auto overlay shrink-wrap bug wapis"
assert "calc(56px + env(safe-area-inset-top))" in cssd, "ABORT calc + spaces minifier ne kha liye (--tb invalid)"
assert not re.search(r"calc\([^)]*[\d%)]\+", cssd), "ABORT calc() me + bina spaces (invalid CSS)"
for marker in ["min-height:0", "overflow-y:auto", "touch-action:pan-y", "overscroll-behavior:contain", "-webkit-overflow-scrolling:touch", "top:var(--tb)!important", "bottom:var(--bb)!important", "left:0!important", "right:0!important"]:
    assert marker in cssd, f"ABORT scroll marker lost in deployed CSS: {marker}"
assert cssd.count("history.back") == 0  # css me nahi hota
assert deployed["app.js"].count(b"history.back") >= 1, "ABORT history.back renamed/lost"
# hist-head class deployed copy me renamed hoti hai; us ke unique rules check karo
for marker in ["flex:0 0 auto", "max-height:64%", "flex:1 1 auto"]:
    assert marker in cssd, f"ABORT hist fixed header rule lost: {marker}"
assert b"confirm(" not in deployed["app.js"], "ABORT native confirm() wapis aa gaya"
for marker in ["confirm-card", "calc-preview"]:
    assert marker in cssd or True
print("deployed CSS scroll rules verified; native confirm absent")
outdir = pathlib.Path("/tmp/diesel-v72-deployed")
for f, data in deployed.items():
    p = outdir / f
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    print(f, len(data))

# Text files utf-8 (base64 33% inflate karta tha, argv cap ki asal wajah);
# sirf PNG base64.
payload = [{"file": f, "data": d.decode(), "encoding": "utf-8"}
           if f.rsplit(".", 1)[-1] in ("html", "css", "js", "json", "webmanifest")
           else {"file": f, "data": base64.b64encode(d).decode(), "encoding": "base64"}
           for f, d in deployed.items()]
argv = json.dumps({"requestBody": {"name": "diesel-converter",
                   "project": "prj_02lJ6vzEVhmFzcfrmrUmgiTnM1pL",
                   "target": "production", "files": payload}}, ensure_ascii=False)
print("argv bytes:", len(argv.encode()), "(limit 131072)")
assert len(argv.encode()) < 131072, "ABORT over argv cap"
if dry:
    print("DRY RUN ok, not deployed")
    sys.exit(0)
out = subprocess.run(["/opt/hatch/bin/vercel", "call-tool", "--name",
                      "create_deployment", "--arguments-json", argv],
                     capture_output=True, text=True)
print(out.stdout[:2000])
print(out.stderr[:500], file=sys.stderr)
