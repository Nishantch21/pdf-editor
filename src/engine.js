/* PDF content engine: parses page content streams into editable elements and rewrites them in place. */
const PE = (function (P) {
  const { PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream, PDFRef, PDFString, PDFHexString, decodePDFRawStream, StandardFonts } = P;
  const N = (s) => PDFName.of(s);
  const MARK = '%%PDFED-BASE';

  /* ---------- matrices (row-vector convention, p' = p x M) ---------- */
  const I = [1, 0, 0, 1, 0, 0];
  const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
  const ap = (m, x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
  const inv = (m) => { const d = m[0] * m[3] - m[1] * m[2]; if (!d) return null; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
  const f = (n) => { if (!isFinite(n)) return '0'; const s = Number(n.toFixed(4)); return String(Object.is(s, -0) ? 0 : s); };
  const fm = (m) => m.map(f).join(' ');
  const bboxOf = (pts) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of pts) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; } return [x0, y0, x1, y1]; };
  const rectPts = (m, x0, y0, x1, y1) => [ap(m, x0, y0), ap(m, x1, y0), ap(m, x1, y1), ap(m, x0, y1)];

  /* ---------- bytes <-> latin1 strings ---------- */
  function toStr(u8) { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return s; }
  function toBytes(s) { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; }
  const hexOf = (s) => { let h = ''; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(2, '0'); return '<' + h + '>'; };

  /* ---------- pdf-lib object helpers ---------- */
  const mk = (doc) => ({
    L: (o) => (o instanceof PDFRef ? doc.context.lookup(o) : o),
  });
  const num = (o) => (o && o.asNumber ? o.asNumber() : (typeof o === 'number' ? o : 0));
  const nm = (o) => (o && o.decodeText ? o.decodeText() : '');
  function streamBytes(s) {
    if (!s) return new Uint8Array(0);
    if (s.getUnencodedContents) return s.getUnencodedContents();
    if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
    if (s.getContents) return s.getContents();
    return new Uint8Array(0);
  }

  /* ---------- tokenizer ---------- */
  function ws(c) { return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0; }
  function dl(c) { return c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37; }
  const NUMRE = /^[+-]?(\d+\.?\d*|\.\d+)$/;
  function tokenize(src) {
    let i = 0; const n = src.length; const ops = []; let stack = [];
    const skip = () => { while (i < n) { const c = src.charCodeAt(i); if (ws(c)) i++; else if (c === 37) { while (i < n && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++; } else break; } };
    function obj() {
      const s = i, c = src.charCodeAt(i);
      if (c === 40) {
        let depth = 1, out = ''; i++;
        while (i < n) {
          const ch = src[i];
          if (ch === '\\') {
            i++; const e = src[i];
            if (e === 'n') out += '\n'; else if (e === 'r') out += '\r'; else if (e === 't') out += '\t'; else if (e === 'b') out += '\b'; else if (e === 'f') out += '\f';
            else if (e === '\r') { if (src[i + 1] === '\n') i++; } else if (e === '\n') { }
            else if (e >= '0' && e <= '7') { let o = e; while (o.length < 3 && src[i + 1] >= '0' && src[i + 1] <= '7') { i++; o += src[i]; } out += String.fromCharCode(parseInt(o, 8) & 255); }
            else if (e !== undefined) out += e;
            i++; continue;
          }
          if (ch === '(') depth++; else if (ch === ')') { depth--; if (!depth) { i++; break; } }
          out += ch; i++;
        }
        return { t: 'str', v: out, s, e: i };
      }
      if (c === 60) {
        if (src.charCodeAt(i + 1) === 60) {
          i += 2; const items = [];
          for (;;) { skip(); if (i >= n) break; if (src[i] === '>' && src[i + 1] === '>') { i += 2; break; } items.push(obj()); }
          const d = {}; for (let k = 0; k + 1 < items.length; k += 2) if (items[k].t === 'name') d[items[k].v] = items[k + 1];
          return { t: 'dict', v: d, s, e: i };
        }
        i++; let h = '';
        while (i < n && src[i] !== '>') { const cc = src.charCodeAt(i); if ((cc >= 48 && cc <= 57) || (cc >= 65 && cc <= 70) || (cc >= 97 && cc <= 102)) h += src[i]; i++; }
        i++; if (h.length % 2) h += '0';
        let out = ''; for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.substr(k, 2), 16));
        return { t: 'str', v: out, hex: true, s, e: i };
      }
      if (c === 91) { i++; const items = []; for (;;) { skip(); if (i >= n) break; if (src[i] === ']') { i++; break; } items.push(obj()); } return { t: 'arr', v: items, s, e: i }; }
      if (c === 47) { i++; let w = ''; while (i < n) { const cc = src.charCodeAt(i); if (ws(cc) || dl(cc)) break; w += src[i]; i++; } return { t: 'name', v: w.replace(/#([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), s, e: i }; }
      let w = ''; while (i < n) { const cc = src.charCodeAt(i); if (ws(cc) || dl(cc)) break; w += src[i]; i++; }
      if (!w) { i++; return { t: 'junk', s, e: i }; }
      if (NUMRE.test(w)) return { t: 'num', v: parseFloat(w), s, e: i };
      if (w === 'true' || w === 'false') return { t: 'bool', v: w === 'true', s, e: i };
      if (w === 'null') return { t: 'null', s, e: i };
      return { t: 'op', v: w, s, e: i };
    }
    for (;;) {
      skip(); if (i >= n) break;
      const tok = obj();
      if (tok.t !== 'op') { if (tok.t !== 'junk') stack.push(tok); continue; }
      const s = stack.length ? stack[0].s : tok.s;
      if (tok.v === 'BI') {
        const items = [];
        for (;;) { skip(); if (i >= n) break; const t = obj(); if (t.t === 'op' && t.v === 'ID') break; items.push(t); }
        i++; let j = i, end = -1;
        while (j < n) {
          const k = src.indexOf('EI', j); if (k < 0) break;
          const pc = src.charCodeAt(k - 1), nc = k + 2 < n ? src.charCodeAt(k + 2) : 32;
          if (ws(pc) && (ws(nc) || dl(nc))) { end = k + 2; break; }
          j = k + 2;
        }
        if (end < 0) end = n;
        i = end;
        const d = {}; for (let k = 0; k + 1 < items.length; k += 2) if (items[k].t === 'name') d[items[k].v] = items[k + 1];
        ops.push({ op: 'BI', args: [], dict: d, s: tok.s, e: end });
        stack = []; continue;
      }
      ops.push({ op: tok.v, args: stack, s, e: tok.e });
      stack = [];
    }
    return ops;
  }

  /* ---------- text decoding tables ---------- */
  const WIN = { 128: 0x20ac, 130: 0x201a, 131: 0x192, 132: 0x201e, 133: 0x2026, 134: 0x2020, 135: 0x2021, 136: 0x2c6, 137: 0x2030, 138: 0x160, 139: 0x2039, 140: 0x152, 142: 0x17d, 145: 0x2018, 146: 0x2019, 147: 0x201c, 148: 0x201d, 149: 0x2022, 150: 0x2013, 151: 0x2014, 152: 0x2dc, 153: 0x2122, 154: 0x161, 155: 0x203a, 156: 0x153, 158: 0x17e, 159: 0x178 };
  const GN = { space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’', quoteleft: '‘', parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '−', period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', endash: '–', emdash: '—', bullet: '•', ellipsis: '…', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', copyright: '©', registered: '®', trademark: '™', degree: '°', section: '§', paragraph: '¶', dagger: '†', daggerdbl: '‡', germandbls: 'ß', sterling: '£', yen: '¥', Euro: '€', euro: '€', cent: '¢', multiply: '×', divide: '÷', periodcentered: '·', exclamdown: '¡', questiondown: '¿', guillemotleft: '«', guillemotright: '»', nbspace: ' ', dotlessi: 'ı', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø', mu: 'µ', plusminus: '±', onehalf: '½', onequarter: '¼', threequarters: '¾' };
  const ACC = { acute: '́', grave: '̀', circumflex: '̂', dieresis: '̈', tilde: '̃', ring: '̊', cedilla: '̧', caron: '̌', macron: '̄', breve: '̆', ogonek: '̨', dotaccent: '̇', hungarumlaut: '̋' };
  function glyphToUni(g) {
    if (!g) return '';
    g = g.split('.')[0].split('_')[0];
    if (GN[g]) return GN[g];
    if (g.length === 1) return g;
    let m = /^uni([0-9A-Fa-f]{4,})$/.exec(g); if (m) { let s = ''; for (let k = 0; k + 4 <= m[1].length; k += 4) s += String.fromCharCode(parseInt(m[1].substr(k, 4), 16)); return s; }
    m = /^u([0-9A-Fa-f]{4,6})$/.exec(g); if (m) return String.fromCodePoint(parseInt(m[1], 16));
    for (const a in ACC) if (g.length > a.length && g.endsWith(a)) { const b = g.slice(0, -a.length); if (b.length === 1) return (b + ACC[a]).normalize('NFC'); }
    return '';
  }

  function parseCMap(str) {
    const r = { space: [], uni: new Map(), cid: [] };
    const hx = (h) => { h = h.replace(/\s/g, ''); let s = ''; for (let k = 0; k + 1 < h.length; k += 2) s += String.fromCharCode(parseInt(h.substr(k, 2), 16)); return s; };
    const u16 = (s) => { let o = ''; for (let k = 0; k + 1 < s.length; k += 2) o += String.fromCharCode((s.charCodeAt(k) << 8) | s.charCodeAt(k + 1)); return o; };
    const nOf = (s) => { let v = 0; for (let k = 0; k < s.length; k++) v = v * 256 + s.charCodeAt(k); return v; };
    const bytesOf = (v, len) => { let s = ''; for (let k = len - 1; k >= 0; k--) s += String.fromCharCode((v >> (8 * k)) & 255); return s; };
    let m;
    const sec = (name) => { const out = []; const re = new RegExp('begin' + name + '([\\s\\S]*?)end' + name, 'g'); let x; while ((x = re.exec(str))) out.push(x[1]); return out; };
    for (const b of sec('codespacerange')) { const re = /<([0-9a-fA-F\s]*)>\s*<([0-9a-fA-F\s]*)>/g; while ((m = re.exec(b))) { const lo = hx(m[1]), hi = hx(m[2]); r.space.push({ len: lo.length, lo, hi }); } }
    for (const b of sec('bfchar')) { const re = /<([0-9a-fA-F\s]*)>\s*<([0-9a-fA-F\s]*)>/g; while ((m = re.exec(b))) r.uni.set(hx(m[1]), u16(hx(m[2]))); }
    for (const b of sec('bfrange')) {
      const re = /<([0-9a-fA-F\s]*)>\s*<([0-9a-fA-F\s]*)>\s*(<[0-9a-fA-F\s]*>|\[[^\]]*\])/g;
      while ((m = re.exec(b))) {
        const lo = hx(m[1]), hi = hx(m[2]), len = lo.length; const a = nOf(lo), z = Math.min(nOf(hi), a + 65535);
        if (m[3][0] === '[') { const items = m[3].match(/<[0-9a-fA-F\s]*>/g) || []; for (let k = 0; k < items.length && a + k <= z; k++) r.uni.set(bytesOf(a + k, len), u16(hx(items[k].slice(1, -1)))); }
        else { const d = hx(m[3].slice(1, -1)); const last = d.length >= 2 ? (d.charCodeAt(d.length - 2) << 8) | d.charCodeAt(d.length - 1) : 0; const pre = u16(d.slice(0, -2)); for (let v = a; v <= z; v++) r.uni.set(bytesOf(v, len), pre + String.fromCharCode(last + v - a)); }
      }
    }
    for (const b of sec('cidrange')) { const re = /<([0-9a-fA-F\s]*)>\s*<([0-9a-fA-F\s]*)>\s*(\d+)/g; while ((m = re.exec(b))) r.cid.push({ lo: nOf(hx(m[1])), hi: nOf(hx(m[2])), c: +m[3] }); }
    for (const b of sec('cidchar')) { const re = /<([0-9a-fA-F\s]*)>\s*(\d+)/g; while ((m = re.exec(b))) { const v = nOf(hx(m[1])); r.cid.push({ lo: v, hi: v, c: +m[2] }); } }
    return r;
  }

  /* ---------- font info ---------- */
  function fontInfo(doc, ref, name) {
    const { L } = mk(doc);
    const d = L(ref);
    const fi = { name, base: 'Unknown', sub: 'Type1', two: false, space: null, uni: new Map(), widths: null, first: 0, missing: 0, dw: 1000, w: new Map(), cid: null, asc: 0.8, desc: -0.2, fmx: 0.001, std: null, ref };
    if (!(d instanceof PDFDict)) return fi;
    fi.sub = nm(d.get(N('Subtype')));
    fi.base = nm(d.get(N('BaseFont'))) || nm(d.get(N('Name'))) || fi.sub;
    let desc = L(d.get(N('FontDescriptor')));
    if (fi.sub === 'Type0') {
      fi.two = true;
      const enc = L(d.get(N('Encoding')));
      if (enc instanceof PDFRawStream || (enc && enc.getUnencodedContents)) { try { const cm = parseCMap(toStr(streamBytes(enc))); if (cm.space.length) fi.space = cm.space; if (cm.cid.length) fi.cid = cm.cid; } catch (e) { } }
      const dfs = L(d.get(N('DescendantFonts')));
      const df = dfs instanceof PDFArray ? L(dfs.get(0)) : null;
      if (df instanceof PDFDict) {
        desc = L(df.get(N('FontDescriptor'))) || desc;
        if (df.get(N('DW'))) fi.dw = num(L(df.get(N('DW'))));
        const W = L(df.get(N('W')));
        if (W instanceof PDFArray) {
          const a = W.asArray().map(L); let k = 0;
          while (k < a.length) {
            const c0 = num(a[k]);
            if (a[k + 1] instanceof PDFArray) { a[k + 1].asArray().forEach((x, j) => fi.w.set(c0 + j, num(L(x)))); k += 2; }
            else { const c1 = num(a[k + 1]), wv = num(a[k + 2]); for (let c = c0; c <= c1 && c - c0 < 65536; c++) fi.w.set(c, wv); k += 3; }
          }
        }
      }
    } else {
      fi.first = num(L(d.get(N('FirstChar'))));
      const W = L(d.get(N('Widths')));
      if (W instanceof PDFArray) fi.widths = W.asArray().map((x) => num(L(x)));
      if (fi.sub === 'Type3') { const FM = L(d.get(N('FontMatrix'))); if (FM instanceof PDFArray) fi.fmx = num(L(FM.get(0))); }
      // base encoding table
      const tbl = new Array(256).fill('');
      for (let c = 32; c < 256; c++) tbl[c] = String.fromCharCode(WIN[c] || c);
      const enc = L(d.get(N('Encoding')));
      const encName = enc instanceof PDFName ? nm(enc) : (enc instanceof PDFDict ? nm(L(enc.get(N('BaseEncoding')))) : '');
      if (!encName || encName === 'StandardEncoding') { tbl[0x27] = '’'; tbl[0x60] = '‘'; }
      if (enc instanceof PDFDict) {
        const diff = L(enc.get(N('Differences')));
        if (diff instanceof PDFArray) { let c = 0; for (const x0 of diff.asArray()) { const x = L(x0); if (x instanceof PDFNumber) c = x.asNumber(); else { if (c < 256) tbl[c] = glyphToUni(nm(x)); c++; } } }
      }
      const symbolic = /Symbol|Dingbats/i.test(fi.base);
      for (let c = 0; c < 256; c++) if (tbl[c] && !symbolic) fi.uni.set(String.fromCharCode(c), tbl[c]);
      const std = Object.values(StandardFonts).find((s) => s === fi.base.replace(/^[A-Z]{6}\+/, '').replace(/,/, '-').replace('Arial', 'Helvetica'));
      if (!fi.widths && std) { try { fi.std = P.StandardFontEmbedder.for(std); } catch (e) { } }
    }
    if (desc instanceof PDFDict) {
      const a = num(L(desc.get(N('Ascent')))), de = num(L(desc.get(N('Descent'))));
      if (a > 0) fi.asc = a / 1000; if (de < 0) fi.desc = de / 1000;
      fi.missing = num(L(desc.get(N('MissingWidth'))));
      fi.flags = num(L(desc.get(N('Flags'))));
    }
    if (fi.sub === 'Type3') { fi.asc = 0.8; fi.desc = -0.2; }
    const tu = L(d.get(N('ToUnicode')));
    if (tu && (tu instanceof PDFRawStream || tu.getUnencodedContents)) {
      try { const cm = parseCMap(toStr(streamBytes(tu))); for (const [k, v] of cm.uni) fi.uni.set(k, v); if (!fi.space && cm.space.length && fi.two) fi.space = cm.space; } catch (e) { }
    }
    // reverse map for re-encoding with the original font
    fi.rev = new Map();
    for (const [k, v] of fi.uni) if (v && v.length === 1 && (!fi.rev.has(v) || fi.rev.get(v).length > k.length)) fi.rev.set(v, k);
    return fi;
  }
  function splitCodes(fi, s) {
    const out = [];
    if (!fi.two) { for (let k = 0; k < s.length; k++) out.push(s[k]); return out; }
    if (!fi.space) { for (let k = 0; k + 1 < s.length; k += 2) out.push(s.substr(k, 2)); return out; }
    let k = 0;
    while (k < s.length) {
      let took = 0;
      for (let len = 1; len <= 4 && !took; len++) {
        const c = s.substr(k, len); if (c.length < len) break;
        for (const r of fi.space) if (r.len === len) { let ok = true; for (let j = 0; j < len; j++) { const b = c.charCodeAt(j); if (b < r.lo.charCodeAt(j) || b > r.hi.charCodeAt(j)) { ok = false; break; } } if (ok) { took = len; break; } }
      }
      if (!took) took = Math.min(fi.space[0].len, s.length - k) || 1;
      out.push(s.substr(k, took)); k += took;
    }
    return out;
  }
  const codeNum = (c) => { let v = 0; for (let k = 0; k < c.length; k++) v = v * 256 + c.charCodeAt(k); return v; };
  function glyphW(fi, code) {
    const c = codeNum(code);
    if (fi.two) {
      let cid = c;
      if (fi.cid) { cid = 0; for (const r of fi.cid) if (c >= r.lo && c <= r.hi) { cid = r.c + c - r.lo; break; } }
      return (fi.w.has(cid) ? fi.w.get(cid) : fi.dw) / 1000;
    }
    if (fi.widths) { const w = fi.widths[c - fi.first]; return (w === undefined ? fi.missing : w) * (fi.sub === 'Type3' ? fi.fmx : 0.001); }
    if (fi.std) { try { return fi.std.widthOfTextAtSize(fi.uni.get(code) || ' ', 1000) / 1000; } catch (e) { return 0.5; } }
    return 0.5;
  }

  /* ---------- page access ---------- */
  function pageRes(doc, page) { const { L } = mk(doc); return L(page.node.Resources ? page.node.Resources() : page.node.get(N('Resources'))) || null; }
  function getContent(doc, page) {
    const { L } = mk(doc);
    const c = L(page.node.get(N('Contents')));
    const parts = [];
    if (c instanceof PDFArray) c.asArray().forEach((r) => parts.push(toStr(streamBytes(L(r)))));
    else if (c) parts.push(toStr(streamBytes(c)));
    return parts.join('\n');
  }
  function setContent(doc, page, src) {
    const st = doc.context.flateStream(toBytes(src));
    page.node.set(N('Contents'), doc.context.register(st));
    page.contentStream = undefined; page.contentStreamRef = undefined;
  }
  function resDict(doc, page, cat, create) {
    const { L } = mk(doc);
    let res = pageRes(doc, page);
    if (!(res instanceof PDFDict)) { if (!create) return null; res = doc.context.obj({}); page.node.set(N('Resources'), res); }
    else if (create && !page.node.get(N('Resources'))) { res = res.clone(doc.context); page.node.set(N('Resources'), res); }
    let d = L(res.get(N(cat)));
    if (!(d instanceof PDFDict)) { if (!create) return null; d = doc.context.obj({}); res.set(N(cat), d); }
    else if (create && res.get(N(cat)) instanceof PDFRef) { /* shared dict: copy so edits stay on this page */ d = d.clone(doc.context); res.set(N(cat), d); }
    return d;
  }
  function addRes(doc, page, cat, prefix, value) {
    const d = resDict(doc, page, cat, true);
    for (const [k, v] of d.entries()) if (v === value) return nm(k);
    let i = 1, key; do { key = prefix + i++; } while (d.get(N(key)));
    d.set(N(key), value); return key;
  }

  /* ---------- interpreter ---------- */
  const PATH_OPS = { m: 1, l: 1, c: 1, v: 1, y: 1, re: 1, h: 1 };
  const PAINT = { S: 1, s: 1, f: 1, F: 1, 'f*': 1, B: 1, 'B*': 1, b: 1, 'b*': 1, n: 1 };
  function colorHex(raw) {
    if (!raw) return '#000000';
    const p = raw.trim().split(/\s+/); const op = p.pop(); const v = p.map(Number).filter((x) => !isNaN(x));
    let r = 0, g = 0, b = 0;
    if (v.length === 1) r = g = b = v[0];
    else if (v.length === 3) [r, g, b] = v;
    else if (v.length === 4) { const [c, m, y, k] = v; r = (1 - c) * (1 - k); g = (1 - m) * (1 - k); b = (1 - y) * (1 - k); }
    const h = (x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  }

  function analyze(doc, pageIndex) {
    const { L } = mk(doc);
    const page = doc.getPage(pageIndex);
    const src = getContent(doc, page);
    const ops = tokenize(src);
    const res = pageRes(doc, page);
    const fontsD = res instanceof PDFDict ? L(res.get(N('Font'))) : null;
    const xoD = res instanceof PDFDict ? L(res.get(N('XObject'))) : null;
    const fcache = {};
    const getFont = (name) => {
      if (fcache[name]) return fcache[name];
      const ref = fontsD instanceof PDFDict ? fontsD.get(N(name)) : null;
      return (fcache[name] = fontInfo(doc, ref, name));
    };
    const raw = (op) => src.slice(op.s, op.e);
    let g = { ctm: I.slice(), clips: [], line: {}, fcs: '', fc: '', scs: '', sc: '', gs: [], lw: 1, font: null, fs: 0, Tc: 0, Tw: 0, Tz: 100, TL: 0, Ts: 0, Tr: 0 };
    const stack = [];
    let tm = I.slice(), tlm = I.slice(), bt = 0;
    let path = null;
    const pieces = [], els = [];
    const markStart = src.indexOf(MARK);
    const ctx = () => ({ clips: g.clips, gfx: `${g.gs.join(' ')} ${(g.fcs + ' ' + g.fc).trim()} ${(g.scs + ' ' + g.sc).trim()} ${Object.values(g.line).join(' ')}` });

    for (let oi = 0; oi < ops.length; oi++) {
      const o = ops[oi], a = o.args, nv = (k) => (a[k] && a[k].t === 'num' ? a[k].v : 0);
      switch (o.op) {
        case 'q': if (path) { path.irr = true; path.dQ--; } stack.push({ ...g, ctm: g.ctm.slice(), gs: g.gs.slice(), clips: g.clips.slice(), line: { ...g.line } }); break;
        case 'Q': if (path) { path.irr = true; path.dQ++; } if (stack.length) g = stack.pop(); break;
        case 'cm': if (path) path.irr = true; if (a.length >= 6) g.ctm = mul([nv(0), nv(1), nv(2), nv(3), nv(4), nv(5)], g.ctm); break;
        case 'w': g.lw = nv(0); g.line = { ...g.line, w: raw(o) }; break;
        case 'J': case 'j': case 'd': case 'M': g.line = { ...g.line, [o.op]: raw(o) }; break;
        case 'gs': g.gs.push(raw(o)); if (g.gs.length > 8) g.gs.shift(); break;
        case 'cs': g.fcs = raw(o); g.fc = ''; break;
        case 'CS': g.scs = raw(o); g.sc = ''; break;
        case 'g': case 'rg': case 'k': g.fcs = ''; g.fc = raw(o); break;
        case 'G': case 'RG': case 'K': g.scs = ''; g.sc = raw(o); break;
        case 'sc': case 'scn': g.fc = raw(o); break;
        case 'SC': case 'SCN': g.sc = raw(o); break;
        case 'BT': bt++; tm = I.slice(); tlm = I.slice(); break;
        case 'ET': break;
        case 'Tf': g.font = a[0] && a[0].v; g.fs = nv(1); break;
        case 'Tc': g.Tc = nv(0); break;
        case 'Tw': g.Tw = nv(0); break;
        case 'Tz': g.Tz = nv(0); break;
        case 'TL': g.TL = nv(0); break;
        case 'Ts': g.Ts = nv(0); break;
        case 'Tr': g.Tr = nv(0); break;
        case 'Td': tlm = mul([1, 0, 0, 1, nv(0), nv(1)], tlm); tm = tlm.slice(); break;
        case 'TD': g.TL = -nv(1); tlm = mul([1, 0, 0, 1, nv(0), nv(1)], tlm); tm = tlm.slice(); break;
        case 'Tm': tlm = [nv(0), nv(1), nv(2), nv(3), nv(4), nv(5)]; tm = tlm.slice(); break;
        case 'T*': tlm = mul([1, 0, 0, 1, 0, -g.TL], tlm); tm = tlm.slice(); break;
        case "'": case '"': case 'Tj': case 'TJ': {
          if (o.op === '"') { g.Tw = nv(0); g.Tc = nv(1); }
          if (o.op !== 'Tj' && o.op !== 'TJ') { tlm = mul([1, 0, 0, 1, 0, -g.TL], tlm); tm = tlm.slice(); }
          const fi = g.font ? getFont(g.font) : null;
          const strTok = o.op === '"' ? a[2] : a[0];
          if (!fi || !strTok) break;
          const Th = g.Tz / 100, fs = g.fs;
          const items = o.op === 'TJ' ? (strTok.t === 'arr' ? strTok.v : []) : [strTok];
          let tx = 0, text = '', glyphs = 0;
          for (const it of items) {
            if (it.t === 'num') { const d = -it.v / 1000 * fs * Th; tx += d; if (-it.v > 180 && text && !/\s$/.test(text)) text += ' '; continue; }
            if (it.t !== 'str') continue;
            for (const code of splitCodes(fi, it.v)) {
              const w0 = glyphW(fi, code);
              const isSp = code.length === 1 && code.charCodeAt(0) === 32;
              tx += (w0 * fs + g.Tc + (isSp ? g.Tw : 0)) * Th;
              text += fi.uni.has(code) ? fi.uni.get(code) : (fi.two ? '' : '');
              glyphs++;
            }
          }
          const M = mul(tm, g.ctm);
          const y0 = g.Ts + fi.desc * fs, y1 = g.Ts + fi.asc * fs;
          const quad = rectPts(M, Math.min(0, tx), y0, Math.max(0, tx), y1);
          const sx = Math.hypot(M[0], M[1]), sy = Math.hypot(M[2], M[3]);
          pieces.push({
            kind: 'piece', op: o, oi, bt, fi, fs, Th, tx, text, glyphs, M,
            tm: tm.slice(), ctm: g.ctm.slice(), quad, bbox: bboxOf(quad),
            origin: ap(M, 0, g.Ts), end: ap(M, tx, g.Ts),
            size: Math.abs(fs) * sy, angle: Math.atan2(M[1], M[0]), sx, sy,
            st: { font: g.font, fs, Tc: g.Tc, Tw: g.Tw, Tz: g.Tz, TL: g.TL, Ts: g.Ts, Tr: g.Tr, fill: (g.fcs + ' ' + g.fc).trim(), stroke: (g.scs + ' ' + g.sc).trim(), gs: g.gs.join(' ') },
            color: colorHex(g.fc), appended: markStart >= 0 && o.s > markStart, clips: g.clips,
          });
          tm = mul([1, 0, 0, 1, tx, 0], tm);
          break;
        }
        case 'Do': {
          const name = a[0] && a[0].v; const xo = xoD instanceof PDFDict ? L(xoD.get(N(name))) : null;
          if (!xo || !xo.dict) break;
          const sub = nm(xo.dict.get(N('Subtype')));
          if (sub === 'Image') {
            const q = rectPts(g.ctm, 0, 0, 1, 1);
            els.push({ ...ctx(), kind: 'image', name, op: o, s: o.s, e: o.e, ctm: g.ctm.slice(), quad: q, bbox: bboxOf(q), w: num(L(xo.dict.get(N('Width')))), h: num(L(xo.dict.get(N('Height')))) });
          } else if (sub === 'Form') {
            const B = L(xo.dict.get(N('BBox'))); const Mx = L(xo.dict.get(N('Matrix')));
            const bb = B instanceof PDFArray ? B.asArray().map((x) => num(L(x))) : [0, 0, 1, 1];
            const fmx = Mx instanceof PDFArray ? Mx.asArray().map((x) => num(L(x))) : I;
            const q = rectPts(mul(fmx, g.ctm), bb[0], bb[1], bb[2], bb[3]);
            els.push({ ...ctx(), kind: 'form', name, op: o, s: o.s, e: o.e, ctm: g.ctm.slice(), quad: q, bbox: bboxOf(q) });
          }
          break;
        }
        case 'BI': {
          const q = rectPts(g.ctm, 0, 0, 1, 1);
          els.push({ ...ctx(), kind: 'image', inline: true, op: o, s: o.s, e: o.e, ctm: g.ctm.slice(), quad: q, bbox: bboxOf(q) });
          break;
        }
        case 'W': case 'W*': if (path) { path.clip = o.op; path.clipRaw = src.slice(path.s, o.s); } break;
        default:
          if (PATH_OPS[o.op]) {
            if (!path) path = { s: o.s, pts: [], segs: [], clip: false, ctm: g.ctm.slice(), irr: false, dQ: 0 };
            path.segs.push({ op: o.op, pts: o.op === 're' ? rectPts(g.ctm, nv(0), nv(1), nv(0) + nv(2), nv(1) + nv(3)) : Array.from({ length: a.length >> 1 }, (_, k) => ap(g.ctm, nv(2 * k), nv(2 * k + 1))) });
            if (o.op === 're') { const [x, y, w, h] = [nv(0), nv(1), nv(2), nv(3)]; path.pts.push(...rectPts(g.ctm, x, y, x + w, y + h)); }
            else for (let k = 0; k + 1 < a.length; k += 2) path.pts.push(ap(g.ctm, nv(k), nv(k + 1)));
          } else if (PAINT[o.op]) {
            if (path && !path.clip && o.op !== 'n' && path.pts.length) {
              let bb = bboxOf(path.pts);
              const stroke = /^[SsBb]/.test(o.op);
              if (stroke) { const e = g.lw * Math.hypot(g.ctm[0], g.ctm[1]) / 2; bb = [bb[0] - e, bb[1] - e, bb[2] + e, bb[3] + e]; }
              const fill = o.op !== 'S' && o.op !== 's';
              let norm = null;
              if (path.irr) {
                // path built across q/Q/cm (pdf-lib does this): rewrite it in the paint-time coordinate system
                const ic = inv(g.ctm) || I; const P2 = (pt) => { const [x, y] = ap(ic, pt[0], pt[1]); return f(x) + ' ' + f(y); };
                const body = path.segs.map((sg) => sg.op === 're' ? `${P2(sg.pts[0])} m ${P2(sg.pts[1])} l ${P2(sg.pts[2])} l ${P2(sg.pts[3])} l h` : sg.pts.map(P2).join(' ') + ' ' + sg.op).join('\n') + '\n' + o.op;
                norm = { pre: path.dQ > 0 ? 'Q '.repeat(path.dQ) : '', post: path.dQ < 0 ? ' q'.repeat(-path.dQ) : '', body };
              }
              els.push({ ...ctx(), ...(norm || {}), kind: 'shape', s: path.s, e: o.e, ctm: path.irr ? g.ctm.slice() : path.ctm, bbox: bb, quad: [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]], paint: o.op, hasFill: fill, hasStroke: stroke, fill: colorHex(g.fc), stroke: colorHex(g.sc), lw: g.lw });
            }
            if (path && path.clip && path.pts.length) g.clips = [...g.clips, { ctm: path.ctm, path: path.clipRaw, rule: path.clip, bbox: bboxOf(path.pts) }];
            path = null;
          }
      }
    }
    // group text pieces into runs/lines
    const groups = [];
    let cur = null;
    for (const p of pieces) {
      if (!p.glyphs && !p.text) continue;
      let join = false;
      if (cur) {
        const last = cur.pieces[cur.pieces.length - 1];
        if ((last.st.font === p.st.font || (last.appended && p.appended && last.bt === p.bt)) && Math.abs(last.size - p.size) < 0.05 * p.size + 0.01 && last.st.fill === p.st.fill && Math.abs(last.angle - p.angle) < 0.01 && last.appended === p.appended && p.oi - last.oi < 40) {
          const c = Math.cos(p.angle), s = Math.sin(p.angle);
          const dx = p.origin[0] - last.end[0], dy = p.origin[1] - last.end[1];
          const along = dx * c + dy * s, perp = -dx * s + dy * c;
          if (Math.abs(perp) < 0.15 * p.size && along > -0.3 * p.size && along < 0.9 * p.size) join = along > 0.12 * p.size ? 'space' : 'tight';
        }
      }
      if (join) { if (join === 'space' && !/\s$/.test(cur.text) && !/^\s/.test(p.text)) cur.text += ' '; cur.text += p.text; cur.pieces.push(p); }
      else { cur = { kind: 'text', pieces: [p], text: p.text }; groups.push(cur); }
    }
    for (const gr of groups) {
      const pts = []; gr.pieces.forEach((p) => pts.push(...p.quad));
      const p0 = gr.pieces[0];
      Object.assign(gr, { bbox: bboxOf(pts), origin: p0.origin, size: p0.size, angle: p0.angle, color: p0.color, fontBase: p0.fi.base.replace(/^[A-Z]{6}\+/, ''), fi: p0.fi, s: p0.op.s, e: gr.pieces[gr.pieces.length - 1].op.e, width: Math.hypot(gr.pieces[gr.pieces.length - 1].end[0] - p0.origin[0], gr.pieces[gr.pieces.length - 1].end[1] - p0.origin[1]) });
      gr.quad = rectPts([Math.cos(gr.angle), Math.sin(gr.angle), -Math.sin(gr.angle), Math.cos(gr.angle), gr.origin[0], gr.origin[1]], 0, p0.fi.desc * gr.size, Math.max(gr.width, 1), p0.fi.asc * gr.size);
    }
    const elements = [...groups.filter((g) => /\S/.test(g.text) || !g.text && g.pieces.some((p) => p.glyphs)), ...els];
    for (const e of elements) if (e.kind === 'text') e.clips = e.pieces[0].clips;
    elements.forEach((e, i) => (e.id = i));
    return { pageIndex, src, ops, elements };
  }

  /* ---------- rewriting ---------- */
  function splice(src, edits) {
    edits.sort((x, y) => y.s - x.s);
    let out = src, lastS = Infinity;
    for (const e of edits) { if (e.e > lastS) continue; out = out.slice(0, e.s) + e.text + out.slice(e.e); lastS = e.s; }
    return out;
  }
  function commit(doc, page, src, edits, append) {
    let out = splice(src, edits);
    if (append) {
      if (out.indexOf(MARK) < 0) out = 'q\n' + out + '\nQ\n' + MARK + '\n';
      out += '\n' + append + '\n';
    }
    setContent(doc, page, out);
  }
  function spacer(p) {
    const n = p.fs && p.Th ? -p.tx * 1000 / (p.fs * p.Th) : 0;
    const tj = n ? `[${f(n)}] TJ` : '';
    const o = p.op;
    if (o.op === "'") return 'T* ' + tj;
    if (o.op === '"') return `${f(o.args[0].v)} Tw ${f(o.args[1].v)} Tc T* ` + tj;
    return tj;
  }
  function stateOps(st, overrideFill) {
    const fill = overrideFill ? rgbOp(overrideFill, 'rg') : st.fill;
    return `${st.gs} ${fill} ${st.stroke} /${escName(st.font)} ${f(st.fs)} Tf ${f(st.Tc)} Tc ${f(st.Tw)} Tw ${f(st.Tz)} Tz ${f(st.TL)} TL ${f(st.Ts)} Ts ${f(st.Tr)} Tr`;
  }
  function escName(s) { return String(s).replace(/[^!-~]|[()<>\[\]{}\/%#]/g, (c) => '#' + c.charCodeAt(0).toString(16).padStart(2, '0')); }
  function rgbOp(hex, op) { const v = [1, 3, 5].map((k) => parseInt(hex.substr(k, 2), 16) / 255); return v.map(f).join(' ') + ' ' + op; }
  function showRaw(src, p) {
    const o = p.op;
    if (o.op === 'Tj' || o.op === 'TJ') return src.slice(o.s, o.e);
    const st = o.op === '"' ? o.args[2] : o.args[0];
    return src.slice(st.s, st.e) + ' Tj';
  }
  function clipBox(clips) {
    if (!clips || !clips.length) return null;
    let b = [-Infinity, -Infinity, Infinity, Infinity];
    for (const c of clips) b = [Math.max(b[0], c.bbox[0]), Math.max(b[1], c.bbox[1]), Math.min(b[2], c.bbox[2]), Math.min(b[3], c.bbox[3])];
    return b;
  }
  function wrapTop(clips, ctm, T, body) {
    let C = I, out = 'q ';
    for (const c of clips || []) { const t = mul(c.ctm, T); const ic = inv(C); if (!ic) continue; out += fm(mul(t, ic)) + ' cm ' + c.path + ' ' + c.rule + ' n '; C = t; }
    const t = mul(ctm, T); const ic = inv(C) || I;
    return out + fm(mul(t, ic)) + ' cm\n' + body + '\nQ';
  }
  function textBody(src, p, fillOverride) { return `BT ${stateOps(p.st, fillOverride)} ${fm(p.tm)} Tm ${showRaw(src, p)} ET`; }
  function reemitPiece(src, p, T, fillOverride) {
    const ctm = T ? mul(p.ctm, T) : p.ctm;
    return `q ${fm(ctm)} cm BT ${stateOps(p.st, fillOverride)} ${fm(p.tm)} Tm ${showRaw(src, p)} ET Q`;
  }
  const elBody = (src, el) => (el.body != null ? el.body : src.slice(el.s, el.e));
  function wrapRange(src, el, pre, post) { return { s: el.s, e: el.e, text: (el.pre || '') + pre + elBody(src, el) + post + (el.post || '') }; }

  const gsCache = new WeakMap();
  function extGState(doc, o) {
    let m = gsCache.get(doc); if (!m) { m = {}; gsCache.set(doc, m); }
    const k = JSON.stringify(o);
    if (!m[k]) { const d = { Type: 'ExtGState' }; for (const [key, v] of Object.entries(o)) d[key] = typeof v === 'string' ? N(v) : v; m[k] = doc.context.register(doc.context.obj(d)); }
    return m[k];
  }
  const fontCache = new WeakMap();
  async function getStdFont(doc, key) {
    let m = fontCache.get(doc); if (!m) { m = {}; fontCache.set(doc, m); }
    if (!m[key]) m[key] = await doc.embedFont(key);
    return m[key];
  }
  function stdName(family, bold, italic) {
    const fam = family === 'Times' ? 'TimesRoman' : family;
    if (family === 'Times') return StandardFonts['Times' + (bold && italic ? 'RomanBoldItalic' : bold ? 'RomanBold' : italic ? 'RomanItalic' : 'Roman')] || StandardFonts.TimesRoman;
    const sfx = bold && italic ? (family === 'Helvetica' || family === 'Courier' ? 'BoldOblique' : 'BoldItalic') : bold ? 'Bold' : italic ? 'Oblique' : '';
    return StandardFonts[fam + sfx] || StandardFonts[fam];
  }
  function guessFamily(base, fi) {
    const b = base || '';
    const family = /courier|mono|consol|menlo/i.test(b) ? 'Courier' : /times|serif|roman|georgia|garamond|minion|cambria|book|palat|baskerv|caslon|tinos|liberationserif/i.test(b) && !/sans/i.test(b) ? 'Times' : 'Helvetica';
    return { family, bold: /bold|black|heavy|semibold|demi/i.test(b), italic: /italic|oblique/i.test(b) };
  }
  // try to encode unicode text in the element's original font; returns TJ array source or null + missing chars
  function encodeOriginal(fi, text) {
    const parts = []; let cur = ''; const missing = new Set();
    for (const ch of text) {
      if (fi.rev.has(ch)) cur += fi.rev.get(ch);
      else if (ch === ' ') { if (cur) parts.push(hexOf(cur)); cur = ''; parts.push('-250'); }
      else missing.add(ch);
    }
    if (cur) parts.push(hexOf(cur));
    return { tj: '[' + parts.join(' ') + '] TJ', missing: [...missing] };
  }

  async function plan(doc, an, ed, extras) {
    const page = doc.getPage(an.pageIndex);
    const src = an.src; const el = ed.id != null ? an.elements[ed.id] : null;
    const edits = []; let append = '';
    const note = [];
    const delEl = (e) => { if (e.kind === 'text') e.pieces.forEach((p) => edits.push({ s: p.op.s, e: p.op.e, text: spacer(p) })); else edits.push({ s: e.s, e: e.e, text: (e.pre || '') + (e.post || '') }); };
    switch (ed.type) {
      case 'delete': delEl(el); break;
      case 'transform': {
        if (el.kind === 'text') { delEl(el); append = el.pieces.map((p) => wrapTop(p.clips, p.ctm, ed.T, textBody(src, p))).join('\n'); }
        else {
          const nb = bboxOf(el.quad.map(([x, y]) => ap(ed.T, x, y)));
          const cb = clipBox(el.clips);
          if (!cb || (nb[0] >= cb[0] - 1 && nb[1] >= cb[1] - 1 && nb[2] <= cb[2] + 1 && nb[3] <= cb[3] + 1)) {
            const ci = inv(el.ctm); if (!ci) break; const M = mul(mul(el.ctm, ed.T), ci); edits.push(wrapRange(src, el, `q ${fm(M)} cm\n`, '\nQ'));
          } else {
            // the element sits inside a clipping area it would leave: redraw it on top with its clip moved along
            delEl(el);
            append = wrapTop(el.clips, el.ctm, ed.T, el.gfx + '\n' + elBody(src, el));
          }
        }
        break;
      }
      case 'recolor': {
        let pre = 'q '; if (ed.fill) pre += rgbOp(ed.fill, 'rg') + ' '; if (ed.stroke) pre += rgbOp(ed.stroke, 'RG') + ' '; if (ed.lw != null) pre += f(ed.lw) + ' w ';
        if (el.kind === 'text') { delEl(el); append = el.pieces.map((p) => wrapTop(p.clips, p.ctm, I, textBody(src, p, ed.fill))).join('\n'); }
        else edits.push(wrapRange(src, el, pre + '\n', '\nQ'));
        break;
      }
      case 'replaceImage': {
        const img = ed.mime === 'image/png' ? await doc.embedPng(ed.bytes) : await doc.embedJpg(ed.bytes);
        const key = addRes(doc, page, 'XObject', 'PEIm', img.ref);
        edits.push({ s: el.s, e: el.e, text: `/${key} Do` });
        break;
      }
      case 'text': {
        const p0 = el.pieces[0];
        delEl(el);
        const lines = ed.text.split('\n');
        const colorChanged = ed.color && ed.color.toLowerCase() !== el.color.toLowerCase();
        if (ed.font === 'original') {
          const enc = lines.map((l) => encodeOriginal(p0.fi, l));
          const miss = [...new Set(enc.flatMap((e) => e.missing))];
          const scale = ed.size && el.size ? ed.size / el.size : 1;
          const st = { ...p0.st, fs: p0.st.fs * scale, TL: p0.st.fs * scale * 1.2 };
          const head = `q ${fm(p0.ctm)} cm BT ${stateOps(st, colorChanged ? ed.color : null)} ${fm(p0.tm)} Tm `;
          if (!miss.length) { append = head + enc.map((e) => e.tj).join(' T* ') + ' ET Q'; break; }
          const all = [...ed.text.replace(/\s/g, '')]; const nMiss = all.filter((c) => miss.includes(c)).length;
          const gf = guessFamily(el.fontBase);
          const list = miss.slice(0, 6).map((c) => '"' + c + '"').join(', ') + (miss.length > 6 ? '…' : '');
          if (nMiss / Math.max(1, all.length) <= 0.4) {
            // mixed: keep the original glyphs, borrow only the missing letters from a matching standard font
            const fb = await getStdFont(doc, stdName(gf.family, gf.bold, gf.italic));
            const fbKey = addRes(doc, page, 'Font', 'PEF', fb.ref);
            const orig = `/${escName(p0.st.font)} ${f(st.fs)} Tf`, alt = `/${fbKey} ${f(st.fs)} Tf`;
            const lineOps = (l) => {
              let out = '', mode = '', buf = '';
              const flush = () => { if (!buf) return; if (mode === 'o') out += orig + ' ' + encodeOriginal(p0.fi, buf).tj + ' '; else { let h; try { h = fb.encodeText(buf).toString(); } catch (e) { throw new Error('Some characters aren\u2019t in the original font or a standard font. Upload a .ttf/.otf font that has them.'); } out += alt + ' ' + h + ' Tj '; } buf = ''; };
              for (const ch of l) { const m = miss.includes(ch) ? 'a' : 'o'; if (m !== mode) { flush(); mode = m; } buf += ch; }
              flush(); return out;
            };
            append = head + lines.map(lineOps).join(' T* ') + ' ET Q';
            note.push(`Kept the original font "${el.fontBase}". It is an embedded subset without ${list}, so ${miss.length === 1 ? 'that letter uses' : 'those letters use'} ${gf.family}.`);
            break;
          }
          note.push(`The original font "${el.fontBase}" doesn't contain ${list} (embedded fonts usually only carry the letters the document already used). Used ${gf.family} for this line instead.`);
        }
        let font, key;
        if (ed.font && ed.font.startsWith('custom:')) font = extras.customFonts[ed.font];
        if (!font) { const gf = guessFamily(el.fontBase); const fam = ed.font && ed.font !== 'original' ? ed.font : gf.family; font = await getStdFont(doc, stdName(fam, ed.bold ?? gf.bold, ed.italic ?? gf.italic)); }
        let hexLines;
        try { hexLines = lines.map((l) => font.encodeText(l).toString()); }
        catch (e) { throw new Error('This font can’t show some of those characters. Upload a .ttf/.otf font that covers them, then pick it in the font list.'); }
        key = addRes(doc, page, 'Font', 'PEF', font.ref);
        const size = ed.size || el.size; const c = Math.cos(el.angle), s = Math.sin(el.angle);
        const fill = colorChanged ? rgbOp(ed.color, 'rg') : (p0.st.fill || '0 g');
        append = `q BT ${p0.st.gs} ${fill} /${key} ${f(size)} Tf ${f(size * 1.2)} TL ${f(c)} ${f(s)} ${f(-s)} ${f(c)} ${f(el.origin[0])} ${f(el.origin[1])} Tm ` + hexLines.map((h) => h + ' Tj').join(' T* ') + ' ET Q';
        break;
      }
      case 'addText': {
        let font = ed.font && ed.font.startsWith('custom:') ? extras.customFonts[ed.font] : null;
        if (!font) font = await getStdFont(doc, stdName(ed.font || 'Helvetica', ed.bold, ed.italic));
        let hexLines; try { hexLines = ed.text.split('\n').map((l) => font.encodeText(l).toString()); } catch (e) { throw new Error('This font can’t show some of those characters. Upload a .ttf/.otf font that covers them.'); }
        const key = addRes(doc, page, 'Font', 'PEF', font.ref);
        append = `q BT ${rgbOp(ed.color || '#000000', 'rg')} /${key} ${f(ed.size)} Tf ${f(ed.size * 1.2)} TL 1 0 0 1 ${f(ed.x)} ${f(ed.y)} Tm ` + hexLines.map((h) => h + ' Tj').join(' T* ') + ' ET Q';
        break;
      }
      case 'addImage': {
        const img = ed.mime === 'image/png' ? await doc.embedPng(ed.bytes) : await doc.embedJpg(ed.bytes);
        const key = addRes(doc, page, 'XObject', 'PEIm', img.ref);
        const [x0, y0, x1, y1] = ed.rect;
        append = `q ${f(x1 - x0)} 0 0 ${f(y1 - y0)} ${f(x0)} ${f(y0)} cm /${key} Do Q`;
        break;
      }
      case 'addShape': {
        const [x0, y0, x1, y1] = ed.rect; const w = x1 - x0, h = y1 - y0;
        let path;
        if (ed.shape === 'rect') path = `${f(x0)} ${f(y0)} ${f(w)} ${f(h)} re`;
        else if (ed.shape === 'line') path = `${f(ed.line[0])} ${f(ed.line[1])} m ${f(ed.line[2])} ${f(ed.line[3])} l`;
        else { const k = 0.5523, cx = x0 + w / 2, cy = y0 + h / 2, rx = w / 2, ry = h / 2; path = `${f(cx + rx)} ${f(cy)} m ${f(cx + rx)} ${f(cy + k * ry)} ${f(cx + k * rx)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c ${f(cx - k * rx)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + k * ry)} ${f(cx - rx)} ${f(cy)} c ${f(cx - rx)} ${f(cy - k * ry)} ${f(cx - k * rx)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c ${f(cx + k * rx)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - k * ry)} ${f(cx + rx)} ${f(cy)} c h`; }
        const fill = ed.fill && ed.shape !== 'line', stroke = ed.stroke && ed.lw > 0;
        if (!fill && !stroke) break;
        append = `q ${fill ? rgbOp(ed.fill, 'rg') : ''} ${stroke ? rgbOp(ed.stroke, 'RG') + ' ' + f(ed.lw) + ' w' : ''} ${path} ${fill && stroke ? 'B' : fill ? 'f' : 'S'} Q`;
        break;
      }
      case 'flatten': flattenForm(doc, page, src, el, edits); break;
      case 'ink': {
        const pts = ed.points; if (!pts || pts.length < 2) break;
        let d = `${f(pts[0][0])} ${f(pts[0][1])} m`;
        if (pts.length === 2) d += ` ${f(pts[1][0])} ${f(pts[1][1])} l`;
        else { // smooth through midpoints with quadratic curves written as cubics
          for (let i = 1; i < pts.length - 1; i++) {
            const [x0, y0] = i === 1 ? pts[0] : [(pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2];
            const [cx, cy] = pts[i]; const [x1, y1] = i === pts.length - 2 ? pts[i + 1] : [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
            d += ` ${f(x0 + 2 / 3 * (cx - x0))} ${f(y0 + 2 / 3 * (cy - y0))} ${f(x1 + 2 / 3 * (cx - x1))} ${f(y1 + 2 / 3 * (cy - y1))} ${f(x1)} ${f(y1)} c`;
          }
        }
        let gs = '';
        if (ed.opacity != null && ed.opacity < 1) gs = '/' + addRes(doc, page, 'ExtGState', 'PEGS', extGState(doc, { ca: ed.opacity, CA: ed.opacity })) + ' gs ';
        append = `q ${gs}${rgbOp(ed.stroke, 'RG')} ${f(ed.lw)} w 1 J 1 j ${d} S Q`;
        break;
      }
      case 'highlight': {
        const gsName = addRes(doc, page, 'ExtGState', 'PEGS', extGState(doc, { BM: 'Multiply', ca: ed.opacity ?? 1, CA: 1 }));
        append = `q /${gsName} gs ${rgbOp(ed.color, 'rg')} ` + ed.rects.map((r) => `${f(r[0])} ${f(r[1])} ${f(r[2] - r[0])} ${f(r[3] - r[1])} re f`).join(' ') + ' Q';
        break;
      }
    }
    return { edits, append, note };
  }
  async function apply(doc, an, ed, extras) { return applyMany(doc, an, [ed], extras); }
  async function applyMany(doc, an, eds, extras) {
    const edits = [], appends = [], notes = [];
    for (const ed of eds) { const r = await plan(doc, an, ed, extras); edits.push(...r.edits); if (r.append) appends.push(r.append); notes.push(...r.note); }
    commit(doc, doc.getPage(an.pageIndex), an.src, edits, appends.join('\n'));
    if (doc.flush) await doc.flush();
    return notes;
  }
  /* ---------- paragraph layout (wrapping text boxes and reflow) ---------- */
  async function fontSpec(doc, page, o, extras, el) {
    // returns {measure(str), encode(str) -> ops string, fill}
    const size = o.size;
    if (o.font === 'original' && el) {
      const p0 = el.pieces[0], fi = p0.fi, gf = guessFamily(el.fontBase);
      const fb = await getStdFont(doc, stdName(gf.family, gf.bold, gf.italic));
      let fbKey = null; const origName = escName(p0.st.font);
      const wOf = (ch) => { if (fi.rev.has(ch)) { const code = fi.rev.get(ch); return glyphW(fi, code) * size; } if (ch === ' ') return 0.25 * size; try { return fb.widthOfTextAtSize(ch, size); } catch (e) { return 0.5 * size; } };
      const missing = new Set();
      return {
        measure: (str) => { let w = 0; for (const ch of str) w += wOf(ch); return w; },
        encode: (str) => {
          let out = '', mode = '', buf = '';
          const flush = () => {
            if (!buf) return;
            if (mode === 'o') out += `/${origName} ${f(size)} Tf ` + encodeOriginal(fi, buf).tj + ' ';
            else { if (!fbKey) fbKey = addRes(doc, page, 'Font', 'PEF', fb.ref); let h; try { h = fb.encodeText(buf).toString(); } catch (e) { throw new Error('Some characters aren’t in the original font or a standard font. Pick an uploaded font for this text.'); } out += `/${fbKey} ${f(size)} Tf ${h} Tj `; }
            buf = '';
          };
          for (const ch of str) { const m = fi.rev.has(ch) || (ch === ' ' && !fi.rev.has(' ')) ? 'o' : 'a'; if (m === 'a') missing.add(ch); if (m !== mode) { flush(); mode = m; } buf += ch; }
          flush(); return out;
        },
        fill: p0.st.fill || '0 g', gs: p0.st.gs, missing,
      };
    }
    let font = o.font && o.font.startsWith('custom:') ? extras.customFonts[o.font] : null;
    if (!font) { const gf = el ? guessFamily(el.fontBase) : { family: 'Helvetica', bold: false, italic: false }; const fam = o.font && o.font !== 'original' ? o.font : gf.family; font = await getStdFont(doc, stdName(fam, o.bold ?? gf.bold, o.italic ?? gf.italic)); }
    const key = addRes(doc, page, 'Font', 'PEF', font.ref);
    return {
      measure: (str) => { try { return font.widthOfTextAtSize(str, size); } catch (e) { throw new Error('This font can’t show some of those characters. Upload a .ttf/.otf font that covers them.'); } },
      encode: (str) => { let h; try { h = font.encodeText(str).toString(); } catch (e) { throw new Error('This font can’t show some of those characters. Upload a .ttf/.otf font that covers them.'); } return `/${key} ${f(size)} Tf ${h} Tj`; },
      fill: el ? el.pieces[0].st.fill || '0 g' : '0 g', gs: '', missing: new Set(),
    };
  }
  function wrapLines(text, width, measure) {
    const out = [];
    for (const para of text.replace(/\r/g, '').split('\n')) {
      if (!para.trim()) { out.push(''); continue; }
      const words = para.split(/(\s+)/); let line = '';
      for (const w of words) {
        const cand = line + w;
        if (!line || measure(cand.trimEnd()) <= width + 0.01) { line = cand; continue; }
        out.push(line.trimEnd()); line = w.trimStart();
        while (line && measure(line) > width && line.length > 1) { // break very long words
          let k = line.length; while (k > 1 && measure(line.slice(0, k)) > width) k--; out.push(line.slice(0, k)); line = line.slice(k);
        }
      }
      out.push(line.trimEnd());
    }
    return out;
  }
  function layoutContent(spec, lines, o) {
    const c = Math.cos(o.angle || 0), s = Math.sin(o.angle || 0);
    const fill = o.color ? rgbOp(o.color, 'rg') : spec.fill;
    return lines.map((ln, i) => {
      if (!ln) return '';
      const w = spec.measure(ln); const dx = o.align === 'center' ? (o.width - w) / 2 : o.align === 'right' ? o.width - w : 0;
      const x = o.x + dx * c + i * o.lineH * s, y = o.y + dx * s - i * o.lineH * c;
      return `q BT ${spec.gs || ''} ${fill} ${f(c)} ${f(s)} ${f(-s)} ${f(c)} ${f(x)} ${f(y)} Tm ${spec.encode(ln)} ET Q`;
    }).filter(Boolean).join('\n');
  }
  /* Replace text lines with one wrapped paragraph, or add a new text box when ids is empty. */
  async function paragraph(doc, an, ids, o, extras) {
    const page = doc.getPage(an.pageIndex);
    const els = ids.map((id) => an.elements[id]).filter((e) => e && e.kind === 'text');
    let e0 = null, notes = [];
    if (els.length) {
      const a = els[0].angle, c = Math.cos(a), s = Math.sin(a);
      const perp = (e) => -e.origin[0] * s + e.origin[1] * c, along = (e) => e.origin[0] * c + e.origin[1] * s;
      els.sort((p, q) => perp(q) - perp(p) || along(p) - along(q)); e0 = els[0];
      o.angle = a; o.x = Math.min(...els.map(along)) * c - perp(e0) * s; o.y = Math.min(...els.map(along)) * s + perp(e0) * c;
      if (!o.width) o.width = Math.max(...els.map((e) => along(e) + e.width)) - Math.min(...els.map(along));
      if (!o.size) o.size = e0.size;
      if (!o.lineH) { const ys = [...new Set(els.map((e) => Math.round(perp(e) * 10) / 10))].sort((p, q) => q - p); const d = []; for (let k = 1; k < ys.length; k++) d.push(ys[k - 1] - ys[k]); d.sort((p, q) => p - q); o.lineH = d.length ? d[d.length >> 1] : o.size * 1.25; }
    }
    if (!o.lineH) o.lineH = o.size * 1.25;
    const spec = await fontSpec(doc, page, o, extras, e0);
    const lines = wrapLines(o.text, o.width, spec.measure);
    const content = layoutContent(spec, lines, o);
    if (spec.missing.size && e0) notes.push(`Kept the original font "${e0.fontBase}"; it has no ${[...spec.missing].slice(0, 6).map((ch) => '"' + ch + '"').join(', ')}, so ${spec.missing.size === 1 ? 'that letter uses' : 'those letters use'} a matching standard font.`);
    const edits = [];
    for (const e of els) { const r = await plan(doc, an, { type: 'delete', id: e.id }, extras); edits.push(...r.edits); }
    commit(doc, page, an.src, edits, content);
    if (doc.flush) await doc.flush();
    const c = Math.cos(o.angle || 0);
    return { notes, bbox: [o.x, o.y - (lines.length - 1) * o.lineH - o.size * 0.25, o.x + o.width * c, o.y + o.size * 0.8], lines: lines.length };
  }

  /* Merge several copied snippets into one. */
  function mergeClips(clips) {
    const b = clips.reduce((a, c) => [Math.min(a[0], c.bbox[0]), Math.min(a[1], c.bbox[1]), Math.max(a[2], c.bbox[2]), Math.max(a[3], c.bbox[3])], [Infinity, Infinity, -Infinity, -Infinity]);
    return { kind: clips.length > 1 ? 'items' : clips[0].kind, body: clips.map((c) => c.body).join('\n'), values: Object.assign({}, ...clips.map((c) => c.values)), bbox: b, text: clips.map((c) => c.text).filter(Boolean).join('\n'), doc: clips[0].doc, count: clips.length };
  }
  /* Turn several elements into one Form XObject (a real PDF group). */
  async function group(doc, an, ids) {
    const page = doc.getPage(an.pageIndex);
    const clips = ids.map((id) => copy(doc, an, id)); const m = mergeClips(clips);
    const res = {};
    for (const [k, v] of Object.entries(m.values)) { const [cat, name] = [k.slice(0, k.indexOf('/')), k.slice(k.indexOf('/') + 1)]; (res[cat] = res[cat] || {})[name] = v; }
    const resDictObj = doc.context.obj({}); for (const [cat, entries] of Object.entries(res)) { const d = doc.context.obj({}); for (const [n, v] of Object.entries(entries)) d.set(N(n), v); resDictObj.set(N(cat), d); }
    const pad = 2, bb = [m.bbox[0] - pad, m.bbox[1] - pad, m.bbox[2] + pad, m.bbox[3] + pad];
    const xo = doc.context.flateStream(toBytes(m.body), { Type: 'XObject', Subtype: 'Form', BBox: bb, Resources: resDictObj });
    const key = addRes(doc, page, 'XObject', 'PEGrp', doc.context.register(xo));
    const edits = [];
    for (const id of ids) { const r = await plan(doc, an, { type: 'delete', id }, {}); edits.push(...r.edits); }
    commit(doc, page, an.src, edits, `q /${key} Do Q`);
    return bb;
  }

  /* Inline a Form XObject's content into the page so its contents become editable. */
  const DEVICE_CS = { DeviceGray: 1, DeviceRGB: 1, DeviceCMYK: 1, Pattern: 1, G: 1, RGB: 1, CMYK: 1 };
  function flattenForm(doc, page, src, el, edits) {
    const { L } = mk(doc);
    const xoD = resDict(doc, page, 'XObject', false);
    const xo = L(xoD.get(N(el.name)));
    const fsrc = toStr(streamBytes(xo));
    const B = L(xo.dict.get(N('BBox'))); const Mx = L(xo.dict.get(N('Matrix')));
    const bb = B instanceof PDFArray ? B.asArray().map((x) => num(L(x))) : null;
    const fmx = Mx instanceof PDFArray ? Mx.asArray().map((x) => num(L(x))) : I;
    const fres = L(xo.dict.get(N('Resources')));
    const body = fres instanceof PDFDict ? renameRes(doc, page, fsrc, (cat, name) => { const cd = L(fres.get(N(cat))); return cd instanceof PDFDict ? cd.get(N(name)) : null; }) : fsrc;
    const clip = bb ? `${f(bb[0])} ${f(bb[1])} ${f(bb[2] - bb[0])} ${f(bb[3] - bb[1])} re W n\n` : '';
    edits.push({ s: el.s, e: el.e, text: `q ${fm(fmx)} cm ${clip}${body}\nQ` });
  }


  /* Rewrite resource names used by a content snippet so they resolve on `page`, adding the resources there. */
  function forEachResName(src, fn) {
    for (const o of tokenize(src)) {
      const a = o.args;
      if (o.op === 'Tf') fn('Font', a[0]);
      else if (o.op === 'Do') fn('XObject', a[0]);
      else if (o.op === 'gs') fn('ExtGState', a[0]);
      else if ((o.op === 'cs' || o.op === 'CS') && a[0] && !DEVICE_CS[a[0].v]) fn('ColorSpace', a[0]);
      else if ((o.op === 'scn' || o.op === 'SCN') && a.length && a[a.length - 1].t === 'name') fn('Pattern', a[a.length - 1]);
      else if (o.op === 'sh') fn('Shading', a[0]);
      else if ((o.op === 'BDC' || o.op === 'DP') && a[1] && a[1].t === 'name') fn('Properties', a[1]);
    }
  }
  function renameRes(doc, page, src, lookup) {
    const renamed = {}, edits = [];
    forEachResName(src, (cat, tok) => {
      if (!tok || tok.t !== 'name') return;
      const val = lookup(cat, tok.v); if (!val) return;
      const k = cat + '/' + tok.v;
      if (!renamed[k]) renamed[k] = addRes(doc, page, cat, tok.v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) + '_', val);
      edits.push({ s: tok.s, e: tok.e, text: '/' + escName(renamed[k]) });
    });
    return splice(src, edits);
  }

  /* Copy an element into a self-contained snippet (page-space content + the resources it needs). */
  function copy(doc, an, id) {
    const { L } = mk(doc);
    const el = an.elements[id], src = an.src;
    let body;
    if (el.kind === 'text') body = el.pieces.map((p) => `q ${fm(p.ctm)} cm\n${textBody(src, p)}\nQ`).join('\n');
    else body = `q ${fm(el.ctm)} cm\n${el.gfx}\n${elBody(src, el)}\nQ`;
    const res = pageRes(doc, doc.getPage(an.pageIndex));
    const values = {};
    forEachResName(body, (cat, tok) => {
      if (!tok || tok.t !== 'name' || !(res instanceof PDFDict)) return;
      const cd = L(res.get(N(cat))); const v = cd instanceof PDFDict ? cd.get(N(tok.v)) : null;
      if (v) values[cat + '/' + tok.v] = v;
    });
    return { kind: el.kind, body, values, bbox: el.bbox.slice(), text: el.text || '', doc };
  }
  function paste(doc, pageIndex, clip, dx, dy, back) {
    const page = doc.getPage(pageIndex);
    const lookup = (cat, name) => {
      const v = clip.values[cat + '/' + name]; if (!v) return null;
      if (clip.doc === doc) return v;
      if (v instanceof PDFRef) { if (!doc.context.lookup(v)) throw new Error('The copied item no longer exists in this version of the file. Copy it again.'); return v; }
      return v.clone ? v.clone(doc.context) : v;
    };
    const body = renameRes(doc, page, clip.body, lookup);
    const src = getContent(doc, page);
    if (back) { setContent(doc, page, `q 1 0 0 1 ${f(dx)} ${f(dy)} cm\n${body}\nQ\n` + src); return; }
    commit(doc, page, src, [], `q 1 0 0 1 ${f(dx)} ${f(dy)} cm\n${body}\nQ`);
  }

  return { paragraph, copy, paste, analyze, apply, applyMany, mergeClips, group, tokenize, mul, ap, inv, guessFamily, stdName, toStr, toBytes, MARK };
})(typeof PDFLib !== 'undefined' ? PDFLib : require('pdf-lib'));
if (typeof module !== 'undefined') module.exports = PE;
