// TB Armering – bøyeliste og BVBS (fra v1.4.0)
// Leser armeringsegenskaper fra valgte objekter, slår sammen like poster og lager
// én Excel-fil med bøyeliste (med formskisser), BVBS-linjer (BF2D) og kontroll.
// All behandling skjer i nettleseren. Ingen data sendes ut av Trimble Connect.
//
// Postnavn = «10 Konstruksjonsdel» + «11 PosNr» (YN1 + 4 = YN14). Har modellen «100 Pos.» (Tekla/Solibri-oppsett), brukes den.
// Mål A–D er utvendige mål (som i modellen og i BVBS). Kapplengde er senterlinje.
// Krokkoder (fra Trivium-modellen, kontrollert mot modellens kapplengder): 2 = 135°, 3 = 180°.

const Boy = (() => {
  const VERSION = "1.5.0";
  // LM-stenger lengre enn dette er modellert i full lengde uten omfar/skjøt. De tas ut av
  // bøyelisten, summene og BVBS, og listes bare som merknad (Krister, 07.12.2026).
  const LM_MAX = 12000;
  const LIBS = { exceljs: "https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js" };
  const HOOK_ANGLE = { "2": 135, "3": 180 };
  const SUPPORTED = new Set(["00", "11", "13", "15", "21", "31", "LM"]);

  // Egenskapsnavn (normalisert: små bokstaver, uten mellomrom, punktum, _ og -). Første treff brukes.
  const P = {
    kd: ["10konstruksjonsdel", "131konstruksjonsdel"],
    pos: ["11posnr"],
    fullPos: ["100pos"],
    n: ["12antalligruppe", "101antall"],
    d: ["13diameter", "103diameter"],
    cc: ["14senteravstand", "130senteravstand"],
    plass: ["15plassering", "128plassering"],
    form: ["17formkode", "109form"],
    A: ["20a", "112a/amin"], B: ["21b", "114b/bmin"], C: ["22c", "116c/cmin"], D: ["23d", "118d/dmin"],
    H1: ["31h1"], H2: ["32h2"],
    kapp: ["34kapplengde", "104korrigertlengdemin"],
    mat: ["40materiale", "102kvalitet"],
    kS: ["44krokstart", "110krokstart"], kE: ["43krokslutt", "111krokslutt"],
    dor: ["45dordiameter", "126r/dor"],
    rev: ["revisjon", "138revisjon"], revDate: ["revisjondato", "139revisjonsdato"],
    komm: ["16kommentar", "tilleggsinfo"],
    type: ["type"],
  };

  const normName = (v) => String(v ?? "").trim().toLowerCase().replace(/[\s_.\-]/g, "");
  const natural = (a, b) => String(a).localeCompare(String(b), "no", { numeric: true });
  const r0 = (x) => Math.round(x);
  const r1 = (x) => Math.round(x * 10) / 10;

  function flatten(op) {
    const flat = new Map();
    for (const ps of op.properties || []) for (const p of ps.properties || []) {
      const k = normName(p.name);
      if (!flat.has(k)) flat.set(k, p.value);
    }
    return flat;
  }
  function raw(flat, names) {
    for (const n of names) {
      const v = flat.get(n);
      if (v === undefined || v === null) continue;
      const s = String(v).trim();
      if (s !== "" && s !== "--") return v;
    }
    return null;
  }
  const str = (flat, names) => { const v = raw(flat, names); return v == null ? null : String(v).trim(); };
  function numOf(v) {
    if (v == null) return null;
    if (typeof v === "number" || typeof v === "bigint") return Number(v);
    const m = /-?\d+(?:[.,]\d+)?(?:e-?\d+)?/i.exec(String(v));
    return m ? parseFloat(m[0].replace(",", ".")) : null;
  }
  // Lengde i mm. Tekst med enhet («1520 mm», «1,52 m») regnes om; rene tall ganges med f (1 eller 1000).
  function lenOf(v, f) {
    if (v == null) return null;
    if (typeof v === "string") {
      const m = /(-?\d+(?:[.,]\d+)?)\s*(mm|cm|m)\b/i.exec(v);
      if (m) {
        const x = parseFloat(m[1].replace(",", "."));
        return m[2].toLowerCase() === "mm" ? x : m[2].toLowerCase() === "cm" ? x * 10 : x * 1000;
      }
    }
    const x = numOf(v);
    return x == null ? null : x * f;
  }

  // Nominell vekt kg/m (7850 kg/m³), 3 desimaler: ø8 0,395 · ø10 0,617 · ø12 0,888 · ø16 1,578 · ø20 2,466 · ø25 3,853 · ø32 6,313
  const kgPerM = (d) => Math.round(d * d * Math.PI / 4 * 7.85e-3 * 1000) / 1000;

  // ---------- lesing ----------
  // Ett objekt fra getObjectProperties -> stang, nett eller null (ikke armering)
  function readObject(op) {
    const cls = String(op.class || "");
    const flat = flatten(op);
    if (/ReinforcingMesh/i.test(cls)) {
      return { mesh: true, type: str(flat, P.type) || (op.product && op.product.name) || "Nett", kd: str(flat, P.kd), rev: str(flat, P.rev), komm: str(flat, P.komm) };
    }
    const form = str(flat, P.form);
    const pos = str(flat, P.pos), fullPos = str(flat, P.fullPos), kd = str(flat, P.kd);
    if (!form && !pos && !fullPos) return null;
    const dRaw = raw(flat, P.d);
    const dNum = numOf(dRaw);
    const f = dNum != null && dNum < 1 ? 1000 : 1; // diameter i meter -> alle lengder i meter
    const L = (k) => lenOf(raw(flat, P[k]), f);
    const d = lenOf(dRaw, f);
    const nRaw = numOf(raw(flat, P.n));
    return {
      mesh: false,
      kd: kd || "",
      posNr: pos || "",
      name: (kd && pos) ? kd + pos : (fullPos || pos || "?"),
      group: kd || (fullPos ? String(fullPos).replace(/\d+$/, "") : ""),
      n: nRaw != null && nRaw > 0 ? Math.round(nRaw) : 1,
      d: d != null ? r1(d) : null,
      form: form ? String(form).toUpperCase() : "",
      A: L("A"), B: L("B"), C: L("C"), D: L("D"), H1: L("H1"), H2: L("H2"),
      kapp: L("kapp"), dor: L("dor"), cc: L("cc"),
      kS: str(flat, P.kS), kE: str(flat, P.kE),
      plass: str(flat, P.plass) || "", mat: str(flat, P.mat) || "",
      rev: str(flat, P.rev) || "", revDate: str(flat, P.revDate) || "", komm: str(flat, P.komm) || "",
    };
  }

  // ---------- geometri ----------
  // Sti: [{l, lab}] = rett ben (utvendig mål), {w} = bøy (grader, + = venstre), {r, a, lab} = bue (indre radius, vinkel)
  function bendDed(theta, r, d) {
    const t = theta * Math.PI / 180;
    const k = theta <= 90 ? 2 * (r + d) * Math.tan(t / 2) : 2 * (r + d);
    return k - t * (r + d / 2);
  }
  function geometry(p) {
    const notes = [];
    const has = (v) => v != null && v > 0;
    let main = null;
    switch (p.form) {
      case "00": if (has(p.A)) main = [{ l: p.A, lab: "A" }]; break;
      case "11": if (has(p.A) && has(p.B)) main = [{ l: p.A, lab: "A" }, { w: 90 }, { l: p.B, lab: "B" }]; break;
      case "21": if (has(p.A) && has(p.B) && has(p.C)) main = [{ l: p.A, lab: "A" }, { w: 90 }, { l: p.B, lab: "B" }, { w: 90 }, { l: p.C, lab: "C" }]; break;
      case "31": if (has(p.A) && has(p.B) && has(p.C) && has(p.D)) main = [{ l: p.A, lab: "A" }, { w: 90 }, { l: p.B, lab: "B" }, { w: 90 }, { l: p.C, lab: "C" }, { w: 90 }, { l: p.D, lab: "D" }]; break;
      case "13": // A og C til utvendig bøy, B = utvendig bøyediameter (180°)
        if (has(p.A) && has(p.B) && has(p.C) && p.B / 2 > p.d) {
          main = [{ l: p.A - p.B / 2, lab: "A", show: p.A }, { w: 0 }, { r: p.B / 2 - p.d, a: 180, lab: "B", show: p.B }, { w: 0 }, { l: p.C - p.B / 2, lab: "C", show: p.C }];
        }
        break;
      case "15": // skrått ben A (C = forskyvning), rett ben B
        if (has(p.A) && has(p.B) && has(p.C) && p.C < p.A) {
          const th = r1(Math.asin(p.C / p.A) * 180 / Math.PI);
          main = [{ l: p.A, lab: "A" }, { w: th, showAng: true }, { l: p.B, lab: "B" }];
        }
        break;
      default: break;
    }
    if (!main) {
      if (p.form !== "LM") notes.push(SUPPORTED.has(p.form) ? `Mål mangler for formkode ${p.form}` : `Formkode ${p.form || "?"} er ikke støttet – geometri mangler i BVBS`);
      return { path: null, notes };
    }
    let path = main.slice();
    const hook = (code, H, where) => {
      if (!code || !(H > 0)) return null;
      const ang = HOOK_ANGLE[String(code).trim()];
      if (!ang) { notes.push(`Ukjent krokkode «${code}» (${where}) – krok er ikke tatt med`); return null; }
      return ang;
    };
    const aS = hook(p.kS, p.H1, "start"), aE = hook(p.kE, p.H2, "slutt");
    if (aS) path = [{ l: p.H1, lab: "H1", hook: true }, { w: aS }, ...path];
    if (aE) path = [...path, { w: aE }, { l: p.H2, lab: "H2", hook: true }];
    if ((aS || aE) && p.form !== "31") notes.push("Krokretning antatt samme vei som bøyene – kontroller");
    return { path, notes };
  }
  // Beregnet kapplengde (senterlinje) fra stien
  function axisLength(path, d, s) {
    const r = (s || 4 * d) / 2;
    let L = 0;
    for (const e of path) {
      if (e.l != null) L += e.l;
      else if (e.r != null) L += (e.r + d / 2) * e.a * Math.PI / 180;
      else if (e.w) L -= bendDed(Math.abs(e.w), r, d);
    }
    return L;
  }

  // ---------- poster ----------
  function build(objs) {
    const bars = [], meshes = [];
    for (const o of objs) { if (!o) continue; (o.mesh ? meshes : bars).push(o); }
    // LM over 12 m: ut av listen, men samles for merknad
    const rmMap = new Map();
    for (let i = bars.length - 1; i >= 0; i--) {
      const b = bars[i];
      if (b.form !== "LM" || !(b.kapp > LM_MAX)) continue;
      bars.splice(i, 1);
      const k = b.name + "|" + (b.d || "");
      if (!rmMap.has(k)) rmMap.set(k, { name: b.name, group: b.group, d: b.d, objects: 0, n: 0, len: 0, maxLen: 0 });
      const o = rmMap.get(k);
      o.objects += 1; o.n += b.n || 1; o.len += (b.n || 1) * b.kapp; o.maxLen = Math.max(o.maxLen, b.kapp);
    }
    const lmRemoved = [...rmMap.values()].sort((a, b) => natural(a.name, b.name));
    lmRemoved.forEach((o) => { o.kg = o.d ? o.len / 1000 * kgPerM(o.d) : 0; });
    const map = new Map();
    for (const b of bars) {
      const lm = b.form === "LM";
      const sig = lm
        ? [b.name, b.d, "LM", b.kapp == null ? "x" : "ok"].join("|")
        : [b.name, b.d, b.form, ...["A", "B", "C", "D", "H1", "H2", "kapp", "dor"].map((k) => (b[k] == null ? "" : r0(b[k]))), b.kS || "", b.kE || ""].join("|");
      if (!map.has(sig)) map.set(sig, { ...b, n: 0, objects: 0, lmLen: 0, plassSet: new Set(), ccSet: new Set(), kommSet: new Set() });
      const p = map.get(sig);
      p.n += b.n; p.objects += 1;
      if (lm && b.kapp) p.lmLen += b.n * b.kapp;
      if (b.plass) p.plassSet.add(b.plass);
      if (b.cc) p.ccSet.add(r0(b.cc));
      if (b.komm) p.kommSet.add(b.komm);
    }
    let posts = [...map.values()].sort((a, b) =>
      natural(a.group, b.group) || natural(a.posNr || a.name, b.posNr || b.name) || natural(a.name, b.name) ||
      (a.form === "LM") - (b.form === "LM") || (a.kapp || 0) - (b.kapp || 0));

    // Samme postnavn med ulik geometri -> YN14.1, YN14.2 … (BVBS: egne linjer, felles gruppe)
    const count = new Map();
    posts.forEach((p) => count.set(p.name, (count.get(p.name) || 0) + 1));
    const idx = new Map();
    for (const p of posts) {
      p.base = p.name;
      if (count.get(p.name) > 1) { const i = (idx.get(p.name) || 0) + 1; idx.set(p.name, i); p.name = `${p.base}.${i}`; p.variant = true; }
    }

    for (const p of posts) {
      p.lm = p.form === "LM";
      p.notes = [];
      p.kgm = p.d ? kgPerM(p.d) : null;
      p.s = p.dor ? r0(p.dor) : (p.d ? 4 * p.d : null);
      if (p.lm) {
        p.totalLen = p.lmLen;
        if (!p.kapp) p.notes.push("LM uten lengde i modellen – mengde mangler");
        p.path = p.lmLen ? [{ l: p.lmLen, lab: "LM" }] : null;
      } else {
        const g = geometry(p);
        p.path = g.path; p.notes.push(...g.notes);
        if (p.path && p.d) {
          p.calc = axisLength(p.path, p.d, p.s);
          if (p.kapp) { p.diff = p.calc - p.kapp; if (Math.abs(p.diff) > 2) p.notes.push(`Kapplengde fra mål avviker ${r0(p.diff)} mm fra modellen`); }
        }
        if (!p.kapp && p.calc) p.notes.push("Kapplengde mangler i modellen – beregnet fra mål");
        p.cut = p.kapp || p.calc || null;
        p.totalLen = p.cut ? p.n * p.cut : 0;
      }
      if (!p.d) p.notes.push("Diameter mangler");
      p.pieceKg = !p.lm && p.cut && p.kgm ? p.cut / 1000 * p.kgm : null;
      p.totalKg = p.kgm ? p.totalLen / 1000 * p.kgm : 0;
      p.plass = [...p.plassSet].join(" / ");
      p.ccText = [...p.ccSet].sort((a, b) => a - b).join(" / ");
      p.komm = [...p.kommSet].join(" / ");
    }

    const meshMap = new Map();
    for (const m of meshes) {
      const k = (m.kd || "") + "|" + m.type;
      if (!meshMap.has(k)) meshMap.set(k, { type: m.type, kd: m.kd || "", n: 0, komm: m.komm || "" });
      meshMap.get(k).n += 1;
    }
    const revs = [...new Set(bars.map((b) => b.rev).filter(Boolean))];
    const revDates = [...new Set(bars.map((b) => b.revDate).filter(Boolean))].sort();
    const groups = [...new Set([...posts, ...lmRemoved].map((p) => p.group).filter(Boolean))].sort(natural);
    return { posts, meshes: [...meshMap.values()], bars: bars.length, revs, revDates, groups, lmRemoved };
  }

  // ---------- BVBS ----------
  const ascii = (s) => String(s ?? "")
    .replace(/[Øø]/g, (c) => (c === "Ø" ? "O" : "o")).replace(/Æ/g, "AE").replace(/æ/g, "ae").replace(/Å/g, "A").replace(/å/g, "a")
    .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7E]/g, "").replace(/@/g, "").trim();
  function checksum(s) {
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i);
    return 96 - (sum % 32);
  }
  const fmtW = (w) => String(r1(w)).replace(/\.0$/, "");
  function bvbsLine(p, meta) {
    let pathStr = "";
    if (p.path) {
      for (let i = 0; i < p.path.length; i++) {
        const e = p.path[i];
        if (e.l != null) {
          const nx = p.path[i + 1];
          pathStr += `l${r0(e.l)}@w${nx && nx.w != null && !nx.r ? fmtW(nx.w) : 0}@`;
          if (nx && nx.w != null) i++;
        } else if (e.r != null) {
          const nx = p.path[i + 1];
          pathStr += `r${r0(e.r)}@w${fmtW(e.a)}@w${nx && nx.w != null ? fmtW(nx.w) : 0}@`;
          if (nx && nx.w != null) i++;
        }
      }
    }
    const len = p.lm ? r0(p.totalLen) : r0(p.cut || 0);
    const n = p.lm ? 1 : p.n;
    const e = p.lm ? p.totalKg : (p.pieceKg || 0);
    const grade = ascii(p.mat || "B500NC") || "B500NC";
    let s = `BF2D@Hj${ascii(meta.project)}@r${ascii(p.group || meta.list || "")}@i${ascii(meta.rev || "")}@p${ascii(p.name)}@l${len}@n${n}@e${e.toFixed(3)}@d${r0(p.d || 0)}@g${grade}@s${p.s || ""}@v@`;
    if (p.variant) s += `c${ascii(p.base)}@`;
    if (pathStr) s += "G" + pathStr;
    s += "C";
    return s + checksum(s) + "@";
  }

  // ---------- formskisse ----------
  // Tegner stien skjematisk (ikke målestokk): korte ben forlenges så kroker og bøyer synes. Måltall i mm.
  function sketch(p, W = 300, H = 100) {
    const cv = document.createElement("canvas");
    const k = 2; // skarp tegning i Excel
    cv.width = W * k; cv.height = H * k;
    const g = cv.getContext("2d");
    g.scale(k, k);
    g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
    g.font = "11px Arial"; g.textBaseline = "middle"; g.textAlign = "center";
    const path = p.path || (p.lm ? [{ l: 1, lab: "LM" }] : null);
    if (!path) { g.fillStyle = "#b00"; g.fillText(`Formkode ${p.form || "?"} – ingen skisse`, W / 2, H / 2); return cv.toDataURL("image/png"); }
    const legs = path.filter((e) => e.l != null).map((e) => e.l);
    const maxL = Math.max(...legs, 1);
    const pts = [{ x: 0, y: 0 }];
    const labels = [];
    // Første hovedben (ikke krok) tegnes vannrett
    let hd = 0;
    for (const e of path) { if (e.l != null && !e.hook) break; if (e.w) hd -= e.w; }
    let x = 0, y = 0;
    const rv = maxL * 0.035; // synlig bøyeradius i skissen (ikke målestokk)
    for (const e of path) {
      if (e.w != null && e.w !== 0) {
        const s = Math.sign(e.w), t0 = hd * Math.PI / 180;
        const cx = x - s * rv * Math.sin(t0), cy = y + s * rv * Math.cos(t0);
        const a0 = t0 - s * Math.PI / 2, sweep = e.w * Math.PI / 180;
        for (let i = 1; i <= 10; i++) { const a = a0 + sweep * i / 10; pts.push({ x: cx + rv * Math.cos(a), y: cy + rv * Math.sin(a) }); }
        x = pts[pts.length - 1].x; y = pts[pts.length - 1].y;
        if (e.showAng) labels.push({ x, y, text: `${fmtW(e.w)}°`, ang: true, dy: -12 });
        hd += e.w;
        continue;
      }
      if (e.l != null) {
        const dl = p.lm ? 1 : Math.max(e.l, maxL * (e.hook ? 0.12 : 0.2));
        const t = hd * Math.PI / 180;
        const nx = x + dl * Math.cos(t), ny = y + dl * Math.sin(t);
        labels.push({ x: (x + nx) / 2, y: (y + ny) / 2, nxv: -Math.sin(t), nyv: Math.cos(t), text: p.lm ? `LM  ${fmtNo(r0(p.totalLen))} mm` : fmtNo(r0(e.show || e.l)) });
        x = nx; y = ny; pts.push({ x, y });
      } else if (e.r != null) {
        const rr = Math.max(maxL * 0.1, 1);
        const t0 = hd * Math.PI / 180;
        const cx = x - rr * Math.sin(t0), cy = y + rr * Math.cos(t0);
        const steps = 16;
        for (let i = 1; i <= steps; i++) {
          const a = t0 - Math.PI / 2 + (e.a * Math.PI / 180) * i / steps;
          pts.push({ x: cx + rr * Math.cos(a), y: cy + rr * Math.sin(a) });
        }
        hd += e.a; x = pts[pts.length - 1].x; y = pts[pts.length - 1].y;
        labels.push({ x: cx, y: cy, text: `${e.lab} ${fmtNo(r0(e.show))}`, ang: true });
      }
    }
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const pad = 18, padX = 44;
    const sc = Math.min((W - 2 * padX) / Math.max(maxX - minX, 1e-6), (H - 2 * pad) / Math.max(maxY - minY, 1e-6));
    const ox = (W - (maxX - minX) * sc) / 2, oy = (H - (maxY - minY) * sc) / 2;
    const X = (v) => ox + (v - minX) * sc, Y = (v) => H - (oy + (v - minY) * sc); // y opp
    g.strokeStyle = p.lm ? "#c55a11" : "#1f2937"; g.lineWidth = 2.5; g.lineJoin = "round"; g.lineCap = "round";
    g.beginPath(); pts.forEach((q, i) => (i ? g.lineTo(X(q.x), Y(q.y)) : g.moveTo(X(q.x), Y(q.y)))); g.stroke();
    const mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
    g.fillStyle = "#111";
    for (const lb of labels) {
      let tx = X(lb.x), ty = Y(lb.y) + (lb.dy || 0);
      g.textAlign = "center";
      if (!lb.ang && lb.nxv != null) {
        // tekst på utsiden av figuren
        let nx = lb.nxv, ny = lb.nyv;
        if ((lb.x - mx) * nx + (lb.y - my) * ny < 0) { nx = -nx; ny = -ny; }
        if (Math.abs(nx) > Math.abs(ny)) { g.textAlign = nx < 0 ? "right" : "left"; tx += nx * 6; }
        else ty -= (ny >= 0 ? 1 : -1) * 10;
      }
      tx = Math.min(Math.max(tx, 4), W - 4); ty = Math.min(Math.max(ty, 7), H - 7);
      if (g.textAlign === "center") tx = Math.min(Math.max(tx, 22), W - 22);
      g.fillText(lb.text, tx, ty);
    }
    return cv.toDataURL("image/png");
  }
  const fmtNo = (v) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

  // ---------- Excel ----------
  function loadScript(src) {
    return new Promise((res, rej) => {
      if ([...document.scripts].some((s) => s.src === src)) return res();
      const s = document.createElement("script");
      s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error("Kunne ikke laste " + src));
      document.head.appendChild(s);
    });
  }
  function fileBase(meta, res) {
    const proj = String(meta.project || "Prosjekt").trim().replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, "_");
    const g = res.groups;
    const sel = g.length === 0 ? "utvalg" : g.length <= 3 ? g.join("-") : `${g.length}_deler`;
    return `${proj}_Bøyeliste_${sel}_${meta.date}`;
  }
  function absText(res, meta) {
    return res.posts.filter((p) => p.d && (p.lm ? p.totalLen > 0 : p.cut)).map((p) => bvbsLine(p, meta)).join("\r\n") + "\r\n";
  }

  async function toExcel(res, meta) {
    await loadScript(LIBS.exceljs);
    const wb = new ExcelJS.Workbook();
    wb.creator = "TB Armering " + VERSION;
    wb.created = new Date();
    const thin = { style: "thin", color: { argb: "FFBFC5CC" } };
    const border = { top: thin, left: thin, bottom: thin, right: thin };
    // Total Betong profil (grafisk profilmanual): mørk blå PMS 289, oransje PMS 158, Warm Grey 1 C. Arial på skjerm.
    const TB = { blue: "FF0C2340", orange: "FFE87722", grey: "FFD7D2CB", greyLight: "FFEFEDE9" };
    const FONT = "Arial";
    const solid = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
    const HEAD = solid(TB.blue);
    const LMFILL = solid("FFFCE4D6");
    const WARN = solid("FFFFE0E0");
    const SUM = solid(TB.greyLight);
    const xq = (s) => String(s ?? "").replace(/&/g, "&&");
    const footer = `&L&8Total Betong AS · Bøyeliste · ${xq(meta.project)}&C&8Generert fra armeringsmodellen (TB Armering ${VERSION}) – kontroller mot RIB&R&8Side &P av &N`;

    // Topptekst som i TB-malene: logo, tittel, prosjektfelt, felt for utarbeidet/kontrollert, oransje strek.
    let logoId = null;
    function tbHeader(sheet, o) {
      if (typeof TB_LOGO !== "undefined") {
        if (logoId === null) logoId = wb.addImage({ base64: TB_LOGO.png, extension: "png" });
        const h = 50;
        sheet.addImage(logoId, { tl: { col: 0.12, row: 0.4 }, ext: { width: Math.round(h * TB_LOGO.w / TB_LOGO.h), height: h }, editAs: "oneCell" });
      }
      for (let i = 1; i <= 4; i++) sheet.getRow(i).height = 17;
      const t = sheet.getRow(1).getCell(o.titleCol);
      t.value = o.title; t.font = { name: FONT, bold: true, size: 16, color: { argb: TB.blue } };
      const put = (row, lc, vc, k, v, blank) => {
        const r = sheet.getRow(row);
        if (lc === vc) { r.getCell(lc).value = `${k} ${v || ""}`; r.getCell(lc).font = { name: FONT, size: 9, color: { argb: TB.blue } }; return; }
        r.getCell(lc).value = k; r.getCell(lc).font = { name: FONT, bold: true, size: 9, color: { argb: TB.blue } };
        const c = r.getCell(vc); c.value = v || null; c.font = { name: FONT, size: 9 };
        if (blank) c.border = { bottom: { style: "thin", color: { argb: TB.blue } } };
      };
      (o.left || []).forEach(([k, v], i) => put(i + 2, o.lCol, o.lVal, k, v));
      (o.right || []).forEach(([k, v, blank], i) => put(i + 1, o.rCol, o.rVal, k, v, blank));
      const bar = sheet.getRow(5); bar.height = 4;
      for (let i = 1; i <= o.lastCol; i++) bar.getCell(i).fill = solid(TB.orange);
      sheet.headerFooter.oddFooter = footer;
    }
    const modelRev = [res.revs.join(", "), res.revDates.length ? `(${res.revDates[res.revDates.length - 1]})` : ""].filter(Boolean).join(" ");
    const rightFields = [
      ["Dato:", `${meta.date} ${meta.time || ""}`.trim()],
      ["Modellrevisjon:", modelRev],
      ["Utarbeidet av:", "", true],
      ["Kontrollert av:", "", true],
    ];

    // ---- Bøyeliste ----
    const ws = wb.addWorksheet("Bøyeliste", { pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } } });
    const cols = [
      ["Pos", 10], ["Konstr.del", 9], ["Antall", 7], ["Ø (mm)", 6], ["Kvalitet", 8], ["Form", 6], ["Skisse", 30],
      ["A", 7], ["B", 7], ["C", 7], ["D", 7], ["Krok start", 11], ["Krok slutt", 11], ["Dor (mm)", 7],
      ["Kapplengde (mm)", 10], ["Total lengde (m)", 10], ["Vekt/stk (kg)", 9], ["Total vekt (kg)", 10], ["c/c (mm)", 8], ["Plassering", 22], ["Merknad", 40],
    ];
    ws.columns = cols.map(([, w]) => ({ width: w }));
    const totKg = res.posts.reduce((s, p) => s + p.totalKg, 0);
    tbHeader(ws, {
      title: "BØYELISTE", titleCol: 8, lastCol: cols.length,
      lCol: 8, lVal: 10,
      left: [
        ["Prosjekt:", meta.project || ""],
        ["Modell:", meta.model || ""],
        ["Utvalg:", `${res.groups.join(", ") || "–"} · ${res.posts.length} poster · ${fmtNo(r0(totKg))} kg`],
      ],
      rCol: 20, rVal: 21, right: rightFields,
    });
    const info = [["Merk:", "Generert fra armeringsmodellen. Kontroller mot RIB-bøyelister før bestilling. LM = løpemeter."]];
    const rm = res.lmRemoved || [];
    if (rm.length) {
      const rmM = rm.reduce((s, o) => s + o.len, 0) / 1000;
      info.push(["OBS LM:", `LM-poster over 12 m er FJERNET fra bøyelisten, summene og BVBS (${rm.length} poster, ${fmtNo(r1(rmM))} m). De er modellert i full lengde uten omfar – bestill fra RIB-liste/tegning. Se «LM over 12 m – fjernet» nederst.`]);
    }
    info.forEach(([a, b], i) => {
      const row = ws.getRow(i + 6);
      row.getCell(1).value = a; row.getCell(3).value = b;
      const red = a === "OBS LM:";
      row.getCell(1).font = { name: FONT, bold: true, size: 9, color: { argb: red ? "FFC00000" : TB.blue } };
      row.getCell(3).font = { name: FONT, bold: red, size: 9, color: { argb: red ? "FFC00000" : "FF333333" } };
    });
    const hRow = 6 + info.length + 1;
    const hr = ws.getRow(hRow);
    cols.forEach(([name], i) => {
      const c = hr.getCell(i + 1);
      c.value = name; c.fill = HEAD; c.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 };
      c.alignment = { vertical: "middle", horizontal: "center", wrapText: true }; c.border = border;
    });
    hr.height = 30;
    ws.views = [{ state: "frozen", ySplit: hRow }];
    ws.pageSetup.printTitlesRow = `${hRow}:${hRow}`;

    const hookTxt = (code, H) => { const a = HOOK_ANGLE[String(code || "").trim()]; return a && H > 0 ? `${a}° / ${r0(H)}` : (code ? `kode ${code}` : ""); };
    const imgCache = new Map();
    let r = hRow + 1;
    let curGroup = null, groupKg = 0;
    const sumRow = (label, kg) => {
      const row = ws.getRow(r++);
      row.getCell(1).value = label; row.getCell(18).value = r1(kg);
      for (let i = 1; i <= cols.length; i++) { const c = row.getCell(i); c.fill = SUM; c.font = { bold: true, size: 9 }; c.border = border; }
      row.getCell(18).numFmt = "#,##0.0";
    };
    for (const p of res.posts) {
      if (curGroup !== null && p.group !== curGroup) { sumRow(`Sum ${curGroup}`, groupKg); groupKg = 0; }
      curGroup = p.group; groupKg += p.totalKg;
      const row = ws.getRow(r);
      const v = [
        p.name, p.kd || p.group, p.n, p.d, p.mat, p.form, "",
        p.lm ? "" : (p.form === "13" || p.A == null ? (p.A != null ? r0(p.A) : "") : r0(p.A)),
        p.lm || p.B == null ? "" : r0(p.B), p.lm || p.C == null ? "" : r0(p.C), p.lm || p.D == null ? "" : r0(p.D),
        p.lm ? "" : hookTxt(p.kS, p.H1), p.lm ? "" : hookTxt(p.kE, p.H2), p.s || "",
        p.lm ? (p.kapp ? r0(p.kapp) : "") : (p.cut ? r0(p.cut) : ""),
        p.totalLen ? r1(p.totalLen / 1000) : "", p.pieceKg ? Math.round(p.pieceKg * 100) / 100 : "", r1(p.totalKg),
        p.ccText, p.plass, [p.lm ? "LM – løpemeter" : "", p.variant ? `Variant av ${p.base}` : "", p.komm, ...p.notes].filter(Boolean).join(" · "),
      ];
      v.forEach((val, i) => {
        const c = row.getCell(i + 1);
        c.value = val === "" ? null : val;
        c.border = border; c.font = { size: 9, bold: i === 0 };
        c.alignment = { vertical: "middle", horizontal: i >= 19 ? "left" : "center", wrapText: i >= 19 };
      });
      row.getCell(16).numFmt = "#,##0.0"; row.getCell(17).numFmt = "0.00"; row.getCell(18).numFmt = "#,##0.0";
      if (p.lm) v.forEach((_, i) => { row.getCell(i + 1).fill = LMFILL; });
      if (p.notes.length && !(p.notes.length === 1 && /Krokretning/.test(p.notes[0]))) row.getCell(21).fill = WARN;
      row.height = 46;
      const key = JSON.stringify([p.form, p.path, p.lm ? r0(p.totalLen) : 0]);
      let id = imgCache.get(key);
      if (id === undefined) { id = wb.addImage({ base64: sketch(p), extension: "png" }); imgCache.set(key, id); }
      ws.addImage(id, { tl: { col: 6.05, row: r - 1 + 0.06 }, ext: { width: 200, height: 57 }, editAs: "oneCell" });
      r++;
    }
    if (curGroup !== null) sumRow(`Sum ${curGroup}`, groupKg);

    // Sum per diameter
    r += 1;
    const byD = new Map();
    for (const p of res.posts) {
      if (!p.d) continue;
      if (!byD.has(p.d)) byD.set(p.d, { bent: 0, straight: 0, lm: 0, len: 0 });
      const o = byD.get(p.d);
      o[p.lm ? "lm" : p.form === "00" && !p.kS && !p.kE ? "straight" : "bent"] += p.totalKg;
      o.len += p.totalLen / 1000;
    }
    const sh = ws.getRow(r++);
    ["Sum per diameter", "", "Ø (mm)", "Bøyd (kg)", "Rett (kg)", "LM (kg)", "Totalt (kg)", "Lengde (m)"].forEach((t, i) => {
      if (!t) return; const c = sh.getCell(i + 1); c.value = t; c.font = { bold: true, size: 9, color: { argb: i ? "FFFFFFFF" : TB.blue } }; if (i) { c.fill = HEAD; c.border = border; c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; }
    });
    sh.height = 28;
    let gt = { bent: 0, straight: 0, lm: 0, len: 0 };
    for (const d of [...byD.keys()].sort((a, b) => a - b)) {
      const o = byD.get(d); const row = ws.getRow(r++);
      [d, r1(o.bent), r1(o.straight), r1(o.lm), r1(o.bent + o.straight + o.lm), r1(o.len)].forEach((v, i) => {
        const c = row.getCell(i + 3); c.value = v; c.border = border; c.font = { size: 9 }; c.alignment = { horizontal: "center", shrinkToFit: true }; if (i) c.numFmt = "#,##0.0";
      });
      for (const k in gt) gt[k] += o[k];
    }
    const tr = ws.getRow(r++);
    ["Totalt", r1(gt.bent), r1(gt.straight), r1(gt.lm), r1(gt.bent + gt.straight + gt.lm), r1(gt.len)].forEach((v, i) => {
      const c = tr.getCell(i + 3); c.value = v; c.border = border; c.fill = SUM; c.font = { bold: true, size: 9 }; c.alignment = { horizontal: "center", shrinkToFit: true }; if (i) c.numFmt = "#,##0.0";
    });

    if (rm.length) {
      r += 1;
      const lh = ws.getRow(r++);
      lh.getCell(1).value = "LM over 12 m – fjernet"; lh.getCell(1).font = { bold: true, size: 10, color: { argb: "FFC00000" } };
      const ld = ws.getRow(r++).getCell(1);
      ld.value = "Ikke med i bøyelisten, summene over eller BVBS. Modellert i full lengde uten omfar – mengde må tas fra RIB-liste/tegning.";
      ld.font = { italic: true, size: 9 };
      const hh = ws.getRow(r++);
      ["Pos", "Konstr.del", "Antall", "Ø (mm)", "Lengste stang (m)", "Modell-lengde (m)", "Modell-vekt (kg)"].forEach((t, i) => {
        const c = hh.getCell(i + 1); c.value = t; c.fill = HEAD; c.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 }; c.border = border; c.alignment = { horizontal: "center", wrapText: true };
      });
      hh.height = 38;
      for (const o of rm) {
        const row = ws.getRow(r++);
        [o.name, o.group, o.n, o.d, r1(o.maxLen / 1000), r1(o.len / 1000), r1(o.kg)].forEach((v, i) => {
          const c = row.getCell(i + 1); c.value = v; c.border = border; c.fill = LMFILL; c.font = { size: 9, bold: i === 0 }; c.alignment = { horizontal: "center", shrinkToFit: true }; if (i >= 4) c.numFmt = "#,##0.0";
        });
      }
    }

    if (res.meshes.length) {
      r += 1;
      const mh = ws.getRow(r++);
      mh.getCell(1).value = "Armeringsnett"; mh.getCell(1).font = { bold: true, size: 10, color: { argb: TB.blue } };
      mh.getCell(3).value = "Ikke med i BVBS – bestilles separat. Mål må hentes fra tegning.";
      mh.getCell(3).font = { italic: true, size: 9 };
      for (const m of res.meshes) {
        const row = ws.getRow(r++);
        row.getCell(1).value = m.type; row.getCell(2).value = m.kd; row.getCell(3).value = m.n; row.getCell(21).value = m.komm;
        [1, 2, 3, 21].forEach((i) => { row.getCell(i).border = border; row.getCell(i).font = { size: 9 }; });
      }
    }

    // ---- BVBS ----
    const wsB = wb.addWorksheet("BVBS");
    wsB.columns = [{ width: 120 }, { width: 10 }, { width: 10 }, { width: 8 }, { width: 7 }, { width: 50 }];
    wsB.getCell("A1").value = "BVBS (BF2D, versjon 3.1-format). Kolonne A er filinnholdet: lagre A3 og nedover som tekst med endelse .abs – eller bruk knappen «.abs» i TB Armering.";
    wsB.getCell("A1").font = { italic: true, size: 9 };
    const bh = wsB.getRow(2);
    ["BVBS-linje", "Pos", "Type", "Antall", "Ø", "Merknad"].forEach((t, i) => { const c = bh.getCell(i + 1); c.value = t; c.fill = HEAD; c.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 }; });
    let rb = 3;
    for (const p of res.posts) {
      const ok = p.d && (p.lm ? p.totalLen > 0 : p.cut);
      const row = wsB.getRow(rb++);
      row.getCell(1).value = ok ? bvbsLine(p, meta) : null;
      row.getCell(1).font = { name: "Consolas", size: 9 };
      row.getCell(2).value = p.name;
      row.getCell(3).value = p.lm ? "LM" : p.path ? "Bøyd/rett" : "Uten geometri";
      row.getCell(4).value = p.lm ? 1 : p.n;
      row.getCell(5).value = p.d;
      row.getCell(6).value = ok ? [p.lm ? `LM: ${fmtNo(r1(p.totalLen / 1000))} m totalt` : "", ...p.notes].filter(Boolean).join(" · ") : "Ikke med i .abs: " + (p.notes.join(" · ") || "mangler data");
      if (p.lm) [1, 2, 3, 4, 5, 6].forEach((i) => { row.getCell(i).fill = LMFILL; });
      if (!ok) row.getCell(6).fill = WARN;
    }

    // ---- Kontroll ----
    const wsK = wb.addWorksheet("Kontroll");
    wsK.columns = [{ width: 10 }, { width: 7 }, { width: 6 }, { width: 14 }, { width: 14 }, { width: 10 }, { width: 70 }];
    wsK.pageSetup = { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    tbHeader(wsK, {
      title: "BØYELISTE – KONTROLL", titleCol: 7, lastCol: 7,
      lCol: 7, lVal: 7,
      left: [["Prosjekt:", meta.project || ""], ["Modell:", `${meta.model || ""}  ·  ${modelRev}`], ["Dato:", `${meta.date} ${meta.time || ""}`.trim()]],
    });
    const kh = wsK.getRow(7);
    ["Pos", "Form", "Ø", "Kapplengde modell", "Beregnet fra mål", "Avvik (mm)", "Merknad"].forEach((t, i) => { const c = kh.getCell(i + 1); c.value = t; c.fill = HEAD; c.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 }; c.alignment = { vertical: "middle", wrapText: true }; });
    kh.height = 26;
    wsK.views = [{ state: "frozen", ySplit: 7 }];
    let rk = 8;
    for (const p of res.posts) {
      if (p.lm) continue;
      const row = wsK.getRow(rk++);
      [p.name, p.form, p.d, p.kapp ? r1(p.kapp) : null, p.calc ? r1(p.calc) : null, p.diff != null ? r1(p.diff) : null, p.notes.join(" · ")].forEach((v, i) => { row.getCell(i + 1).value = v; row.getCell(i + 1).font = { size: 9 }; });
      if (p.diff != null && Math.abs(p.diff) > 2) row.getCell(6).fill = WARN;
    }
    rk += 1;
    [
      "Forutsetninger:",
      "• Postnavn = 10 Konstruksjonsdel + 11 PosNr (f.eks. YN1 + 4 = YN14). Lik post med ulik geometri får .1, .2 … (BVBS-felt c = felles post).",
      "• Mål A–D og krokmål H1/H2 er utvendige mål fra modellen. Kapplengde er senterlinje (34 Kapplengde).",
      "• Krokkode 2 = 135°, 3 = 180° (utledet av Trivium-modellen: gir samme kapplengde som modellen).",
      "• Formkode 13: B = utvendig bøyediameter (180°). Formkode 15: vinkel = asin(C/A).",
      "• Dordiameter (BVBS s) er hentet fra 45 Dordiameter i modellen.",
      "• Vekt = nominell vekt (7850 kg/m³): ø8 0,395 · ø10 0,617 · ø12 0,888 · ø16 1,578 · ø20 2,466 · ø25 3,853 · ø32 6,313 kg/m.",
      "• LM sendes i BVBS som løpemeter: én linje per post med total lengde (BVBS eksempel 10).",
      "• LM-stenger over 12 m er tatt ut av bøyeliste, summer og BVBS: modellen har dem i full lengde uten omfar, så mengden blir for liten. Listes separat nederst i «Bøyeliste».",
    ].forEach((t) => { wsK.getRow(rk++).getCell(1).value = t; });

    // Profilfont (Arial) på alt som ikke har egen font (BVBS-linjene beholder Consolas)
    wb.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell((c) => {
      const f = c.font || {};
      if (!f.name || f.name === "Calibri") c.font = { ...f, name: FONT };
    })));

    const buf = await wb.xlsx.writeBuffer();
    return { buffer: buf, name: fileBase(meta, res) + ".xlsx" };
  }

  function download(data, name, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  return { VERSION, readObject, build, geometry, axisLength, bvbsLine, checksum, sketch, toExcel, absText, fileBase, download, kgPerM, loadScript };
})();
