"use strict";
/* What must always be true. Codes are explained in RULES. */
const RULES = {
  X0: "The whole script stops at start-up", X1: "Script error", X2: "Part of the script breaks (caught error)", HX: "Run crashed or hung",
  CW1: "More than one Continue watching row", CW2: "Row isn't at the top of Home", CW3: "Same video twice in the row", CW4: "Row breaks the CONFIG limits (2-95%, at most 5, no live)",
  CW5: "Row doesn't show the right videos in the right order", CW6: "Removed video came back", CW7: "Undo didn't bring the video back", CW8: "Home stays hidden", CW9: "Blank tiles or an empty row stay on screen", CW10: "Row isn't refreshed after coming back Home",
  P1: "Same video twice in a Podcasts tab", P2: "Wrong videos in a Podcasts tab", P3: "Always podcast / Not a podcast choice lost", P4: "Endless loading", P5: "Load more asked for the wrong page", P6: "Podcasts page stuck on Loading", P7: "Podcasts tab in the wrong order",
  H1: "A Short is visible", H2: "An old video is visible on Home", H3: "A normal video is hidden on Home", H4: "Old-video hiding reached Continue watching", H5: "Recommended column doesn't scroll", H6: "Most relevant shelf is visible", H7: "Recommended column doesn't load more",
  S1: "Skipped to a place that isn't in this video's segments", S2: "Skipped again right after undo", S3: "Didn't skip a segment it should have", S4: "Skipped a segment you moved into yourself", S5: "Moved the playhead during an ad", S6: "Undo went to the wrong place",
  N1: "Podcasts page and address don't agree", N2: "Ended up on the wrong page", N3: "Something is duplicated", N4: "A menu or dialog is left behind after leaving the page", N5: "Sidebar entries missing",
  CW11: "Junk tiles from a damaged saved list",
  CW12: "Removed video stays on screen for a moment",
  W1: "Watch later button belongs to another video", W2: "Clicking Watch later saved or removed the wrong video", W3: "Tile has no Watch later button, or two", W4: "Watch later button shows the wrong state", W5: "Watch later button stuck as busy", W6: "\"Save to Watch later\" removed the video",
  N6: "Cmd-click closed the Podcasts page", P8: "Going Back to Podcasts lost your place", P9: "Refresh skipped a tab", P10: "Wrong thumbnail size", P11: "Thumbnails all download at once", H8: "Sidebar thumbnail starts at the wrong size", W7: "Watch later list fetched too often, or not when it should be",
  CW15: "Home stays hidden though its row is ready", CW13: "Can't remove a video from the row", CW14: "Simple tiles used just because the tab was in the background",
  Q1: "Video quality not set to the CONFIG maximum",
};

const idOf = (href) => { const m = /[?&]v=([\w-]+)/.exec(href || ""); return m ? m[1] : null; };
const idIn = (el) => idOf(el.querySelector('a[href*="/watch?v="]')?.getAttribute("href"));
/** Fail only if something is wrong without a break for `ms` of pretend time. */
function lasting(p, key, bad, ms, code, detail) {
  p.since ||= {}; if (!bad) { delete p.since[key]; return; }
  const now = p.world.now; p.seenAt ||= {}; if (now - (p.seenAt[key] ?? now) > 2100) delete p.since[key]; p.seenAt[key] = now; // wasn't on screen in between
  p.since[key] ||= now; if (now - p.since[key] >= ms) p.world.fail(code, typeof detail === "function" ? detail() : detail);
}
const homeOnScreen = (p) => p.app && p.shown === "/" && !p.pending && p.url === "/" && p.grid("home") && p.views.home && !p.views.home.hidden;
const isOpen = (p) => p.d.documentElement.classList.contains("ytpod-open");

/** Runs four times a second of pretend time. */
function sample(W) {
  const p = W.page; if (!p?.app || p.scriptDead || !p.alive) return;
  const { d } = p;
  for (const id of ["ytpod-page", "ytpod-cw", "ytpod-toast", "ytpod-cw-menu", "ytpod-style", "ytpod-guide-entry", "ytpod-mini-entry", "ytpod-subs-entry", "ytpod-wl-entry", "ytpod-history-entry", "ytpod-playlists-entry"]) {
    const n = d.querySelectorAll(`[id="${id}"]`).length; if (n > 1) W.fail(id === "ytpod-cw" ? "CW1" : "N3", `${n} × #${id}`);
  }
  for (const a of d.querySelectorAll('a[href^="/shorts/"]')) if (!a.closest("ytd-guide-renderer, ytd-mini-guide-renderer") && p.visible(a)) { W.fail("H1", a.getAttribute("href")); break; }
  const pe = d.getElementById("ytpod-page");
  if (pe && isOpen(p)) for (const g of pe.querySelectorAll(".ytpod-grid")) { const ids = [...g.children].map(idIn).filter(Boolean); if (new Set(ids).size !== ids.length) W.fail("P1", ids.join(",")); }
  lasting(p, "menu", !!d.getElementById("ytpod-cw-menu") && (p.shown !== "/" || isOpen(p)), 300, "N4", "three-dots menu still open on " + p.url);
  lasting(p, "agree", !p.pending && !p.hard && isOpen(p) !== (p.hash === "#podcasts"), 3000, "N1", () => `open ${isOpen(p)}, address ${p.url}`);
  const home = !p.background && !p.pending && p.shown === "/" && p.views?.home && !p.views.home.hidden && !isOpen(p) && p.grid("home");
  lasting(p, "hidden", !!home && home.children.length > 0 && !p.visible(home), 4500, "CW8", () => `for ${W.now - p.since.hidden} ms; History ${p.exp.cw ? "arrived" : "never arrived"}; storage ${W.damage || W.env.storage}`);
  const onHome = homeOnScreen(p) && !isOpen(p) && !p.background, c = onHome && p.grid("home");
  if (onHome) { checkRow(W, p); checkTiles(W, p, c, 1600); }
  else for (const k of Object.keys(p.since || {})) if (/^(blank|empty|old|norm)/.test(k)) delete p.since[k];
  if ((W.sampleNo = (W.sampleNo || 0) + 1) % 2 === 0) checkButtons(W, p, 1600);
}

function rowTiles(p) { const g = p.d.querySelector("#ytpod-cw > .ytpod-grid:not(.ytpod-cw-stage)"); return g ? [...g.children] : []; }
function checkRow(W, p) {
  const row = p.d.getElementById("ytpod-cw"); if (!row || !p.visible(row)) { for (const k of ["blank", "empty"]) lasting(p, k, false); return; }
  W.tally("rowSeen"); const tiles = rowTiles(p), ids = tiles.map(idIn), drawn = ids.filter((id) => W.byId.has(id));
  if (ids.some((id) => id && !W.byId.has(id))) W.fail("CW11", ids.join(","));
  if (new Set(drawn).size !== drawn.length) W.fail("CW3", `${drawn.join(",")} ${p.exp.cw ? "" : "(from the saved list)"}`);
  if (tiles.length > 5) W.fail("CW4", `${tiles.length} videos ${p.exp.cw ? "" : "(from the saved list)"}`);
  const back = drawn.find((id) => W.removed.has(id));
  lasting(p, "lingers", !!back, 300, "CW12", back); lasting(p, "removed", !!back, 4500, "CW6", () => back + (W.everFull ? " (storage full)" : ""));
  for (const t of tiles) if (t.dataset.ytpodAge || t.classList.contains("ytpod-hide") || t.querySelector("[data-ytpod-age], .ytpod-hide")) W.fail("H4", idIn(t));
  if (tiles.some((t) => t.querySelectorAll(".ytpod-cw-x, .ytpod-cw-dots").length !== 1)) W.fail("CW13", "a tile has no ✕ or menu, or two");
  lasting(p, "blank", tiles.some((t, i) => !ids[i]), 4300, "CW9", () => `${ids.filter((x) => !x).length} of ${tiles.length} tiles blank; tiles ${W.env.native}`);
  lasting(p, "empty", !tiles.length, 600, "CW9", "heading with no tiles");
  if (tiles.some((t, i) => !ids[i])) W.tally("rowBlankSample");
}
function checkTiles(W, p, c, ms) {
  let i = 0; const shown = p.visible(c);
  for (const t of c.children) {
    const v = p.truth.get(t); i++; if (!v || v.kind === "short") continue;
    const vis = p.visible(t), old = v.kind === "video" && v.years >= 1;
    lasting(p, "old" + i + v.id, old && vis, ms, "H2", () => `${v.id} "${v.ageText}" ${W.env.staged ? "(tile updated in stages)" : ""}`);
    lasting(p, "norm" + i + v.id, !old && shown && !vis, ms, "H3", () => `${v.kind} ${v.id} "${v.ageText}" ${W.env.staged ? "(tile updated in stages)" : ""}`);
    if (old && !vis) W.tally("oldHidden");
  }
}
function allTiles(p) { return p.$$("ytd-rich-item-renderer, ytd-video-renderer, .rel-item, .ytpod-tile").filter((t) => idIn(t) && p.visible(t)); }
function checkButtons(W, p, ms) {
  for (const t of allTiles(p)) {
    const b = t.querySelectorAll(".ytpod-wl"); if (b.length > 1) W.fail("W3", `${b.length} buttons on ${idIn(t)}`);
    t.__k ||= "b" + ++W.seq; lasting(p, t.__k, b[0] && b[0].dataset.id !== idIn(t) && W.now - (t.__reusedAt ?? 0) > ms, 300, "W1", () => `button ${b[0].dataset.id}, tile ${idIn(t)}`);
  }
}

/** Everything that must be true once the page has been left alone for a while with a healthy network. */
function settled(W) {
  const p = W.page; if (!p?.app || p.scriptDead) return; const { d } = p, open = isOpen(p), want = W.intent;
  W.tally("settled");
  // Navigation
  const pe = d.getElementById("ytpod-page");
  if (open !== (p.hash === "#podcasts") || open !== !!(pe && p.visible(pe))) W.fail("N1", `open ${open}, address ${p.url}`);
  if (want) {
    if (p.pending) return; // a page is still loading (autoplay can start one at any time)
    if (want.pod && !open) W.fail("N2", `you opened Podcasts, ended on ${p.url}${want.why || ""}`);
    if (!want.pod && (open || (want.url && p.path !== want.url))) W.fail("N2", `you went to ${want.url}, ended on ${p.url}${open ? " with Podcasts open" : ""}${want.why || ""}`);
  }
  if (!open && p.views) { const on = Object.values(p.views).filter((v) => p.visible(v)); if (on.length !== 1) W.fail("N1", `${on.length} YouTube pages visible`); }
  if (d.getElementById("ytpod-cw-menu") && (p.shown !== "/" || open)) W.fail("N4", "three-dots menu still open on " + p.url);
  if (d.querySelector(".ytpod-dialog-back") && !open) W.fail("N4", "Marked channels dialog");
  for (const id of ["ytpod-guide-entry", "ytpod-subs-entry", "ytpod-wl-entry", "ytpod-history-entry", "ytpod-playlists-entry"]) if (!d.getElementById(id)) W.fail("N5", id);
  for (const a of p.$$(".ytp-right-controls")) if (a.querySelectorAll(".ytpod-pip-button").length > 1) W.fail("N3", "Picture-in-Picture button");
  for (const s of p.$$("ytd-rich-section-renderer")) if (/most relevant/i.test(s.textContent) && p.visible(s)) W.fail("H6", "");
  // Home
  if (homeOnScreen(p) && !open) settledHome(W, p);
  if (open) settledPodcasts(W, p);
  // Watch later
  for (const t of allTiles(p)) {
    const id = idIn(t), b = t.querySelectorAll(".ytpod-wl");
    if (W.byId.get(id)?.kind === "mix") { if (b.length) W.fail("W3", "a mix has one"); continue; }
    if (b.length !== 1) { W.fail("W3", `${b.length} buttons on ${t.tagName.toLowerCase()} ${id}`); continue; }
    W.tally("buttonChecked"); if (b[0].dataset.id !== id) W.fail("W1", `button ${b[0].dataset.id}, tile ${id}`);
    if (b[0].classList.contains("ytpod-wl-busy")) W.fail("W5", id);
    const on = b[0].classList.contains("ytpod-wl-on");
    if ((p.exp.wlOk || p.exp.wlTouched.has(id)) && on !== W.wl.has(id)) W.fail("W4", `${id} shows ${on}, really ${W.wl.has(id)}${W.lostReply?.has(id) ? " (saved, but the reply was lost)" : ""}`);
  }
  // Player
  if (p.shown.startsWith("/watch") && p.player?.ready && !p.player.ad && W.env.scriptWorld === "page" && p.player.quality !== "hd1440") W.fail("Q1", p.player.quality);
}
function settledHome(W, p) {
  const ex = p.exp, row = p.d.getElementById("ytpod-cw"), c = p.grid("home"), vis = row && p.visible(row);
  if (row && (row.parentNode !== c.parentNode || row.nextElementSibling !== c)) W.fail("CW2", "");
  checkTiles(W, p, c, 0);
  if (p.undoCw && ex.cwAt < p.undoCw.at) return W.fail("CW7", `${p.undoCw.id}: no new History list ${W.now - p.undoCw.at} ms after Undo; History failures ${p.cwFails || 0}`);
  if (!ex.cw) { if ((p.cwFails || 0) < 4) W.fail("CW10", "History was never loaded"); return; }
  if (p.homeFinish && p.homeFinish - ex.cwAt > 62000 && (p.cwFails || 0) < 4) W.fail("CW10", `list is ${W.now - ex.cwAt} ms old`);
  const want = ex.cw.filter((id) => !W.removed.has(id)), got = vis ? rowTiles(p).map(idIn) : [];
  W.tally("rowChecked");
  for (const id of got) { const s = ex.cwSnap.find((x) => x.id === id); if (s && (s.progress < 2 || s.progress > 95 || W.byId.get(id).kind !== "video")) W.fail("CW4", `${id} at ${s.progress}%`); }
  if (p.undoCw && want.includes(p.undoCw.id) && !got.includes(p.undoCw.id)) W.fail("CW7", p.undoCw.id);
  if (got.join() !== want.join()) W.fail("CW5", `shows [${got}] should show [${want}]`);
}
function settledPodcasts(W, p) {
  const secs = p.$$("#ytpod-page .ytpod-section"), marks = p.marks;
  [["subs", secs[0]], ["home", secs[1]]].forEach(([kind, s]) => {
    const st = p.exp.feeds[kind], got = [...s.querySelector(".ytpod-grid").children].map(idIn).filter(Boolean), status = s.querySelector(".ytpod-status").textContent;
    if (/^Loading/.test(status) && !p.feedBusy && W.now - (p.feedAt || 0) > 1500) W.fail("P6", kind + ": " + status);
    if (!st) return;
    // The newest list alone, or on top of the older ones. Subscriptions: newest first; no upload time: last.
    const wants = (n, m) => {
      const seen = new Set(), l = []; for (const c of st.chains.slice(0, n)) for (const id of c.ids) if (!seen.has(id)) { seen.add(id); const v = W.byId.get(id); l.push({ v, i: l.length, t: v.ageSec == null ? -1 : c.at - v.ageSec * 1000 }); }
      if (kind === "subs") l.sort((a, b) => b.t - a.t || a.i - b.i); return l.filter((x) => W.isPodcast(x.v, m)).map((x) => x.v.id);
    };
    W.tally("tabChecked"); if (st.chains.length > 1) W.tally("tabCheckedAfterBack"); const lists = st.chains.map((_, i) => wants(i + 1, marks));
    if (lists.some((l) => l.join() === got.join()) || (p.marksAlt && st.chains.some((_, i) => wants(i + 1, p.marksAlt).join() === got.join()))) return;
    const off = (l) => l.filter((x) => !got.includes(x)).length + got.filter((x) => !l.includes(x)).length, want = lists.sort((a, b) => off(a) - off(b))[0];
    const gs = new Set(got), ws = new Set(want), miss = want.filter((x) => !gs.has(x)), extra = got.filter((x) => !ws.has(x));
    if (!miss.length && !extra.length) return W.fail("P7", `${kind}: ${got} / ${want}`);
    const why = [...miss, ...extra].slice(0, 4).map((id) => { const v = W.byId.get(id); return `${miss.includes(id) ? "missing" : "shouldn't be there"}: ${id} (${v.ch.name}, marked ${marks.videos[id] || marks.channels[v.ch.i] || "-"})`; }).join("; ");
    const marked = [...miss, ...extra].some((id) => marks.videos[id] || marks.channels[W.byId.get(id).ch.i] );
    W.fail(marked ? "P3" : "P2", `${kind}: ${why}${W.otherTabUsed ? " [marked in two browser tabs]" : ""}`);
  });
}
