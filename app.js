/* Diesel Converter — application logic.
   Hand-written expression engine only; no dynamic code execution
   with no external runtime dependencies. */
(function () {
  "use strict";
  // v31: shared Supabase config — inner `var cfg` lines removed (see below).
  var cfg = window.DIESEL_CONFIG || {};
  var S = String, N = Number, P = parseFloat, PI = parseInt, M = Math; // v45: short alias (deploy size)

  /* ---------- small helpers ---------- */
  function isNum(x) { return typeof x === "number" && isFinite(x); }
  function toNum(v) {
    if (v === "" || v === null || v === undefined) return NaN;
    var n = P(v);
    return isFinite(n) ? n : NaN;
  }
  function fmt2(n) { return N(n).toFixed(2); }
  function kgPerL(d){return N(d)>10?N(d)/1000:N(d);}
  function fmtDensity(d) {
    var s = N(d).toFixed(4);
    return S(P(s));
  }
  function fmtResult(x) {
    if (x === 0) return "0";
    return S(P(N(x).toPrecision(15)));
  }

  /* ---------- density resolution (Step 1) ---------- */
  // Returns { mode, density, totalKg, warning }.
  // mode: 'sample' | 'bulk' | 'none' (warning mode khatam 2026-11-02)
  function resolveDensity(prevDensity, litres, kg) {
    if (!isNum(litres) || !isNum(kg) || litres <= 0 || kg <= 0) {
      return { mode: "none", density: prevDensity, totalKg: null, warning: false };
    }
    // Doosri value agar 1 litre ke wazan jaisi lage (0.70–1.00) to wahi
    // seedhi density hai — chahe sample 5 ho ya 50 ya 5000 (user ki
    // hidayat 2026-11-02: 5 + 0.82 aur 50 + 0.82 dono par density 0.82
    // hi aani chahiye). Total = sample litres x density. Warna (bari
    // value = pooray sample ka wazan) density = wazan / litres.
    if (kg >= 0.70 && kg <= 1.00) {
      return { mode: "bulk", density: kg, totalKg: litres * kg, warning: false };
    }
    // 832 jaisi g/L reading = 0.832 kg/L (Boss bug: 832 likhne par
    // result 8320 aa raha tha).
    if (kg >= 700 && kg <= 1000 && litres <= 10) {
      var gd = kg / 1000;
      return { mode: "bulk", density: gd, totalKg: litres * gd, warning: false };
    }
    // Koi range check nahi: choti ya bari, har reading seedhi accept hoti
    // hai — koi warning kabhi nahi aayegi (user ki hidayat 2026-11-02).
    var d = kg / litres;
    return { mode: "sample", density: d, totalKg: null, warning: false };
  }
  function litresToKg(litres, density) { return litres * density; }
  function kgToLitres(kg, density) { return kg / density; }

  /* ---------- calculator engine: tokenizer + recursive-descent parser ---------- */
  function CalcError(message) { this.message = message; }
  CalcError.prototype = Object.create(Error.prototype);

  function tokenize(src) {
    var tokens = [];
    var i = 0;
    while (i < src.length) {
      var ch = src[i];
      if (ch === " " || ch === "\t") { i += 1; continue; }
      if ((ch >= "0" && ch <= "9") || ch === ".") {
        var j = i;
        var dots = 0;
        while (j < src.length && ((src[j] >= "0" && src[j] <= "9") || src[j] === ".")) {
          if (src[j] === ".") dots += 1;
          j += 1;
        }
        if (dots > 1) throw new CalcError("Bad number");
        // Scientific notation (1e+21 / 1e-7) result chaining se aata hai;
        // 'e' constant se farq: number ke baad e + optional sign + digits.
        if ((src[j] === "e" || src[j] === "E") &&
            ((src[j+1] >= "0" && src[j+1] <= "9") ||
             ((src[j+1] === "+" || src[j+1] === "-") &&
              src[j+2] >= "0" && src[j+2] <= "9"))) {
          j += 1;
          if (src[j] === "+" || src[j] === "-") j += 1;
          while (src[j] >= "0" && src[j] <= "9") j += 1;
        }
        tokens.push({ type: "num", value: P(src.slice(i, j)) });
        i = j;
        continue;
      }
      if (ch >= "a" && ch <= "z") {
        var k = i;
        while (k < src.length && src[k] >= "a" && src[k] <= "z") k += 1;
        tokens.push({ type: "ident", value: src.slice(i, k) });
        i = k;
        continue;
      }
      if (ch === "π") { tokens.push({ type: "ident", value: "pi" }); i += 1; continue; }
      if (ch === "√") { tokens.push({ type: "ident", value: "sqrt" }); i += 1; continue; }
      if (ch === "+" || ch === "-" || ch === "−" || ch === "*" || ch === "×" ||
          ch === "/" || ch === "÷" || ch === "^" || ch === "%" ||
          ch === "!" || ch === "(" || ch === ")" || ch === "²") {
        var op = ch;
        if (op === "−") op = "-"; // v17: calculator ka − button + keyboard minus (U+2212) ASCII minus hai
        if (op === "×") op = "*";
        if (op === "÷") op = "/";
        tokens.push({ type: "op", value: op });
        i += 1;
        continue;
      }
      throw new CalcError("Bad character: " + ch);
    }
    tokens.push({ type: "end", value: null });
    return tokens;
  }

  function makeParser(tokens, angleMode) {
    var pos = 0;
    function peek() { return tokens[pos]; }
    function next() { return tokens[pos++]; }
    function isOp(v) { var t = peek(); return t.type === "op" && t.value === v; }
    function eatOp(v) { if (isOp(v)) { pos += 1; return true; } return false; }

    function parseExpression() {
      var v = parseTerm();
      while (true) {
        if (eatOp("+")) { v = v + parseTerm(); continue; }
        if (eatOp("-")) { v = v - parseTerm(); continue; }
        break;
      }
      return v;
    }
    function parseTerm() {
      var v = parseUnary();
      while (true) {
        if (eatOp("*")) { v = v * parseUnary(); continue; }
        if (eatOp("/")) {
          var div = parseUnary();
          if (div === 0) throw new CalcError("Division by zero");
          v = v / div;
          continue;
        }
        // Implicit multiplication: number, function, constant or '(' follows.
        var t = peek();
        if (t.type === "num" || t.type === "ident" ||
            (t.type === "op" && t.value === "(")) {
          v = v * parseUnary();
          continue;
        }
        break;
      }
      return v;
    }
    function parseUnary() {
      if (eatOp("-")) return -parseUnary();
      if (eatOp("+")) return parseUnary();
      return parsePower();
    }
    function parsePower() {
      var base = parsePostfix();
      if (eatOp("^")) {
        var exp = parseUnary(); // right-associative
        if (base === 0 && exp === 0) throw new CalcError("0^0 undefined hai");
        if (base === 0 && exp < 0) throw new CalcError("Division by zero");
        var r = M.pow(base, exp);
        if (!isFinite(r)) throw new CalcError("Result out of range");
        return r;
      }
      return base;
    }
    function parsePostfix() {
      var v = parsePrimary();
      while (true) {
        if (eatOp("!")) {
          if (v < 0 || M.floor(v) !== v || v > 170) {
            throw new CalcError("Factorial needs a whole number 0-170");
          }
          var f = 1;
          for (var i = 2; i <= v; i += 1) f *= i;
          v = f;
          continue;
        }
        if (eatOp("%")) { v = v / 100; continue; }
        if (eatOp("²")) { v = v * v; continue; }
        break;
      }
      return v;
    }
    function trig(name, x) {
      var rad = angleMode === "DEG" ? x * M.PI / 180 : x;
      if (name === "sin") return M.sin(rad);
      if (name === "cos") return M.cos(rad);
      // tan(90deg), tan(270deg)... undefined — bara number na dein
      var q = angleMode === "DEG" ? ((x % 180) + 180) % 180 : ((x % M.PI) + M.PI) % M.PI;
      var bad = angleMode === "DEG" ? M.abs(q - 90) < 1e-9 : M.abs(q - M.PI / 2) < 1e-12;
      if (bad) throw new CalcError("tan is angle par undefined hai");
      return M.tan(rad);
    }
    function invTrig(name, x) {
      if (name !== "atan" && (x < -1 || x > 1)) throw new CalcError("Out of range for inverse trig");
      var rad = name === "asin" ? M.asin(x)
        : name === "acos" ? M.acos(x) : M.atan(x);
      return angleMode === "DEG" ? rad * 180 / M.PI : rad;
    }
    function parsePrimary() {
      var t = next();
      if (t.type === "num") return t.value;
      if (t.type === "op" && t.value === "(") {
        var v = parseExpression();
        if (!eatOp(")")) throw new CalcError("Unclosed bracket");
        return v;
      }
      if (t.type === "ident") {
        if (t.value === "pi") return M.PI;
        if (t.value === "e") return M.E;
        var fns = ["sin", "cos", "tan", "asin", "acos", "atan", "ln", "log", "sqrt"];
        if (fns.indexOf(t.value) !== -1) {
          if (!eatOp("(")) throw new CalcError("Function needs brackets");
          var arg = parseExpression();
          if (!eatOp(")")) throw new CalcError("Unclosed bracket");
          if (t.value === "sin" || t.value === "cos" || t.value === "tan") {
            return trig(t.value, arg);
          }
          if (t.value === "asin" || t.value === "acos" || t.value === "atan") {
            return invTrig(t.value, arg);
          }
          if (t.value === "ln") {
            if (arg <= 0) throw new CalcError("ln needs a positive number");
            return M.log(arg);
          }
          if (t.value === "log") {
            if (arg <= 0) throw new CalcError("log needs a positive number");
            return M.log10(arg);
          }
          if (arg < 0) throw new CalcError("Square root of a negative number");
          return M.sqrt(arg);
        }
      }
      throw new CalcError("Unexpected input");
    }
    return {
      parse: function () {
        if (peek().type === "end") throw new CalcError("Empty expression");
        var v = parseExpression();
        if (peek().type !== "end") throw new CalcError("Unexpected input");
        if (!isFinite(v)) throw new CalcError("Result out of range");
        return v;
      }
    };
  }

  function evaluateExpression(src, angleMode) {
    var tokens = tokenize(src);
    var parser = makeParser(tokens, angleMode === "RAD" ? "RAD" : "DEG");
    return parser.parse();
  }

  /* ---------- records helpers (pure) ---------- */
  function localISODate(d) {
    var y = d.getFullYear();
    var m = S(d.getMonth() + 1);
    if (m.length < 2) m = "0" + m;
    var day = S(d.getDate());
    if (day.length < 2) day = "0" + day;
    return y + "-" + m + "-" + day;
  }
  function weekBounds(now) {
    var d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var shift = (d.getDay() + 6) % 7; // Monday = 0
    var start = new Date(d);
    start.setDate(d.getDate() - shift);
    var end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { from: localISODate(start), to: localISODate(end) };
  }
  function parseISODate(s) {
    var parts = S(s || "").split("-");
    return new Date(PI(parts[0], 10), PI(parts[1], 10) - 1, PI(parts[2], 10));
  }
  function addDaysISO(s, days) {
    var d = parseISODate(s);
    d.setDate(d.getDate() + days);
    return localISODate(d);
  }
  function weekStartISO(s) {
    var d = parseISODate(s);
    var shift = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - shift);
    return localISODate(d);
  }
  var MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  var MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function weekLabel(startISO) {
    var endISO = addDaysISO(startISO, 6);
    var a = parseISODate(startISO);
    var b = parseISODate(endISO);
    return a.getDate() + " " + MONTH_SHORT[a.getMonth()] + " – " +
      b.getDate() + " " + MONTH_SHORT[b.getMonth()] + " " + b.getFullYear();
  }
  function filterRecords(records, mode, customFrom, customTo, now, selected) {
    var from = null;
    var to = null;
    if (mode === "weekly") {
      if (selected && selected.week) {
        from = selected.week; to = addDaysISO(selected.week, 6);
      } else {
        var w = weekBounds(now || new Date());
        from = w.from; to = w.to;
      }
    } else if (mode === "monthly") {
      var prefix = (selected && selected.month) ||
        localISODate(now || new Date()).slice(0, 7);
      return records.filter(function (r) {
        return (r.record_date || "").slice(0, 7) === prefix;
      });
    } else if (mode === "yearly") {
      var year = (selected && selected.year) ||
        S((now || new Date()).getFullYear());
      return records.filter(function (r) {
        return (r.record_date || "").slice(0, 4) === year;
      });
    } else if (mode === "custom") {
      from = customFrom || null;
      to = customTo || null;
    }
    if (mode === "all" || (!from && !to)) return records.slice();
    return records.filter(function (r) {
      var d = r.record_date || "";
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
  }
  function searchRecords(records, q) {
    if (!q) return records.slice();
    var needle = S(q).toLowerCase();
    return records.filter(function (r) {
      var hay = [r.company_name, r.record_date, r.vehicle_number,
        r.receiver_name, r.saved_by_name, r.driver_name]
        .map(function (v) { return S(v || "").toLowerCase(); })
        .join(" ");
      return hay.indexOf(needle) !== -1;
    });
  }
  function sumTotals(records) {
    var litres = 0;
    var kg = 0;
    records.forEach(function (r) {
      litres += P(r.diesel_litres) || 0;
      kg += P(r.diesel_kg) || 0;
    });
    return { litres: litres, kg: kg, count: records.length };
  }
  // v66 (Boss): Graph page — kis saal / kis month kitna diesel aya.
  function graphData(records) {
    var byYear = {}, years = [], total = { litres: 0, kg: 0, count: 0 };
    (records || []).forEach(function (r) {
      var d = S(r.record_date || "");
      if (!/^\d{4}-\d{2}/.test(d)) return;
      var y = d.slice(0, 4), m = PI(d.slice(5, 7), 10) - 1;
      if (m < 0 || m > 11) return;
      if (!byYear[y]) {
        byYear[y] = { year: y, litres: 0, kg: 0, count: 0, months: [] };
        for (var i = 0; i < 12; i++) byYear[y].months.push({ litres: 0, kg: 0, count: 0 });
        years.push(byYear[y]);
      }
      var L = P(r.diesel_litres) || 0, K = P(r.diesel_kg) || 0;
      byYear[y].litres += L; byYear[y].kg += K; byYear[y].count += 1;
      byYear[y].months[m].litres += L; byYear[y].months[m].kg += K;
      byYear[y].months[m].count += 1;
      total.litres += L; total.kg += K; total.count += 1;
    });
    years.sort(function (a, b) { return a.year < b.year ? -1 : 1; });
    return { years: years, total: total };
  }
  function xlsxDateSerial(iso) {
    // v24: "2026-11-19" -> Excel serial 46345 (days since 1899-12-30).
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return null;
    return M.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) + 25569;
  }
  function xlsxTimeFrac(t) {
    // v24: "20:00:00" (ya "20:00") -> 0.8333... (din ka hissa).
    var p = S(t || "").split(":");
    if (p.length < 2 || isNaN(+p[0]) || isNaN(+p[1])) return null;
    return ((+p[0]) * 3600 + (+p[1]) * 60 + (+p[2] || 0)) / 86400;
  }
  function fmtCsvNum(n) {
    // Template shows whole numbers without decimals (5000, not 5000.00)
    return S(M.round((P(n) || 0) * 100) / 100);
  }
  function escXml(v) {
    return S(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").split('"').join("&quot;");
  }
  var XLSX_CRC_TABLE = (function () {
    var t = [], c, n, k;
    for (n = 0; n < 256; n++) {
      c = n;
      for (k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function xlsxCrc32(bytes) {
    var crc = 0xFFFFFFFF, i;
    for (i = 0; i < bytes.length; i++) crc = XLSX_CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function xlsxZip(files) {
    // Minimal ZIP writer with STORED (uncompressed) entries — Excel reads
    // stored entries fine, and this avoids shipping a DEFLATE compressor.
    var enc = new TextEncoder();
    var parts = [], central = [], offset = 0;
    function u16(v) { var b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; }
    function u32(v) { var b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; }
    files.forEach(function (f) {
      var data = enc.encode(f.data);
      var name = enc.encode(f.name);
      var crc = xlsxCrc32(data);
      [u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0)].forEach(function (x) { parts.push(x); });
      parts.push(name, data);
      [u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset)].forEach(function (x) { central.push(x); });
      central.push(name);
      offset += 30 + name.length + data.length;
    });
    var cdSize = 0;
    central.forEach(function (x) { cdSize += x.length; });
    var end = [u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cdSize), u32(offset), u16(0)];
    return new Blob(parts.concat(central).concat(end), { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  // v25: reports oldest-first — Boss order 19 Nov 21:36 PKT ("new record
  // nichy ay, old top pr he rhy"). Reports (Excel + HTML) sort ASCENDING
  // by business date, then time, then created_at. The in-app LIST stays
  // newest-first (query order record_date.desc) — ONLY the two report
  // builders call this, on a COPY, so recShown/list never change.
  function sortRowsAsc(rows) {
    function tkey(r) {
      var d = S(r.record_date || "");
      var t = S(r.record_time || "");
      var p = t ? t.split(":") : ["00", "00", "00"];
      while (p.length < 3) p.push("00");
      t = p.map(function (x) { return ("0" + (x || "00")).slice(-2); }).join(":");
      return d + " " + t + " " + S(r.created_at || "");
    }
    return rows.slice().sort(function (a, b) {
      var ka = tkey(a), kb = tkey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  }
  // v72 (Boss order 28 Dec 2026): report = ek seedha ledger — har month
  // ke records ke baad month total, saal ke aakhri month ke baad year
  // total, aakhir mein Grand Total (All Years). Structure/format/design
  // bilkul waisa hi, sirf ye totals rows add hui hain. Rows pehle se
  // oldest-first sorted hoti hain; grouping asal year-month se hoti hai,
  // is liye filtered report (ek month / ek saal) par bhi sahi chalti hai.
  function reportLedger(rows) {
    var MN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    function mkey(r) {
      var d = S(r.record_date || "");
      return /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : "0000-00";
    }
    var items = [], years = [], i = 0, gL = 0, gK = 0;
    while (i < rows.length) {
      var y = mkey(rows[i]).slice(0, 4), yL = 0, yK = 0, yC = 0, parts = [];
      while (i < rows.length && mkey(rows[i]).slice(0, 4) === y) {
        var mk = mkey(rows[i]), mL = 0, mK = 0, mC = 0;
        while (i < rows.length && mkey(rows[i]) === mk) {
          items.push({ t: "row", r: rows[i] });
          mL += P(rows[i].diesel_litres) || 0;
          mK += P(rows[i].diesel_kg) || 0;
          mC++; i++;
        }
        var mi = PI(mk.slice(5, 7), 10) - 1;
        var mItem = { t: "month", label: (mi >= 0 && mi < 12 ? MN[mi] + " " + y : "Unknown") + " Total", count: mC, litres: mL, kg: mK };
        items.push(mItem); parts.push(mItem);
        yL += mL; yK += mK; yC += mC;
      }
      var yItem = { t: "year", label: (y === "0000" ? "Unknown" : y) + " Total", count: yC, litres: yL, kg: yK, parts: parts };
      items.push(yItem); years.push(yItem);
      gL += yL; gK += yK;
    }
    items.push({ t: "grand", label: "Grand Total (All Years)", count: rows.length, litres: gL, kg: gK, parts: years });
    return items;
  }
  function buildReportXlsx(rows) {
    // v24: Boss ki apni template file (diesel-records (6).xlsx) ka EXACT
    // format — 10 columns, Saved By KHATAM, Temp/Density Litres/KG se
    // PEHLE, 2-row header + Diesel group, REAL Excel date/time values,
    // DDEBF7 total. Data hamesha live records se (koi hardcode nahi).
    // Style index (target file ki styles.xml jaisi): 0 default, 1 sub-header
    // (12b), 2 data (12), 3 total formula (12b + DDEBF7), 4 blank row,
    // 5 title (16b + gray125), 6 date d-mmm-yy, 7 time h:mm AM/PM,
    // 8 density 0.000, 9 Diesel (12b, LTB), 10 header filler TB,
    // 11 header top LRT, 12 header bottom LRB, 13 Total label (12b +
    // DDEBF7, LTB), 14 total filler TB, 15 total filler RTB.
    rows = sortRowsAsc(rows); // v25: oldest first (Boss order 19 Nov 21:36 PKT)
    var widths = [10.77734375, 11.33203125, 9.33203125, 11.77734375, 23.6640625, 17.88671875, 7.33203125, 8.88671875, 10.77734375, 10.109375];
    var cols = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    function strCell(ref, style, v) { return "<c r=\"" + ref + "\" s=\"" + style + "\" t=\"inlineStr\"><is><t xml:space=\"preserve\">" + escXml(v) + "</t></is></c>"; }
    function numCell(ref, style, v) { return "<c r=\"" + ref + "\" s=\"" + style + "\"><v>" + v + "</v></c>"; }
    function formulaCell(ref, style, formula, cached) { return "<c r=\"" + ref + "\" s=\"" + style + "\"><f>" + formula + "</f><v>" + cached + "</v></c>"; }
    function emptyCell(ref, style) { return "<c r=\"" + ref + "\" s=\"" + style + "\"/>"; }
    var sheetRows = [], i, j;
    // v42: Excel format disturb NAHI — wahi title row, sirf text
    // company + report title; print titles (rows 1-3) har page repeat.
    var titleRow = "<row r=\"1\" spans=\"1:10\" ht=\"30\" customHeight=\"1\">" + strCell("A1", 5, "Future Fashion (Pvt.) Ltd, Lahore — Diesel Incoming Stock Register");
    for (i = 1; i < 10; i++) titleRow += emptyCell(cols[i] + "1", 5);
    sheetRows.push(titleRow + "</row>");
    var h2 = ["Date", "Time", "Vehicle", "Driver", "Company", "Receiver"];
    var hr = "<row r=\"2\" spans=\"1:10\" ht=\"15.6\">";
    h2.forEach(function (h, hi) { hr += strCell(cols[hi] + "2", 11, h); });
    hr += strCell("G2", 9, "Diesel");
    for (i = 7; i < 10; i++) hr += emptyCell(cols[i] + "2", 10);
    sheetRows.push(hr + "</row>");
    var sub3 = ["Temp", "Density", "Litres", "KG's"];
    var sr = "<row r=\"3\" spans=\"1:10\" ht=\"15.6\">";
    for (i = 0; i < 6; i++) sr += emptyCell(cols[i] + "3", 12);
    sub3.forEach(function (h, hi) { sr += strCell(cols[6 + hi] + "3", 1, h); });
    sheetRows.push(sr + "</row>");
    // v72: ledger items — data rows ke beech month/year total rows,
    // aakhir mein 4 blank rows + Grand Total (purana gap barkarar).
    // Formulas: month = apne data rows ka SUM, year = apne month
    // totals ka jod, grand = year totals ka jod (double-count nahi).
    var merges = ["A1:J1", "G2:J2", "F2:F3", "E2:E3", "D2:D3", "C2:C3", "B2:B3", "A2:A3"];
    var rr = 4, monthStart = 4;
    reportLedger(rows).forEach(function (it) {
      if (it.t !== "row") {
        if (it.t === "grand") {
          for (i = 0; i < 4; i++) {
            var brow = "<row r=\"" + rr + "\" spans=\"1:10\">";
            for (j = 0; j < 10; j++) brow += emptyCell(cols[j] + rr, 4);
            sheetRows.push(brow + "</row>"); rr++;
          }
        }
        it.sheetRow = rr;
        var sty = it.t === "month" ? [16, 17, 18, 19] : it.t === "grand" ? [20, 21, 22, 23] : [13, 14, 15, 3];
        var fI, fJ;
        if (it.t === "month") {
          fI = "SUM(I" + monthStart + ":I" + (rr - 1) + ")";
          fJ = "SUM(J" + monthStart + ":J" + (rr - 1) + ")";
        } else if (it.parts.length) {
          fI = it.parts.map(function (x) { return "I" + x.sheetRow; }).join("+");
          fJ = it.parts.map(function (x) { return "J" + x.sheetRow; }).join("+");
        } else { fI = "0"; fJ = "0"; }
        var tr = "<row r=\"" + rr + "\" spans=\"1:10\" ht=\"15.6\">" +
          strCell("A" + rr, sty[0], it.label + " - " + it.count + (it.count === 1 ? " record" : " records"));
        for (i = 1; i < 7; i++) tr += emptyCell(cols[i] + rr, sty[1]);
        tr += emptyCell("H" + rr, sty[2]);
        tr += formulaCell("I" + rr, sty[3], fI, fmtCsvNum(it.litres));
        tr += formulaCell("J" + rr, sty[3], fJ, fmtCsvNum(it.kg));
        sheetRows.push(tr + "</row>");
        merges.push("A" + rr + ":H" + rr);
        rr++; monthStart = rr;
        return;
      }
      var r = it.r;
      var ds = xlsxDateSerial(r.record_date);
      var tf = xlsxTimeFrac(r.record_time);
      sheetRows.push("<row r=\"" + rr + "\" spans=\"1:10\" ht=\"15.6\">" +
        (ds === null ? strCell("A" + rr, 6, "") : numCell("A" + rr, 6, ds)) +
        (tf === null ? strCell("B" + rr, 7, "") : numCell("B" + rr, 7, tf)) +
        strCell("C" + rr, 2, r.vehicle_number || "") +
        strCell("D" + rr, 2, r.driver_name || "") +
        strCell("E" + rr, 2, r.company_name || "") +
        strCell("F" + rr, 2, r.receiver_name || (r.vehicle_number ? r.saved_by_name : "") || "") +
        strCell("G" + rr, 2, r.diesel_temperature == null ? "" : fmtCsvNum(r.diesel_temperature) + "°C") +
        (r.diesel_density_g_per_l == null ? strCell("H" + rr, 2, "") : numCell("H" + rr, 8, kgPerL(r.diesel_density_g_per_l).toFixed(3))) +
        numCell("I" + rr, 2, fmtCsvNum(r.diesel_litres)) +
        numCell("J" + rr, 2, fmtCsvNum(r.diesel_kg)) + "</row>");
      rr++;
    });
    var totalRow = rr - 1;
    var colsXml = "<cols>";
    widths.forEach(function (w, wi) { colsXml += "<col min=\"" + (wi + 1) + "\" max=\"" + (wi + 1) + "\" width=\"" + w + "\" customWidth=\"1\"/>"; });
    colsXml += "</cols>";
    var XH = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>";
    var sheetXml = XH
      + "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
      + "<sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr>"
      + "<dimension ref=\"A1:J" + totalRow + "\"/>"
      + "<sheetViews><sheetView showGridLines=\"1\" workbookViewId=\"0\"/></sheetViews>"
      + "<sheetFormatPr defaultRowHeight=\"14.4\"/>"
      + colsXml
      + "<sheetData>" + sheetRows.join("") + "</sheetData>"
      + "<mergeCells count=\"" + merges.length + "\">" + merges.map(function (m) { return "<mergeCell ref=\"" + m + "\"/>"; }).join("") + "</mergeCells>"
      + "<pageMargins left=\"0.7\" right=\"0.7\" top=\"0.75\" bottom=\"0.75\" header=\"0.3\" footer=\"0.3\"/>"
      + "<pageSetup orientation=\"landscape\" fitToWidth=\"1\" fitToHeight=\"0\"/>"
      + "<headerFooter><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter>"
      + "</worksheet>";
    var bSides = ["0000", "1111", "1011", "0011", "1110", "1101", "0111"];
    var bNames = ["left", "right", "top", "bottom"];
    var bordersXml = "<borders count=\"7\">";
    bSides.forEach(function (bs) {
      var bx = "<border>";
      bNames.forEach(function (sn, si) { bx += bs.charAt(si) === "1" ? "<" + sn + " style=\"thin\"><color auto=\"1\"/></" + sn + ">" : "<" + sn + "/>"; });
      bordersXml += bx + "<diagonal/></border>";
    });
    bordersXml += "</borders>";
    // v72 style 16-19 month total (halka), 20-23 grand total (gehra);
    // year total purane 13/14/15/3 (DDEBF7) par hi hai.
    var xfSpec = ["0,0,0,0,0", "0,2,0,1,1", "0,3,0,1,1", "0,2,2,1,1", "0,0,0,1,0", "0,1,1,1,1", "15,3,0,1,1", "18,3,0,1,1", "166,3,0,1,1", "0,2,0,2,1", "0,2,0,3,1", "0,2,0,4,1", "0,2,0,5,1", "0,2,2,2,1", "0,2,2,3,1", "0,2,2,6,1", "0,2,3,2,1", "0,2,3,3,1", "0,2,3,6,1", "0,2,3,1,1", "0,2,4,2,1", "0,2,4,3,1", "0,2,4,6,1", "0,2,4,1,1"];
    var xfsXml = "<cellXfs count=\"" + xfSpec.length + "\">";
    xfSpec.forEach(function (sp) {
      var p = sp.split(",");
      var x = "<xf numFmtId=\"" + p[0] + "\" fontId=\"" + p[1] + "\" fillId=\"" + p[2] + "\" borderId=\"" + p[3] + "\" xfId=\"0\"";
      if (p[0] !== "0") x += " applyNumberFormat=\"1\"";
      if (p[1] !== "0") x += " applyFont=\"1\"";
      if (p[2] !== "0") x += " applyFill=\"1\"";
      if (p[3] !== "0") x += " applyBorder=\"1\"";
      if (p[4] === "1") x += " applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\"/></xf>";
      else x += "/>";
      xfsXml += x;
    });
    xfsXml += "</cellXfs>";
    var stylesXml = XH
      + "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
      + "<numFmts count=\"1\"><numFmt numFmtId=\"166\" formatCode=\"0.000\"/></numFmts>"
      + "<fonts count=\"4\">"
      + "<font><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/></font>"
      + "<font><b/><sz val=\"16\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/></font>"
      + "<font><b/><sz val=\"12\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/></font>"
      + "<font><sz val=\"12\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/></font>"
      + "</fonts>"
      + "<fills count=\"5\">"
      + "<fill><patternFill patternType=\"none\"/></fill>"
      + "<fill><patternFill patternType=\"gray125\"/></fill>"
      + "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFDDEBF7\"/><bgColor indexed=\"64\"/></patternFill></fill>"
      + "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFF2F7FB\"/><bgColor indexed=\"64\"/></patternFill></fill>"
      + "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFBDD7EE\"/><bgColor indexed=\"64\"/></patternFill></fill>"
      + "</fills>"
      + bordersXml
      + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
      + xfsXml
      + "<cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles>"
      + "</styleSheet>";
    var workbookXml = XH
      + "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
      + "<sheets><sheet name=\"Diesel Records\" sheetId=\"1\" r:id=\"rId1\"/></sheets>"
      + "<definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">'Diesel Records'!$1:$3</definedName></definedNames>"
      + "</workbook>";
    var workbookRels = XH
      + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
      + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/>"
      + "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>"
      + "</Relationships>";
    var rootRels = XH
      + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
      + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>"
      + "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>"
      + "<Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties\" Target=\"docProps/app.xml\"/>"
      + "</Relationships>";
    var contentTypes = XH
      + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
      + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
      + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
      + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>"
      + "<Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
      + "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>"
      + "<Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/>"
      + "<Override PartName=\"/docProps/app.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.extended-properties+xml\"/>"
      + "</Types>";
    var coreXml = XH
      + "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\">"
      + "<dc:title>Diesel Incoming Stock Register</dc:title><dc:creator>Diesel Converter</dc:creator>"
      + "</cp:coreProperties>";
    var appXml = XH
      + "<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\">"
      + "<Application>Diesel Converter</Application>"
      + "</Properties>";
    return xlsxZip([
      { name: "[Content_Types].xml", data: contentTypes },
      { name: "_rels/.rels", data: rootRels },
      { name: "xl/workbook.xml", data: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", data: workbookRels },
      { name: "xl/worksheets/sheet1.xml", data: sheetXml },
      { name: "xl/styles.xml", data: stylesXml },
      { name: "docProps/core.xml", data: coreXml },
      { name: "docProps/app.xml", data: appXml }
    ]);
  }


  /* ---------- node test exports ---------- */
  if (typeof document === "undefined") return;

  /* ================= DOM application ================= */
  var D = document; // v35: short aliases (deploy size), same objects
  var nav = navigator, LS = localStorage;
  var $ = function (id) { return D.getElementById(id); };
  function el(tag) { return D.createElement(tag); }
  function on(elm, fn) { elm.addEventListener("click", fn); }
  /* v50: Easy-Khata structure — top navbar + bottom nav pages.
     Phone back: preview pehle band, warna kisi page se Home, app band nahi.
     Page switch (non-home se non-home) replaceState, taake back hamesha Home. */
  var curPage = "home", loginFrom = "home";

  var noticeTimer, afterBack, focusBefore, menuClosing;
  function notice(t) {
    clearTimeout(noticeTimer);
    $("notice").textContent=t; $("notice").hidden=false;
    noticeTimer=setTimeout(function(){ $("notice").hidden=true; },3500);
  }
  // v64 (Boss): record save/update/delete par clear popup — bottom nav
  // ke upar, ~2.5s auto band, tap par band, baqi buttons block nahi.
  var popupTimer;
  function recPopup(title, detail, kind) {
    var box=$("recPopup");
    $("recPopupTitle").textContent=title;
    $("recPopupDetail").textContent=detail||"";
    $("recPopupIco").textContent=kind==="err"?"!":kind==="warn"?"◷":"✓";
    box.className="rec-popup"+(kind&&kind!=="ok"?" "+kind:"");
    box.hidden=false;
    clearTimeout(popupTimer);
    popupTimer=setTimeout(function(){ box.hidden=true; },kind==="err"?4000:2500);
  }
  function recDetail(r) {
    var qty=r.diesel_litres>0?r.diesel_litres+" L":r.diesel_kg>0?r.diesel_kg+" KG":"";
    var who=r.receiver_name||r.saved_by_name||"";
    var parts=[r.vehicle_number||"Record",qty];
    if(r.company_name&&r.company_name!==r.vehicle_number)parts.push(r.company_name);
    if(who)parts.push("Receiver: "+who);
    return parts.filter(Boolean).join(" • ");
  }
  on($("recPopup"),function(){ clearTimeout(popupTimer); $("recPopup").hidden=true; });

  // v69 (Boss): professional custom confirm popup — native confirm()
  // ("diesel-converter.vercel.app says") bilkul khatam. Dark-green/gold
  // dialog, backdrop tap / Esc / phone back = Cancel.
  var confirmResolve=null, confirmClosing=false;
  function askConfirm(title,msg,okLabel,danger){
    return new Promise(function(resolve){
      if(confirmResolve){resolve(false);return;}
      confirmResolve=resolve;
      var box=$("confirmBox");
      $("confirmTitle").textContent=title;
      $("confirmMsg").textContent=msg;
      $("confirmIco").textContent=danger?"!":"?";
      box.classList.toggle("danger",!!danger);
      var ok=$("confirmOk"); ok.textContent=okLabel||"OK";
      history.pushState(state("confirm"),"");
      if(box.showModal)box.showModal();else box.setAttribute("open","");
      (danger?$("confirmCancel"):ok).focus();
    });
  }
  function finishConfirm(val,fromPop){
    if(!confirmResolve)return;
    var resolve=confirmResolve; confirmResolve=null;
    var box=$("confirmBox");
    if(box.open)box.close();
    if(!fromPop&&history.state&&history.state.layer==="confirm"){
      confirmClosing=true; history.back();
      setTimeout(function(){confirmClosing=false;},400);
    }
    resolve(val);
  }
  on($("confirmOk"),function(){finishConfirm(true);});
  on($("confirmCancel"),function(){finishConfirm(false);});
  $("confirmBox").addEventListener("click",function(ev){
    if(ev.target===$("confirmBox"))finishConfirm(false);
  });
  $("confirmBox").addEventListener("cancel",function(ev){
    ev.preventDefault(); finishConfirm(false);
  });

  // v67 (Boss): Notifications DEFAULT ON — Settings mein koi button
  // nahi. Permission granted ho to khamoshi se subscribe; default ho
  // to pehle tap/login par aik dafa maangein; blocked ho to koi
  // nagging nahi, in-app popup chalta rahega.
  var notifyOn=true;
  function notifySupported(){return "Notification" in window&&"serviceWorker" in nav&&"PushManager" in window;}
  function vapidKey(){
    var s=(cfg.VAPID_PUBLIC_KEY||"").replace(/-/g,"+").replace(/_/g,"/");
    while(s.length%4)s+="=";
    var raw=atob(s),out=new Uint8Array(raw.length);
    for(var i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
    return out;
  }
  function saveSubscription(sub){
    var k=sub.toJSON?sub.toJSON().keys:{};
    // v68 BUG FIX: upsert (merge-duplicates) SELECT policy na honay se
    // RLS 401 deta tha, subscription kabhi save hi nahi hoti thi.
    // Plain insert: pehli dafa 201, dobara 409 = pehle se subscribed, ok.
    return recApi("/push_subscriptions",{method:"POST",
      prefer:"return=minimal",
      authToken:authSession?authSession.access_token:null,
      body:JSON.stringify({endpoint:sub.endpoint,p256dh:k.p256dh||"",auth:k.auth||"",
        user_email:authSession&&authSession.user?authSession.user.email:null,
        user_id:authSession&&authSession.user?authSession.user.id:null})});
  }
  var notifyBusy=false;
  function autoNotify(){
    if(notifyBusy||!notifySupported()||Notification.permission!=="granted")return;
    notifyBusy=true;
    nav.serviceWorker.ready.then(function(reg){
      return reg.pushManager.getSubscription().then(function(sub){
        return sub||reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:vapidKey()});
      }).then(function(sub){return saveSubscription(sub);});
    }).catch(function(){}).then(function(){notifyBusy=false;});
  }
  var notifyAsked=false;
  function askNotifyOnce(){
    if(notifyAsked||!notifySupported())return;
    if(Notification.permission==="granted"){autoNotify();return;}
    if(Notification.permission!=="default")return;
    notifyAsked=true;
    try{Notification.requestPermission().then(function(p){if(p==="granted")autoNotify();}).catch(function(){});}catch(e){}
  }
  D.addEventListener("pointerdown",askNotifyOnce);
  D.addEventListener("visibilitychange",function(){if(!D.hidden)autoNotify();});
  window.addEventListener("focus",autoNotify);
  // App khula ho: doosre user ka naya record -> popup + system notification
  var knownIds=null;
  function checkNewRecords(rows){
    var ids={};(rows||[]).forEach(function(r){ids[r.id]=1;});
    if(knownIds){
      // v68 Boss: har user ko notification/popup jaye, saver ko bhi
      var fresh=(rows||[]).filter(function(r){return !knownIds[r.id];});
      if(fresh.length){
        var r=fresh[0];
        recPopup("🔔 Naya Diesel Record",recDetail(r),"ok");
        if(notifyOn&&notifySupported()&&Notification.permission==="granted"&&nav.serviceWorker.ready){
          nav.serviceWorker.ready.then(function(reg){
            reg.showNotification("🔔 Naya Diesel Record",{
              body:recDetail(r),
              icon:"icons/icon-192.png",badge:"icons/favicon.png",tag:"diesel-record",renotify:true,vibrate:[200,100,200],data:{url:"./?page=history"}});
          }).catch(function(){});
        }
      }
    }
    knownIds=ids;
  }
  function state(layer) {return {v:curPage,from:loginFrom,layer:layer||""};}
  function navPush(layer) {
    focusBefore=D.activeElement;
    history.pushState(state(layer),"");
    (layer==="pv"?$("pvClose"):$("setMenu").querySelector("button")).focus();
  }
  function backThen(fn) {
    if (afterBack) return;
    afterBack=fn;
    history.back();
    // popstate na aaye to bhi fn chale — warna afterBack atka rehta tha
    // aur saare button freeze ho jate thay (v58 menu freeze fix).
    setTimeout(function(){if(afterBack===fn){afterBack=null;fn();}},400);
  }
  function closeSet() {
    $("setMenu").hidden=true;
    $("navSettings").setAttribute("aria-expanded","false");
  }
  function closeMenu(nav){
    if ($("setMenu").hidden) return;
    closeSet();
    // nav=true: menu se seedha doosre page ja rahe hain — history.back()
    // NA karein, warna async popstate navigation entry kha jata tha aur
    // Graph/Login se phone back app se bahar le jata tha (v67 fix).
    if (nav&&history.state&&history.state.layer==="menu"){history.replaceState(state(),"");return;}
    if (history.state&&history.state.layer==="menu"){
      // layer foran clear karo taake tab/login click atke nahi;
      // popstate aaye to menuClosing use ignore karega (page undo nahi).
      menuClosing=true;
      history.replaceState(state(),"");
      history.back();
      setTimeout(function(){menuClosing=false;},400);
    }
  }
  function toggleMenu(){
    if (!$("setMenu").hidden) return closeMenu();
    if (!$("recPreview").hidden) return backThen(toggleMenu);
    renderQueue();
    $("setMenu").hidden=false;
    $("navSettings").setAttribute("aria-expanded","true");
    navPush("menu");
  }
  D.addEventListener("keydown",function(e){
    if(e.key!=="Tab") return;
    var panel=!$("setMenu").hidden?$("setMenu"):!$("recPreview").hidden?$("recPreview"):null;
    if(!panel) return;
    var buttons=Array.from(panel.querySelectorAll("button")).filter(function(b){return b.offsetWidth&&!b.disabled;});
    var first=buttons[0],last=buttons[buttons.length-1];
    if(!panel.contains(D.activeElement)||(e.shiftKey?D.activeElement===first:D.activeElement===last)){
      e.preventDefault(); (e.shiftKey?last:first).focus();
    }
  });
  function setPage(pg) {
    if(curPage==="login"&&pg!=="login"){
      $("authPassword").value="";
      if($("authPassword").type==="text")$("authPwToggle").click();
    }
    curPage = pg;
    $("pageHome").hidden = pg !== "home";
    $("calcOverlay").hidden = pg !== "calc";
    $("recOverlay").hidden = pg !== "record";
    $("histOverlay").hidden = pg !== "history";
    $("loginOverlay").hidden = pg !== "login";
    $("graphOverlay").hidden = pg !== "graph";
    $("navTitle").textContent = { record: "Diesel Record", calc: "Calculator", history: "History", login: "Login", graph: "Graph / Chart" }[pg] || "Diesel Converter";
    D.querySelectorAll(".bnav-btn").forEach(function (b) {
      b.classList.toggle("bnav-active", b.getAttribute("data-page") === pg);
    });
    closeSet();
    if (pg === "calc") calcRender();
    if (pg === "record" || pg === "history" || pg === "graph") prepRecords();
    if (pg === "graph") renderGraph();
    else stopRecordSync();

    D.querySelectorAll(".bnav-btn").forEach(function(b){
      if(b.dataset.page===pg)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");
    });
  }
  function showPage(pg) {
    if(history.state && history.state.layer) return backThen(function(){
      if(history.state&&history.state.layer)history.replaceState(state(),"");
      showPage(pg);
    });
    if(pg===curPage)return;
    if(curPage==="login" || (pg==="home" && curPage!=="home")) {
      // popstate aaye ya timeout fallback — dono par page lazmi badle,
      // warna Home button atka rehta tha (v58).
      return backThen(function(){
        if(curPage!==pg){setPage(pg);history.replaceState(state(),"");}
      });
    }
    var push=curPage==="home"||pg==="login";
    setPage(pg);
    history[push?"pushState":"replaceState"](state(),"");
  }
  D.querySelectorAll(".bnav-btn").forEach(function(b){on(b,function(){showPage(b.dataset.page);});});
  on($("navSettings"),function(ev){ev.stopPropagation();toggleMenu();});
  on(D,function(ev){
    if(!$("setMenu").hidden&&!ev.target.closest("#setMenu"))closeMenu();
  });
  function openLogin() {
    if (curPage !== "login") loginFrom = curPage;
    showPage("login");
    if (!authSession) authMsg("", true);
    // Phone par auto-focus keyboard khol kar layout hila deta tha; sirf desktop.
    if (window.matchMedia && matchMedia("(pointer:fine)").matches) {
      setTimeout(function () { $(authSession ? "authRealName" : "authEmail").focus(); }, 60);
    }
  }
  function navAuthTap() {
    closeMenu(true);
    if (authSession) { doLogout(); return; }
    openLogin();
  }
  on($("navAuth"), function (ev) {
    ev.stopPropagation();
    if (authSession) return toggleMenu();
    navAuthTap();
  });
  on($("setAuth"), navAuthTap);
  on($("setCalcClear"), function () {
    closeMenu(true);
    askConfirm("Calculator History","Calculator ki saari history clear karein?","Clear karein",true).then(function(ok){
      if(!ok)return;
      calcHistory = []; calcHistSave(); calcRender();
      $("setCalcClearTxt").textContent = "History Clear ho gayi ✓";
      setTimeout(function () { $("setCalcClearTxt").textContent = "Calculator History Clear"; }, 1600);
    });
  });

  on($("setGraph"), function () { closeMenu(true); showPage("graph"); });

  /* ----- v66 Graph page ----- */
  var graphYear = "", graphDetail = null;
  function fmtInt(n) { return S(M.round(N(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  function fmtShort(n) {
    n = N(n) || 0;
    if (n >= 100000) return (n / 1000).toFixed(0) + "k";
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return S(M.round(n));
  }
  function graphBars(items, kind) {
    var max = 0;
    items.forEach(function (it) { if (it.litres > max) max = it.litres; });
    var html = '<div class="graph-bars graph-bars-' + kind + '">';
    items.forEach(function (it, i) {
      var h = max > 0 ? M.max(2, M.round(it.litres / max * 100)) : 2;
      var cls = "graph-bar" + (it.litres === max && max > 0 ? " graph-best" : "")
        + (it.selected ? " graph-sel" : "");
      html += '<button type="button" class="' + cls + '" data-graph-kind="' + kind
        + '" data-graph-idx="' + i + '" aria-label="' + it.label + " " + fmtInt(it.litres) + ' litres">'
        + '<span class="graph-val">' + fmtShort(it.litres) + "</span>"
        + '<span class="graph-track"><span class="graph-fill" style="height:' + h + '%"></span></span>'
        + '<span class="graph-lab">' + it.label + "</span></button>";
    });
    return html + "</div>";
  }
  function renderGraph() {
    var box = $("graphBody"); if (!box) return;
    var g = graphData(allRecords);
    if (!g.years.length) {
      box.innerHTML = '<div class="graph-card"><h2 class="graph-title">📊 Diesel Graph</h2>'
        + '<p class="graph-note">Abhi records load ho rahe hain ya koi record nahi hai.</p></div>';
      return;
    }
    var sel = null;
    g.years.forEach(function (y) { if (y.year === graphYear) sel = y; });
    if (!sel) { sel = g.years[g.years.length - 1]; graphYear = sel.year; }
    var bestYear = g.years[0], bestMonth = 0;
    g.years.forEach(function (y) { if (y.litres > bestYear.litres) bestYear = y; });
    sel.months.forEach(function (m, i) { if (m.litres > sel.months[bestMonth].litres) bestMonth = i; });
    var yearItems = g.years.map(function (y) {
      return { label: y.year, litres: y.litres, selected: y.year === graphYear };
    });
    var monthItems = sel.months.map(function (m, i) {
      return { label: MONTH_SHORT[i], litres: m.litres, selected: false };
    });
    var d = graphDetail;
    var detailHtml = "";
    if (d) {
      detailHtml = '<div class="graph-detail"><strong>' + d.title + "</strong><span>"
        + fmtInt(d.litres) + " L • " + d.count + (d.count === 1 ? " record" : " records")
        + (d.kg > 0 ? " • " + fmtInt(d.kg) + " KG" : "") + "</span></div>";
    }
    var rows = sel.months.map(function (m, i) {
      return '<div class="graph-row' + (i === bestMonth && m.litres > 0 ? " graph-row-best" : "") + '">'
        + "<span>" + MONTH_NAMES[i] + (i === bestMonth && m.litres > 0 ? " ★" : "") + "</span>"
        + "<span>" + fmtInt(m.litres) + " L</span><span>" + m.count + " rec</span></div>";
    }).join("");
    box.innerHTML =
      '<div class="graph-card"><h2 class="graph-title">📊 Diesel Graph</h2>'
      + '<div class="graph-summary">'
      + '<div class="graph-stat"><strong>' + fmtInt(g.total.litres) + ' L</strong><small>Total Diesel</small></div>'
      + '<div class="graph-stat"><strong>' + g.total.count + '</strong><small>Records</small></div>'
      + '<div class="graph-stat"><strong>' + bestYear.year + '</strong><small>Sab se zyada saal • ' + fmtInt(bestYear.litres) + ' L</small></div>'
      + "</div></div>"
      + '<div class="graph-card"><h3 class="graph-head">Saal Wise Diesel (Litres)</h3>'
      + '<p class="graph-note">Saal par tap karein — us saal ke month neeche aa jayenge.</p>'
      + graphBars(yearItems, "year") + "</div>"
      + '<div class="graph-card"><h3 class="graph-head">' + sel.year + ' — Month Wise Diesel (Litres)</h3>'
      + '<p class="graph-note">' + sel.year + " total: <strong>" + fmtInt(sel.litres) + " L</strong> • "
      + sel.count + " records" + (sel.kg > 0 ? " • " + fmtInt(sel.kg) + " KG" : "")
      + " • Sab se zyada: <strong>" + MONTH_NAMES[bestMonth] + "</strong> (" + fmtInt(sel.months[bestMonth].litres) + " L)</p>"
      + graphBars(monthItems, "month") + detailHtml
      + '<div class="graph-rows">' + rows + "</div></div>";
    box.querySelectorAll("[data-graph-kind]").forEach(function (b) {
      on(b, function () {
        var idx = PI(b.getAttribute("data-graph-idx"), 10);
        if (b.getAttribute("data-graph-kind") === "year") {
          graphYear = g.years[idx].year;
          graphDetail = { title: graphYear + " — Poora Saal", litres: g.years[idx].litres,
            kg: g.years[idx].kg, count: g.years[idx].count };
        } else {
          var m = sel.months[idx];
          graphDetail = { title: MONTH_NAMES[idx] + " " + sel.year, litres: m.litres,
            kg: m.kg, count: m.count };
        }
        renderGraph();
      });
    });
  }

  /* ----- converter state ----- */
  var density = 0.832;
  var firstMode = "L2K"; // or 'K2L'
  var firstInputVal = 10;
  var secondInputVal = 5;
  var lastFirstResult = 8.32;

  var sampleLitresEl = $("sampleLitres");
  var sampleKgEl = $("sampleKg");
  var directEl = $("directDensity");
  var bulkBoxEl = $("bulkBox");
  var bulkKgEl = $("bulkKg");
  var bulkFormulaEl = $("bulkFormula");
  var presetChipsEl = $("presetChips");

  function renderConverters() {
    var d3 = density.toFixed(3);
    // Converter 1 (flippable)
    var firstInputEl = $("firstInput");
    var v1 = toNum(firstInputEl.value);
    if (firstMode === "L2K") {
      var kg = isNum(v1) ? litresToKg(v1, density) : NaN;
      lastFirstResult = kg;
      $("firstTitle").textContent = "Liters se KG";
      $("firstSub").textContent = "Liters daakhil karo";
      $("firstUnit").textContent = "L";
      $("firstResult").textContent = isNum(kg) ? fmt2(kg) : "0.00";
      $("firstResultUnit").textContent = "KG";
      $("firstFormula").textContent = isNum(v1)
        ? (fmtDensity(v1) + " L × " + d3 + " = " + fmt2(kg) + " kg") : "";
    } else {
      var litres = isNum(v1) ? kgToLitres(v1, density) : NaN;
      lastFirstResult = litres;
      $("firstTitle").textContent = "KG se Liters";
      $("firstSub").textContent = "Kilograms daakhil karo";
      $("firstUnit").textContent = "kg";
      $("firstResult").textContent = isNum(litres) ? fmt2(litres) : "0.00";
      $("firstResultUnit").textContent = "Liters";
      $("firstFormula").textContent = isNum(v1)
        ? (fmtDensity(v1) + " kg ÷ " + d3 + " = " + fmt2(litres) + " L") : "";
    }
    // Converter 2 (fixed KG -> Liters)
    var v2 = toNum($("secondInput").value);
    var l2 = isNum(v2) ? kgToLitres(v2, density) : NaN;
    $("secondResult").textContent = isNum(l2) ? fmt2(l2) : "0.00";
    $("secondFormula").textContent = isNum(v2)
      ? (fmtDensity(v2) + " kg ÷ " + d3 + " = " + fmt2(l2) + " L") : "";
  }

  function syncDensityDisplays() {
    if (D.activeElement !== directEl) {
      directEl.value = fmtDensity(density);
    }
    var chips = presetChipsEl.querySelectorAll(".chip");
    chips.forEach(function (c) {
      var pv = P(c.getAttribute("data-density"));
      if (M.abs(pv - density) < 0.0005) c.classList.add("chip-active");
      else c.classList.remove("chip-active");
    });
  }

  function applySample() {
    var litres = toNum(sampleLitresEl.value);
    var kg = toNum(sampleKgEl.value);
    var res = resolveDensity(density, litres, kg);
    density = res.density;
    if (res.mode === "bulk") {
      bulkBoxEl.hidden = false;
      bulkKgEl.textContent = fmt2(res.totalKg);
      bulkFormulaEl.textContent = fmtDensity(litres) + " L × " +
        density.toFixed(3) + " = " + fmt2(res.totalKg) + " kg";
    } else {
      bulkBoxEl.hidden = true;
    }
    syncDensityDisplays();
    renderConverters();
  }

  function applyDirect(value) {
    var d = toNum(value);
    if (!isNum(d) || d <= 0) return;
    density = kgPerL(d);
    sampleLitresEl.value = "1";
    sampleKgEl.value = fmtDensity(d);
    bulkBoxEl.hidden = true;
    syncDensityDisplays();
    renderConverters();
  }

  sampleLitresEl.addEventListener("input", applySample);
  sampleKgEl.addEventListener("input", applySample);
  directEl.addEventListener("input", function () { applyDirect(directEl.value); });
  on(presetChipsEl, function (ev) {
    var btn = ev.target.closest(".chip");
    if (!btn) return;
    applyDirect(btn.getAttribute("data-density"));
  });
  $("firstInput").addEventListener("input", renderConverters);
  $("secondInput").addEventListener("input", renderConverters);

  on($("swapFirst"), function () {
    // Carry the currently displayed result over as the new input.
    var carried = isNum(lastFirstResult) ? N(lastFirstResult).toFixed(2) : "";
    firstMode = firstMode === "L2K" ? "K2L" : "L2K";
    $("swapFirst").setAttribute("aria-pressed", firstMode === "K2L" ? "true" : "false");
    $("firstInput").value = carried;
    renderConverters();
  });

  function copyText(text, btn) {
    function done() {
      var old = btn.textContent;
      btn.textContent = "Copied!";
      setTimeout(function () { btn.textContent = old; }, 1500);
    }
    if (nav.clipboard && nav.clipboard.writeText) {
      nav.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  }
  function fallbackCopy(text, done) {
    var ta = el("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    D.body.appendChild(ta);
    ta.select();
    try { D.execCommand("copy"); } catch (e) { /* ignore */ }
    D.body.removeChild(ta);
    done();
  }
  on($("copyFirst"), function () {
    copyText($("firstFormula").textContent, $("copyFirst"));
  });
  on($("copySecond"), function () {
    copyText($("secondFormula").textContent, $("copySecond"));
  });

  /* ----- scientific calculator ----- */
  var calcOverlay = $("calcOverlay");
  var calcExprEl = $("calcExpr");
  var calcPreviewEl = $("calcPreview");
  var calcHistoryEl = $("calcHistory");
  var calcExpr = "";
  var calcAngle = "DEG";
  var calcInv = false;
  var calcMemory = 0;
  var calcHistory = (readJSON("diesel_calc_history_v1") || []).filter(function (h) {
    return h && h.expr && h.result;
  }).slice(0, 50);
  function calcHistSave() { storeJSON("diesel_calc_history_v1", calcHistory); }
  function calcError() {
    calcPreviewEl.textContent = "Error — hisaab check karein";
    calcPreviewEl.style.fontSize = "";
    calcPreviewEl.classList.add("calc-error");
  }
  var calcLastResult = null;
  var calcJustEval = false;   // = ke baad digit = naya hisaab, operator = chaining
  var calcRepeat = "";        // repeat = : aakhri top-level operation (masalan "+3")
  var calcHistShown = null;   // history DOM sirf tab rebuild jab badle (flicker)
  function calcEval(src) {
    // Khule brackets khud band: sin(30 par = dabayein to sin(30) bane.
    var open = 0;
    for (var i = 0; i < src.length; i++) {
      if (src[i] === "(") open++;
      else if (src[i] === ")") open--;
    }
    while (open-- > 0) src += ")";
    return evaluateExpression(src, calcAngle);
  }
  function calcRender() {
    calcExprEl.textContent = calcExpr;
    var preview = "0";
    if (calcExpr) {
      try { preview = "= " + fmtResult(calcEval(calcExpr)); }
      catch (e) { preview = ""; }
    }
    calcPreviewEl.textContent = preview;
    calcPreviewEl.classList.remove("calc-error");
    // v70: display text chota, lambi numbers par auto-shrink.
    calcExprEl.style.fontSize = calcExpr.length > 34 ? ".8rem" : calcExpr.length > 22 ? "1rem" : calcExpr.length > 14 ? "1.18rem" : "";
    calcPreviewEl.style.fontSize = preview.length > 26 ? "1.05rem" : preview.length > 18 ? "1.45rem" : preview.length > 12 ? "1.8rem" : "";
    $("degBtn").textContent = calcAngle;
    $("degBtn").classList.toggle("toggle-on", calcAngle === "RAD");
    $("invBtn").classList.toggle("toggle-on", calcInv);
    $("sinBtn").textContent = calcInv ? "asin" : "sin";
    $("cosBtn").textContent = calcInv ? "acos" : "cos";
    $("tanBtn").textContent = calcInv ? "atan" : "tan";
    $("memNote").hidden = calcMemory === 0;
    $("calcHistClear").hidden = !calcHistory.length;
    var sig = calcHistory.map(function(h){return h.expr+"="+h.result;}).join("|");
    if (sig === calcHistShown) return;
    calcHistShown = sig;
    calcHistoryEl.innerHTML = "";
    calcHistory.forEach(function (h) {
      var b = el("button");
      b.type = "button";
      b.textContent = h.expr + " = " + h.result;
      on(b, function () {
        calcExpr = h.expr; calcJustEval = false; calcRepeat = "";
        calcRender();
      });
      calcHistoryEl.appendChild(b);
    });
  }
  function calcCurrentValue() {
    if (calcExpr) {
      try { return calcEval(calcExpr); } catch (e) { /* fall through */ }
    }
    return calcLastResult;
  }
  function calcNegate() {
    if (!calcExpr) { calcExpr = "-"; return; }
    var m = calcExpr.match(/\(-(\d+\.?\d*(?:e[+-]?\d+)?)\)$/);
    if (m) { calcExpr = calcExpr.slice(0, -m[0].length) + m[1]; return; }
    var n = calcExpr.match(/(\d+\.?\d*(?:e[+-]?\d+)?)$/);
    if (n && !/[eE]$/.test(calcExpr.slice(0, -n[0].length))) {
      calcExpr = calcExpr.slice(0, -n[0].length) + "(-" + n[0] + ")";
      return;
    }
    calcExpr = "-(" + calcExpr + ")";
  }
  on($("calcHistClear"), function () {
    askConfirm("Calculator History","Calculator ki saari history clear karein?","Clear karein",true).then(function(ok){
      if(!ok)return;
      calcHistory = []; calcHistSave(); calcRender();
    });
  });
  function calcLastOp(src) {
    var depth = 0, idx = -1;
    for (var i = 1; i < src.length; i++) {
      var c = src[i];
      if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (depth === 0 && "+−-×÷^".indexOf(c) !== -1 &&
               !/[eE]$/.test(src.slice(0, i))) idx = i;
    }
    return idx > 0 ? src.slice(idx) : "";
  }
  function calcEquals() {
    if (!calcExpr) return;
    var src = calcExpr;
    if (calcJustEval && calcRepeat) src = calcExpr + calcRepeat;
    try {
      var v = calcEval(src);
      var r = fmtResult(v);
      if (!calcJustEval) calcRepeat = calcLastOp(src);
      calcHistory.unshift({ expr: src, result: r });
      calcHistory = calcHistory.slice(0, 50);
      calcHistSave();
      calcLastResult = v;
      calcExpr = r;
      calcJustEval = true;
      calcRender();
      calcExprEl.textContent = src + " =";
    } catch (e) { calcRender(); calcError(); }
  }
  function calcPress(key) {
    var ops = { "+":1, "−":1, "×":1, "÷":1 };
    if (key === "clear") { calcExpr = ""; calcJustEval = false; calcRepeat = ""; calcRender(); return; }
    if (key === "back") {
      // Function naam poora hatao: sin( -> ek backspace mein saaf
      var before = calcExpr;
      calcExpr = calcExpr.replace(/(asin|acos|atan|sin|cos|tan|ln|log|√)\($/, "");
      if (calcExpr === before) calcExpr = calcExpr.slice(0, -1);
      calcJustEval = false; calcRender(); return;
    }
    if (key === "=") { calcEquals(); return; }
    if (key === "deg") { calcAngle = calcAngle === "DEG" ? "RAD" : "DEG"; calcRender(); return; }
    if (key === "inv") { calcInv = !calcInv; calcRender(); return; }
    if (key === "mc") { calcMemory = 0; calcRender(); return; }
    if (key === "mr") {
      var mv = fmtResult(calcMemory);
      if (calcJustEval) calcExpr = "";
      calcExpr += calcMemory < 0 ? "(" + mv + ")" : mv;
      calcJustEval = false; calcRender(); return;
    }
    if (key === "mplus" || key === "mminus") {
      var cur = calcCurrentValue();
      if (cur === null || cur === undefined || !isFinite(cur)) return;
      calcMemory += (key === "mplus" ? cur : -cur);
      calcRender(); return;
    }
    if (key === "neg") { calcNegate(); calcJustEval = false; calcRender(); return; }
    var fn = { sin: calcInv ? "asin(" : "sin(", cos: calcInv ? "acos(" : "cos(",
      tan: calcInv ? "atan(" : "tan(", ln: "ln(", log: "log(", sqrt: "√(" }[key];
    if (fn) {
      if (calcJustEval) calcExpr = "";
      calcExpr += fn; calcJustEval = false; calcRender(); return;
    }
    if (key === "square") { if (calcExpr) calcExpr += "²"; calcJustEval = false; calcRender(); return; }
    if (key === "power") key = "^";
    if (key === "fact") key = "!";
    if (key === "pi") key = "π";
    if (key === "percent") key = "%";
    var isDigit = key >= "0" && key <= "9";
    if (calcJustEval && (isDigit || key === "." || key === "(" || key === "π" || key === "e")) {
      calcExpr = ""; calcRepeat = "";
    }
    calcJustEval = false;
    if (key === ".") {
      var seg = calcExpr.split(/[+\-−×÷^()!%²]/).pop();
      if (seg.indexOf(".") !== -1) return;
      if (!/\d$/.test(calcExpr)) calcExpr += "0";
    }
    if (ops[key] || key === "^") {
      if (!calcExpr) { if (key === "−") calcExpr = "-"; calcRender(); return; }
      if (/[(]$/.test(calcExpr)) { if (key === "−") calcExpr += "-"; calcRender(); return; }
      // Operator badalna: 5+ phir × dabayein to 5× (5+× error nahi)
      if (/[+−×÷^]$/.test(calcExpr) && !/[(][-]$/ .test(calcExpr.slice(-2))) {
        if (key === "−" && /[×÷^]$/.test(calcExpr)) { calcExpr += "-"; calcRender(); return; }
        calcExpr = calcExpr.slice(0, -1) + key; calcRender(); return;
      }
    }
    if ((key === "!" || key === "%") && !/[\d)πe%!²]$/.test(calcExpr)) return;
    if (key === ")" ) {
      var open = (calcExpr.match(/\(/g) || []).length;
      var shut = (calcExpr.match(/\)/g) || []).length;
      if (open <= shut || /[+\-−×÷^(]$/.test(calcExpr)) return;
    }
    calcExpr += key;
    calcRender();
  }
  on($("calcGrid"), function (ev) {
    var btn = ev.target.closest(".ckey");
    if (!btn) return;
    calcPress(btn.getAttribute("data-key"));
  });
  function closeCalc() { showPage("home"); }
  D.addEventListener("keydown", function (ev) {
    if (calcOverlay.hidden || !$("setMenu").hidden || (ev.key==="Enter" && ev.target.closest("button"))) return;
    var k = ev.key;
    if (k >= "0" && k <= "9") { calcPress(k); return; }
    if (k === ".") { calcPress("."); return; }
    if (k === "+") { calcPress("+"); return; }
    if (k === "-") { calcPress("−"); return; }
    if (k === "*") { calcPress("×"); return; }
    if (k === "/") { ev.preventDefault(); calcPress("÷"); return; }
    if (k === "^") { calcPress("^"); return; }
    if (k === "%") { calcPress("%"); return; }
    if (k === "(" || k === ")") { calcPress(k); return; }
    if (k === "!") { calcPress("!"); return; }
    if (k === "Enter" || k === "=") { ev.preventDefault(); calcPress("="); return; }
    if (k === "Backspace") { calcPress("back"); return; }
    
  });

  /* ----- records ----- */
  var recOverlay = $("recOverlay");
  var recConfigured = (function () {
    var cfg = window.DIESEL_CONFIG || {};
    var url = cfg.SUPABASE_URL || "";
    var key = cfg.SUPABASE_ANON_KEY || "";
    return url.indexOf("YOUR-PROJECT") === -1 && key !== "YOUR-ANON-KEY" && !!url && !!key;
  })();
  var allRecords = [];
  var recFilter = "all";
  var recCustomFrom = "";
  var recCustomTo = "";
  var recQuery = "";
  var recShown = [];
  var recSelectedMonth = "";
  var recSelectedWeek = "";
  var recSelectedYear = "";
  var editingRecordId = null;
  // v31: admin kisi aur ka record edit kare to uska receiver/saved-by
  // naam mehfooz rahe — edOrig me asal record, edAdm = admin-edit-other.
  var edOrig = null;
  var edAdm = false;
  // v71 (Boss): Record form ke Litres, KG, Temp, Density sab
  // INDEPENDENT hain — koi field doosre ko auto-change nahi karega.

  /* ----- offline: cache + outbox (v16) -----
     Records cache: aakhri server list localStorage me (visitor ke liye
     bhi) — offline kholne par wahi list + totals + filters dikhte hain.
     Outbox: offline (ya failed) save/update/delete yahan queue hote hain
     aur internet aate hi IN ORDER sync hote hain. Har create ki apni
     client-UUID hoti hai — retry par bhi wahi id jati hai, is liye
     dobara save se duplicate kabhi nahi banega. Koi op kabhi chup-chaap
     drop nahi hota: 5xx/network par 30s backoff, 4xx par 5 min backoff
     + saaf wajah; 409 (pehle se save ho chuka) ko kamyabi mana jata hai. */
  var REC_CACHE_KEY = "diesel_records_cache_v1";
  var REC_OUTBOX_KEY = "diesel_outbox_v1";
  function storeJSON(key, val) {
    try { LS.setItem(key, JSON.stringify(val)); } catch (e) { /* storage optional */ }
  }
  function readJSON(key) {
    try {
      var raw = LS.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function newClientId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    var h = function () { return M.floor((1 + M.random()) * 0x10000).toString(16).slice(1); };
    return h() + h() + "-" + h() + "-4" + h().slice(1) + "-" + h() + "-" + h() + h() + h();
  }
  var recOutbox = readJSON(REC_OUTBOX_KEY) || [];
  var serverRecords = []; // aakhri server list (cache ya fetch se)
  var outboxBusy = false;
  function saveOutbox() {
    try{LS.setItem(REC_OUTBOX_KEY,JSON.stringify(recOutbox));}
    catch(e){notice("Storage full! Pending changes sirf is tab mein hain. Tab band na karein.");}
    updateOfflineBadge();renderQueue();
  }
  function saveRecCache() { storeJSON(REC_CACHE_KEY, { savedAt: Date.now(), rows: serverRecords }); }
  function loadRecCache() {
    var c = readJSON(REC_CACHE_KEY);
    return (c && c.rows) ? c.rows : null;
  }
  function updateOfflineBadge() {
    var el = $("offlineBadge");
    if (!el) return;
    var n = recOutbox.length;
    if (!nav.onLine) {
      el.hidden = false;
      el.textContent = n ? ("Offline • Sync pending (" + n + ")")
        : "Offline — internet nahi hai";
    } else if (n) {
      el.hidden = false;
      el.textContent = "Sync pending (" + n + ")";
    } else {
      el.hidden = true;
      el.textContent = "";
    }
  }
  function applyOutboxToList() {
    // allRecords = server list + queued ops ka overlay. Pending create
    // upar, pending edit values overwrite, pending delete row hata deta
    // hai. Server se fetch ke baad bhi yehi overlay dobara lagta hai, is
    // liye queued record refetch se ghayab nahi hota.
    var base = serverRecords.slice();
    recOutbox.forEach(function (op) {
      var i, found = -1;
      for (i = 0; i < base.length; i += 1) {
        if (S(base[i].id) === S(op.id)) { found = i; break; }
      }
      if (op.kind === "create") {
        if (found === -1) {
          var row = Object.assign({}, op.row, { _pending: true });
          base.unshift(row);
        }
      } else if (op.kind === "update") {
        if (found !== -1) {
          base[found] = Object.assign({}, base[found], op.row, { _pending: true });
        }
      } else if (op.kind === "delete") {
        if (found !== -1) base.splice(found, 1);
      }
    });
    allRecords = base;
  }
  function rejected(code){return code>=400&&code<500&&![401,408,429].includes(code);}
  function renderQueue(){
    var q=$("queue");q.replaceChildren();
    recOutbox.forEach(function(op){
      if(op.actor&&(!authSession||op.actor!==authSession.user.id)){var info=el("p");info.textContent="Pending • original account se login karein.";q.appendChild(info);return;}
      var line=el("p"), retry=el("button"), discard=el("button");
      line.textContent=[op.kind,op.row&&op.row.vehicle_number||op.id,op.lastError||"Pending"].join(" • ");
      retry.textContent="Retry";discard.textContent="Discard";
      retry.disabled=discard.disabled=outboxBusy||!authSession||!!(op.actor&&op.actor!==authSession.user.id);
      on(retry,function(){op.blocked=false;op.nextRetry=0;saveOutbox();flushOutbox(true).then(loadRecords);});
      on(discard,function(){
        if(outboxBusy)return;
        askConfirm("Pending Change","Ye pending change discard karein?\n"+line.textContent,"Discard karein",true).then(function(ok){
          if(!ok)return;
          recOutbox=recOutbox.filter(function(x){return x!==op;});
          saveOutbox();applyOutboxToList();renderPickers();renderRecList();
        });
      });
      q.append(line,retry,discard);
    });
  }
  function queueOp(op,status) {
    op.blocked=rejected(status); op.lastError=status?"HTTP "+status:null;

    // Coalesce: ek hi record par pehle se queued op ho to merge karein.
    var existing = null;
    recOutbox.forEach(function (o) { if (S(o.id) === S(op.id)) existing = o; });
    if (existing) {
      if (op.kind === "delete" && existing.kind === "create") {
        // Server par gaya hi nahi tha — create op hi hata dein.
        recOutbox = recOutbox.filter(function (o) { return o !== existing; });
        saveOutbox();
        return "dropped";
      }
      if (op.kind === "update" && (existing.kind === "create" || existing.kind === "update")) {
        // Field-wise merge (replace nahi): form row me owner_id jaisi
        // cheezein nahi hotin — poora replace karne se woh kho jatin
        // aur pending row apni Edit/Delete kho deta.
        existing.row = Object.assign({}, existing.row, op.row, { id: existing.id });
        existing.at = op.at || new Date().toISOString();
        existing.nextRetry = 0;existing.blocked=op.blocked;existing.lastError=op.lastError;
        saveOutbox();
        return "merged";
      }
      if (op.kind === "delete" && existing.kind === "update") {
        recOutbox = recOutbox.filter(function (o) { return o !== existing; });
      }
    }
    op.at = op.at || new Date().toISOString();
    op.nextRetry = 0;

    recOutbox.push(op);
    saveOutbox();
    return "queued";
  }
  var writing=false;
  function sendOrMerge(op){
    return recOutbox.some(function(o){return o.id===op.id;})?Promise.resolve({failed:true,status:0}):trySendOp(op);
  }
  function trySendOp(op) {
    // Ek op server ko bhejne ki koshish. Resolve: {failed:false} ya
    // {failed:true, status} — status 0 = network failure, 409 (create
    // pehle se maujood) = kamyabi. Offline ho to koi network call nahi.
    if (!nav.onLine) return Promise.resolve({ failed: true, status: 0 });
    var req;
    if (op.kind === "create") {
      req = recApi("/diesel_records", {
        method: "POST",
        body: JSON.stringify(op.row),
        prefer: "return=representation",
        authToken: authSession.access_token
      });
    } else if (op.kind === "update") {
      req = recApi("/diesel_records?id=eq." + encodeURIComponent(op.id), {
        method: "PATCH",
        body: JSON.stringify(op.row),
        prefer: "return=representation",
        authToken: authSession.access_token
      });
    } else {
      req = recApi("/diesel_records?id=eq." + encodeURIComponent(op.id), {
        method: "DELETE", prefer:"return=representation",
        authToken: authSession.access_token
      });
    }
    return req.then(function (res) {
      if(res.ok)return res.json().then(function(rows){
        return Array.isArray(rows)&&rows.some(function(r){return S(r.id)===S(op.id);})?{failed:false}:{failed:true,status:403};
      });
      if(res.status===409&&op.kind==="create"){
        return recApi("/diesel_records?id=eq."+encodeURIComponent(op.id)+"&select=*").then(function(check){
          if(!check.ok)return {failed:true,status:409};
          return check.json().then(function(rows){
            var same=rows.length===1&&Object.keys(op.row).every(function(k){
              var a=rows[0][k],b=op.row[k];
              return a===b||(k==="record_time"&&a&&b&&a.slice(0,5)===b.slice(0,5));
            });
            return same?{failed:false}:{failed:true,status:409};
          });
        });
      }
      return { failed: true, status: res.status };
    }).catch(function () { return { failed: true, status: 0 }; });
  }
  function flushOutbox(force) {
    // Outbox IN ORDER sync karein. Pehli failure par ruk jayein (order
    // barkarar) — failed op queued rehta hai, backoff ke sath. Kabhi
    // reject nahi karta, taake caller chain (sync/load) chalta rahe.
    // force=true (online aana / sheet khulna) backoff nazar-andaz karke
    // fori try karta hai — ye asli state change hai; 3s cycle (force
    // nahi) backoff ka ehtram karta hai taake failing server ko na kootay.
    if (!recConfigured || !authSession || !authSession.access_token) return Promise.resolve(false);
    if (!nav.onLine || writing || outboxBusy || !recOutbox.length) return Promise.resolve(false);
    var now = Date.now();
    var earliest = Infinity;
    recOutbox.forEach(function (op) { if ((op.nextRetry || 0) < earliest) earliest = op.nextRetry || 0; });
    if (!force && now < earliest) return Promise.resolve(false);
    outboxBusy = true;
    var done = 0;
    function step() {
      if (!recOutbox.length) return Promise.resolve(done);
      if(!authSession)return Promise.resolve(done);
      var op=recOutbox.find(function(o){return !o.blocked&&(!o.actor||o.actor===authSession.user.id)&&(force||!(o.nextRetry>Date.now()));});
      if(!op)return Promise.resolve(done);
      var sent=JSON.stringify(op);
      if (!force && Date.now() < (op.nextRetry || 0)) return Promise.resolve(done);
      return trySendOp(op).then(function (r) {
        if (!r.failed) {
          if(JSON.stringify(op)!==sent){if(op.kind==="create")op.kind="update";saveOutbox();return step();}
          recOutbox=recOutbox.filter(function(o){return o!==op;});
          done += 1;
          saveOutbox();
          return step();
        }
        if (r.status && r.status >= 400 && r.status < 500) {
          op.blocked=rejected(r.status);
          op.lastError = "HTTP " + r.status;
          op.nextRetry = Date.now() + 5 * 60 * 1000;
          dbRej(r.status);
        } else {
          op.lastError = r.status ? ("HTTP " + r.status) : "network";
          op.nextRetry = Date.now() + 30000;
          recMsg("Sync ruk gaya — internet aate hi dobara hoga.", false);
        }
        saveOutbox();
        return op.blocked?step():done;
      });
    }
    return step().then(function (n) {
      outboxBusy = false;renderQueue();
      updateOfflineBadge();
      return n > 0;
    });
  }

  function recApi(path, options) {
    var token = (options && options.authToken) || cfg.SUPABASE_ANON_KEY;
    var headers = {
      apikey: cfg.SUPABASE_ANON_KEY,
      Authorization: "Bearer " + token
    };
    if (options && options.body) headers["Content-Type"] = "application/json";
    if (options && options.prefer) headers.Prefer = options.prefer;
    return fetch(cfg.SUPABASE_URL + "/rest/v1" + path, {
      method: (options && options.method) || "GET",
      headers: headers,
      body: (options && options.body) || undefined
    });
  }
  /* ----- auth: registered users only can save ----- */
  var authSession = null;
  try {
    var stored = LS.getItem("diesel_auth");
    if (stored) authSession = JSON.parse(stored);
  } catch (e) { authSession = null; }
  function authSaveSession(session) {
    authSession = session || null;
    try {
      if (session) LS.setItem("diesel_auth", JSON.stringify(session));
      else LS.removeItem("diesel_auth");
    } catch (e) { /* storage optional */ }
  }
  function authName() {
    if (!authSession || !authSession.user) return "";
    var meta = authSession.user.user_metadata || {};
    return meta.full_name || authSession.user.email || "";
  }
  function authHasRealName() {
    if (!authSession || !authSession.user) return false;
    var meta = authSession.user.user_metadata || {};
    return !!(meta.full_name && S(meta.full_name).trim());
  }
  function isOwnRecord(r) {
    return !!(authSession && authSession.user && r.owner_id &&
      S(r.owner_id) === S(authSession.user.id));
  }
  // v31: admin (config ADMIN_EMAIL) — har record edit/delete kar sakta.
  function isAdmin() {
    var u = authSession && authSession.user;
    return !!(u && u.email && u.email.toLowerCase() === (cfg.ADMIN_EMAIL || "").toLowerCase());
  }
  function canEdit(r) { return isOwnRecord(r) || isAdmin(); }
  function dbRej(s) { recPopup("Record save nahi hua ✗","Database ne reject kiya (HTTP "+s+") — record queue mein mehfooz hai.","err"); notice("HTTP "+s+" — permissions ya data check karein. Settings mein pending changes dekhein."); recMsg("Database ne record reject kiya (HTTP " + s + ") — record queue mein mehfooz hai, admin se SQL check karwayein.", false); }
  function displaySavedBy(r) {
    // Old records saved before the real name was set carry the email
    // as saved_by_name. Once the owner sets his real name, show that
    // name instead of the stored email — mail kabhi display nahi hogi.
    var stored = r.saved_by_name || "";
    if (stored.indexOf("@") !== -1 && authHasRealName() &&
        (isOwnRecord(r) || stored === (authSession.user.email || ""))) {
      return authName();
    }
    return stored;
  }
  function cancelEdit() {
    editingRecordId = null;
    edOrig = null;
    edAdm = false;
    $("recSaveBtn").textContent = "Record Save Karein";
    $("recCancelEditBtn").hidden = true;
  }
  function authCall(path, body, token) {
    return fetch(cfg.SUPABASE_URL + "/auth/v1" + path, {
      method: "POST",
      headers: {
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: "Bearer " + (token || cfg.SUPABASE_ANON_KEY),
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body || {})
    });
  }
  function authMsg(text, ok) {
    var el = $("authMsg");
    el.textContent = text;
    el.className = "form-msg" + (ok ? " ok" : text ? " err" : "");
  }
  function renderAuth() {
    // Logged-in state shows ONLY the header chip + logout icon (no big box).
    // The auth box appears only when it has content: the login form when
    // logged out, or the one-time real-name setup when the name is missing.
    var loggedIn = !!authSession;
    D.querySelector(".login-title").textContent=loggedIn?"Apna naam set karein":"Login";
    $("authLoggedOut").hidden = loggedIn;
    $("authNameSetup").hidden = !loggedIn || authHasRealName();
    $("navAuthTxt").textContent = loggedIn ? authName() : "Login";
    $("navAvatar").textContent = loggedIn ? authName().trim().charAt(0).toUpperCase() : "";
    $("navAvatar").hidden = !loggedIn;
    $("setUser").textContent = loggedIn ? authName() : "Visitor — login nahi hai";
    $("setAuthTxt").textContent = loggedIn ? "Logout" : "Login";
    if (!loggedIn && editingRecordId) {
      cancelEdit();
    }
    $("recSaveBtn").disabled = !recConfigured || !!writing;
  }
  var authBusy = false;
  function authStamp(s) {
    if (s && s.expires_in) s.expires_at = Date.now() + s.expires_in * 1000;
    return s;
  }
  function authAdopt() {
    // Doosri tab/device ne refresh kar liya ho to us ka naya session
    // apna lein — purane refresh token par 400/401 aana logout nahi.
    try {
      var raw = LS.getItem("diesel_auth");
      if (!raw) return false;
      var st = JSON.parse(raw);
      if (st && st.access_token && (!authSession || st.access_token !== authSession.access_token)) {
        authSession = st;
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }
  function authRefresh() {
    // Access token (1 ghanta) khatam hone se pehle refresh — session
    // kabhi khud se logout na ho. Sirf 400/401 invalid token par
    // expired; network/5xx par session barkarar, baad mein dobara
    // try hoga (timer har 20 min koshish karta hai). Aik waqt mein
    // sirf aik refresh (doosri tab ke sath race nahi).
    if (authBusy) return Promise.resolve({ inFlight: true });
    if (!authSession || !authSession.refresh_token) return Promise.resolve({ expired: true });
    var original=authSession; authBusy = true;
    return authCall("/token?grant_type=refresh_token", { refresh_token: authSession.refresh_token })
      .then(function (r) {
        if(original!==authSession)return {transient:true};
        if (r.ok) return r.json().then(function (s) { if(original!==authSession)return {transient:true}; authSaveSession(authStamp(s)); return { ok: true }; });
        if (r.status === 400 || r.status === 401) return authAdopt() ? { ok: true } : { expired: true };
        return { transient: true };
      })
      .catch(function () { return { transient: true }; })
      .then(function (out) { authBusy = false; return out; });
  }
  function authDone(out) {
    if (out && out.expired) {
      authSaveSession(null);
      notice("Session khatam — dobara login karein."); authMsg("Session khatam ho gaya — dobara login karein.", false);
    }
    renderAuth();
  }
  function authKeep(fromBoot) {
    // Token khatam hone se 10 min pehle refresh kar lo. expires_at
    // nahi hai (purana session) to boot par kuch nahi — sheet khulte
    // waqt aik dafa refresh kar ke expires_at lag jata hai.
    if (!authSession || !authSession.access_token) return;
    if (!authSession.expires_at) { if (!fromBoot && authSession.refresh_token) authRefresh().then(authDone); return; }
    if (Date.now() > authSession.expires_at - 600000) authRefresh().then(authDone);
  }
  function authValidate() {
    // Session check: EXPIRED token (401/403 + refresh fail) par hi logout;
    // network failure ya transient server error par session BARKARAR
    // rehta hai — offline user cache + outbox se kaam karta rahega.
    if (!authSession || !authSession.access_token || authBusy) { renderAuth(); return; }
    var checking=authSession;
    fetch(cfg.SUPABASE_URL + "/auth/v1/user", {
      headers: {
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: "Bearer " + authSession.access_token
      }
    }).then(function (res) {
      if (res.ok) {
        return res.json().then(function (user) { return { user: user }; });
      }
      if (res.status === 401 || res.status === 403) {
        return authRefresh().then(function (out) {
          if (out.ok) return { user: authSession.user };
          if (out.expired) throw { expired: true };
          throw { transient: true };
        });
      }
      throw { transient: true };
    }).then(function (out) {
      if (out && out.user && authSession && checking===authSession) {
        authSession.user = out.user;
        authSaveSession(authSession);
      }
      renderAuth();
    }).catch(function (err) {
      if (err && err.expired && checking===authSession) {
        authSaveSession(null);
        notice("Session khatam — dobara login karein."); authMsg("Session khatam ho gaya — dobara login karein.", false);
      }
      // Network failure / transient error: session barkarar.
      renderAuth();
    });
  }
  function recMsg(text, ok) {
    [$("recMsg"), $("histMsg")].forEach(function (elm) {
      if (!elm) return;
      elm.textContent = text;
      elm.className = "form-msg" + (ok ? " ok" : text ? " err" : "");
    });
  }
  function distinctSorted(values) {
    var seen = {};
    var out = [];
    values.forEach(function (v) {
      if (v && !seen[v]) { seen[v] = true; out.push(v); }
    });
    out.sort();
    out.reverse();
    return out;
  }
  function renderPickerList(elId, values, selected, labelFn, onPick) {
    var box = $(elId);
    box.innerHTML = "";
    if (values.length === 0) {
      var note = el("span");
      note.className = "rec-empty";
      note.textContent = "Abhi koi record nahi hai.";
      box.appendChild(note);
      return;
    }
    values.forEach(function (v) {
      var b = el("button");
      b.type = "button";
      b.className = "chip" + (v === selected ? " chip-active" : "");
      b.textContent = labelFn(v);
      on(b, function () { onPick(v); });
      box.appendChild(b);
    });
  }
  function renderPickers() {
    // v42: Monthly = 12 short month chips (Jan..Dec) + year chips;
    // Yearly/Monthly years DYNAMIC hain — sirf wohi saal jin ke records
    // hain (plus current year fallback), koi hardcoded future year nahi.
    // Weekly: weeks that have records, plus the current week.
    var today = localISODate(new Date());
    var curYear = PI(today.slice(0, 4), 10);
    var yearRange = distinctSorted(allRecords.map(function (r) {
      return r.record_date ? S(r.record_date).slice(0, 4) : "";
    }));
    if(!yearRange.length)yearRange.push(S(curYear));
    var weeks = distinctSorted(allRecords.map(function (r) {
      return r.record_date ? weekStartISO(r.record_date) : "";
    }).concat([weekStartISO(today)]));
    if(!recSelectedMonth&&allRecords.length){
      var months=distinctSorted(allRecords.map(function(r){return S(r.record_date||"").slice(0,7);}));
      recSelectedMonth=months.includes(today.slice(0,7))?today.slice(0,7):months[0]||today.slice(0,7);
    }
    if (!recSelectedWeek && weeks.length) recSelectedWeek = weeks[0];
    if(!recSelectedYear&&allRecords.length)recSelectedYear=yearRange[0];
    var selMonthNum = recSelectedMonth.slice(5, 7)||today.slice(5,7);
    var selMonthYear = recSelectedMonth.slice(0, 4)||S(curYear);
    var allMonths = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
    renderPickerList("monthList", allMonths, selMonthNum, function (v) {
      return MONTH_NAMES[PI(v, 10) - 1].slice(0, 3);
    }, function (v) {
      recSelectedMonth = selMonthYear + "-" + v; renderPickers(); renderRecList();
    });
    renderPickerList("monthYearList", yearRange, selMonthYear, function (v) { return v; }, function (v) {
      recSelectedMonth = v + "-" + selMonthNum; renderPickers(); renderRecList();
    });
    renderPickerList("weekList", weeks, recSelectedWeek, weekLabel, function (v) {
      recSelectedWeek = v; renderPickers(); renderRecList();
    });
    renderPickerList("yearList", yearRange, recSelectedYear, function (v) { return v; }, function (v) {
      recSelectedYear = v; renderPickers(); renderRecList();
    });
  }
  function updatePickerVisibility() {
    $("monthPicker").hidden = recFilter !== "monthly";
    $("weekPicker").hidden = recFilter !== "weekly";
    $("yearPicker").hidden = recFilter !== "yearly";
    $("customDates").hidden = recFilter !== "custom";
  }
  function renderRecList() {
    if (curPage === "graph") renderGraph();
    var filtered = filterRecords(allRecords, recFilter, recCustomFrom, recCustomTo, new Date(), {
      month: recSelectedMonth, week: recSelectedWeek, year: recSelectedYear
    });
    recShown = searchRecords(filtered, recQuery);
    var totals = sumTotals(recShown);
    $("totLitres").textContent = fmt2(totals.litres);
    $("totKg").textContent = fmt2(totals.kg);
    $("totCount").textContent = totals.count + " records";
    var list = $("recList");
    var previous=new Map(Array.from(list.children,function(n){return [n.dataset.row,n];})),cursor=list.firstChild;
    function place(n,key){
      n.dataset.row=key;
      if(cursor!==n)list.insertBefore(n,cursor);
      cursor=n.nextSibling;
    }
    $("recDownload").disabled=$("recReport").disabled=!recShown.length;
    if (recShown.length === 0) {
      var e = el("p");
      e.className = "rec-empty";
      e.textContent = "Koi record nahi mila.";
      list.replaceChildren(e);
      return;
    }
    // v32: month-wise groups (filter/search ke shown records se hi
    // header total/count), month ke andar wahi date-wise order.
    var groups = [], gmap = {};
    recShown.forEach(function (r) {
      var k = S(r.record_date || "").slice(0, 7) || "—";
      if (!gmap[k]) { gmap[k] = { k: k, rows: [], litres: 0 }; groups.push(gmap[k]); }
      gmap[k].rows.push(r);
      gmap[k].litres += P(r.diesel_litres) || 0;
    });
    groups.forEach(function (g) {
      var mh = el("div");
      mh.className = "rec-month";
      var mp = g.k.split("-");
      mh.textContent = (mp.length === 2 ? MONTH_NAMES[PI(mp[1], 10) - 1] + " " + mp[0] : g.k) +
        "  •  " + fmt2(g.litres) + " L  •  " + g.rows.length + (g.rows.length === 1 ? " record" : " records");
      var old=previous.get("month"+g.k);
      place(old&&old.textContent===mh.textContent?old:mh,"month"+g.k);
      g.rows.forEach(function (r) {
      var sig=JSON.stringify([r,canEdit(r),authName()]),prior=previous.get(S(r.id));
      if(prior&&prior.signature===sig)return place(prior,S(r.id));
      var item=el("div");item.signature=sig;
      item.className = "rec-item";
      item.title = "Preview";
      var preview=el("button");preview.type="button";preview.className="row-preview";
      on(preview,function(){openPreview(r);});
      var top = el("div");
      top.className = "rec-top";
      var v = el("span");
      v.textContent = r.vehicle_number || r.company_name || "";
      var q = el("span");
      q.className = "rec-qty";
      q.textContent = fmt2(P(r.diesel_litres) || 0) + " L • " +
        fmt2(P(r.diesel_kg) || 0) + " KG";
      top.appendChild(v);
      top.appendChild(q);
      var meta = el("div");
      meta.className = "rec-meta";
      var byName = displaySavedBy(r);
      // v47 ROW list (card nahi): line2 date/time + driver + receiver,
      // line3 company + temp + density; khaali fields skip. Sirf EK
      // naam: Receiver ho to wohi, warna By (PSO par koi naam nahi,
      // company title me hai is liye line3 me dobara nahi).
      var line2 = [(r.record_date || "") +
          (r.record_time ? " " + S(r.record_time).slice(0, 5) : ""),
        r.driver_name ? "Driver: " + r.driver_name : "",
        r.receiver_name ? "Receiver: " + r.receiver_name
          : (r.vehicle_number && byName ? "By: " + byName : "")
      ].filter(Boolean).join("  •  ");
      var line3 = [
        r.vehicle_number && r.company_name ? "Company: " + r.company_name : "",
        r.diesel_temperature != null ? "Temp: " + fmtCsvNum(r.diesel_temperature) + "°C" : "",
        r.diesel_density_g_per_l != null ? "Density (kg/L): " + kgPerL(r.diesel_density_g_per_l).toFixed(3) : "",
        r._pending ? "⏳ Sync pending" : ""
      ].filter(Boolean).join("  •  ");
      [line2, line3].forEach(function (t) {
        if (!t) return;
        var ln = el("div");
        ln.className = "rec-line";
        ln.textContent = t;
        meta.appendChild(ln);
      });
      preview.append(top,meta);item.appendChild(preview);
      // Edit/Delete apne record par, ya admin (har record par). Asli rok
      // database ki RLS policy hai, ye sirf UI hai.
      if (canEdit(r)) {
        var actions = el("div");
        actions.className = "rec-actions";
        var editBtn = el("button");
        editBtn.type = "button";
        editBtn.textContent = "Edit";
        on(editBtn, function () { startEdit(r); });
        var delBtn = el("button");
        delBtn.type = "button";
        delBtn.className = "rec-del";
        delBtn.textContent = "Delete";
        on(delBtn, function () { deleteRecord(r); });
        actions.appendChild(editBtn);
        actions.appendChild(delBtn);
        item.appendChild(actions);
      }
      place(item,S(r.id));
      });
    });
    while(cursor){var next=cursor.nextSibling;cursor.remove();cursor=next;}
  }
  // v32: single-record preview (tap card; visitor ko bhi, view-only).
  // v45: preview enhance + Download Pic (Canvas PNG) + Share.
  var pvRecord = null;
  function pvHero(r) {
    return (r.vehicle_number || r.company_name || "—") + "  •  " +
      fmt2(P(r.diesel_litres) || 0) + " L";
  }
  function pvRows(r) {
    // v46: Receiver aur Saved By ek hi shakhs — naam sirf EK bar.
    // Saved By tab hi jab Receiver se alag ho (ya Receiver khaali).
    var sb = r.vehicle_number ? displaySavedBy(r) : "";
    if (sb && r.receiver_name &&
        S(sb).trim().toLowerCase() === S(r.receiver_name).trim().toLowerCase()) sb = "";
    return [
      ["Date", r.record_date], ["Time", r.record_time ? S(r.record_time).slice(0, 5) : ""],
      ["Vehicle", r.vehicle_number], ["Driver", r.driver_name],
      ["Company", r.company_name], ["Receiver", r.receiver_name],
      ["Temp", r.diesel_temperature != null ? fmtCsvNum(r.diesel_temperature) + "°C" : ""],
      ["Density (kg/L)", r.diesel_density_g_per_l != null ? kgPerL(r.diesel_density_g_per_l).toFixed(3) : ""],
      ["Diesel (Litres)", fmt2(P(r.diesel_litres) || 0) + " L"],
      ["Diesel (KG)", fmt2(P(r.diesel_kg) || 0) + " KG"],
      ["Saved By", sb],
      ["Status", r._pending ? "⏳ Sync pending" : ""]
    ].filter(function (p) { return !!p[1]; });
  }
  function openPreview(r) {
    pvRecord = r;
    var body = $("pvBody");
    body.innerHTML = "";
    $("pvMsg").textContent = "";
    var co = el("div");
    co.className = "pv-co";
    co.textContent = "FUTURE FASHION (PVT.) LTD, LAHORE";
    body.appendChild(co);
    var hero = el("div");
    hero.className = "pv-hero";
    hero.textContent = pvHero(r);
    body.appendChild(hero);
    pvRows(r).forEach(function (p) {
      var row = el("div");
      row.className = "pv-row";
      var a = el("span"); a.textContent = p[0];
      var b = el("strong"); b.textContent = p[1];
      row.appendChild(a); row.appendChild(b); body.appendChild(row);
    });
    $("pvEdit").hidden = !canEdit(r);
    $("recPreview").hidden = false;
    navPush("pv");
  }
  function pvCanvas(r) {
    var rows = pvRows(r), W = 1080, P = 72, H = 600 + rows.length * 96;
    var cv = el("canvas"); cv.width = W; cv.height = H;
    var x = cv.getContext("2d");
    function rr(a, b, w, h, d) {
      x.beginPath(); x.moveTo(a + d, b);
      x.arcTo(a + w, b, a + w, b + h, d); x.arcTo(a + w, b + h, a, b + h, d);
      x.arcTo(a, b + h, a, b, d); x.arcTo(a, b, a + w, b, d); x.closePath();
    }
    function T(t, px, y, size, color, bold, align, maxW) {
      x.textAlign = align; x.fillStyle = color;
      do { x.font = (bold ? "bold " : "") + size + "px Arial"; size -= 4; }
      while (size > 26 && x.measureText(t).width > maxW);
      if(x.measureText(t).width>maxW&&align==="right"){
        var mid=M.ceil(t.length/2);
        x.fillText(t.slice(0,mid),px,y-21,maxW);x.fillText(t.slice(mid),px,y+12,maxW);
      }else x.fillText(t,px,y,maxW);
    }
    var g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#14532d"); g.addColorStop(1, "#0a2e1a");
    rr(16, 16, W - 32, H - 32, 56); x.fillStyle = g; x.fill();
    x.strokeStyle = "#e9ba4e"; x.lineWidth = 4; x.stroke();
    T("FUTURE FASHION (PVT.) LTD, LAHORE", W / 2, 112, 40, "#e9ba4e", 1, "center", W - 144);
    T("Record Preview", W / 2, 196, 62, "#fff", 1, "center", W - 144);
    g = x.createLinearGradient(P, 0, W - P, 0);
    g.addColorStop(0, "#f3d27a"); g.addColorStop(1, "#e9ba4e");
    rr(P, 238, W - 2 * P, 118, 34); x.fillStyle = g; x.fill();
    T(pvHero(r), W / 2, 316, 58, "#0b3d20", 1, "center", W - 200);
    var y = 430;
    rows.forEach(function (p) {
      T(p[0], P, y + 58, 42, "#9db8a6", 0, "left", 360);
      T(S(p[1]), W - P, y + 58, 46, "#fff", 1, "right", W - 524);
      x.strokeStyle = "#2a6b45"; x.lineWidth = 2; x.setLineDash([8, 8]);
      x.beginPath(); x.moveTo(P, y + 88); x.lineTo(W - P, y + 88); x.stroke();
      x.setLineDash([]); y += 96;
    });
    T("Diesel Incoming Stock Register", W / 2, y + 76, 40, "#e9ba4e", 1, "center", W - 144);
    T(S(r.record_date || ""), W / 2, y + 130, 36, "#9db8a6", 0, "center", W - 144);
    return cv;
  }
  function pvFileName(r) { return "diesel-record-" + (r.record_date || "record") + "-" + S(r.vehicle_number||"PSO").replace(/[^a-z0-9-]/gi,"_")+"-"+r.id+".png"; }
  function pvBlob(r, cb) {
    var cv = pvCanvas(r);
    if (cv.toBlob) cv.toBlob(cb, "image/png"); else cb(null);
  }
  function pvDownload(r, b) {
    var a = el("a"); a.href = URL.createObjectURL(b); a.download = pvFileName(r);
    D.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function pvText(r) {
    return "Future Fashion (Pvt.) Ltd, Lahore\nRecord Preview\n" + pvHero(r) + "\n" +
      pvRows(r).map(function (p) { return p[0] + ": " + p[1]; }).join("\n") +
      "\nDiesel Incoming Stock Register";
  }
  function pvNote(t) { $("pvMsg").textContent = t; }
  on($("pvDownload"), function () {
    var current=pvRecord;if(current)pvBlob(current, function (b) {
      if (b) { pvDownload(current, b); pvNote("Pic download ho gayi hai."); }
      else pvNote("Pic nahi ban saki, dobara try karein.");
    });
  });
  on($("pvShare"), function () {
    if (!pvRecord) return;
    var r = pvRecord;
    pvBlob(r, function (b) {
      var f = null;
      try { if (b) f = new File([b], pvFileName(r), { type: "image/png" }); } catch (e) {}
      if (f && nav.canShare && nav.canShare({ files: [f] }))
        nav.share({ files: [f], title: "Diesel Record", text: pvText(r) }).catch(function(e){if(e.name!=="AbortError")pvNote("Share nahi hua. Download Pic use karein.");});
      else if (nav.share)
        nav.share({ title: "Diesel Record", text: pvText(r) }).catch(function(e){if(e.name!=="AbortError")pvNote("Share nahi hua. Download Pic use karein.");});
      else if (b) {
        pvDownload(r, b);
        pvNote("Share nahi hai — pic download kar di hai, WhatsApp par bhej dein.");
      } else pvNote("Share nahi ho saka, Download Pic use karein.");
    });
  });
  function closePreviewRaw() { $("recPreview").hidden = true; pvRecord = null; }
  function closePreview() { history.back(); }
  on($("pvClose"), closePreview);
  on($("recPreview"), function (ev) { if (ev.target === $("recPreview")) closePreview(); });
  on($("pvEdit"), function () {
    var r=pvRecord; backThen(function(){if(r)startEdit(r);});
  });
  D.addEventListener("keydown", function (ev) {
    if(ev.key!=="Escape"||$("confirmBox").open)return;
    if(!$("setMenu").hidden)closeMenu();
    else if(curPage!=="home"||history.state.layer)history.back();
  });
  function startEdit(r) {
    if (!canEdit(r)) {
      recMsg("Sirf apna record edit ho sakta hai.", false);
      return;
    }
    editingRecordId = r.id;
    edOrig = r;
    edAdm = isAdmin() && !isOwnRecord(r);
    $("recVehicle").value = r.vehicle_number || "";
    $("recDriver").value = r.driver_name || "";
    $("recCompany").value = r.company_name || "";
    $("recDate").value = r.record_date || "";
    $("recTime").value = r.record_time ? S(r.record_time).slice(0, 5) : "";
    $("recLitres").value = r.diesel_litres != null ? r.diesel_litres : "";
    $("recKg").value = r.diesel_kg != null ? r.diesel_kg : "";
    $("recTemp").value = r.diesel_temperature != null ? r.diesel_temperature : "";
    $("recDensity").value = r.diesel_density_g_per_l != null ? kgPerL(r.diesel_density_g_per_l) : "";
    $("recSaveBtn").textContent = "Record Update Karein";
    $("recCancelEditBtn").hidden = false;
    recMsg("Edit mode: apna record update karein, phir Record Update Karein dabayein.", true);
    showPage("record");
    setTimeout(function () { $("recVehicle").focus(); }, 60);
  }
  function deleteRecord(r) {
    if (!canEdit(r)) {
      recMsg("Sirf apna record delete ho sakta hai.", false);
      return;
    }
    var info=[r.vehicle_number||r.company_name,r.record_date,(r.diesel_litres||0)+" L"].join(" • ");
    askConfirm("Record Delete karein?",info+"\nYe record delete ho jayega.","Delete karein",true).then(function(ok){
      if(!ok||!canEdit(r))return;
      return askConfirm("Pakka Delete?","Dobara confirm karein — "+info+" hamesha ke liye delete ho jayega.","Pakka delete",true);
    }).then(function(ok){ if(ok&&canEdit(r))removeConfirmed(r); });
  }
  function removeConfirmed(r){
    if(outboxBusy)return notice("Sync complete hone dein.");
    var op = { kind: "delete", actor:authSession.user.id, id: r.id };
    sendOrMerge(op).then(function (res) {
      if (!res.failed) {
        recMsg("Record delete ho gaya.", true);
        recPopup("Record delete ho gaya ✓", recDetail(r), "ok");
        if (editingRecordId === r.id) cancelEdit();
        loadRecords();
        return;
      }
      var q = queueOp(op,res.status);
      if (q === "dropped") {
        // Pending create hi tha — server par gaya hi nahi tha.
        applyOutboxToList();
        renderPickers();
        renderRecList();
        recMsg("Record delete ho gaya (offline — abhi server par save hi nahi hua tha).", true);
        recPopup("Record delete ho gaya ✓", recDetail(r)+" — server par gaya hi nahi tha.", "ok");
        if (editingRecordId === r.id) cancelEdit();
        return;
      }
      applyOutboxToList();
      renderPickers();
      renderRecList();
      if (editingRecordId === r.id) cancelEdit();
      recMsg(!nav.onLine || res.status === 0
        ? "Internet nahi hai — record delete queue mein hai, internet aate hi sync hoga."
        : "Record delete queue mein hai — internet/database theek hote hi sync hoga.", false);
      recPopup("Record delete queue mein hai", recDetail(r)+" — internet aate hi sync hoga.", "warn");
    });
  }
  on($("recCancelEditBtn"), function () {
    cancelEdit();
    $("recVehicle").value = "";
    $("recDriver").value = "";
    $("recCompany").value = "";
    $("recLitres").value = "";
    $("recKg").value = "";
    $("recTemp").value = "";
    $("recDensity").value = "";
    recMsg("", true);
  });
  function fetchRecordsRows() {
    var rows=[],seen=new Set();
    async function page(){
      var res=await recApi("/diesel_records?select=*&order=record_date.desc,created_at.desc,id.desc&limit=500&offset="+rows.length,{prefer:"count=exact"});
      var total=(res.headers.get("Content-Range")||"").split("/")[1];
      if(res.status===416&&N(total)===rows.length)return rows;
      if(!res.ok)throw Error("HTTP "+res.status);
      var batch=await res.json();
      if(!Array.isArray(batch))throw Error("Invalid records");
      if(!batch.length){
        if(N(total)>rows.length)throw Error("Incomplete records");
        return rows;
      }
      for(var r of batch){
        if(seen.has(r.id))throw Error("Records changed during sync");
        seen.add(r.id);rows.push(r);
      }
      return rows.length===N(total)?rows:page();
    }
    return page();
  }
  function loadRecords() {
    if (!recConfigured) { renderRecList(); return; }
    fetchRecordsRows()
      .then(function (rows) {
        checkNewRecords(rows || []);
        serverRecords = rows || [];
        saveRecCache();
        applyOutboxToList();
        renderPickers();
        renderRecList();
      })
      .catch(function () {
        if (!nav.onLine) {
          // Offline: aakhri saved list cache se dikhayein (visitor ko bhi).
          if (!serverRecords.length) {
            var cached = loadRecCache();
            if (cached) serverRecords = cached;
          }
          applyOutboxToList();
          renderPickers();
          renderRecList();
          recMsg(serverRecords.length
            ? "Internet nahi hai — aakhri saved records dikhaye ja rahe hain."
            : "Internet nahi hai — records dekhne ke liye online hona zaroori hai.", false);
        } else {
          recMsg("Records load nahi hue — database/table check karein.", false);
          renderRecList();
        }
        updateOfflineBadge();
      });
  }
  // Auto-sync: sheet khuli ho to list khud-ba-khud update hogi,
  // refresh dabane ki zaroorat nahi. Har 3 second me database se
  // chup-chaap check hota hai; dobara render SIRF tab jab data badla
  // ho (na filter badalta hai, na search, na khula hua form).
  // Ownership ID se pehchani jati hai (owner_id = login wali ID),
  // is liye jis marzi device se usi ID se login ho, us ke apne
  // records par Edit/Delete khud aa jayenge.
  var recSyncTimer = null;
  function recordsSignature(rows) {
    return (rows || []).map(function (r) {
      return [r.id, r.record_date, r.record_time, r.vehicle_number,
        r.driver_name, r.company_name, r.receiver_name, r.saved_by_name,
        r.diesel_litres, r.diesel_kg, r.diesel_temperature,
        r.diesel_density_g_per_l, r.owner_id].join("|");
    }).join("\n");
  }
  var recSyncBusy = false;
  function syncRecords() {
    if (!nav.onLine || !recConfigured || recSyncBusy) return;
    if (!notifyOn && (D.hidden || (recOverlay.hidden && $("histOverlay").hidden && $("graphOverlay").hidden))) return;
    recSyncBusy = true;
    // Pehle outbox flush (internet aate hi queued ops sync hon), phir
    // server se taaza list — signature ka mawazna SIRF server list se,
    // warna pending overlay har cycle me dobara render karwayega.
    var flushed=false;
    flushOutbox()
      .then(function (changed) { flushed=changed;return fetchRecordsRows(); })
      .then(function (rows) {
        rows = rows || [];
        if (flushed || recordsSignature(rows) !== recordsSignature(serverRecords)) {
          checkNewRecords(rows);
          serverRecords = rows;
          saveRecCache();
          applyOutboxToList();
          renderPickers();
          renderRecList();
        }
      })
      .catch(function () { /* khamoshi: agla cycle phir try karega */ })
      .then(function () { recSyncBusy = false; });
  }
  function startRecordSync() {
    stopRecordSync();
    recSyncTimer = setInterval(syncRecords, 25000);
  }
  function stopRecordSync() {
    if (recSyncTimer) { clearInterval(recSyncTimer); recSyncTimer = null; }
  }
  // Tab par wapas aate hi fori check (doosri device/tab se login ya
  // record ke baad bhi refresh ki zaroorat nahi).
  D.addEventListener("visibilitychange", function () {
    if (!D.hidden) syncRecords();
  });
  addEventListener("focus", function () { syncRecords(); });
  addEventListener("online", function () {
    updateOfflineBadge();
    flushOutbox(true).then(function(changed){if(changed)loadRecords();else syncRecords();});
  });
  addEventListener("offline", function () { updateOfflineBadge(); });
  var prepDone = false;
  function prepRecords() {
    $("recSetupNote").hidden = recConfigured;
    renderAuth();
    if (recConfigured) authKeep(false);
    if (!$("recDate").value) $("recDate").value = localISODate(new Date());
    if (!$("recTime").value) {
      var now = new Date();
      var hh = S(now.getHours());
      if (hh.length < 2) hh = "0" + hh;
      var mm = S(now.getMinutes());
      if (mm.length < 2) mm = "0" + mm;
      $("recTime").value = hh + ":" + mm;
    }
    if (!prepDone) {
      prepDone = true;
      serverRecords=loadRecCache()||[];
      applyOutboxToList();renderPickers();renderRecList();
      flushOutbox(true).then(function () { loadRecords(); });
    }
    startRecordSync();
    updateOfflineBadge();
  }
  /* v50 phone/browser back: preview pehle band (History par raho),
     warna kisi bhi page se Home — app band nahi hoti. */
  addEventListener("popstate",function(e){
    var st=e.state||{v:"home"}, fn=afterBack;
    afterBack=null;
    if(confirmClosing){confirmClosing=false;return;}
    if(confirmResolve){finishConfirm(false,true);return;}
    if(menuClosing){menuClosing=false;if(fn)fn();return;}
    var hadLayer=!$("setMenu").hidden||!$("recPreview").hidden;
    closeSet(); closePreviewRaw();
    if(hadLayer && focusBefore) focusBefore.focus({preventScroll:true});
    loginFrom=st.from||"home";
    if(st.v==="login"&&authHasRealName())return history.back();
    if(curPage!==st.v)setPage(st.v);
    if(st.layer)history.replaceState(state(),"");
    if(fn)fn();
  });

  on($("authPwToggle"), function () {
    var pw = $("authPassword");
    var show = pw.type === "password";
    pw.type = show ? "text" : "password";
    $("authPwToggle").textContent = show ? "🙈" : "👁️";
    $("authPwToggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
    if(matchMedia("(pointer:fine)").matches)pw.focus();
  });
  var loginBusy = false, loginWait=0;
  function doLogin() {
    if(loginBusy||Date.now()<loginWait)return;
    if (!recConfigured) { authMsg("Database setup pending — pehle Supabase set karein.", false); return; }
    var email = $("authEmail").value.trim().toLowerCase();
    var password = $("authPassword").value;
    if (!email || !password) { authMsg("Email aur password zaroori hain.", false); return; }
    loginBusy = true;
    var btn = $("authLoginBtn");
    btn.disabled = true; btn.textContent = "Login ho raha hai…";
    authMsg("", true);
    authCall("/token?grant_type=password", { email: email, password: password })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (s) {
          if (!res.ok) {
            var m = (s && (s.error_description || s.msg || s.message)) || "";
            throw new Error(res.status + " " + m);
          }
          return s;
        });
      })
      .then(function (s) {
        if (!s || !s.access_token) throw new Error("no token");
        authSaveSession(authStamp(s));
        $("authPassword").value = "";
        if($("authPassword").type==="text")$("authPwToggle").click();
        notice(authHasRealName()?"Login ho gaya.":"Login ho gaya. Ab apna naam likhein.");
        authMsg("Login ho gaya.", true);
        renderAuth();
        loadRecords(); askNotifyOnce();
        if(curPage==="login"&&authHasRealName())showPage(loginFrom);
      })
      .catch(function (e) {
        var m = S(e && e.message || "");
        if(/429|rate limit/i.test(m))loginWait=Date.now()+60000;
        authMsg(!nav.onLine
          ? "Internet nahi hai — login ke liye online hona zaroori hai."
          : /429|rate/i.test(m) ? "Bohat zyada koshish ho gayi — thodi der baad dobara try karein."
          : /invalid|credentials|400/i.test(m) ? "Login nahi hua — email ya password ghalat hai, dobara check karein."
          : "Login nahi hua — internet check kar ke dobara try karein.", false);
      })
      .then(function () {
        loginBusy = false;
        (function tick(){
          var seconds=Math.ceil((loginWait-Date.now())/1000);
          btn.disabled=seconds>0; btn.textContent=seconds>0?"Retry in "+seconds+"s":"Login";
          if(seconds>0)setTimeout(tick,1000);
        })();
      });
  }
  $("authForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    doLogin();
  });
  function doLogout() {
    if(recOutbox.length){
      askConfirm("Sync Pending Hai","Kuch changes abhi sync nahi hue. Phir bhi logout karein?","Logout karein",true)
        .then(function(ok){ if(ok)doLogoutNow(); });
      return;
    }
    doLogoutNow();
  }
  function doLogoutNow() {
    if(writing||outboxBusy)return notice("Sync complete hone dein.");
    if (authSession && authSession.access_token) {
      authCall("/logout", {}, authSession.access_token).catch(function () { /* ignore */ });
    }
    authSaveSession(null);
    renderAuth();
    renderRecList();
    openLogin();
    authMsg("Logout ho gaya.", true);
  }
  on($("authSaveNameBtn"), function () {
    var nameEl = $("authNameMsg");
    var name = $("authRealName").value.trim();
    if (!name) {
      nameEl.textContent = "Apna real naam likhein.";
      nameEl.className = "form-msg err";
      return;
    }
    if (!authSession || !authSession.access_token) return;
    fetch(cfg.SUPABASE_URL + "/auth/v1/user", {
      method: "PUT",
      headers: {
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: "Bearer " + authSession.access_token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ data: { full_name: name } })
    }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (user) {
      authSession.user = user;
      authSaveSession(authSession);
      nameEl.textContent = "Naam save ho gaya — ab har record me yehi naam aayega.";
      nameEl.className = "form-msg ok";
      renderAuth();
      renderRecList();
      if (curPage === "login") showPage(loginFrom);
    }).catch(function () {
      nameEl.textContent = !nav.onLine
        ? "Internet nahi hai — naam save karne ke liye online hona zaroori hai."
        : "Naam save nahi hua — dobara try karein.";
      nameEl.className = "form-msg err";
    });
  });

  // v71 (Boss): yahan koi auto-calc listener NAHI hai. Litres, KG,
  // Temp aur Density jo user likhe wahi save hoga — ek badalne se
  // doosra kabhi khud nahi badlega.

  $("recForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (!recConfigured) {
      recMsg("Database setup pending — pehle config.js mein Supabase set karein.", false);
      return;
    }
    if (!authSession) {
      recMsg("Record save karne ke liye pehle login karein — visitor sirf dekh sakte hain.", false);
      openLogin();
      return;
    }
    // Real name ke baghair save bilkul nahi: warna trigger ka email
    // fallback phir By me mail le aayega. Naam set karein, phir save.
    if (!authHasRealName()) {
      recMsg("Pehle apna real naam set karein — login page par naam likhein, phir record save karein. Email se record save nahi hoga.", false);
      openLogin();
      return;
    }
    var vehicle = $("recVehicle").value.trim();
    var driver = $("recDriver").value.trim();
    var date = $("recDate").value;
    var litres = toNum($("recLitres").value);
    var kg = toNum($("recKg").value);
    // v17: Temperature (°C) + Density (kg/L) — dono optional; khaali ho to
    // null save hoga (report mein "—"). Density 0 ya manfi nahi ho sakti.
    var tempRaw = toNum($("recTemp").value);
    var densRaw = toNum($("recDensity").value);
    var tempVal = isNum(tempRaw) ? tempRaw : null;
    var densVal = (isNum(densRaw) && densRaw > 0) ? kgPerL(densRaw) : null;
    // At least one positive quantity is required.
    var hasLitres = isNum(litres) && litres > 0;
    var hasKg = isNum(kg) && kg > 0;
    var legacy=edOrig&&!edOrig.vehicle_number&&!edOrig.driver_name&&edOrig.company_name==="PSO Off Road";
    if ((!legacy&&(!vehicle||!driver)) || !date || (!hasLitres && !hasKg)) {
      recMsg("Vehicle, Driver, Date zaroori hain, aur Litres ya KG me se kam az kam ek value zaroori hai.", false);
      recPopup("Record save nahi hua ✗","Vehicle, Driver, Date aur Litres/KG zaroori hain.","err");
      return;
    }
    if(densVal)$("recDensity").value=densVal;
    if(!$("recForm").checkValidity()||litres<0||kg<0)return recMsg("Temp −10 se 60 °C, density 0.5 se 1.5 kg/L aur quantity zero ya zyada honi chahiye.",false);
    var warnings=[];
    if(date>localISODate(new Date()))warnings.push("Date future ki hai.");
    if(allRecords.some(function(r){return r.id!==editingRecordId&&r.record_date===date&&S(r.vehicle_number||"").trim().toLowerCase()===vehicle.toLowerCase()&&N(r.diesel_litres)===(hasLitres?litres:0);}))warnings.push("Isi vehicle, date aur litres ka record maujood hai.");
    if(warnings.length){
      askConfirm("Record Check Karein",warnings.join("\n")+"\nPhir bhi save karein?","Phir bhi save karein",false)
        .then(function(ok){ if(ok)doSaveRecord(); });
      return;
    }
    doSaveRecord();
    function doSaveRecord() {
    // Receiver box khatam: receiver seedha logged-in user ka real naam —
    // admin doosre ka record edit kare to asal receiver/saved-by mehfooz.
    var row = {
      vehicle_number: vehicle || edOrig.vehicle_number,
      driver_name: driver || edOrig.driver_name,
      company_name: $("recCompany").value.trim() || null,
      receiver_name: edOrig ? edOrig.receiver_name : authName(),
      record_date: date,
      record_time: $("recTime").value || null,
      diesel_litres: hasLitres ? litres : 0,
      diesel_kg: hasKg ? kg : 0,
      diesel_temperature: tempVal,
      diesel_density_g_per_l: densVal,
      saved_by_name: edOrig ? edOrig.saved_by_name : authName()
    };
    if(writing)return;
    if(outboxBusy&&editingRecordId)return notice("Sync complete hone dein.");
    writing=true;
    $("recSaveBtn").disabled = true;
    var isEdit = !!editingRecordId;
    var op;
    if (isEdit) {
      op = { kind: "update", id: editingRecordId, row: row };
    } else {
      row.id = newClientId();
      row.owner_id = authSession.user ? authSession.user.id : null;
      op = { kind: "create", id: row.id, row: row };
    }
    op.actor=authSession.user.id;
    sendOrMerge(op)
      .then(function (r) {
        if (!r.failed) {
          recMsg(isEdit ? "Record update ho gaya." : "Record save ho gaya.", true);
          recPopup(isEdit ? "Record update ho gaya ✓" : "Record save ho gaya ✓", recDetail(row), "ok");
          cancelEdit();
          $("recLitres").value = "";
          $("recKg").value = "";
          loadRecords();
          return;
        }
        // Bheja nahi gaya (offline ya server error) — queue mein daalein,
        // record kabhi zaya nahi hoga. Form khaali kar dein (values outbox
        // mein mehfooz hain) taake agla record likha ja sake.
        queueOp(op,r.status);
        applyOutboxToList();
        renderPickers();
        renderRecList();
        cancelEdit();
        $("recLitres").value = "";
        $("recKg").value = "";
        if (!nav.onLine || r.status === 0) {
          recMsg(isEdit
            ? "Internet nahi hai — record update queue mein hai, internet aate hi sync hoga."
            : "Internet nahi hai — record save ho gaya (offline), internet aate hi sync hoga.", false);
          recPopup(isEdit ? "Record update queue mein hai (offline)" : "Record save ho gaya (offline) ✓", recDetail(row)+" — internet aate hi sync hoga.", "warn");
        } else if (r.status >= 400 && r.status < 500) {
          dbRej(r.status);
        } else {
          recMsg("Sync ruk gaya — record queue mein mehfooz hai, internet aate hi dobara hoga.", false);
          recPopup("Record abhi sync nahi hua","Queue mein mehfooz hai — internet aate hi dobara hoga.","err");
        }
      })
      .then(function () {
        writing=false;renderAuth();
      });
    }
  });

  D.querySelectorAll(".filter-chip").forEach(function (btn) {
    on(btn, function () {
      D.querySelectorAll(".filter-chip").forEach(function (b) {
        b.classList.remove("chip-active");
      });
      btn.classList.add("chip-active");
      recFilter = btn.getAttribute("data-filter");
      updatePickerVisibility();
      renderPickers();
      renderRecList();
    });
  });
  $("customFrom").addEventListener("change", function () {
    recCustomFrom = $("customFrom").value;
    renderRecList();
  });
  $("customTo").addEventListener("change", function () {
    recCustomTo = $("customTo").value;
    renderRecList();
  });
  $("recSearch").addEventListener("input", function () {
    recQuery = $("recSearch").value.trim();
    renderRecList();
  });
  // v27 (2026-11-19): Professional Report = REAL PDF (Boss order 19 Nov
  // 22:15 PKT — "isi docs file ko PDF form bhi do, HTML ki jagha").
  // Hand-rolled MINIMAL PDF writer — NO library/CDN/network (offline-safe).
  // Mirrors the Excel v24 template: title "Incoming Diesel", 2-row header
  // + Diesel group, Temp/Density before Litres/KG, d-mmm-yy / h:mm AM/PM,
  // Density 0.000, Litres/KG General, Total row DDEBF7, thin black borders
  // on ALL sides, oldest-first, landscape A4, margins 0.7/0.75.
  // (buildReportHTML was REMOVED in v27 — the HTML file is gone.)
  // Text color: every text op sets "0 0 0 rg" first — without it the text
  // inherits the last fill color (title 0.93 gray) and renders washed-out.
  var HWV = [191, 222, 260, 278, 333, 334, 355, 389, 469, 500, 556, 584, 611, 667, 722, 778, 833, 889, 944, 1015];
  var HWI = "336::A=0447;3433::::::::::33;;;:C==>>=<?>39=:@>?=?>=<>=B==<3338:4::9::3::1191@::::493:9>999525;"; // Helvetica widths, run-length coded: HWI[c-32] -> index into HWV (charCode-48)
  function pW(s, size) { // Helvetica width (pt); bold headers measured with
    var w = 0, i, c; // regular widths — all fit with >=11pt margin (verified)
    s = S(s == null ? "" : s);
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      w += c > 31 && c < 127 ? HWV[HWI.charCodeAt(c - 32) - 48] : c === 176 ? 400 : 556;
    }
    return w * size / 1000;
  }
  function fmtDateShort(iso) {
    var p = S(iso || "").split("-");
    if (p.length < 3) return "";
    var m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][PI(p[1], 10) - 1];
    if (!m) return "";
    return PI(p[2], 10) + "-" + m + "-" + S(p[0]).slice(-2);
  }
  function fmtTime12(t) {
    var p = S(t || "").split(":");
    if (p.length < 2) return "";
    var h = PI(p[0], 10), m = p[1].slice(0, 2);
    if (isNaN(h) || isNaN(PI(m, 10))) return "";
    var ap = h < 12 ? "AM" : "PM";
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ":" + m + " " + ap;
  }
  function buildReportPDF(rows) {
    rows = sortRowsAsc(rows);
    var items = reportLedger(rows); // v72 month/year/grand totals inline
    var PW = 841.89, PH = 595.28, ML = 50.4;
    var CW = [8.8, 9.3, 7.7, 9.7, 19.4, 14.7, 6, 7.3, 8.8, 8.3]; // % (v25 mirror)
    var pw = PW - 100.8, ph = PH - 108; // margins 0.7/0.7/0.75/0.75 in
    var colX = [ML], colW = [];
    CW.forEach(function (pc, i) { colW.push(pw * pc / 100); colX.push(colX[i] + colW[i]); });
    var tX = colX.map(function (x) { return x + 2; });
    var tW = colW.map(function (w) { return w - 4; });
    var titleH = 56, hdrH = 15.6, rowH = 15.6; // v42 heading block har page
    var per = M.floor((ph - titleH - 2 * hdrH - rowH) / rowH); // 24/page
    var pages = [], idx = 0;
    while (idx < items.length) {
      var end = M.min(idx + per, items.length);
      // total row agle page ke top par akela na aaye: aakhri data row
      // bhi usi ke saath agle page par le jao (order waisa hi rehta hai)
      if (end < items.length && items[end].t !== "row" && end - idx > 1) end--;
      pages.push(items.slice(idx, end));
      idx = end;
    }
    function n2(v) { return (M.round(v * 100) / 100).toFixed(2); }
    function dP(chunk, isFirst, isLast, pageNo, pageTotal) {
      var s = "";
      function rect(x, yB, w, h, fill) {
        var r = n2(x) + " " + n2(yB) + " " + n2(w) + " " + n2(h) + " re ";
        if (fill) s += n2(fill[0]) + " " + n2(fill[1]) + " " + n2(fill[2]) + " rg " + r + "f ";
        s += "0 0 0 RG 0.5 w " + r + "S\n";
      }
      function text(x, yBase, size, bold, v, maxW) {
        v = S(v == null ? "" : v);
        while(size>8&&pW(v,size)>maxW)size--;
        if(pW(v,size)>maxW){
          while(v.length&&pW(v+"...",size)>maxW)v=v.slice(0,-1);
          v+="...";
        }
        if (!v) return;
        var cx = x + (maxW - pW(v, size)) / 2;
        var e = v.replace(/[^\x20-\x7E\xA0-\xFF]/g, "?").replace(/[()\\]/g, "\\$&");
        s += "BT /F" + (bold ? "2" : "1") + " " + size + " Tf 0 0 0 rg 1 0 0 1 " + n2(cx) + " " + n2(yBase) + " Tm (" + e + ") Tj ET\n";
      }
      var y = PH - 54, i, j;
      // v42 professional heading HAR page par: company + title + range
      rect(ML, y - titleH, pw, titleH, [0.93, 0.93, 0.93]);
      text(ML, y - 19, 16, true, "Future Fashion (Pvt.) Ltd, Lahore", pw);
      text(ML, y - 37, 13, true, "Diesel Incoming Stock Register", pw);
      if (rows.length) text(ML, y - 50, 9, false,
        fmtDateShort(rows[0].record_date) + " to " + fmtDateShort(rows[rows.length - 1].record_date) +
        "  |  " + rows.length + " records | "+recFilter+(recQuery?" | Search active":""), pw);
      y -= titleH;
      var y3 = y - 2 * hdrH;
      ["Date", "Time", "Vehicle", "Driver", "Company", "Receiver"].forEach(function (h, ci) {
        rect(colX[ci], y3, colW[ci], 2 * hdrH, null);
        text(tX[ci], y - 19.8, 12, true, h, tW[ci]);
      });
      var gW = colX[10] - colX[6];
      rect(colX[6], y - hdrH, gW, hdrH, null);
      text(tX[6], y - 12, 12, true, "Diesel", gW - 4);
      ["Temp", "Density", "Litres", "KG's"].forEach(function (h, ci) {
        rect(colX[6 + ci], y3, colW[6 + ci], hdrH, null);
        text(tX[6 + ci], y - 27.6, 12, true, h, tW[6 + ci]);
      });
      y = y3;
      chunk.forEach(function (it) {
        if (it.t !== "row") {
          // v72 total row: month halka F2F7FB, year DDEBF7 (purana
          // total rang), grand gehra BDD7EE — teeno bold.
          var labW = colX[8] - ML;
          var tf = it.t === "month" ? [0.949, 0.969, 0.984] : it.t === "grand" ? [0.741, 0.843, 0.933] : [0.867, 0.922, 0.969];
          rect(ML, y - rowH, labW, rowH, tf);
          text(ML + 2, y - 12, 12, true, it.label + " - " + it.count + (it.count === 1 ? " record" : " records"), labW - 4);
          rect(colX[8], y - rowH, colW[8], rowH, tf);
          text(tX[8], y - 12, 12, true, fmtCsvNum(it.litres), tW[8]);
          rect(colX[9], y - rowH, colW[9], rowH, tf);
          text(tX[9], y - 12, 12, true, fmtCsvNum(it.kg), tW[9]);
          y -= rowH;
          return;
        }
        var r = it.r;
        var dens = (r.diesel_density_g_per_l == null || isNaN(kgPerL(r.diesel_density_g_per_l))) ? "" : kgPerL(r.diesel_density_g_per_l).toFixed(3);
        var vals = [fmtDateShort(r.record_date), fmtTime12(r.record_time), r.vehicle_number || "", r.driver_name || "", r.company_name || "", r.receiver_name || "", (r.diesel_temperature == null ? "" : fmtCsvNum(r.diesel_temperature) + "°C"), dens, fmtCsvNum(r.diesel_litres), fmtCsvNum(r.diesel_kg)];
        for (j = 0; j < 10; j++) {
          rect(colX[j], y - rowH, colW[j], rowH, null);
          text(tX[j], y - 12, 12, false, vals[j], tW[j]);
        }
        y -= rowH;
      });
      // v41 (Boss order): har page ke footer me page number.
      text(ML, 30, 10, false, "Page " + pageNo + " of " + pageTotal, pw);
      return s;
    }
    var pdf = "%PDF-1.4\n", offs = {};
    function obj(n, s) { offs[n] = pdf.length; pdf += n + " 0 obj\n" + s + "\nendobj\n"; }
    var kids = "";
    for (var p = 0; p < pages.length; p++) kids += (6 + 2 * p) + " 0 R ";
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Kids [" + kids + "] /Count " + pages.length + " >>");
    obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    pages.forEach(function (chunk, p) {
      var content = dP(chunk, p === 0, p === pages.length - 1, p + 1, pages.length);
      obj(5 + 2 * p, "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
      obj(6 + 2 * p, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.89 595.28] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents " + (5 + 2 * p) + " 0 R >>");
    });
    var xrefPos = pdf.length;
    var total = 4 + 2 * pages.length;
    pdf += "xref\n0 " + (total + 1) + "\n0000000000 65535 f \n";
    for (var n = 1; n <= total; n++) pdf += ("0000000000" + (offs[n] || 0)).slice(-10) + " 00000 n \n";
    pdf += "trailer\n<< /Size " + (total + 1) + " /Root 1 0 R >>\nstartxref\n" + xrefPos + "\n%%EOF";
    var bytes = new Uint8Array(pdf.length);
    for (var q = 0; q < pdf.length; q++) bytes[q] = pdf.charCodeAt(q) & 255;
    return new Blob([bytes], { type: "application/pdf" });
  }
  on($("recReport"), function () {
    if(!recShown.length)return notice("Koi record nahi mila.");
    var blob = buildReportPDF(recShown);
    var a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = "diesel-report.pdf";
    D.body.appendChild(a);
    a.click();
    D.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  on($("recDownload"), function () {
    if(!recShown.length)return notice("Koi record nahi mila.");
    var blob = buildReportXlsx(recShown);
    var a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = "diesel-records.xlsx";
    D.body.appendChild(a);
    a.click();
    D.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });


  var contact=D.querySelector(".wa-btn");
  contact.href="https://wa.me/"+cfg.CONTACT+new URL(contact.href).search;
  function snapshot(){
    var fields={};
    D.querySelectorAll("#recForm input,main input,#recSearch,#customFrom,#customTo").forEach(function(n){fields[n.id]=n.value;});
    sessionStorage.setItem("diesel-update",JSON.stringify({
      fields,calcExpr,calcAngle,calcInv,calcMemory,calcLastResult,firstMode,density,edOrig,
      recFilter,recCustomFrom,recCustomTo,recQuery,recSelectedMonth,recSelectedWeek,recSelectedYear
    }));
  }
  history.scrollRestoration="manual";
  var initial=history.state||{},saved;
  try{saved=JSON.parse(sessionStorage.getItem("diesel-update"));sessionStorage.removeItem("diesel-update");}catch(e){}
  applySample();renderAuth();autoNotify();
  if(saved){
    if(saved.edOrig&&canEdit(saved.edOrig)){
      editingRecordId=saved.edOrig.id;edOrig=saved.edOrig;edAdm=!isOwnRecord(edOrig);
      $("recSaveBtn").textContent="Record Update Karein";$("recCancelEditBtn").hidden=false;
    }
    Object.keys(saved.fields).forEach(function(id){if($(id))$(id).value=saved.fields[id];});
    ({calcExpr,calcAngle,calcInv,calcMemory,calcLastResult,firstMode,density,
      recFilter,recCustomFrom,recCustomTo,recQuery,recSelectedMonth,recSelectedWeek,recSelectedYear}=saved);
    D.querySelectorAll(".filter-chip").forEach(function(n){n.classList.toggle("chip-active",n.dataset.filter===recFilter);});
    updatePickerVisibility();applySample();density=saved.density;syncDensityDisplays();renderConverters();
  }
  calcRender();
  loginFrom=initial.from||"home";
  var qPage="";try{qPage=new URLSearchParams(location.search).get("page")||"";}catch(e){}
  var start=["history","calc","record","login","graph"].includes(qPage)?qPage
    :["history","calc","record","login","graph"].includes(initial.v)?initial.v:"home";
  setPage(start==="login"&&authHasRealName()?loginFrom:start);
  history.replaceState(state(),"");
  if(initial.layer)history.back();
  if(authSession&&recConfigured)authValidate();

  if("serviceWorker" in nav && /^https?:/.test(location.protocol)){
    var applying=false,controlled=!!nav.serviceWorker.controller;
    nav.serviceWorker.addEventListener("controllerchange",function(){
      // Har naye version par auto-reload (purana dc-upd one-time guard v58
      // ko bhi rok deta tha); loop rokne ke liye 30s ka gap lazmi hai.
      if(applying){location.reload();return;}
      if(controlled){try{var t=+localStorage.getItem("dc-upd")||0;
        if(Date.now()-t>30000){localStorage.setItem("dc-upd",Date.now());try{snapshot();}catch(e){}location.reload();}
        else $("upgrade").hidden=false;}catch(e){$("upgrade").hidden=false;}}
      controlled=true;
    });
    nav.serviceWorker.register("./sw.js",{updateViaCache:"none"}).then(function(reg){
      function ready(){if(reg.waiting&&nav.serviceWorker.controller)$("upgrade").hidden=false;}
      function watch(){
        if(reg.installing)reg.installing.addEventListener("statechange",function(){setTimeout(ready,0);});
        ready();
      }
      reg.addEventListener("updatefound",watch);watch();reg.update().catch(function(){});
      on($("upgrade"),function(){
        if(loginBusy||outboxBusy||$("recSaveBtn").disabled&&recConfigured)return notice("Pehle current request complete hone dein.");
        try{snapshot();}catch(e){return notice("Draft save nahi hua. Pehle record save karein.");}
        applying=true;
        if(reg.waiting)reg.waiting.postMessage("APPLY");
        else location.reload();
      });
      function check(){if(!D.hidden&&nav.onLine)reg.update().catch(function(){});}
      D.addEventListener("visibilitychange",check);addEventListener("online",check);setInterval(check,60000);
    }).catch(function(){if(nav.onLine)notice("Offline installation pending. Dobara open karein.");});
  }

  /* ----- session keeper (infinity session): token khatam hone se
     pehle refresh — app khula ho to har 20 min check, tab wapas
     aane / online hone / focus par bhi, aur boot par fori. ----- */
  authKeep(true);
  setInterval(function () { authKeep(true); }, 20 * 60 * 1000);
  D.addEventListener("visibilitychange", function () { if (!D.hidden) authKeep(true); });
  addEventListener("online", function () { authKeep(true); });
  addEventListener("focus", function () { authKeep(true); });
})();
