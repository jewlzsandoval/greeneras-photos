(() => {
"use strict";

const CFG = window.GREENERAS_CONFIG || {};
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: "greeneras-auth" }
});
const BUCKET = "photos";
const NEAR_M = 300;

/* ---------- helpers ---------- */
const $ = (i) => document.getElementById(i);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const day = (t) => new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const when = (t) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === "x" ? r : (r & 3) | 8).toString(16); });
let toastT;
function toast(msg, ms = 3500) { const t = $("toast"); t.textContent = msg; t.classList.remove("hide"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hide"), ms); }
function screen(id) { for (const s of ["s-login", "s-name", "s-denied", "s-app"]) $(s).classList.toggle("hide", s !== id); }
function dist(a, b) { // metres
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function fmtDist(m) { return m < 1000 ? Math.round(m) + " m" : (m / 1609).toFixed(1) + " mi"; }
function here(timeout = 8000) {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout, maximumAge: 60000 });
  });
}

/* ---------- state ---------- */
const S = { user: null, projects: [], photos: [], names: {}, urls: {}, cur: null, cmp: null, view: "projects", vlist: [], vid: null };

/* ---------- offline queue (IndexedDB) ---------- */
const idb = new Promise((res, rej) => {
  const r = indexedDB.open("greeneras", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("queue", { keyPath: "id" });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function qAll() { const db = await idb; return new Promise((res) => { const r = db.transaction("queue").objectStore("queue").getAll(); r.onsuccess = () => res(r.result || []); r.onerror = () => res([]); }); }
async function qPut(item) { const db = await idb; return new Promise((res, rej) => { const tx = db.transaction("queue", "readwrite"); tx.objectStore("queue").put(item); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
async function qDel(id) { const db = await idb; return new Promise((res) => { const tx = db.transaction("queue", "readwrite"); tx.objectStore("queue").delete(id); tx.oncomplete = res; tx.onerror = res; }); }

let flushing = false;
async function flush() {
  if (flushing || !S.user) return; flushing = true;
  try {
    const items = await qAll();
    for (const it of items) {
      if (!navigator.onLine) break;
      setSync(`Uploading ${items.indexOf(it) + 1} of ${items.length}…`);
      const path = `${it.project_id}/${it.id}.jpg`;
      const up = await sb.storage.from(BUCKET).upload(path, it.blob, { contentType: "image/jpeg", upsert: true });
      if (up.error) { console.warn(up.error); break; }
      const ins = await sb.from("photos").upsert({ id: it.id, project_id: it.project_id, path, lat: it.lat, lng: it.lng, taken_at: it.taken_at, note: "", tags: [] });
      if (ins.error) { console.warn(ins.error); break; }
      // first photo with GPS gives a job its location
      const p = S.projects.find((x) => x.id === it.project_id);
      if (p && p.lat == null && it.lat != null) { await sb.from("projects").update({ lat: it.lat, lng: it.lng }).eq("id", p.id); }
      await qDel(it.id);
    }
  } finally {
    flushing = false;
    const left = (await qAll()).length;
    setSync(left ? `${left} waiting for signal` : "");
    await loadAll(); render();
  }
}
function setSync(t) { $("sync").textContent = t; }
addEventListener("online", flush);

/* ---------- auth ---------- */
let signup = false;
$("l-new").onclick = () => { signup = !signup; $("l-go").textContent = signup ? "Create account" : "Sign in"; $("l-new").textContent = signup ? "Have an account? Sign in" : "First time? Create your account"; $("l-pass").autocomplete = signup ? "new-password" : "current-password"; $("l-msg").textContent = ""; };
$("lf").onsubmit = async (e) => {
  e.preventDefault(); const email = $("l-email").value.trim(), password = $("l-pass").value;
  $("l-go").disabled = true; $("l-msg").textContent = signup ? "Creating your account…" : "Signing in…";
  const r = signup ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password });
  $("l-go").disabled = false;
  if (r.error) { $("l-msg").textContent = r.error.message; return; }
  if (signup && !r.data.session) { $("l-msg").textContent = "Check your email to confirm, then come back and sign in."; signup = true; $("l-new").click(); return; }
  $("lf").reset(); $("l-msg").textContent = "";
};
$("d-out").onclick = () => sb.auth.signOut();
$("d-retry").onclick = () => start();

sb.auth.onAuthStateChange((ev, session) => {
  if (ev === "SIGNED_OUT" || !session) { S.user = null; screen("s-login"); return; }
  if (!S.user || S.user.id !== session.user.id) { S.user = session.user; start(); }
});

async function start() {
  if (!S.user) return;
  const m = await sb.from("members").select("email,name").ilike("email", S.user.email);
  if (m.error && !navigator.onLine) { screen("s-app"); await loadAll(); render(); return; }
  if (!m.data || !m.data.length) { $("d-email").textContent = S.user.email; screen("s-denied"); return; }
  const prof = await sb.from("profiles").select("name").eq("id", S.user.id).maybeSingle();
  if (!prof.data || !prof.data.name) { $("n-name").value = m.data[0].name || ""; screen("s-name"); return; }
  screen("s-app"); subscribe(); await loadAll(); render(); flush();
}
$("nf").onsubmit = async (e) => {
  e.preventDefault(); const name = $("n-name").value.trim(); if (!name) return;
  const r = await sb.from("profiles").upsert({ id: S.user.id, name });
  if (r.error) { toast("Couldn't save your name: " + r.error.message); return; }
  start();
};

/* ---------- data ---------- */
async function loadAll() {
  const [p, ph, pr] = await Promise.all([
    sb.from("projects").select("*").order("created_at", { ascending: false }),
    sb.from("photos").select("*").order("taken_at", { ascending: false }).limit(5000),
    sb.from("profiles").select("id,name")
  ]);
  if (!p.error) S.projects = p.data;
  if (!ph.error) S.photos = ph.data;
  if (!pr.error) for (const x of pr.data) S.names[x.id] = x.name;
  const queued = await qAll();
  S.queued = queued.map((q) => ({ ...q, path: null, queued: true, taken_by: S.user?.id, local: URL.createObjectURL(q.blob) }));
}
let sub;
function subscribe() {
  if (sub) return;
  let t; const again = () => { clearTimeout(t); t = setTimeout(async () => { await loadAll(); render(); }, 400); };
  sub = sb.channel("greeneras").on("postgres_changes", { event: "*", schema: "public", table: "photos" }, again)
    .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, again).subscribe();
}
async function signed(paths) {
  const now = Date.now(); const need = [...new Set(paths)].filter((p) => p && !(S.urls[p] && S.urls[p].exp > now));
  for (let i = 0; i < need.length; i += 100) {
    const r = await sb.storage.from(BUCKET).createSignedUrls(need.slice(i, i + 100), 60 * 60 * 12);
    if (r.data) for (const x of r.data) if (x.signedUrl) S.urls[x.path] = { url: x.signedUrl, exp: now + 11 * 3600 * 1000 };
  }
}
const src = (p) => p.local || S.urls[p.path]?.url || "";
const nm = (id) => S.names[id] || "Someone";
const photosOf = (pid) => [...(S.queued || []).filter((q) => q.project_id === pid), ...S.photos.filter((p) => p.project_id === pid)];
const allPhotos = () => [...(S.queued || []), ...S.photos];

/* ---------- views ---------- */
function show(v) {
  S.view = v; for (const x of ["projects", "project", "feed"]) $("v-" + x).classList.toggle("hide", x !== v);
  $("t-projects").setAttribute("aria-selected", v !== "feed"); $("t-feed").setAttribute("aria-selected", v === "feed");
  scrollTo(0, 0); render();
}
$("t-projects").onclick = () => { S.cur = null; cancelCmp(); show("projects"); };
$("t-feed").onclick = () => { cancelCmp(); show("feed"); };
$("back").onclick = () => { S.cur = null; cancelCmp(); show("projects"); };
function render() { if (S.view === "project") renderProject(); else if (S.view === "feed") renderFeed(); else renderProjects(); }

async function renderProjects() {
  const q = $("q").value.trim().toLowerCase();
  const list = S.projects.filter((p) => !q || (p.name + " " + (p.address || "")).toLowerCase().includes(q))
    .map((p) => ({ ...p, ph: photosOf(p.id) }))
    .sort((a, b) => new Date(b.ph[0]?.taken_at || b.created_at) - new Date(a.ph[0]?.taken_at || a.created_at));
  await signed(list.map((p) => p.ph[0]?.path));
  $("plist").innerHTML = list.length ? list.map((p) => {
    const c = p.ph[0] ? src(p.ph[0]) : "";
    return `<button class="pc" data-p="${esc(p.id)}"><div class="cv" style="${c ? `background-image:url('${esc(c)}')` : ""}">${c ? "" : "No photos yet"}</div>
      <div class="tx"><b>${esc(p.name)}</b><small>${esc(p.address || "No address")}</small><small>${p.ph.length} photo${p.ph.length === 1 ? "" : "s"}${p.ph[0] ? " · " + esc(when(p.ph[0].taken_at)) : ""}</small></div></button>`;
  }).join("") : `<div class="empty">${S.projects.length ? "No matches." : "No jobs yet. Tap “New job”, or just tap the camera button."}</div>`;
}
$("q").oninput = renderProjects;
$("plist").onclick = (e) => { const b = e.target.closest("[data-p]"); if (b) openProject(b.dataset.p); };

function openProject(id) { S.cur = id; show("project"); }
async function renderProject() {
  const p = S.projects.find((x) => x.id === S.cur); if (!p) { S.cur = null; show("projects"); return; }
  $("pname").textContent = p.name;
  const a = $("paddr"); a.textContent = "";
  const qry = p.address || (p.lat != null ? `${p.lat},${p.lng}` : "");
  if (qry) { const l = document.createElement("a"); l.href = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(qry); l.target = "_blank"; l.rel = "noopener"; l.textContent = "📍 " + (p.address || "Open in Maps"); a.append(l); }
  const ph = photosOf(p.id); await signed(ph.map((x) => x.path));
  $("pgrid").innerHTML = gridHTML(ph, false);
}
function gridHTML(ph, withProj) {
  if (!ph.length) return `<div class="empty">No photos yet. Tap the camera button.</div>`;
  let out = "", last = "";
  for (const p of ph) {
    const d = day(p.taken_at); if (d !== last) { if (last) out += "</div>"; out += `<div class="day">${esc(d)}</div><div class="grid">`; last = d; }
    const lab = withProj ? (S.projects.find((x) => x.id === p.project_id)?.name || "") : nm(p.taken_by);
    out += `<button class="th${S.cmp && S.cmp[0] === p.id ? " sel" : ""}" data-ph="${esc(p.id)}" style="background-image:url('${esc(src(p))}')" aria-label="Photo from ${esc(when(p.taken_at))}">${p.queued ? '<span class="q">Waiting to upload</span>' : ""}<span class="who">${esc(lab)}</span></button>`;
  }
  return out + "</div>";
}
$("pgrid").onclick = (e) => {
  const b = e.target.closest("[data-ph]"); if (!b) return;
  if (S.cmp) { S.cmp.push(b.dataset.ph); if (S.cmp.length === 1) { renderProject(); return; } const [x, y] = S.cmp; cancelCmp(); renderProject(); openCompare(x, y); return; }
  openViewer(b.dataset.ph, photosOf(S.cur));
};
async function renderFeed() {
  const q = $("fq").value.trim().toLowerCase();
  const ph = allPhotos().filter((p) => {
    if (!q) return true; const pr = S.projects.find((x) => x.id === p.project_id);
    return [p.note, (p.tags || []).join(" "), pr?.name, pr?.address, nm(p.taken_by)].join(" ").toLowerCase().includes(q);
  });
  await signed(ph.slice(0, 300).map((x) => x.path));
  S.feed = ph; $("fgrid").innerHTML = gridHTML(ph, true);
}
$("fq").oninput = renderFeed;
$("fgrid").onclick = (e) => { const b = e.target.closest("[data-ph]"); if (b) openViewer(b.dataset.ph, S.feed || []); };

/* ---------- overlay ---------- */
const ov = $("ov");
function openOv(html, cls = "") { ov.className = "ov " + cls; ov.innerHTML = html; document.body.style.overflow = "hidden"; }
function closeOv() { ov.className = "ov hide"; ov.innerHTML = ""; document.body.style.overflow = ""; }
addEventListener("keydown", (e) => { if (ov.classList.contains("hide")) return; if (e.key === "Escape") closeOv(); if (ov.dataset.mode === "view") { if (e.key === "ArrowRight") step(1); if (e.key === "ArrowLeft") step(-1); } });
function sheet(title, bodyHTML) { openOv(`<div class="sheetbox"><h3>${esc(title)}</h3>${bodyHTML}<button id="sx">Cancel</button></div>`, "sheet"); ov.dataset.mode = "sheet"; $("sx").onclick = closeOv; ov.onclick = (e) => { if (e.target === ov) closeOv(); }; }
function confirmBox(msg, label, yes) {
  sheet(msg, `<button class="danger" id="cy">${esc(label)}</button>`);
  $("cy").onclick = async () => { $("cy").disabled = true; await yes(); closeOv(); };
}

/* ---------- new / edit job ---------- */
function jobForm(p, after) {
  sheet(p ? "Edit job" : "New job", `
    <input id="j-name" placeholder="Job name (e.g. Garcia backyard)" value="${esc(p?.name || "")}" maxlength="80" aria-label="Job name">
    <input id="j-addr" placeholder="Job address" value="${esc(p?.address || "")}" maxlength="160" aria-label="Job address">
    <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="j-here" style="width:24px;height:24px" ${p ? "" : "checked"}> Use my current location for this job</label>
    <button class="pri" id="j-save">${p ? "Save" : "Create job"}</button>
    ${p ? '<button class="danger" id="j-del">Delete job and all its photos</button>' : ""}`);
  ov.onclick = null;
  $("j-name").focus();
  $("j-save").onclick = async () => {
    const name = $("j-name").value.trim(); if (!name) { $("j-name").focus(); return; }
    $("j-save").disabled = true;
    const row = { name, address: $("j-addr").value.trim() };
    if ($("j-here").checked) { const g = after?.loc || await here(); if (g) Object.assign(row, g); }
    let r;
    if (p) r = await sb.from("projects").update(row).eq("id", p.id).select().single();
    else r = await sb.from("projects").insert({ id: uuid(), ...row }).select().single();
    if (r.error) { $("j-save").disabled = false; toast("Couldn't save: " + r.error.message); return; }
    closeOv(); await loadAll();
    if (after?.done) after.done(r.data.id); else openProject(r.data.id);
  };
  if (p) $("j-del").onclick = () => confirmBox(`Delete “${p.name}” and all ${photosOf(p.id).length} photos? This can't be undone.`, "Delete forever", async () => {
    const paths = photosOf(p.id).flatMap((x) => [x.path, x.original_path]).filter(Boolean);
    for (let i = 0; i < paths.length; i += 100) await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    await sb.from("projects").delete().eq("id", p.id);
    S.cur = null; await loadAll(); show("projects");
  });
}
$("newp").onclick = () => jobForm(null);
$("pedit").onclick = () => jobForm(S.projects.find((x) => x.id === S.cur));

/* ---------- capture ---------- */
$("fab").onclick = () => $("fcam").click();
$("upl").onclick = () => $("fupl").click();
$("fcam").onchange = (e) => handleFiles([...e.target.files], e.target);
$("fupl").onchange = (e) => handleFiles([...e.target.files], e.target);

async function shrink(file, max = 2000) {
  let bmp = null;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { }
  if (!bmp) { // older Safari
    bmp = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = URL.createObjectURL(file); });
    if (!bmp) return file;
  }
  const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
  const k = Math.min(1, max / Math.max(w, h)); const c = document.createElement("canvas");
  c.width = Math.round(w * k); c.height = Math.round(h * k); c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob((b) => r(b || file), "image/jpeg", 0.82));
}

async function handleFiles(files, input) {
  input.value = ""; if (!files.length) return;
  toast("Getting location…", 2000);
  const loc = await here(6000);
  const blobs = []; for (const f of files) blobs.push(await shrink(f));
  const save = async (pid) => {
    const now = new Date().toISOString();
    for (const b of blobs) await qPut({ id: uuid(), project_id: pid, blob: b, lat: loc?.lat ?? null, lng: loc?.lng ?? null, taken_at: now });
    await loadAll(); if (S.cur !== pid) openProject(pid); else render();
    toast(navigator.onLine ? `Uploading ${blobs.length} photo${blobs.length > 1 ? "s" : ""}…` : "No signal. Photos are saved and will upload when you're back online.");
    flush();
  };
  if (S.cur) return save(S.cur);
  // from the home screen: pick the nearest job
  const ranked = S.projects.map((p) => ({ p, d: loc && p.lat != null ? dist(loc, p) : Infinity })).sort((a, b) => a.d - b.d);
  const near = ranked.filter((x) => x.d <= NEAR_M);
  sheet(near.length ? `Add to ${near[0].p.name}?` : "Which job are these for?",
    `<button class="pri" id="jn">+ New job${loc ? " here" : ""}</button>` +
    ranked.slice(0, 12).map((x) => `<button class="opt" data-j="${esc(x.p.id)}"><span>${esc(x.p.name)}</span><span class="mute">${x.d < Infinity ? esc(fmtDist(x.d)) : ""}</span></button>`).join(""));
  ov.onclick = null;
  ov.querySelectorAll("[data-j]").forEach((b) => b.onclick = () => { closeOv(); save(b.dataset.j); });
  $("jn").onclick = () => jobForm(null, { loc, done: save });
}

/* ---------- viewer ---------- */
function step(d) { const i = S.vlist.findIndex((p) => p.id === S.vid); const n = S.vlist[i + d]; if (n) openViewer(n.id, S.vlist); }
function openViewer(id, list) {
  const p = allPhotos().find((x) => x.id === id); if (!p) return; S.vid = id; S.vlist = list;
  const pr = S.projects.find((x) => x.id === p.project_id);
  openOv(`<div class="ovh"><button id="vx">✕</button><button id="vp" aria-label="Previous">‹</button><button id="vn" aria-label="Next">›</button><span class="sp"></span>
      ${p.queued ? "" : '<button id="vm">✏️ Markup</button><button id="vs2">Share</button>'}<button id="vd" class="danger">Delete</button></div>
    <div class="stage"><img src="${esc(src(p))}" alt=""></div>
    <div class="meta"><div><b>${esc(pr?.name || "")}</b> · ${esc(nm(p.taken_by))} · ${esc(when(p.taken_at))}${p.lat != null ? " · 📍" : ""}</div>
    ${p.queued ? '<div class="mute">Waiting to upload. You can add a note once it’s uploaded.</div>' : `
    <textarea id="vnote" rows="2" placeholder="Add a note">${esc(p.note || "")}</textarea>
    <input id="vtags" placeholder="Tags, comma separated (before, after, damage…)" value="${esc((p.tags || []).join(", "))}">
    <div style="display:flex;gap:8px;align-items:center"><button class="pri" id="vsave">Save note</button><span id="vmsg" class="mute" style="font-size:14px"></span></div>`}</div>`);
  ov.dataset.mode = "view";
  $("vx").onclick = closeOv; $("vp").onclick = () => step(-1); $("vn").onclick = () => step(1);
  let sx = null; const st = ov.querySelector(".stage");
  st.addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; }, { passive: true });
  st.addEventListener("touchend", (e) => { if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); sx = null; });
  $("vd").onclick = () => confirmBox("Delete this photo for everyone?", "Delete", async () => { await delPhoto(p); });
  if (p.queued) return;
  $("vsave").onclick = async () => {
    const tags = $("vtags").value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20);
    const r = await sb.from("photos").update({ note: $("vnote").value.slice(0, 2000), tags }).eq("id", p.id);
    $("vmsg").textContent = r.error ? "Couldn't save: " + r.error.message : "Saved";
    if (!r.error) { p.note = $("vnote").value; p.tags = tags; }
  };
  $("vm").onclick = () => openMarkup(p);
  $("vs2").onclick = () => sharePhoto(p);
}
async function sharePhoto(p) {
  try {
    const blob = await (await fetch(src(p))).blob();
    const file = new File([blob], "greeneras-photo.jpg", { type: "image/jpeg" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: "Job photo" });
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "greeneras-photo.jpg"; a.click(); }
  } catch (e) { if (e.name !== "AbortError") toast("Couldn't share: " + e.message); }
}
async function delPhoto(p) {
  if (p.queued) { await qDel(p.id); await loadAll(); render(); closeOv(); return; }
  const r = await sb.from("photos").delete().eq("id", p.id);
  if (r.error) { toast("Couldn't delete: " + r.error.message); return; }
  await sb.storage.from(BUCKET).remove([p.path, p.original_path].filter(Boolean));
  S.photos = S.photos.filter((x) => x.id !== p.id); render();
}

/* ---------- markup ---------- */
function openMarkup(p) {
  const colors = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff"];
  openOv(`<div class="ovh"><button id="mx">✕</button><span class="sp"></span>
    ${colors.map((c, i) => `<button data-c="${c}" aria-label="Color" style="width:40px;padding:0;background:${c};${i ? "" : "outline:3px solid #fff"}"></button>`).join("")}
    <button id="mt">Arrow</button><button id="mu">Undo</button><button id="ms" class="pri">Save</button></div>
    <div class="stage"><canvas id="mc"></canvas></div><div class="meta mute" id="mmsg">Draw with your finger. Tap “Arrow” to drag arrows.</div>`);
  ov.dataset.mode = "markup";
  const c = $("mc"), g = c.getContext("2d"), img = new Image(); img.crossOrigin = "anonymous";
  let col = colors[0], arrow = false, strokes = [], cur = null;
  img.onload = () => { c.width = img.naturalWidth; c.height = img.naturalHeight; draw(); }; img.src = src(p);
  function draw() {
    g.drawImage(img, 0, 0); const w = Math.max(4, c.width / 180); g.lineCap = g.lineJoin = "round";
    for (const s of strokes.concat(cur ? [cur] : [])) {
      g.strokeStyle = g.fillStyle = s.c; g.lineWidth = w; g.beginPath();
      if (s.a) {
        const a = s.p[0], b = s.p[s.p.length - 1]; g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
        const an = Math.atan2(b[1] - a[1], b[0] - a[0]), h = w * 5; g.beginPath(); g.moveTo(b[0], b[1]);
        g.lineTo(b[0] - h * Math.cos(an - 0.45), b[1] - h * Math.sin(an - 0.45)); g.lineTo(b[0] - h * Math.cos(an + 0.45), b[1] - h * Math.sin(an + 0.45)); g.closePath(); g.fill();
      } else { s.p.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); }
    }
  }
  const pt = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); cur = { c: col, a: arrow, p: [pt(e)] }; draw(); };
  c.onpointermove = (e) => { if (!cur) return; if (cur.a) cur.p[1] = pt(e); else cur.p.push(pt(e)); draw(); };
  c.onpointerup = () => { if (cur && cur.p.length > 1) strokes.push(cur); cur = null; draw(); };
  ov.querySelectorAll("[data-c]").forEach((b) => b.onclick = () => { col = b.dataset.c; ov.querySelectorAll("[data-c]").forEach((x) => x.style.outline = ""); b.style.outline = "3px solid #fff"; });
  $("mt").onclick = () => { arrow = !arrow; $("mt").textContent = arrow ? "Pen" : "Arrow"; };
  $("mu").onclick = () => { strokes.pop(); draw(); };
  $("mx").onclick = () => openViewer(p.id, S.vlist);
  $("ms").onclick = async () => {
    if (!strokes.length) { openViewer(p.id, S.vlist); return; }
    $("ms").disabled = true; $("mmsg").textContent = "Saving…";
    try {
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
      const path = `${p.project_id}/${p.id}-m${Date.now()}.jpg`;
      const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg" }); if (up.error) throw up.error;
      const orig = p.original_path || p.path;
      const r = await sb.from("photos").update({ path, original_path: orig }).eq("id", p.id); if (r.error) throw r.error;
      if (p.original_path && p.path !== p.original_path) await sb.storage.from(BUCKET).remove([p.path]);
      p.path = path; p.original_path = orig; await signed([path]); openViewer(p.id, S.vlist); render();
    } catch (e) { $("ms").disabled = false; $("mmsg").textContent = "Couldn't save: " + (e.message || e); }
  };
}

/* ---------- before / after ---------- */
$("cmp").onclick = () => { S.cmp = []; $("cmphint").classList.remove("hide"); };
$("cmpx").onclick = () => { cancelCmp(); renderProject(); };
function cancelCmp() { S.cmp = null; $("cmphint").classList.add("hide"); }
function openCompare(a, b) {
  const A = allPhotos().find((x) => x.id === a), B = allPhotos().find((x) => x.id === b); if (!A || !B) return;
  openOv(`<div class="ovh"><button id="cx">✕</button><span class="sp"></span><span>Drag the slider to compare</span></div>
    <div class="stage"><div class="cmpw"><img src="${esc(src(A))}" alt="Before"><div class="af" id="caf"><img src="${esc(src(B))}" alt="After"></div>
    <span class="lab" style="left:8px">Before</span><span class="lab" style="right:8px">After</span></div></div>
    <div class="meta"><input type="range" id="cr" min="0" max="100" value="50" aria-label="Before and after position" style="padding:0"></div>`);
  ov.dataset.mode = "compare"; $("cx").onclick = closeOv;
  const set = (v) => { $("caf").style.clipPath = `inset(0 0 0 ${v}%)`; }; set(50); $("cr").oninput = (e) => set(e.target.value);
}

/* ---------- PDF report ---------- */
function loadScript(u) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${u}"]`)) return res(); const s = document.createElement("script"); s.src = u; s.onload = res; s.onerror = rej; document.head.append(s); }); }
async function toDataURL(url) { const b = await (await fetch(url)).blob(); return new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }
$("pdf").onclick = async () => {
  const p = S.projects.find((x) => x.id === S.cur); const ph = photosOf(p.id).filter((x) => !x.queued).reverse();
  if (!ph.length) { toast("No uploaded photos to put in a report yet."); return; }
  toast("Building report…", 60000);
  try {
    await loadScript("lib/jspdf.umd.min.js");
    const { jsPDF } = window.jspdf; const doc = new jsPDF({ unit: "pt", format: "letter" });
    const W = 612, M = 40; let y = M;
    doc.setFont("helvetica", "bold"); doc.setFontSize(22); doc.text(`${CFG.COMPANY || "Greeneras"} — ${p.name}`, M, y + 10); y += 34;
    doc.setFont("helvetica", "normal"); doc.setFontSize(11); doc.setTextColor(90);
    if (p.address) { doc.text(p.address, M, y); y += 16; }
    doc.text(`${ph.length} photos · ${day(ph[0].taken_at)} to ${day(ph[ph.length - 1].taken_at)} · Generated ${day(Date.now())}`, M, y); y += 24;
    await signed(ph.map((x) => x.path));
    for (const x of ph) {
      const data = await toDataURL(src(x));
      const im = await new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = data; });
      const maxW = W - 2 * M, maxH = 300; const k = Math.min(maxW / im.width, maxH / im.height); const w = im.width * k, h = im.height * k;
      const noteLines = x.note ? doc.splitTextToSize(x.note, maxW) : [];
      const need = h + 22 + noteLines.length * 14 + 18;
      if (y + need > 792 - M) { doc.addPage(); y = M; }
      doc.addImage(data, "JPEG", M, y, w, h); y += h + 14;
      doc.setTextColor(60); doc.setFontSize(10); doc.text(`${when(x.taken_at)} · ${nm(x.taken_by)}${(x.tags || []).length ? " · " + x.tags.join(", ") : ""}`, M, y); y += 14;
      if (noteLines.length) { doc.setTextColor(20); doc.setFontSize(11); doc.text(noteLines, M, y); y += noteLines.length * 14; }
      y += 18;
    }
    const name = `${p.name.replace(/[^\w ]+/g, "").trim() || "report"}.pdf`;
    const blob = doc.output("blob"); const file = new File([blob], name, { type: "application/pdf" });
    $("toast").classList.add("hide");
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: name });
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); }
  } catch (e) { if (e.name !== "AbortError") toast("Couldn't build the report: " + (e.message || e)); }
};

/* ---------- account menu ---------- */
$("menu").onclick = () => {
  sheet(S.names[S.user.id] || S.user.email, `<div class="mute">${esc(S.user.email)}</div>
    <button id="m-name">Change my name</button><button id="m-sync">Retry uploads now</button><button class="danger" id="m-out">Sign out</button>`);
  $("m-name").onclick = () => { closeOv(); $("n-name").value = S.names[S.user.id] || ""; screen("s-name"); };
  $("m-sync").onclick = () => { closeOv(); flush(); };
  $("m-out").onclick = () => { closeOv(); sb.auth.signOut(); };
};

/* ---------- boot ---------- */
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { });
if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.includes("YOUR-PROJECT")) { screen("s-login"); $("l-msg").textContent = "Setup needed: add your Supabase URL and key to config.js."; }
else sb.auth.getSession().then(({ data }) => { if (!data.session) screen("s-login"); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.user) { flush(); } });

})();
