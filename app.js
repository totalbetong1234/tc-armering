// TB Armering v1.4.1 – Trimble Connect 3D-viewer extension (Total Betong)
// - Bøyeliste: valgte jern -> Excel med bøyeliste, formskisser og BVBS (boyeliste.js)
// - Skjul/vis LM (løpemeter)
// - Konstruksjonsdeler i nedtrekk, med liste over Product name
// - Fargelegging per posisjonsnr.
// - Språk: NO / EN / PL (tekster i i18n.js)
// All behandling skjer i nettleseren. Ingen data sendes ut av Trimble Connect.

// Gruppestruktur basert på PREFIKS i konstruksjonsdel-koden (bokstavene foran tallet).
// - Koden deles i prefiks + nummer: "YE100" -> YE + 100, "KR1" -> KR + 1.
// - Nummer 100, 200, 300 … regnes som 1, 2, 3 … (YE100 = YE1, F100 = F1, V200 = V2).
// - Nye nummer (YV2, YV3, V6, K3 …) havner automatisk i riktig gruppe.
// - Koder med prefiks som ikke står her havner under "Annet" (f.eks. T1).
// - Objekter uten konstruksjonsdel ("--") = innstøpningsgods:
//   Skjøtejernskassett -> "Comax", resten -> "Annet > Innstøpningsgods".
//   Innstøpningsgods er alltid synlig ved Isoler og blir lys grå ved fargelegging.
// "t" = nøkkel i i18n.js (gruppenavn oversettes).
const COMAX = /skj.tejernskassett/i;
const EMBED_COLOR = { r: 215, g: 218, b: 222, a: 255 }; // lys grå
// IFC-klasser som ikke er armering (betongelementer o.l.)
const CONCRETE = /^Ifc(Slab|Wall|WallStandardCase|Beam|Column|Footing|Stair|StairFlight|Roof|Plate|Pile|Ramp|RampFlight|Covering|Space|Opening)/i;
const GROUPS = [
  { t: "g.bunnplate", prefixes: ["A", "B"] },
  { t: "g.fundamenter", prefixes: ["F", "KR", "S"] },
  { t: "g.heis", prefixes: ["H"] },
  { t: "g.kran", prefixes: ["K"] },
  { t: "g.yttervegger", children: [
    { t: "g.veggOst", prefixes: ["YE"] },
    { t: "g.veggNord", prefixes: ["YN", "U"] },
    { t: "g.veggSor", prefixes: ["YS"] },
    { t: "g.veggVest", prefixes: ["YV"] },
  ]},
  { t: "g.innervegger", children: [
    { t: "g.innervegg", prefixes: ["V", "W"] },
    { t: "g.veggRampe", prefixes: ["VR"] },
  ]},
];

// "YE100" -> { prefix: "YE", key: "YE1" }. Ugyldig kode -> null.
function parseCode(raw) {
  const m = /^([A-ZÆØÅ]+)\s*(\d+)$/.exec(String(raw ?? "").trim().toUpperCase());
  if (!m) return null;
  let n = parseInt(m[2], 10);
  if (n >= 100 && n % 100 === 0) n = n / 100;
  return { prefix: m[1], key: m[1] + n };
}

const BATCH = 500;

const el = (id) => document.getElementById(id);
const ui = {
  toggle: el("toggleLm"), selectLm: el("selectLm"), infoBtn: el("infoBtn"), infoBox: el("infoBox"),
  stampLabels: el("stampLabels"), stampPick: el("stampPick"), clearLabels: el("clearLabels"), labelInfo: el("labelInfo"), labelDist: el("labelDist"),
  lmCount: el("lmCount"), groups: el("groups"), setHint: el("setHint"),
  resetColors: el("resetColors"), rescan: el("rescan"), status: el("status"),
  lmProps: el("lmProps"), lmValue: el("lmValue"), delProps: el("delProps"), posProps: el("posProps"),
  makeList: el("makeList"), absBtn: el("absBtn"), blInfo: el("blInfo"),
};

let api = null;
let items = [];      // [{ modelId, id, form, del, pos, product }]
let allObjects = []; // [{ modelId, ids: [...] }] – alle objekter i lastede modeller
let itemIndex = new Map(); // "modelId|id" -> item

// Etiketter
const LABEL_MAX = 150;                                  // tak på antall etiketter (ytelse)
let labelIds = [];      // id-er på etiketter vi har lagt ut (fjernes kun disse)
let labelTexts = new Set();
let labelBusy = false;
const DEFAULT_LABEL_COLOR = { r: 110, g: 60, b: 30, a: 255 }; // brun, som armering i modellen
let appliedColors = new Map(); // "modelId|id" -> rgba satt av "Farge per pos.nr"
let scanning = false;

// ---------- språk ----------
// Dynamiske tekster huskes som nøkkel + verdier, så de kan oversettes på nytt ved språkbytte.
let statusState = { key: "st.connecting", params: {}, err: false, extra: "" };
let lmState = { key: "notScanned", params: {} };
let labelState = { key: "labels.hint", params: {} };
let groupsState = "notScanned"; // "notScanned" | "modelsChanged" | "tree"

function applyLanguage(lang) {
  if (lang && I18N[lang]) {
    LANG = lang;
    try { localStorage.setItem("tba:lang", lang); } catch (_) { /* ingen lagring */ }
  }
  document.documentElement.lang = LANG === "no" ? "no" : LANG;
  document.querySelectorAll("[data-i18n]").forEach((e) => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll("[data-i18n-title]").forEach((e) => {
    e.title = t(e.dataset.i18nTitle);
    if (e.hasAttribute("aria-label")) e.setAttribute("aria-label", t(e.dataset.i18nTitle));
  });
  document.querySelectorAll(".langbar .lang").forEach((b) => b.classList.toggle("active", b.dataset.lang === LANG));
  ui.setHint.textContent = t("set.hint", { btn: t("rescan") });
  renderStatus(); renderLm(); renderLabelInfo(); renderListInfo();
  if (groupsState === "tree") renderGroups();
  else ui.groups.innerHTML = `<div class="hint">${esc(t(groupsState))}</div>`;
}

function setStatus(key, params = {}, err = false, extra = "") {
  statusState = { key, params, err, extra };
  renderStatus();
}
function renderStatus() {
  const s = statusState;
  ui.status.textContent = t(s.key, s.params) + (s.extra ? ": " + s.extra : "");
  ui.status.classList.toggle("error", s.err);
}
function setLm(key, params = {}) { lmState = { key, params }; renderLm(); }
function renderLm() { ui.lmCount.textContent = t(lmState.key, lmState.params); }
function setLabelInfo(key, params = {}) { labelState = { key, params }; renderLabelInfo(); }
function renderLabelInfo() {
  const p = { ...labelState.params, btn: t("labels.stamp") };
  let s = t(labelState.key, p);
  if (labelState.params.cutTotal) s += t("labels.cut", { max: LABEL_MAX, total: labelState.params.cutTotal });
  ui.labelInfo.textContent = s;
}

// ---------- hjelpere ----------
const norm = (v) => String(v ?? "").trim().toLowerCase();
const normName = (v) => norm(v).replace(/[\s_.\-]/g, "");
const list = (s) => s.split(",").map(normName).filter(Boolean);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const natural = (a, b) => String(a).localeCompare(String(b), "no", { numeric: true });

// Posisjonskode fra Product name, f.eks. «4ø20c150-V526, H…» -> { letters: "V", num: 526 }. Ingen kode -> null.
function posCode(name) {
  const m = /-\s*([A-Za-zÆØÅæøå]+)\s*(\d+)/.exec(String(name || ""));
  return m ? { letters: m[1].toUpperCase(), num: Number(m[2]) } : null;
}
// Sortering på posisjonskode: bokstaver først (B før V – ikke blandet), så tallet stigende.
// Poster uten kode kommer sist.
function byPosCode(a, b) {
  const ca = posCode(a), cb = posCode(b);
  if (ca && !cb) return -1;
  if (!ca && cb) return 1;
  if (ca && cb) {
    const l = ca.letters.localeCompare(cb.letters, "no");
    if (l) return l;
    if (ca.num !== cb.num) return ca.num - cb.num;
  }
  return natural(a, b);
}

// Første ikke-tomme verdi blant kandidatnavnene ("--" regnes som tom).
function pick(flat, names) {
  for (const n of names) {
    const v = flat.get(n);
    if (v !== undefined && v !== null && String(v).trim() !== "" && String(v).trim() !== "--") return String(v).trim();
  }
  return null;
}

// Grupperer objekter til Trimble-selector: [{ modelId, objectRuntimeIds }]
function toSelector(objs) {
  const byModel = new Map();
  for (const o of objs) {
    if (!byModel.has(o.modelId)) byModel.set(o.modelId, []);
    byModel.get(o.modelId).push(o.id);
  }
  return { modelObjectIds: [...byModel].map(([modelId, ids]) => ({ modelId, objectRuntimeIds: ids })) };
}

// Distinkte farger (gyllent snitt rundt fargehjulet) som #RRGGBB
function color(i) {
  const h = (i * 137.508) % 360, s = 0.7, l = 0.5;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

// errKey = nøkkel i i18n.js for feilmeldingen
async function safe(fn, errKey) {
  try { await fn(); } catch (err) { console.error(err); setStatus(errKey, {}, true, String(err?.message || err)); }
}

// ---------- skanning ----------
async function scan() {
  if (scanning) return;
  scanning = true;
  ui.toggle.disabled = true; ui.rescan.disabled = true; ui.resetColors.disabled = true;

  const formNames = list(ui.lmProps.value);
  const delNames = list(ui.delProps.value);
  const posNames = list(ui.posProps.value);
  const productNames = ["productname", "name"];

  try {
    setStatus("st.loading");
    const modelObjects = await api.viewer.getObjects();
    // Alle objekter (også betong) – brukes av Isoler for å skjule "resten"
    allObjects = (modelObjects || []).map((mo) => ({ modelId: mo.modelId, ids: (mo.objects || []).map((o) => o.id) }));
    const found = [];
    let total = 0;

    for (const mo of modelObjects || []) {
      const ids = (mo.objects || []).map((o) => o.id);
      total += ids.length;
      for (let i = 0; i < ids.length; i += BATCH) {
        setStatus("st.reading", { a: Math.min(i + BATCH, ids.length), b: ids.length });
        const props = await api.viewer.getObjectProperties(mo.modelId, ids.slice(i, i + BATCH));
        for (const op of props || []) {
          const flat = new Map();
          for (const pset of op.properties || []) {
            for (const p of pset.properties || []) {
              const k = normName(p.name);
              if (!flat.has(k)) flat.set(k, p.value);
            }
          }
          const form = pick(flat, formNames);
          const del = pick(flat, delNames);
          const hasDel = delNames.some((n) => flat.has(n)); // egenskapen finnes, selv om verdien er "--"
          const rawName = String((op.product && op.product.name) || pick(flat, productNames) || "");
          const isRebarClass = /^IfcReinforcing|^IfcTendon/i.test(op.class || "");
          if (CONCRETE.test(op.class || "")) continue;      // betong o.l. tas ikke med
          // Armering = har form/konstruksjonsdel, er armeringsklasse, eller er Comax (har bare navn)
          if (!form && !del && !hasDel && !isRebarClass && !COMAX.test(rawName)) continue;
          found.push({
            modelId: mo.modelId,
            id: op.id,
            form,
            del,
            pos: pick(flat, posNames) || "–",
            // ":1599539" (element-id) fjernes så like produkter samles i listen
            product: (rawName || "–").replace(/:\d+$/, ""),
          });
        }
      }
    }

    items = found;
    itemIndex = new Map(items.map((o) => [o.modelId + "|" + o.id, o]));
    ui.stampLabels.disabled = false;
    ui.stampPick.disabled = false;
    ui.clearLabels.disabled = false;
    const lm = lmItems();
    setLm("lm.count", { n: lm.length, total });
    ui.toggle.checked = false;
    ui.toggle.disabled = lm.length === 0;
    ui.selectLm.disabled = lm.length === 0;
    ui.resetColors.disabled = items.length === 0;
    groupsState = "tree";
    renderGroups();
    setStatus(items.length ? "st.ready" : "st.noRebar");
  } catch (err) {
    console.error(err);
    setStatus("err.scan", {}, true, String(err?.message || err));
  } finally {
    scanning = false;
    ui.rescan.disabled = false;
  }
}

// Innstøpningsgods = armeringsobjekter uten konstruksjonsdel ("--")
function embedItems() {
  return items.filter((o) => !o.del);
}

function lmItems() {
  const v = norm(ui.lmValue.value);
  return items.filter((o) => o.del && norm(o.form) === v); // innstøpningsgods skjules aldri
}

// ---------- LM ----------
async function applyLm(hide) {
  const lm = lmItems();
  if (!lm.length) return;
  await safe(async () => {
    await api.viewer.setObjectState(toSelector(lm), { visible: !hide });
    setStatus(hide ? "lm.hidden" : "lm.visible");
  }, "err.visibility");
}

// ---------- grupper ----------
// Bygger et "løst" tre: { title, sub?, objs, children? }
function resolveTree() {
  // Samle objekter per normalisert kode (YE1 + YE100 -> YE1)
  const byKey = new Map(); // key -> { key, prefix, raws:Set, objs:[] }
  const noDel = [];
  for (const o of items) {
    if (!o.del) { noDel.push(o); continue; }
    const p = parseCode(o.del);
    const key = p ? p.key : String(o.del).trim().toUpperCase();
    if (!byKey.has(key)) byKey.set(key, { key, prefix: p ? p.prefix : null, raws: new Set(), objs: [] });
    const e = byKey.get(key);
    e.raws.add(String(o.del).trim());
    e.objs.push(o);
  }

  const claimed = new Set();
  const rawLabel = (e) => {
    const r = [...e.raws].sort(natural);
    return r.length > 1 || r[0].toUpperCase() !== e.key ? r.join(" + ") : "";
  };
  const leafOf = (e, title) => ({ title, sub: rawLabel(e), objs: e.objs });

  const resolve = (g) => {
    const title = t(g.t);
    if (g.children) {
      const children = g.children.map(resolve);
      return { title, children, objs: children.flatMap((c) => c.objs) };
    }
    const pre = new Set(g.prefixes.map((p) => p.toUpperCase()));
    const fams = [...byKey.values()].filter((e) => pre.has(e.prefix)).sort((a, b) => natural(a.key, b.key));
    fams.forEach((e) => claimed.add(e.key));
    if (fams.length === 0) return { title, sub: g.prefixes.join(", "), objs: [] };
    if (fams.length === 1) {
      const e = fams[0];
      return { title, sub: [e.key, rawLabel(e)].filter(Boolean).join(" · "), objs: e.objs };
    }
    const children = fams.map((e) => leafOf(e, e.key));
    return { title, children, objs: children.flatMap((c) => c.objs) };
  };

  const tree = GROUPS.map(resolve);

  // Innstøpningsgods
  const comax = noDel.filter((o) => COMAX.test(o.product));
  const embedRest = noDel.filter((o) => !COMAX.test(o.product));
  tree.push({ title: "Comax", sub: t("g.comaxSub"), objs: comax });

  // Annet: ukjente koder + øvrig innstøpningsgods
  const others = [...byKey.values()].filter((e) => !claimed.has(e.key)).sort((a, b) => natural(a.key, b.key));
  const annet = others.map((e) => leafOf(e, e.key));
  if (embedRest.length) annet.push({ title: t("g.innstopning"), sub: t("g.ovrig"), objs: embedRest });
  if (annet.length) tree.push({ title: t("g.annet"), children: annet, objs: annet.flatMap((c) => c.objs) });
  return tree;
}

function renderGroups() {
  selectedRows = new Set();
  anchorRow = null;
  ui.groups.innerHTML = "";
  for (const n of resolveTree()) ui.groups.appendChild(buildNode(n));
}

function buildNode(n) {
  const d = document.createElement("details");
  if (!n.objs.length) d.classList.add("empty");
  const sub = n.sub ? ` <span class="n">(${esc(n.sub)})</span>` : "";
  d.innerHTML = `<summary>${esc(n.title)}${sub}<span class="n">${n.objs.length}</span></summary>`;

  // Innhold lastes først når noden åpnes
  let built = false;
  const holder = document.createElement("div");
  d.appendChild(holder);
  d.addEventListener("toggle", () => {
    if (d.open && !built) { built = true; buildContent(holder, n.objs, !n.children); }
  });
  if (n.children) for (const c of n.children) d.appendChild(buildNode(c));
  return d;
}

function buildContent(d, objs, withList) {
  if (!objs.length) {
    d.insertAdjacentHTML("beforeend", `<div class="hint" style="margin-left:12px">${esc(t("noObjects"))}</div>`);
    return;
  }

  const actions = document.createElement("div");
  actions.className = "leaf-actions";
  actions.innerHTML = `<button data-a="select">${esc(t("btn.select"))}</button>` +
    `<button data-a="isolate">${esc(t("btn.isolate"))}</button>` +
    `<button data-a="color">${esc(t("btn.color"))}</button>`;
  d.appendChild(actions);

  // Pos.nr -> farge (stabil rekkefølge)
  const posList = [...new Set(objs.map((o) => o.pos))].sort(natural);
  const posColor = new Map(posList.map((p, i) => [p, color(i)]));

  // Aggreger per Product name
  const byProduct = new Map();
  for (const o of objs) {
    if (!byProduct.has(o.product)) byProduct.set(o.product, []);
    byProduct.get(o.product).push(o);
  }

  const plist = document.createElement("div");
  plist.className = "plist";
  const rows = []; // rader i denne listen (for Shift-utvalg)
  for (const name of withList ? [...byProduct.keys()].sort(byPosCode) : []) {
    const po = byProduct.get(name);
    const poss = [...new Set(po.map((o) => o.pos))].sort(natural);
    const row = document.createElement("div");
    row.className = "prow";
    row.title = t("row.title");
    const entry = { el: row, objs: po, rows };
    rows.push(entry);
    row.innerHTML =
      `<span class="swatches">${poss.slice(0, 6).map((p) => `<i class="sw" data-pos="${esc(p)}"></i>`).join("")}</span>` +
      `<span class="pname">${esc(name)}</span>` +
      `<span class="pos">${esc(t("row.pos"))} ${esc(poss.length > 3 ? poss.slice(0, 3).join(", ") + " …" : poss.join(", "))}</span>` +
      `<span class="pcount">${po.length} ${esc(t("row.pcs"))}</span>`;
    row.addEventListener("mousedown", (e) => { if (e.shiftKey) e.preventDefault(); }); // ikke marker tekst
    row.addEventListener("click", (e) => rowClick(entry, e));
    plist.appendChild(row);
  }
  d.appendChild(plist);

  const showColors = (on) => {
    plist.querySelectorAll(".sw").forEach((s) => { s.style.background = on ? posColor.get(s.dataset.pos) : "transparent"; });
  };
  // Vis fargene igjen hvis gruppen allerede er fargelagt (f.eks. etter språkbytte)
  showColors(objs.some((o) => appliedColors.has(o.modelId + "|" + o.id) && appliedColors.get(o.modelId + "|" + o.id) !== EMBED_COLOR));

  actions.addEventListener("click", (e) => {
    const a = e.target?.dataset?.a;
    if (a === "select") { clearRowMarks(); select(objs); }
    if (a === "isolate") isolate(objs);
    if (a === "color") colorByPos(objs, posColor).then(() => showColors(true));
  });
}

// ---------- flervalg i Product name-listene ----------
// Gjelder på tvers av alle grupper: Ctrl+klikk i Vegg Nord og Vegg Sør gir ett samlet utvalg.
let selectedRows = new Set(); // entry-objekter
let anchorRow = null;         // utgangspunkt for Shift+klikk

function rowClick(entry, e) {
  if (e.shiftKey && anchorRow && anchorRow.rows === entry.rows) {
    // Område i samme liste, fra forrige klikk til dette
    const a = entry.rows.indexOf(anchorRow), b = entry.rows.indexOf(entry);
    const [from, to] = a < b ? [a, b] : [b, a];
    if (!(e.ctrlKey || e.metaKey)) selectedRows.clear();
    for (let i = from; i <= to; i++) selectedRows.add(entry.rows[i]);
  } else if (e.ctrlKey || e.metaKey) {
    if (selectedRows.has(entry)) selectedRows.delete(entry); else selectedRows.add(entry);
    anchorRow = entry;
  } else {
    selectedRows = new Set([entry]);
    anchorRow = entry;
  }
  refreshRowMarks();
  const objs = [...selectedRows].flatMap((r) => r.objs);
  if (!objs.length) {
    // Siste rad ble tatt bort med Ctrl+klikk: fjern bare dens objekter fra utvalget
    safe(() => api.viewer.setSelection(toSelector(entry.objs), "remove"), "err.clearSel");
    setStatus("st.noneSelected");
    return;
  }
  // Zoom bare ved vanlig klikk, så visningen ikke hopper mens du bygger opp et utvalg
  const plain = !(e.shiftKey || e.ctrlKey || e.metaKey);
  select(objs, plain, selectedRows.size);
}

function refreshRowMarks() {
  ui.groups.querySelectorAll(".prow.sel").forEach((r) => r.classList.remove("sel"));
  selectedRows.forEach((r) => r.el.classList.add("sel"));
}

function clearRowMarks() {
  selectedRows = new Set();
  anchorRow = null;
  refreshRowMarks();
}

// rowsCount: antall valgte rader i listen (vises foran antall objekter)
async function select(objs, zoom = true, rowsCount = 0) {
  await safe(async () => {
    const sel = toSelector(objs);
    await api.viewer.setSelection(sel, "set");
    if (zoom) { try { await api.viewer.setCamera(sel, { animationTime: 400 }); } catch (_) { /* zoom er valgfritt */ } }
    setStatus("st.selected", { n: objs.length, prefix: rowsCount ? t("st.rowsPrefix", { n: rowsCount }) : "" });
  }, "err.select");
}

async function isolate(objs) {
  await safe(async () => {
    // Behold gruppen + innstøpningsgods; skjul alt annet (også betong).
    const keep = [...objs, ...embedItems()];
    const sel = toSelector(keep).modelObjectIds;
    await api.viewer.setObjectState(undefined, { visible: "reset" });

    // 1) Trimbles egen "Vis bare valgte objekter"
    let ok = false;
    try {
      ok = await api.viewer.isolateEntities(sel.map((m) => ({ modelId: m.modelId, entityIds: m.objectRuntimeIds })));
    } catch (_) { ok = false; }

    // 2) Reserve: skjul resten, men ikke overordnede objekter (støpeenhet, etasje …),
    //    ellers forsvinner også armeringen som ligger under dem.
    if (ok === false) {
      const keepSet = new Set(keep.map((o) => o.modelId + "|" + o.id));
      for (const m of sel) {
        try {
          const parents = await api.viewer.getHierarchyParents(m.modelId, m.objectRuntimeIds, undefined, true);
          (parents || []).forEach((p) => keepSet.add(m.modelId + "|" + p.id));
        } catch (_) { /* ingen hierarki-info */ }
      }
      const hide = allObjects
        .map((mm) => ({ modelId: mm.modelId, objectRuntimeIds: mm.ids.filter((id) => !keepSet.has(mm.modelId + "|" + id)) }))
        .filter((mm) => mm.objectRuntimeIds.length);
      if (hide.length) await api.viewer.setObjectState({ modelObjectIds: hide }, { visible: false });
      await api.viewer.setObjectState({ modelObjectIds: sel }, { visible: true });
    }
    ui.toggle.checked = false;
    setStatus("st.isolated", { n: objs.length, btn: t("reset") });
  }, "err.isolate");
}

async function colorByPos(objs, posColor) {
  await safe(async () => {
    const byPos = new Map();
    for (const o of objs) {
      if (!byPos.has(o.pos)) byPos.set(o.pos, []);
      byPos.get(o.pos).push(o);
    }
    for (const [pos, po] of byPos) {
      const hex = posColor.get(pos);
      const rgba = { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16), a: 255 };
      await api.viewer.setObjectState(toSelector(po), { color: rgba });
      po.forEach((o) => appliedColors.set(o.modelId + "|" + o.id, rgba)); // etiketter bruker samme farge
    }
    // Innstøpningsgods utenfor gruppen -> lys grå
    const inGroup = new Set(objs.map((o) => o.modelId + "|" + o.id));
    const embed = embedItems().filter((o) => !inGroup.has(o.modelId + "|" + o.id));
    if (embed.length) await api.viewer.setObjectState(toSelector(embed), { color: EMBED_COLOR });
    embed.forEach((o) => appliedColors.set(o.modelId + "|" + o.id, EMBED_COLOR));
    setStatus("st.colored", { p: byPos.size, n: objs.length });
  }, "err.color");
}

async function resetAll() {
  await safe(async () => {
    await api.viewer.setObjectState(undefined, { color: "reset", visible: "reset" });
    appliedColors = new Map();
    ui.toggle.checked = false;
    ui.groups.querySelectorAll(".sw").forEach((s) => { s.style.background = "transparent"; });
    setStatus("st.reset");
  }, "err.reset");
}

// ---------- etiketter ----------
// Roterer vektor v med kvaternion q (kamera-orientering).
function rotate(q, v) {
  const { x, y, z, w } = q;
  const cx = y * v.z - z * v.y, cy = z * v.x - x * v.z, cz = x * v.y - y * v.x;           // q × v
  const dx = y * cz - z * cy, dy = z * cx - x * cz, dz = x * cy - y * cx;                 // q × (q × v)
  return { x: v.x + 2 * (w * cx + dx), y: v.y + 2 * (w * cy + dy), z: v.z + 2 * (w * cz + dz) };
}

// Kameraets "høyre", "opp" og blikkretning (enhetsvektorer i modellkoordinater).
async function cameraAxes() {
  let right = { x: 1, y: 0, z: 0 }, up = { x: 0, y: 0, z: 1 }, fwd = { x: 0, y: 0, z: -1 };
  try {
    const cam = await api.viewer.getCamera();
    if (cam && cam.quaternion) {
      right = rotate(cam.quaternion, { x: 1, y: 0, z: 0 });
      up = rotate(cam.quaternion, { x: 0, y: 1, z: 0 });
      fwd = rotate(cam.quaternion, { x: 0, y: 0, z: -1 }); // kameraet ser langs sin egen -Z
    }
  } catch (_) { /* bruk standard */ }
  const n = (v) => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
  return { right: n(right), up: n(up), fwd: n(fwd) };
}

// Mørkere variant av fargen gir bedre kontrast mot lys bakgrunn
const darken = (c, f = 0.7) => ({ r: Math.round(c.r * f), g: Math.round(c.g * f), b: Math.round(c.b * f), a: 255 });

// Omsluttende boks for ett objekt i mm: { x,y,z (midt), min, max } eller null
async function boxOf(modelId, id) {
  try {
    const [b] = (await api.viewer.getObjectBoundingBoxes(modelId, [id])) || [];
    const bb = b && b.boundingBox; if (!bb) return null;
    const ext = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
    const k = ext > 50 ? 1 : 1000; // samme regel som Stamp label
    return {
      x: (bb.min.x + bb.max.x) / 2 * k, y: (bb.min.y + bb.max.y) / 2 * k, z: (bb.min.z + bb.max.z) / 2 * k,
      min: { x: bb.min.x * k, y: bb.min.y * k, z: bb.min.z * k },
      max: { x: bb.max.x * k, y: bb.max.y * k, z: bb.max.z * k },
    };
  } catch (_) { return null; }
}

// Avstand fra jern til tekst (mm), fra Innstillinger. Standard 2 500 mm.
function labelDist() { return Math.max(100, Number(ui.labelDist.value) || 2500); }

// Tekstens posisjon: avstand d ut fra startpunktet, 45° opp mot høyre i visningen
function labelEnd(s, right, up, d) {
  const f = d / Math.SQRT2;
  return {
    positionX: s.x + (up.x + right.x) * f,
    positionY: s.y + (up.y + right.y) * f,
    positionZ: s.z + (up.z + right.z) * f,
  };
}

// "#RRGGBB", "RRGGBB" eller "#RRGGBBAA" -> rgba. Ugyldig -> null.
function hexToRgba(hex) {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255, a: 255 };
}

async function clearLabels() {
  try {
    if (labelIds.length) {
      await api.markup.removeMarkups(labelIds);
    } else if (labelTexts.size) {
      // Reserve: fjern tekstmarkeringer med våre tekster
      const all = await api.markup.getTextMarkups();
      const ids = (all || []).filter((m) => labelTexts.has(m.text) && m.id != null).map((m) => m.id);
      if (ids.length) await api.markup.removeMarkups(ids);
    }
  } catch (err) { console.error(err); }
  labelIds = [];
  labelTexts = new Set();
  pickLabels.clear();
}

async function placeLabels() {
  if (labelBusy) return;
  labelBusy = true;
  try {
    await clearLabels();
    const sel = await api.viewer.getSelection();
    const picked = (sel || []).filter((m) => m.objectRuntimeIds && m.objectRuntimeIds.length);
    if (!picked.length) {
      setLabelInfo("labels.selectFirst");
      return;
    }

    // 1) Grupper valgte objekter per Product name
    const groups = new Map(); // name -> [{ modelId, id }]
    const add = (name, modelId, id) => {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push({ modelId, id });
    };
    for (const m of picked) {
      const unknown = [];
      for (const id of m.objectRuntimeIds) {
        const it = itemIndex.get(m.modelId + "|" + id);
        if (it) add(it.product, m.modelId, id); else unknown.push(id);
      }
      for (let i = 0; i < unknown.length; i += BATCH) {
        const props = await api.viewer.getObjectProperties(m.modelId, unknown.slice(i, i + BATCH));
        for (const op of props || []) {
          if (CONCRETE.test(op.class || "")) continue;
          let name = op.product && op.product.name;
          if (!name) {
            for (const ps of op.properties || []) for (const p of ps.properties || []) {
              if (!name && normName(p.name) === "name") name = p.value;
            }
          }
          if (name) add(String(name).replace(/:\d+$/, ""), m.modelId, op.id);
        }
      }
    }
    if (!groups.size) { setLabelInfo("labels.noRebar"); return; }

    // 2) Midtpunkt for alle valgte objekter (bounding box, meter -> mm)
    const centers = new Map(); // "modelId|id" -> {x,y,z} i mm
    const byModel = new Map();
    for (const objs of groups.values()) for (const o of objs) {
      if (!byModel.has(o.modelId)) byModel.set(o.modelId, []);
      byModel.get(o.modelId).push(o.id);
    }
    for (const [modelId, ids] of byModel) {
      for (let i = 0; i < ids.length; i += BATCH) {
        const boxes = await api.viewer.getObjectBoundingBoxes(modelId, ids.slice(i, i + BATCH));
        for (const b of boxes || []) {
          const bb = b.boundingBox; if (!bb) continue;
          // Enhet er ikke dokumentert: et jern > 50 i lengde må være mm, ellers meter.
          const ext = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
          const k = ext > 50 ? 1 : 1000;
          centers.set(modelId + "|" + b.id, {
            x: (bb.min.x + bb.max.x) / 2 * k,
            y: (bb.min.y + bb.max.y) / 2 * k,
            z: (bb.min.z + bb.max.z) / 2 * k,
            min: { x: bb.min.x * k, y: bb.min.y * k, z: bb.min.z * k },
            max: { x: bb.max.x * k, y: bb.max.y * k, z: bb.max.z * k },
          });
        }
      }
    }

    // 3) Én etikett per gruppe, på jernet nærmest gruppens midtpunkt
    const { right, up } = await cameraAxes();
    const dist = labelDist();
    const names = [...groups.keys()].sort(natural);
    const shown = names.slice(0, LABEL_MAX);

    // Fargen til jernet som får etiketten: pos.nr-farge hvis fargelagt, ellers modellens farge
    const chosen = new Map(); // name -> best
    for (const name of shown) {
      const pts = groups.get(name).map((o) => ({ o, c: centers.get(o.modelId + "|" + o.id) })).filter((p) => p.c);
      if (!pts.length) continue;
      const avg = pts.reduce((a, p) => ({ x: a.x + p.c.x / pts.length, y: a.y + p.c.y / pts.length, z: a.z + p.c.z / pts.length }), { x: 0, y: 0, z: 0 });
      let best = pts[0], bestD = Infinity;
      for (const p of pts) {
        const d = (p.c.x - avg.x) ** 2 + (p.c.y - avg.y) ** 2 + (p.c.z - avg.z) ** 2;
        if (d < bestD) { bestD = d; best = p; }
      }
      chosen.set(name, best);
    }
    const modelColor = new Map(); // "modelId|id" -> rgba fra modellen
    const need = new Map();
    for (const b of chosen.values()) {
      const k = b.o.modelId + "|" + b.o.id;
      if (appliedColors.has(k)) continue;
      if (!need.has(b.o.modelId)) need.set(b.o.modelId, []);
      need.get(b.o.modelId).push(b.o.id);
    }
    for (const [modelId, ids] of need) {
      try {
        const props = await api.viewer.getObjectProperties(modelId, ids);
        for (const op of props || []) {
          const c = hexToRgba(op.color);
          if (c) modelColor.set(modelId + "|" + op.id, c);
        }
      } catch (_) { /* bruk standardfarge */ }
    }

    // v1.2.0: startpunkt = midtpunktet på jernet (boksens senter). For ett rett jern ligger det alltid på stålet,
    // også når jernet ligger på skrå. Teksten settes fast avstand ut, 45° opp mot høyre i visningen.
    // Teksten kan flyttes manuelt i Trimble etterpå.
    const markups = [];
    for (const name of shown) {
      const best = chosen.get(name);
      if (!best) continue;
      const s = { x: best.c.x, y: best.c.y, z: best.c.z };
      const k = best.o.modelId + "|" + best.o.id;
      const base = appliedColors.get(k) || modelColor.get(k) || DEFAULT_LABEL_COLOR;
      markups.push({
        text: name,
        color: darken(base),
        start: { positionX: s.x, positionY: s.y, positionZ: s.z, modelId: best.o.modelId, objectId: best.o.id },
        end: labelEnd(s, right, up, dist),
      });
    }
    const added = await api.markup.addTextMarkup(markups);
    labelIds = (added || []).map((m) => m.id).filter((id) => id != null);
    labelTexts = new Set(markups.map((m) => m.text));
    setLabelInfo("labels.count", { n: markups.length, cutTotal: names.length > LABEL_MAX ? names.length : 0 });
  } catch (err) {
    console.error(err);
    setStatus("err.labels", {}, true, String(err?.message || err));
  } finally {
    labelBusy = false;
  }
}

// ---------- etikett ved klikk (v1.1.0) ----------
// Knappen «Stamp ved klikk» slår på klikk-modus. Hvert klikk på et jern gir én etikett,
// festet nøyaktig i punktet du traff. Klikker du på samme objekt igjen, flyttes etiketten.
// v1.1.1: nøkkel er objektet (modelId|id), ikke postnavnet – samme post brukt flere steder får egne etiketter.
let pickMode = false;
const pickLabels = new Map(); // "modelId|id" -> markup-id
let pickWaitTimer = null;

function setPickMode(on) {
  pickMode = on;
  ui.stampPick.classList.toggle("on", on);
  ui.stampPick.dataset.i18n = on ? "labels.pickStop" : "labels.pick";
  ui.stampPick.textContent = t(ui.stampPick.dataset.i18n);
  setLabelInfo(on ? "labels.pickHint" : "labels.hint");
}

// Henter modell, objekt og klikkpunkt fra hendelsen (tåler ulike feltnavn)
function extractPick(data) {
  const out = { modelId: null, id: null, pos: null };
  const seen = new Set();
  const isNum = (v) => v !== null && v !== "" && Number.isFinite(Number(v));
  const walk = (o, d) => {
    if (!o || typeof o !== "object" || d > 4 || seen.has(o)) return;
    seen.add(o);
    if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
    if (out.modelId == null && typeof o.modelId === "string") out.modelId = o.modelId;
    if (out.id == null && Array.isArray(o.objectRuntimeIds) && o.objectRuntimeIds.length) out.id = o.objectRuntimeIds[0];
    for (const k of ["objectRuntimeId", "runtimeId", "objectId", "id"]) if (out.id == null && typeof o[k] === "number") out.id = o[k];
    for (const k of ["position", "point", "pickPoint", "hitPoint", "worldPosition"]) {
      const v = o[k];
      if (!out.pos && v && isNum(v.x) && isNum(v.y) && isNum(v.z)) out.pos = { x: +v.x, y: +v.y, z: +v.z };
    }
    for (const k of Object.keys(o)) walk(o[k], d + 1);
  };
  walk(data, 0);
  return out;
}

// Product name for et objekt, eller null hvis det ikke er armering
async function productOf(modelId, id) {
  const it = itemIndex.get(modelId + "|" + id);
  if (it) return it.product;
  const [op] = (await api.viewer.getObjectProperties(modelId, [id])) || [];
  if (!op || CONCRETE.test(op.class || "")) return null;
  let name = op.product && op.product.name;
  if (!name) for (const ps of op.properties || []) for (const p of ps.properties || []) if (!name && normName(p.name) === "name") name = p.value;
  return name ? String(name).replace(/:\d+$/, "") : null;
}

async function labelColor(modelId, id) {
  const k = modelId + "|" + id;
  if (appliedColors.has(k)) return appliedColors.get(k);
  try {
    const [op] = (await api.viewer.getObjectProperties(modelId, [id])) || [];
    const c = hexToRgba(op && op.color);
    if (c) return c;
  } catch (_) { /* standardfarge */ }
  return DEFAULT_LABEL_COLOR;
}

// Avstand fra punkt til boks (0 = inni)
function boxDist(p, b) {
  const d = (ax) => Math.max(b.min[ax] - p[ax], 0, p[ax] - b.max[ax]);
  return Math.hypot(d("x"), d("y"), d("z"));
}

async function onPicked(args) {
  clearTimeout(pickWaitTimer);
  if (!pickMode || labelBusy) return;
  const data = args && (args.data ?? args);
  console.log("[TB Armering] onPicked", data);
  const p = extractPick(data);
  if (!p.pos) { setLabelInfo("labels.pickNone"); return; }
  labelBusy = true;
  try {
    // Mangler objekt i hendelsen: bruk det Trimble valgte ved klikket
    if (p.id == null || !p.modelId) {
      await new Promise((r) => setTimeout(r, 250));
      const sel = await api.viewer.getSelection();
      const m = (sel || []).find((s) => s.objectRuntimeIds && s.objectRuntimeIds.length);
      if (m) { p.modelId = p.modelId || m.modelId; if (p.id == null) p.id = m.objectRuntimeIds[0]; }
    }
    if (p.id == null || !p.modelId) { setLabelInfo("labels.pickNone"); return; }
    const name = await productOf(p.modelId, p.id);
    if (!name) { setLabelInfo("labels.pickNoRebar"); return; }

    // Enhet på klikkpunktet er ikke dokumentert: velg m eller mm etter hva som treffer jernets boks
    const box = await boxOf(p.modelId, p.id);
    const cand = [1, 1000].map((k) => ({ x: p.pos.x * k, y: p.pos.y * k, z: p.pos.z * k }));
    const s = box ? cand.reduce((a, b) => (boxDist(b, box) < boxDist(a, box) ? b : a)) : cand[1];

    // Samme objekt klikket før: flytt etiketten
    const pk = p.modelId + "|" + p.id;
    if (pickLabels.has(pk)) {
      const old = pickLabels.get(pk);
      try { await api.markup.removeMarkups([old]); } catch (_) { /* allerede borte */ }
      labelIds = labelIds.filter((x) => x !== old);
    }
    const { right, up } = await cameraAxes();
    const added = await api.markup.addTextMarkup([{
      text: name,
      color: darken(await labelColor(p.modelId, p.id)),
      start: { positionX: s.x, positionY: s.y, positionZ: s.z, modelId: p.modelId, objectId: p.id },
      end: labelEnd(s, right, up, labelDist()),
    }]);
    const id = added && added[0] && added[0].id;
    if (id != null) { labelIds.push(id); pickLabels.set(pk, id); }
    labelTexts.add(name);
    setLabelInfo("labels.pickAdded", { name });
  } catch (err) {
    console.error(err);
    setStatus("err.labels", {}, true, String(err?.message || err));
  } finally {
    labelBusy = false;
  }
}

// ---------- bøyeliste (v1.4.0) ----------
// Valgte jern -> Excel (bøyeliste med skisser + BVBS + kontroll). Logikken ligger i boyeliste.js.
let listState = { key: "bl.hint", params: {}, warn: 0 };
let lastList = null; // { res, meta }
let listBusy = false;

function setListInfo(key, params = {}, warn = 0) { listState = { key, params, warn }; renderListInfo(); }
function renderListInfo() {
  if (!ui.blInfo) return;
  const p = { ...listState.params, btn: t("bl.make") };
  ui.blInfo.textContent = t(listState.key, p) + (listState.warn ? t("bl.warn", { w: listState.warn }) : "");
}
const fmtKg = (v) => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const pad2 = (n) => String(n).padStart(2, "0");

async function listMeta(modelIds, res) {
  let project = "", model = "";
  try { const p = await api.project.getProject(); project = (p && p.name) || ""; } catch (_) { /* ukjent prosjekt */ }
  try {
    const ms = await api.viewer.getModels();
    model = (ms || []).filter((m) => modelIds.includes(m.id)).map((m) => m.name).filter(Boolean).join(", ");
  } catch (_) { /* ukjent modell */ }
  const now = new Date();
  return {
    project: project || "Prosjekt", model,
    rev: res.revs.join(","),
    date: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`,
    time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
  };
}

async function makeList() {
  if (listBusy) return;
  listBusy = true;
  ui.makeList.disabled = true;
  try {
    const sel = await api.viewer.getSelection();
    const picked = (sel || []).filter((m) => m.objectRuntimeIds && m.objectRuntimeIds.length);
    const total = picked.reduce((s, m) => s + m.objectRuntimeIds.length, 0);
    const objs = [];
    let done = 0;
    for (const m of picked) {
      for (let i = 0; i < m.objectRuntimeIds.length; i += BATCH) {
        const ids = m.objectRuntimeIds.slice(i, i + BATCH);
        setListInfo("bl.reading", { a: Math.min(done + ids.length, total), b: total });
        const props = await api.viewer.getObjectProperties(m.modelId, ids);
        for (const op of props || []) {
          if (CONCRETE.test(op.class || "")) continue;
          const o = Boy.readObject(op);
          if (o) objs.push(o);
        }
        done += ids.length;
      }
    }
    const res = Boy.build(objs);
    if (!res.posts.length && !res.meshes.length && !res.lmRemoved.length) { lastList = null; ui.absBtn.disabled = true; setListInfo("bl.none"); return; }
    const meta = await listMeta(picked.map((m) => m.modelId), res);
    setListInfo("bl.excel", { n: res.posts.length });
    const x = await Boy.toExcel(res, meta);
    Boy.download(x.buffer, x.name, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    lastList = { res, meta };
    ui.absBtn.disabled = !res.posts.length;
    const kg = res.posts.reduce((s, p) => s + p.totalKg, 0);
    const warn = res.posts.filter((p) => p.notes.some((n) => !/Krokretning/.test(n))).length;
    setListInfo(res.lmRemoved.length ? "bl.doneLm" : "bl.done", { posts: res.posts.length, kg: fmtKg(kg), groups: res.groups.join(", ") || "–", lm: res.lmRemoved.length }, warn);
  } catch (err) {
    console.error(err);
    setListInfo("err.list");
    setStatus("err.list", {}, true, String(err?.message || err));
  } finally {
    listBusy = false;
    ui.makeList.disabled = false;
  }
}

function downloadAbs() {
  if (!lastList) return;
  const txt = Boy.absText(lastList.res, lastList.meta);
  Boy.download(txt, Boy.fileBase(lastList.meta, lastList.res) + ".abs", "text/plain");
  setListInfo("bl.absDone", { n: txt.split("\r\n").filter(Boolean).length });
}

// ---------- oppstart ----------
function onEvent(event, args) {
  if (/onPicked/i.test(event)) { onPicked(args); return; }
  // Klikk-modus: kommer utvalg uten klikkpunkt, sier vi fra
  if (pickMode && /onSelectionChanged/i.test(event)) {
    clearTimeout(pickWaitTimer);
    pickWaitTimer = setTimeout(() => { if (pickMode && !labelBusy) setLabelInfo("labels.pickNoEvent"); }, 1500);
    return;
  }
  if (/onModel/i.test(event)) {
    items = [];
    ui.toggle.checked = false;
    ui.toggle.disabled = true;
    setLm("modelsChanged");
    groupsState = "modelsChanged";
    ui.groups.innerHTML = `<div class="hint">${esc(t("modelsChanged"))}</div>`;
  }
}

async function init() {
  if (typeof TrimbleConnectWorkspace === "undefined") {
    setStatus("st.noApi", {}, true);
    return;
  }
  try {
    api = await TrimbleConnectWorkspace.connect(window.parent, onEvent, 30000);
  } catch (err) {
    setStatus("st.noConnect", {}, true);
    return;
  }
  ui.toggle.addEventListener("change", () => applyLm(ui.toggle.checked));
  ui.selectLm.addEventListener("click", () => { clearRowMarks(); select(lmItems()); });
  ui.stampLabels.addEventListener("click", placeLabels);
  ui.stampPick.addEventListener("click", () => setPickMode(!pickMode));
  ui.clearLabels.addEventListener("click", async () => {
    await clearLabels();
    setLabelInfo("labels.removed");
  });
  ui.rescan.addEventListener("click", scan);
  ui.resetColors.addEventListener("click", resetAll);
  ui.makeList.addEventListener("click", makeList);
  ui.absBtn.addEventListener("click", downloadAbs);
  ui.makeList.disabled = false;
  await scan();
}

// Info- og språkknapper virker også om tilkoblingen feiler
ui.infoBtn.addEventListener("click", () => { ui.infoBox.hidden = !ui.infoBox.hidden; });
document.querySelectorAll(".langbar .lang").forEach((b) => b.addEventListener("click", () => applyLanguage(b.dataset.lang)));
applyLanguage();
init();
