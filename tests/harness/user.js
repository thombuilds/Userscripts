"use strict";
/* The random user. Every step draws from its own numbered randomness, so a
 * failing run can be replayed with steps left out to find the shortest cause. */

function press(p, el, o = {}) {
  const ev = (t) => el.dispatchEvent(new p.w.MouseEvent(t, { bubbles: true, cancelable: true, composed: true, button: 0, ...o })); ev("mousedown"); if (el.isConnected) ev("click");
}
const key = (p, k) => p.d.body.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const onScreen = (p, sel) => p.$$(sel).filter((e) => p.visible(e));
const label = (v) => `${v.id} (${v.ch.name})`;

const ACTIONS = {
  logo: (W, p) => { W.log("YOU click the logo"); W.intent = { url: "/" }; press(p, p.$("a#logo")); },
  guideHome: (W, p) => { const a = p.$('ytd-guide-entry-renderer a[href="/"]'); if (!a) return false; W.log("YOU click Home"); W.intent = { url: "/" }; press(p, a); },
  podcasts: (W, p, r) => { const a = r.pick(p.$$(".ytpod-guide-entry:not(.ytpod-link-entry), .ytpod-mini-entry")); if (!a) return false; W.log("YOU click Podcasts", p.pending ? "(while YouTube is still loading a page)" : ""); W.tally(p.pending ? "podcastsWhileLoading" : "podcastsOpened"); W.intent = { pod: true, why: p.pending ? " (clicked while another page was loading)" : "" }; p.wantFull = true; press(p, a); },
  link: (W, p, r) => { const a = r.pick(p.$$(".ytpod-link-entry")); if (!a) return false; W.log("YOU click", a.title); W.intent = { url: a.getAttribute("href") }; press(p, a); },
  search: (W, p, r) => { if (!p.app) return false; const u = "/results?search_query=x" + r.int(1, 99), recent = W.now - (W.podBack || -1e9) < 4500; W.log("YOU search"); key(p, "Enter"); W.intent = { url: u, why: recent && isOpen(p) ? " (within 4 s of going Back to Podcasts)" : "" }; p.navigate(u, { push: true }); },
  video: (W, p, r) => {
    const sel = isOpen(p) ? "#ytpod-page .ytpod-thumb" : p.shown.startsWith("/watch") ? ".rel-item a.ytLockupViewModelContentImage" : "ytd-rich-item-renderer a.yt-simple-endpoint, #ytpod-cw .ytpod-thumb, ytd-video-renderer a.yt-simple-endpoint";
    const list = onScreen(p, sel).filter((a) => { const v = W.byId.get(idOf(a.getAttribute("href"))); return v?.kind === "video"; }).slice(0, 25), a = r.pick(list); if (!a) return false;
    const u = a.getAttribute("href"); W.log("YOU open video", u); W.intent = { url: u }; press(p, a);
    if (r.chance(0.2) && !isOpen(p)) W.hurry = true; // often you change your mind within seconds
  },
  channel: (W, p, r) => {
    const a = r.pick(onScreen(p, isOpen(p) ? "#ytpod-page .ytpod-sub a" : "#ytpod-cw .ytpod-sub a")); if (!a) return false; const url = a.getAttribute("href"), had = W.count.hardNav || 0; W.log("YOU open channel", url); W.intent = { url }; press(p, a);
    if (isOpen(p) && !p.hard) W.fail("N2", "Podcasts still open after clicking a channel");
  },
  back: (W, p) => ACTIONS._go(W, p, -1), forward: (W, p) => ACTIONS._go(W, p, 1),
  _go: async (W, p, n) => { const i = W.tab.ptr + n, e = W.tab.stack[i]; if (!e || p.going) return false; const pod = e.url.endsWith("#podcasts"); W.log("YOU go", n < 0 ? "back" : "forward"); W.intent = pod ? { pod: true, why: ` (by going ${n < 0 ? "Back" : "Forward"})` } : { url: e.url }; if (pod) { W.podBack = W.now; p.wantFull = false; } p.traverse(n); await W.advance(26); }, // the browser needs a moment before the next click
  reload: (W, p) => { W.log("YOU reload"); W.intent = p.pending ? null : p.hash === "#podcasts" ? { pod: true, why: " (after a reload)" } : { url: p.url }; p.location.reload(); },
  scrollHome: (W, p) => { if (isOpen(p) || p.pending) return false; const k = p.shown === "/" ? "home" : p.shown === "/feed/subscriptions" ? "subs" : null; if (!k || !p.grid(k)) return false; W.log("YOU scroll down"); p.scrollY += 2000; p.w.dispatchEvent(new p.w.Event("scroll")); return p.moreGrid(k); },
  chip: (W, p) => { if (!homeOnScreen(p) || isOpen(p)) return false; W.log("YOU pick a topic on Home"); p.loadGrid("home", true); p.churn(); },
  rebuild: (W, p) => { if (!homeOnScreen(p)) return false; W.log("YouTube rebuilds Home"); const g = p.views.home.querySelector("ytd-rich-grid-renderer"); g.replaceChildren(p.mk("div", { id: "header" }), p.mk("div", { id: "contents" })); p.loadGrid("home", false); },
  sidebar: (W, p) => { if (!p.guide?.children.length) return false; p.restampGuide(); },
  resize: (W, p, r) => { const x = r.pick([700, 1100, 1500, 1900]); W.log("YOU resize the window to", x); p.frame.style.width = x + "px"; p.w.dispatchEvent(new p.w.Event("resize")); for (const o of p.resizers) o.cb([...o.els].map((target) => ({ target })), o); },
  // Podcasts page
  tab: (W, p, r) => { if (!isOpen(p)) return false; const b = r.pick(p.$$(".ytpod-tab")); W.log("YOU switch to", b.textContent); p.touched(); press(p, b); },
  more: (W, p) => { if (!isOpen(p)) return false; const b = onScreen(p, ".ytpod-more")[0]; if (!b || b.disabled) return false; W.log("YOU click Load more"); p.touched(); press(p, b); },
  scrollPod: (W, p) => { if (!isOpen(p)) return false; const e = p.$("#ytpod-page"); W.log("YOU scroll Podcasts to the bottom"); p.touched(); e.scrollTop = e.scrollHeight; e.dispatchEvent(new p.w.Event("scroll")); },
  refresh: (W, p) => { if (!isOpen(p)) return false; W.log("YOU click Refresh"); p.wantFull = true; p.touched(); press(p, p.$$(".ytpod-head-actions button")[1]); },
  mark: (W, p, r) => {
    if (!isOpen(p)) return false; const t = r.pick(onScreen(p, "#ytpod-page .ytpod-tile").slice(0, 20)); if (!t) return false;
    const v = W.byId.get(idIn(t)), not = r.chance(0.65), b = t.querySelectorAll(".ytpod-btn")[not ? 1 : 0], lit = b.classList.contains("ytpod-on"), alt = r.chance(0.25), val = not ? "not" : "pod", ops = [];
    if (lit) ops.push(p.marks.videos[v.id] ? ["videos", v.id, undefined] : ["channels", v.ch.i, "none"]); else { ops.push(["videos", v.id, alt ? val : undefined]); if (!alt) ops.push(["channels", v.ch.i, val]); }
    W.log("YOU mark", label(v), alt ? "(this video only)" : "(channel)", lit ? "clear" : val); p.touched(); press(p, b, { altKey: alt }); p.applyMarks(ops); W.tally("marked");
  },
  dialog: (W, p, r) => {
    if (!isOpen(p)) return false; if (p.$(".ytpod-dialog-back")) { W.log("YOU close the list"); key(p, "Escape"); return; }
    W.log("YOU open the Not podcasts list"); press(p, p.$$(".ytpod-head-actions button")[0]); const li = r.pick(p.$$(".ytpod-dialog li")); if (!li || r.chance(0.4)) return;
    const name = li.firstElementChild.textContent.toLowerCase(), ch = W.channels.find((c) => [c.name.toLowerCase(), c.handle.toLowerCase()].includes(name)); W.log("YOU remove", name, "from the list"); press(p, li.querySelector("button")); p.applyMarks(ch ? [["channels", ch.i, "none"]] : []);
  },
  otherTab: async (W, p, r) => { // a second browser tab, where you also mark something
    const tab = { stack: [{ url: "/#podcasts", state: null }], ptr: 0 }; W.log("YOU open Podcasts in a second browser tab"); const q = new Page(W, tab); q.isOther = true; await W.advance(r.int(4000, 9000));
    if (q.alive && q.app && isOpen(q) && !q.scriptDead) { const before = W.count.marked || 0; ACTIONS.mark(W, q, r); await drain(); if ((W.count.marked || 0) > before) {
        W.otherTabUsed = true; const copy = (x) => JSON.parse(JSON.stringify(x));
        if (!q.saveFailed.has("ytpod:overrides") && !p.saveFailed.has("ytpod:overrides")) { p.marksAlt = copy(p.marks); p.marks = copy(W.marks); p.w.dispatchEvent(new p.w.StorageEvent("storage", { key: "ytpod:overrides" })); } // the first tab may show the new choice at once, or after your next choice there
      } await W.advance(300); }
    W.log("YOU close the second tab"); if (q.alive) q.destroy(); if (tab.page?.alive) tab.page.destroy();
  },
  undo: (W, p) => {
    const t = p.$("#ytpod-toast"), b = t?.querySelector("button"); if (!b) return false; const text = t.textContent; W.log("YOU click Undo:", text);
    if (/Continue watching/.test(text)) { const id = p.lastCw; W.removed.delete(id); p.undoCw = { id, at: W.now }; W.tally("cwUndo"); press(p, b); }
    else if (/Watch later/.test(text)) press(p, b); else { p.touched(); press(p, b); p.undoMarks(); W.tally("markUndo"); }
  },
  // Watch later and Continue watching
  wl: async (W, p, r) => {
    let t = allTiles(p).filter((t) => t.querySelector(".ytpod-wl")); const fresh = t.filter((x) => W.now - (x.__reusedAt ?? -1e9) < 600); if (fresh.length && r.chance(0.7)) t = fresh; t = r.pick(t.slice(0, 30)); if (!t) return false;
    const b = t.querySelector(".ytpod-wl"), id = idIn(t), want = id, seq = W.reqNo; W.log("YOU click Watch later on", id, fresh.includes(t) ? "(tile just reused)" : ""); W.tally("wlClick"); if (fresh.includes(t)) W.tally("wlClickJustReused");
    const asked = b.dataset.id; p.lastEdit = null; press(p, b); p.wlWant = { id: want, asked };
    await drain(); if (p.lastEdit && p.lastEdit.id !== want) W.fail("W2", `the tile shows ${want}, the button acted on ${p.lastEdit.id}; ${W.now - (t.__reusedAt ?? 0)} ms after YouTube reused the tile`);
  },
  cwMenu: async (W, p, r) => {
    if (!homeOnScreen(p) || isOpen(p)) return false; const t = r.pick(onScreen(p, "#ytpod-cw .ytpod-cw-tile")); if (!t) return false; const id = idIn(t);
    W.log("YOU open the three-dots menu on", id); press(p, t.querySelector(".ytpod-cw-dots")); const m = p.$("#ytpod-cw-menu"); if (!m) return; const what = r.weighted([[6, "remove"], [2, "save"], [2, "leave"]]);
    if (what === "leave") return; await W.advance(r.int(50, 900)); if (!m.isConnected || !p.alive) return;
    const items = [...m.querySelectorAll("button")];
    if (what === "remove") { W.log("YOU remove", id, "from Continue watching", [...W.timers].some((x) => x.kind === "net" && x.owner === p) ? "(a request is running)" : ""); W.removed.add(id); p.lastCw = id; if (p.undoCw?.id === id) p.undoCw = null; W.tally("cwRemoved"); press(p, items.find((b) => /^Remove/.test(b.textContent))); if (r.chance(0.4)) { await W.advance(r.int(200, 4500)); if (p.alive && !p.pending) ACTIONS.undo(W, p); } }
    else { const had = W.wl.has(id); W.log("YOU choose Save to Watch later for", id, had ? "(already saved)" : ""); const was = p.lastEdit; press(p, items[0]); await drain(); if (p.lastEdit !== was && p.lastEdit?.id === id && !p.lastEdit.add) W.fail("W6", id); }
  },
  cwX: async (W, p, r) => { // the ✕ on YouTube's own tiles
    if (!homeOnScreen(p) || isOpen(p)) return false; const x = r.pick(onScreen(p, "#ytpod-cw .ytpod-cw-x")), id = x && idIn(x.parentElement); if (!id) return false;
    W.log("YOU remove", id, "with its ✕"); W.removed.add(id); p.lastCw = id; if (p.undoCw?.id === id) p.undoCw = null; W.tally("cwRemoved"); press(p, x);
  },
  tabAway: async (W, p, r) => { p.toBackground(true); await wait(W, r.pick([2000, 20000, 200000])); if (W.page === p && p.alive) p.toBackground(false); },
  // Player
  playPause: (W, p) => { if (!ACTIONS._watching(p)) return false; const P = p.player; W.log("YOU", P.playing ? "pause" : "play"); P.playing ? P.pause() : P.play(); },
  _watching: (p) => p.shown.startsWith("/watch") && p.path === p.shown && !p.pending && p.player?.media && !p.player.ad && !p.player.dying && !isOpen(p),
  seek: (W, p, r) => {
    if (!ACTIONS._watching(p)) return false; const P = p.player, segs = W.eligibleSegs(P.media), s = r.pick(segs); if (!P.playing) P.play();
    const t = !s || r.chance(0.12) ? r.int(0, P.media.dur - 5) : r.chance(0.65) ? Math.max(0, s.start - r.int(1, 30) / 10) : s.start + r.next() * (s.end - s.start) * 0.8; P.userSeek(t);
  },
  undoSkip: async (W, p, r) => {
    if (!ACTIONS._watching(p) || !p.player.lastSkip) return false; const P = p.player, { seg } = P.lastSkip, end = W.blocks(P.media).find((b) => b.uuids.includes(seg.uuid || seg.uuids[0])).end, far = P.now() - end; if (far > 29 && far < 31) return false;
    if (far > 30) { W.log("YOU press u long after a skip"); P.undoing = {}; key(p, "u"); if (P.undoing.to != null) W.fail("S6", `went back ${far.toFixed(0)} s after the skip`); P.undoing = null; P.lastSkip = null; return; }
    W.log("YOU press u to undo the skip"); W.tally("skipUndone");
    P.undoing = {}; P.lastSkip = null; key(p, "u"); const to = P.undoing.to; P.undoing = null; const block = W.blocks(P.media).find((b) => b.uuids.includes(seg.uuid)); for (const u of block.uuids) P.undone.add(u); P.undoAt = W.now; P.userIn = new Set();
    if (to == null) W.fail("S6", "nothing happened"); else if (Math.abs(to - seg.start) > 0.05 && Math.abs(to - block.start) > 0.05) W.fail("S6", `went to ${to}, the segment starts at ${seg.start}`);
  },
  speed: (W, p, r) => { if (!ACTIONS._watching(p)) return false; const P = p.player, on = P.playing; P.stopClock(); P.rate = r.pick([1, 1.5, 2]); W.log("YOU set speed", P.rate); if (on) { P.playing = true; P.baseAt = W.now; P.beat(); } P.ev("ratechange"); },
  ad: (W, p) => { if (!ACTIONS._watching(p) || !p.player.playing) return false; p.player.startAd(null, false); },
  column: async (W, p, r) => {
    if (!p.shown.startsWith("/watch") || isOpen(p) || p.pending || !p.relN || p.hash) return false; const s = p.side, before = s.scrollTop, n = r.int(1, 5);
    W.log("YOU scroll the recommended column"); if (s.scrollHeight <= s.clientHeight + 5 || before + s.clientHeight >= s.scrollHeight - 5) { p.columnScrolled(); return; }
    const box = s.getBoundingClientRect(), target = p.$("ytd-video-preview"); let moved = 0;
    for (let i = 0; i < n; i++) { const b = s.scrollTop; target.dispatchEvent(new p.w.WheelEvent("wheel", { bubbles: true, cancelable: true, composed: true, deltaY: 600, clientX: box.left + 50, clientY: Math.max(80, box.top + 60) })); moved += s.scrollTop - b; const had = p.relN; p.columnScrolled(); await W.advance(120); if (!p.alive || p.relN < had) return; }
    W.tally("columnScrolled"); if (!(moved > 0)) W.fail("H5", `${p.videosSeen || 0} videos in`);
    const at = s.scrollTop + s.clientHeight >= s.scrollHeight - 300, had = p.relN, set = p.relSeq; if (at && had < p.rel.length) { await W.advance(1200); if (p.alive && p.relSeq === set && p.relN <= had) W.fail("H7", "at the bottom"); }
  },
  // The world
  net: (W, p, r) => { if (W.env.everyday) return false; W.net = r.pick(["good", "slow", "flaky", W.env.net]); W.log("network is now", W.net); },
  full: (W, p, r) => { if (W.env.storage !== "full") return false; W.storageFull = !W.storageFull; W.log("storage full:", W.storageFull); },
};
const WEIGHTS = {
  mixed: { logo: 5, guideHome: 3, podcasts: 9, channel: 2, link: 4, search: 3, video: 8, back: 8, forward: 4, reload: 2, scrollHome: 6, chip: 3, rebuild: 1, sidebar: 2, resize: 1, tab: 4, more: 3, scrollPod: 4, refresh: 1, mark: 4, dialog: 1, otherTab: 0.5, undo: 5, wl: 5, cwMenu: 5, cwX: 3, tabAway: 1, playPause: 1, seek: 5, undoSkip: 8, speed: 1, ad: 1, column: 4, net: 2, full: 1 },
  cw: { cwX: 12, tabAway: 3, logo: 8, guideHome: 3, podcasts: 2, video: 5, back: 7, forward: 2, reload: 4, scrollHome: 3, chip: 3, rebuild: 4, undo: 14, wl: 3, cwMenu: 26, net: 5, full: 3, search: 2 },
  podcasts: { tabAway: 1, podcasts: 10, logo: 2, back: 4, forward: 3, video: 4, reload: 4, tab: 9, more: 9, scrollPod: 9, refresh: 4, mark: 14, dialog: 4, otherTab: 1.5, undo: 7, wl: 3, net: 4, search: 1 },
  home: { logo: 6, scrollHome: 18, chip: 14, rebuild: 4, video: 4, back: 6, forward: 2, podcasts: 4, link: 5, wl: 5, reload: 1, resize: 3, net: 1, sidebar: 2 },
  player: { video: 12, seek: 26, undoSkip: 34, playPause: 5, speed: 4, ad: 9, column: 12, back: 4, forward: 2, podcasts: 2, net: 2, wl: 2 },
  nav: { logo: 10, guideHome: 8, podcasts: 20, channel: 4, link: 10, search: 8, video: 12, back: 22, forward: 10, reload: 1, net: 2, tab: 1, cwMenu: 2 },
  wl: { tabAway: 2, wl: 30, chip: 14, scrollHome: 6, video: 8, back: 5, logo: 5, podcasts: 5, link: 4, undo: 7, net: 4, column: 5, search: 4, cwMenu: 4 },
};

Page.prototype.touched = function () { for (const k of ["home", "subs"]) if (this.exp.feeds[k]) this.exp.feeds[k].sinceUser = 0; };
/** Remember a choice here, and in what should still be there after a reload (unless saving was refused). */
Page.prototype.applyMarks = function (ops) {
  const set = (m, [k, id, val]) => { const old = m[k][id]; if (val === undefined) delete m[k][id]; else m[k][id] = val; return [k, id, old]; };
  this.marksAlt = null; this.lastOps = ops.map((o) => set(this.marks, o)); (this.unsaved ||= []).push(...ops);
  if (!this.saveFailed.has("ytpod:overrides")) { this.lastSaved = this.unsaved.map((o) => set(this.world.marks, o)); this.unsaved = []; }
};
Page.prototype.undoMarks = function () { if (this.lastOps) this.applyMarks(this.lastOps.slice().reverse()); };

const STOP = new Error("stopped: the page keeps growing");
async function wait(W, ms) { // checks run four times a second of pretend time
  const end = W.now + ms, step = ms > 30000 ? 1000 : 250;
  while (W.now < end) { await W.advance(Math.min(step, end - W.now)); sample(W); if (W.failKeys.has("CW1") || W.failKeys.has("N3")) throw STOP; } // it would only pile up
}
async function ready(W) { for (let i = 0; i < 60 && (!W.page.app || W.page.hard); i++) await W.advance(100); }
async function settle(W) {
  await ready(W); const net = W.net; W.net = "good"; W.coarse = true;
  for (let i = 0; i < 13; i++) { await wait(W, 2000); W.page.churn(); }
  await wait(W, 1200); settled(W); W.coarse = false; W.net = net;
}

async function runOne(seed, opts) {
  const W = new World(seed, opts), t0 = performance.now(); window.__W = W;
  try {
    W.seedStorage(); const r = W.rng("start");
    const url = opts.url || r.weighted([[60, "/"], [8, "/feed/subscriptions"], [12, "/watch?v=" + r.pick(W.playable).id], [8, "/#podcasts"], [5, "/watch?v=" + r.pick(W.playable).id + "#podcasts"]]);
    W.tab = { stack: [{ url, state: null }], ptr: 0 }; W.intent = url.includes("#") ? { pod: true } : { url }; W.page = new Page(W, W.tab);
    await drain(); if (opts.script) await opts.script(W); else {
      await wait(W, r.int(600, 5000)); const n = opts.steps || r.int(10, 26), weights = Object.entries(WEIGHTS[W.env.profile]);
      for (let i = 0; i < n; i++) {
        const a = W.rng("step" + i); W.step = i; const ms = a.weighted([[28, a.int(0, 150)], [32, a.int(150, 1200)], [26, a.int(1200, 6000)], [12, a.int(6000, 20000)], [2, a.int(60000, 200000)]]);
        if (opts.skip?.has(i)) continue;
        await ready(W); if (W.page.scriptDead) break;
        for (let tries = 0; tries < 8; tries++) { const name = a.weighted(weights.map(([k, w]) => [w, k])); if ((await ACTIONS[name](W, W.page, a)) !== false) { W.tally("did:" + name); break; } }
        await drain(); sample(W); await wait(W, W.hurry ? 400 + ms % 3000 : ms); W.hurry = false;
      }
      W.step = "end"; await settle(W);
      if (!W.page.scriptDead && !opts.noTail) {
        W.step = "home"; ACTIONS.logo(W, W.page); await settle(W); W.step = "podcasts"; ACTIONS.podcasts(W, W.page, W.rng("tail")); await settle(W);
        W.step = "reloaded"; ACTIONS.reload(W, W.page); await wait(W, 600); await settle(W);
      }
    }
    await drain(); await drain();
  } catch (e) { if (e !== STOP) W.fail("HX", `${e?.message || e} @ ${String(e?.stack || "").split("\n").slice(0, 4).join(" < ")}`); }
  const out = { seed, env: W.env, ordinary: W.ordinary, damage: W.damage, fails: W.fails, count: W.count, notes: W.notes, hash: W.h, pretendSec: Math.round((W.now - T0) / 1000), events: W.events, ms: Math.round(performance.now() - t0), trace: W.trace };
  for (const p of [...W.pages]) p.destroy(); document.body.replaceChildren(); return out;
}
