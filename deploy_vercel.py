"""Redeploy diesel-converter to Vercel from ~/workspace/diesel-converter/.
Usage: python3 ~/workspace/diesel-converter/deploy_vercel.py
Builds the create_deployment requestBody (11 files, base64) and calls
/opt/hatch/bin/vercel call-tool. Prints the new deployment id.
WHY MINIFY: the whole payload travels as ONE --arguments-json argv string,
and Linux caps a single argv at 131072 bytes (MAX_ARG_STRLEN). The raw files
crossed that cap once app.js grew past ~65KB, failing with
"OSError: [Errno 7] Argument list too long". So app.js/styles.css/index.html
are minified ONLY for the deployed copy (workspace files stay readable):
JS comments stripped (quote-aware, so http:// inside strings survives),
leading/trailing whitespace + blank lines dropped, CSS comments stripped and
whitespace around {}:;, collapsed with newlines dropped (safe: no content:
strings, no url(), calc() spaces untouched), HTML comments stripped and
per-line indentation dropped (safe: no <pre>/<textarea>, and a bare newline
renders the same single space as newline+indent). The minified app.js must pass node --check and keep
its key markers, or the deploy aborts before anything is sent."""
import base64, json, pathlib, re, subprocess, sys, tempfile, os
base = pathlib.Path.home() / "workspace/diesel-converter"

def minify_js(text):
    # v3 (2026-11-07, offline build): block comments strip + per-line
    # // strip + per-line whitespace collapse + safe line-join.
    # Whitespace work is PER LINE on purpose: a regex literal holding a
    # quote (/" in csvCell) fools quote tracking into a phantom string,
    # and a global pass let that phantom swallow ~48KB uncollapsed; per
    # line it can only affect its own line (a couple of kept spaces). A
    # space is dropped unless it separates ident/ident, ident/digit
    # (return 5, case 1) or digit/'.' (5 .toString). Lines join when the
    # previous line ends with ; { } , : ( and the next does not start
    # with ( or [ (call/index continuation), or the next starts with '.'.
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    ident = set('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$')
    def collapse_line(ln):
        out, i, q = [], 0, None
        n = len(ln)
        while i < n:
            ch = ln[i]
            if q:
                out.append(ch)
                if ch == '\\' and i + 1 < n:
                    out.append(ln[i + 1]); i += 2; continue
                if ch == q: q = None
                i += 1; continue
            if ch in '"\'`':
                q = ch; out.append(ch); i += 1; continue
            if ch == '/' and i + 1 < n and ln[i + 1] == '/':
                break
            if ch in ' \t':
                j = i
                while j < n and ln[j] in ' \t': j += 1
                nxt = ln[j] if j < n else ''
                prv = out[-1] if out else ''
                if prv and nxt:
                    if prv in ident and nxt in ident: out.append(' ')
                    elif prv in ident and nxt.isdigit(): out.append(' ')
                    elif prv.isdigit() and nxt == '.': out.append(' ')
                i = j; continue
            out.append(ch); i += 1
        return ''.join(out).strip()
    lines = []
    for ln in text.split('\n'):
        c = collapse_line(ln)
        if c: lines.append(c)
    joined = []
    def _joinable(prev, ln):
        # v26 extension: extra SAFE line joins (saves ~110 bytes on app.js).
        # Join when the next line starts with an operator/closer (the
        # expression continues) or prev ends with an operator. NEVER join
        # after return/throw/break/continue/yield (ASI restricted
        # productions — `return` + `-3` would change meaning) and never
        # when the next line starts with ( or [ (call/index ambiguity).
        if not prev:
            return False
        if ln.startswith('.'):
            return True
        if prev[-1] in ';{},:(' and not ln.startswith(('(', '[')):
            return True
        if ln[0] in '+-*/%&|^?:,;)]}':
            if re.search(r'\b(return|throw|break|continue|yield)\s*$', prev):
                return False
            return True
        if prev[-1] in '+-*/%&|^?:,([{':
            return True
        if prev[-1] == '}' and (ln.startswith('else') or ln.startswith('catch') or
                                ln.startswith('finally') or ln.startswith('while')):
            return True
        return False
    for ln in lines:
        if joined and _joinable(joined[-1], ln):
            joined[-1] += ln
            continue
        joined.append(ln)
    return _rename_ids(_arrow_tight(_arrows(_short_bools(_strip_semi_brace('\n'.join(joined))))))

def _strip_semi_brace(text):
    # v29: drop ';' directly before '}' — an empty statement there is
    # always redundant in JS (never changes meaning: '}' ends the
    # statement context; for(;;) headers are untouched, they end in ')').
    # Quote-aware scan (", ', ` with escapes). Safe for THIS codebase:
    # no string or regex literal in app.js/sw.js contains the two chars
    # ';}' (verified: grep ';}' on readable source = 0, no multi-line
    # strings), so a scan desync (e.g. a '"' inside a regex like /"/)
    # can only SKIP a saving, never corrupt a literal. Saves ~350B.
    out = []
    i, n, q = 0, len(text), None
    while i < n:
        ch = text[i]
        if q:
            out.append(ch)
            if ch == '\\' and i + 1 < n:
                out.append(text[i + 1]); i += 2; continue
            if ch == q: q = None
            i += 1; continue
        if ch in '"\'`':
            q = ch; out.append(ch); i += 1; continue
        if ch == ';' and i + 1 < n and text[i + 1] == '}':
            i += 1; continue
        out.append(ch); i += 1
    return ''.join(out)

def _short_bools(text):
    # v32: true -> !0, false -> !1 OUTSIDE strings only (quote-aware
    # scan, same pattern as _strip_semi_brace). Property access
    # (.true) kabhi nahi badalta. Saves ~300B on app.js.
    out, i, q = [], 0, None
    while i < len(text):
        ch = text[i]
        if q:
            out.append(ch)
            if ch == '\\' and i + 1 < len(text):
                out.append(text[i + 1]); i += 2; continue
            if ch == q: q = None
            i += 1; continue
        if ch in '"\'`':
            q = ch; out.append(ch); i += 1; continue
        m = re.match(r'(true|false|undefined)\b', text[i:])  # v35
        if m and (not out or out[-1] not in '.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$'):
            out.append({'true':'!0','false':'!1'}.get(m.group(1),'void 0'))
            i += len(m.group(1)); continue
        out.append(ch); i += 1
    return ''.join(out)

def _arrows(text):
    # v35: anonymous function (a) { -> (a)=>{ OUTSIDE strings only.
    # Safe for THIS codebase (verified): no anonymous function uses
    # this/arguments, none is a constructor/generator, params are
    # plain identifiers, and no string contains "function (". Named
    # function declarations (incl. CalcError with this) untouched.
    # Saves ~7 bytes x ~138 callbacks.
    out, i, q = [], 0, None
    while i < len(text):
        ch = text[i]
        if q:
            out.append(ch)
            if ch == '\\' and i + 1 < len(text):
                out.append(text[i + 1]); i += 2; continue
            if ch == q: q = None
            i += 1; continue
        if ch in '"\'`':
            q = ch; out.append(ch); i += 1; continue
        m = re.match(r'function\s*\(([\w$,\s]*)\)\s*\{', text[i:])
        if m and (not out or out[-1] not in '.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$'):
            out.append('(' + m.group(1).strip() + ')=>{')
            i += len(m.group(0)); continue
        out.append(ch); i += 1
    return ''.join(out)

def _arrow_tight(text):
    # v38: (r)=> -> r=> aur =>{return X} -> =>X (X me ;{} na ho) OUTSIDE
    # strings only (quote-aware scan, _arrows wala pattern). (ident)=>
    # sirf arrow params hi ho sakta hai (call ke baad => invalid hai),
    # aur single-return body expression-body ke barabar hai jab X me
    # koi statement/brace na ho. Saves ~250B on app.js.
    out, i, q = [], 0, None
    while i < len(text):
        ch = text[i]
        if q:
            out.append(ch)
            if ch == '\\' and i + 1 < len(text):
                out.append(text[i + 1]); i += 2; continue
            if ch == q: q = None
            i += 1; continue
        if ch in '"\'`':
            q = ch; out.append(ch); i += 1; continue
        m = re.match(r'\(([A-Za-z_$][\w$]*)\)=>', text[i:])
        if m:
            out.append(m.group(1) + '=>')
            i += len(m.group(0)); continue
        m = re.match(r'=>\{return ([^{}();]+)\}', text[i:])
        if m:
            out.append('=>' + m.group(1))
            i += len(m.group(0)); continue
        out.append(ch); i += 1
    return ''.join(out)

_RENAMES = {
    # v38: internal-only identifiers (kabhi property/key/string nahi —
    # grep verify), deployed copy me short naam. Source readable rehta.
    "authSession": "z1", "calcRender": "z3", "renderRecList": "z2",
    "calcExpr": "z0", "recOutbox": "z9", "recConfigured": "zu",
    "serverRecords": "zq", "renderPickers": "z4",
    "calcPress": "za", "fmtCsvNum": "zb", "CalcError": "z5",
    # v44: calculator identifiers (string/property kabhi nahi — grep
    # verify; "calcOverlay" ID string scan me skip hoti hai).
    "evaluateExpression": "y0", "calcAngle": "zx",
    "calcMemory": "yh", "calcOverlay": "zi",
    "calcPreviewEl": "zo", "calcHistoryEl": "vd",
    "calcLastResult": "x1",
    # v44 space: aur internal identifiers (grep verify: property/string/
    # key kabhi nahi; recOverlay ID string scan me skip).
    "renderAuth": "z8", "parseUnary": "w5", "localISODate": "zy",
    "recOverlay": "ze", "recSelectedMonth": "zd",
    "editingRecordId": "z7", "authSaveSession": "zh",
    "cancelEdit": "zf", "fmtDensity": "zk", "emptyCell": "zl",
    "mergeCell": "mCell", "recFilter": "zj",
    "updateOfflineBadge": "y1", "applyOutboxToList": "zn",
    "recShown": "z6", "sheetRows": "zc",
    "renderConverters": "zr", "allRecords": "yi",
    "recSelectedWeek": "zt", "recSelectedYear": "zs",
    "saveOutbox": "y8", "authKeep": "zm", "calcHistory": "zg",
    # v45 space: aur internal identifiers (grep verify property/key/
    # exact-string kabhi nahi; ID-string walay naam chhode gaye).
    "existing": "y2", "selected": "yj", "session": "y7",
    "options": "yb", "refresh": "y9", "loggedIn": "x0",
    "calcInv": "zp", "parseISODate": "yo", "lastFirstResult": "lFR",
    "maybeAutoReload": "vt", "authHasRealName": "yu",
    "renderPickerList": "vq", "closePreview": "cPv",
    "loadRecords": "yp", "recSyncTimer": "vr", "syncRecords": "zz",
    "checkUpdate": "ys", "parseExpression": "w7",
    "sampleLitresEl": "x8", "applySample": "wm",
    "flushOutbox": "wd", "angleMode": "yv", "firstMode": "yq",
    "directEl": "dEl", "authName": "yt", "preview": "yk",
    "tokens": "y5", "server": "yl", "stored": "yz",
    "values": "x4", "nameEl": "wn", "numCell": "yc",
    "delBtn": "yg", "cached": "cac", "totals": "vm",
    "backoff": "bkf", "recApi": "ym", "canEdit": "cEd",
    "actions": "act", "editBtn": "yr", "pvHero": "w3",
    "pvRows": "w2", "fmtResult": "wc", "parseTerm": "w6",
    "sumTotals": "x7", "bordersXml": "wh", "bulkBoxEl": "wg",
    "outboxBusy": "w9", "isOwnRecord": "wa", "authCall": "wk",
    "authBusy": "wl", "authRefresh": "wj", "recSyncBusy": "rSB",
    "fmtDateShort": "fDS", "swHadController": "x6",
    "swUpdatePending": "x5", "addDaysISO": "aDI",
    "weekStartISO": "wSI", "MONTH_NAMES": "M_N", "MONTH_SHORT": "M_S",
    "formulaCell": "v8", "presetChipsEl": "v5",
    "syncDensityDisplays": "sDD", "applyDirect": "vj",
    "copyText": "vc", "kgToLitres": "kTL", "startISO": "wv",
    "titleRow": "ws", "pvRecord": "zv", "pvCanvas": "pCan",
    "pvBlob": "v4", "pvText": "v3", "pvFileName": "pFN",
    "isNum": "zw", "eatOp": "y4", "toNum": "y6", "found": "wb",
    "pages": "w8", "chunk": "wo", "edOrig": "yd", "pvNote": "yn",
    "titleH": "vn", "colsXml": "wf", "xfsXml": "x3",
    "sampleKgEl": "w1", "trySendOp": "tSO", "earliest": "ear",
    "densRaw": "we", "isEdit": "iEd", "fallbackCopy": "v9",
    "calcExprEl": "ve", "recCustomFrom": "rCF", "recCustomTo": "rCT",
    "recQuery": "v0", "REC_CACHE_KEY": "RCK", "REC_OUTBOX_KEY": "ROK",
    "storeJSON": "sJS", "readJSON": "rJS", "saveRecCache": "sRC",
    "queueOp": "qOp", "isAdmin": "v6", "displaySavedBy": "dSB",
    "authStamp": "vh", "authDone": "vi", "distinctSorted": "va",
    "curYear": "cYr", "yearRange": "wp", "selMonthNum": "sMN",
    "selMonthYear": "sMY", "openPreview": "oPv",
    "fetchRecordsRows": "fRR", "recordsSignature": "wz",
    "stopRecordSync": "sRS", "tempRaw": "wt", "hasLitres": "v7",
    "swReloaded": "swR", "start": "vo", "edAdm": "yf",
    "parts": "w4", "token": "yx", "today": "tdy", "weeks": "vl",
    "total": "yw", "groups": "grp", "byName": "vg",
    "vehicle": "veh", "driver": "drv", "hasKg": "hKg",
    "content": "con", "bytes": "vf", "resolveDensity": "rDen",
    "prevDensity": "pDen", "litresToKg": "lTK", "tokenize": "tkz",
    "makeParser": "mPar", "parsePower": "pPow", "parsePostfix": "pPfx",
    "parsePrimary": "pPri", "invTrig": "iTri", "weekBounds": "wBnd",
    "weekLabel": "wLab", "endISO": "eIso", "filterRecords": "fRec",
    "prefix": "pfx", "searchRecords": "sSea", "needle": "nee",
    "xlsxDateSerial": "xDS", "xlsxTimeFrac": "xTF", "escXml": "eXml",
    "formula": "frm", "sheetXml": "wx", "bSides": "bSid",
    "bNames": "bNms", "xfSpec": "xfS", "stylesXml": "wu",
    "workbookXml": "wq", "workbookRels": "wr", "rootRels": "wy",
    "contentTypes": "cTyp", "coreXml": "vb", "appXml": "vk",
    "bulkKgEl": "bKEl", "bulkFormulaEl": "bFEl", "firstInputEl": "fIEl",
    "carried": "car", "calcCurrentValue": "cCV", "calcNegate": "cNeg",
    "newClientId": "nCId", "loadRecCache": "lRC", "authAdopt": "aAdo",
    "fromBoot": "fBot", "authValidate": "aVal", "labelFn": "lFn",
    "onPick": "oPik", "allMonths": "aMon", "updatePickerVisibility": "uPV",
    "filtered": "flt", "oneName": "oNam", "startEdit": "ww",
    "deleteRecord": "dRec", "startRecordSync": "sRSy",
    "tempVal": "tVal", "densVal": "dVal", "fmtTime12": "fT12",
    "isLast": "iLst", "pageNo": "pNo", "pageTotal": "pTot",
    "xrefPos": "xPos", "swOverlayOpen": "swOO", "calcHistSave": "cHS",
    "calcError": "x2",
    # v46 space: internal-only (grep verify key/prop/shorthand nahi).
    "recMsg": "q0", "totalRow": "q1", "strCell": "q2", "records": "q3", "authMsg": "q4", "fmt2": "q5", "closeRecords": "q6", "closeCalc": "q7", "colX": "q8", "rowH": "q9", "done": "qa", "base": "qb", "size": "qc", "item": "qd", "rect": "qe", "meta": "qf", "colW": "qg", "openRecords": "qh", "customFrom": "qi", "hdrH": "qj", "cols": "qk", "gmap": "ql", "openCalc": "qm", "customTo": "qn", "secondInputVal": "qo", "firstInputVal": "qp", "sortRowsAsc": "qq",
    # v49 space: rename targets 2-char + naye internal naam.
    "list": "w0", "widths": "zq2", "force": "zq3", "chips": "zq4", "parser": "zq5", "show": "vp", "peek": "vs", "maxW": "zq8", "hero": "zq9", "blob": "zqa", "navPush": "zqb", "navClose": "zqc", "closeCalcRaw": "zqd", "closePreviewRaw": "zqe", "closeRecordsRaw": "zqf",
    # v50 internal-only nav naam.
    "showPage": "zqg", "setPage": "zqh", "curPage": "zqi", "closeSet": "zqj", "prepRecords": "zqk", "prepDone": "zql", "navAuthTap": "zqm", "doLogout": "zqn", "openLogin": "zqo", "loginFrom": "zqp", "pvDownload": "zqq",
}
def _rename_ids(text):
    out, i, q = [], 0, None
    while i < len(text):
        ch = text[i]
        if q:
            out.append(ch)
            if ch == '\\' and i + 1 < len(text):
                out.append(text[i + 1]); i += 2; continue
            if ch == q: q = None
            i += 1; continue
        if ch in '"\'`':
            q = ch; out.append(ch); i += 1; continue
        m = re.match(r'[A-Za-z_$][\w$]*', text[i:])
        if m:
            name = m.group(0)
            prev = out[-1][-1] if out and out[-1] else ''
            out.append(_RENAMES.get(name, name) if prev != '.' else name)
            i += len(name); continue
        out.append(ch); i += 1
    return ''.join(out)

def minify_css(text):
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    text = re.sub(r'\s*([{}:;,])\s*', r'\1', text)
    # v29: 0px -> 0, 0.5 -> .5, #ffffff -> #fff (all valid CSS; no
    # content: strings in this file, no 0px inside any string).
    text = re.sub(r'\b0px\b', '0', text)
    text = re.sub(r'\b0\.', '.', text)
    text = re.sub(r'#ffffff(?![0-9a-f])', '#fff', text, flags=re.I)  # v35: 8-digit alpha hex bachao
    text = re.sub(r'#000000(?![0-9a-f])', '#000', text, flags=re.I)  # v45
    # v33: rgba()/rgb() -> hex (same color, shorter); #aabbcc -> #abc;
    # linear-gradient(180deg, is the default direction. No content:
    # strings in this file, so these rewrites cannot hit text.
    def _rgba(m):
        r, g, b = (int(m.group(i)) for i in (1, 2, 3))
        a = round(float(m.group(4)) * 255) if m.group(4) else 255
        return "#%02x%02x%02x" % (r, g, b) + ("" if a == 255 else "%02x" % a)
    text = re.sub(r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)', _rgba, text)
    text = re.sub(r'#([0-9a-f])\1([0-9a-f])\2([0-9a-f])\3\b', r'#\1\2\3', text, flags=re.I)
    text = text.replace('linear-gradient(180deg,', 'linear-gradient(')
    text = text.replace('999px', '99px')  # v34: pill radius, same look
    # v62: '+' ke aas-paas spaces calc() mein LAZMI hain —
    # calc(56px+env(...)) invalid hai, --tb/--bb toot jate thay aur
    # deployed copy mein bars/overlay positioning gir jati thi.
    # Sirf > aur ~ combinators ke spaces hatao, + kabhi nahi.
    text = re.sub(r'\s*([>~])\s*', r'\1', text)
    text = text.replace('@media (', '@media(').replace(' !important', '!important')
    text = ''.join(l.strip() for l in text.split('\n') if l.strip())
    # v32: aakhri declaration ka ; bhi fazool hai (koi content: string
    # nahi is file me, is liye ;} sirf rule-end hi ho sakta hai).
    return text.replace(';}', '}')

def minify_html(text):
    text = re.sub(r'<!--.*?-->', '', text, flags=re.S)
    lines = [l.strip() for l in text.split('\n') if l.strip()]
    # Join element-per-line markup (prev ends '>', next starts '<') —
    # a bare newline between tags renders as one space, same as nothing
    # when both neighbours are tags.
    joined = []
    for ln in lines:
        if joined and joined[-1].endswith('>') and ln.startswith('<'):
            joined[-1] += ln
        else:
            joined.append(ln)
    text = '\n'.join(joined)
    # v38: </p> band karna optional hai jab agla element block ho ya
    # parent band ho raha ho (HTML parser khud band kar deta hai, DOM
    # bilkul wahi). Inline agla element (<a>/<button>) ho to </p>
    # lazmi rehta hai — is liye sirf block/closing lookahead.
    text = re.sub(r'</p>(?=</(?:div|section|form)>|<(?:div|section|form|p|h[1-6])[\s>])', '', text)
    # v32: simple attribute values ke quotes hatao (value me space,
    # quote, =, <, > ya backtick ho to quotes rehte hain — unquoted
    # attribute value ke liye yehi HTML rule hai). Saves ~1KB.
    # NOTE: value ke foran baad /> ho to quotes LAZMI rehte hain —
    # unquoted value me / value ka hissa ban jata hai (SVG path
    # fill=currentColor/> toot jata hai, v32 harness ne pakda).
    return re.sub(r'([\w-]+)="([^"\s\'=<>`]+)"(\s*/?>|\s)',
                  lambda m: m.group(0) if '/' in m.group(3)
                  else m.group(1) + '=' + m.group(2) + m.group(3), text)


# v54 space: class naam deployed copy me short (HTML/CSS/JS teeno par
# ek hi rename, word-boundary — source readable rehta hai).
_CLASS_RENAMES = {"field-label":"fl","chip-active":"ca","custom-dates":"cd",
"form-msg":"fm","form-grid":"fg","rec-item":"ri","input-wrap":"iw",
"save-btn":"sb","calc-history":"ch","bnav-btn":"bn","result-value":"rv",
"picker-label":"pl","auth-actions":"aa","totals-box":"tx","rec-body":"rb",
"copy-btn":"cb","rec-actions":"ra","year-grid":"yg","rec-tools":"rt",
"file-btn":"ft","result-box":"rx","picker-row":"pr","overlay":"ov",
"month-grid":"mg","calc-preview":"cp","app-footer":"af"}
def rename_classes(text):
    for a,b in _CLASS_RENAMES.items():
        text=re.sub(r'(?<![\w-])'+a+r'(?![\w-])',b,text)
    return text

MINIFIERS = {"app.js": minify_js, "sw.js": minify_js, "config.js": minify_js, "styles.css": minify_css, "index.html": minify_html}
files = ["index.html","styles.css","app.js","config.js","manifest.webmanifest","sw.js"] + sorted(str(p.relative_to(base)) for p in (base/"icons").glob("*.png"))
payload_files = []
for f in files:
    raw = (base / f).read_bytes()
    if f in MINIFIERS:
        mini = MINIFIERS[f](raw.decode('utf-8'))
        if f in ("index.html","styles.css","app.js"): mini = rename_classes(mini)
        if f == "app.js":
            with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as tf:
                tf.write(mini); tmp = tf.name
            chk = subprocess.run(["node", "--check", tmp], capture_output=True, text=True)
            os.unlink(tmp)
            if chk.returncode != 0:
                print("ABORT: minified app.js failed node --check:\n" + chk.stderr[:1000], file=sys.stderr); sys.exit(1)
            for marker in ["buildReportXlsx", "recDownload", "buildReportPDF"]:
                assert marker in mini, "ABORT: marker lost in minified app.js: " + marker
        print(f"minify {f}: {len(raw)} -> {len(mini.encode())} bytes")
        raw = mini.encode('utf-8')
    payload_files.append({"file": f, "data": base64.b64encode(raw).decode(), "encoding": "base64"})
argv_json = json.dumps({"requestBody":{"name":"diesel-converter","project":"prj_02lJ6vzEVhmFzcfrmrUmgiTnM1pL","target":"production","files":payload_files}})
print("argv bytes:", len(argv_json.encode()), "(limit 131072)")
assert len(argv_json.encode()) < 131072, "ABORT: payload still over the single-argv cap"
print("files:", len(files))
out=subprocess.run(["/opt/hatch/bin/vercel","call-tool","--name","create_deployment","--arguments-json",argv_json],capture_output=True,text=True)
print(out.stdout[:2000]); print(out.stderr[:500], file=sys.stderr)
