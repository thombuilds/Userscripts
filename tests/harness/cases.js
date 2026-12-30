"use strict";
/* One short script per bug. A case fails while its bug is in the script and
 * passes once it's fixed. Conditions are calm except where a case says so. */
const CALM = { profile: "mixed", scriptWorld: "page", push: "data", hashMode: "keep", ytIgnoresEvent: false, native: "ok", staged: false, quiet: false, reuse: "inplace",
  churn: true, tiles: "lockup", net: "good", storage: "valid", history: "normal", emptyPages: false, stuckToken: false, dupPages: false, everyday: true };

/** Do one of the random user's actions, retrying until the page allows it. */
async function does(W, name) {
  for (let i = 0; i < 12; i++) {
    await ready(W);
    if ((await ACTIONS[name](W, W.page, W.rng("case" + name + W.now + i))) !== false) { await drain(); return; }
    await wait(W, 300);
  }
  throw new Error("case can't do: " + name);
}
const simpleTile = (W) => onScreen(W.page, "#ytpod-cw .ytpod-cw-tile")[0];
async function menuPick(W, pattern) {
  const p = W.page, t = simpleTile(W); if (!t) throw new Error("no simple tile on screen");
  const id = idIn(t); press(p, t.querySelector(".ytpod-cw-dots")); await wait(W, 200); p.lastEdit = null;
  W.log("YOU pick", String(pattern), "for", id);
  if (/Remove/.test(String(pattern))) { W.removed.add(id); p.lastCw = id; }
  press(p, p.$$("#ytpod-cw-menu button").find((b) => pattern.test(b.textContent))); await drain(); return id;
}
/** Open a video that has exactly these SponsorBlock segments. */
async function openWith(W, segs) {
  const v = W.playable[3]; v.dur = 600; v.segs = segs.map(([start, end, cat], i) => ({ start, end, cat, type: "skip", uuid: "case" + i }));
  W.watched(v.id, 0); W.intent = { url: "/watch?v=" + v.id }; W.page.navigate("/watch?v=" + v.id, { push: true });
  for (let i = 0; i < 400; i++) { const P = W.page.player; if (P?.media === v && P.ready && !P.ad && !P.dying && !W.page.pending) return; await wait(W, 50); }
  throw new Error("video never started");
}

const subsTiles = (p) => p.$$("#ytpod-page .ytpod-section:not([hidden]) .ytpod-tile");
const setOverrides = async (W, x) => { W.ls.set("ytpod:overrides", JSON.stringify(x)); await does(W, "reload"); await wait(W, 9000); };

const CASES = [
  { name: "Back to Podcasts after a long video", url: "/#podcasts", run: async (W) => {
    const p = W.page, lex = W.channels[4]; await wait(W, 8000); for (let i = 0; i < 6; i++) { await does(W, "scrollPod"); await wait(W, 3000); }
    p.$("#ytpod-page").scrollTop -= 300; const pe = p.$("#ytpod-page"), n = subsTiles(p).length, at = pe.scrollTop, first = subsTiles(p).find((t) => t.getBoundingClientRect().bottom > 56), id = idIn(first), y = first.getBoundingClientRect().top; if (at < 300) throw new Error("page too short");
    await does(W, "video"); await wait(W, 3000); if (W.page.player.media) W.page.player.media.dur = 1e5; await wait(W, 660000);
    for (let i = 1; i < 8; i++) { const v = { ...W.playable[0], id: "newupload0" + i, title: "podcast", dur: 5000, ageText: `${i} minutes ago`, ageSec: i * 60, years: 0, ch: lex, badge: false }; W.videos.push(v); W.byId.set(v.id, v); }
    await does(W, "back"); await wait(W, 15000); const now = subsTiles(p), t = now.find((x) => idIn(x) === id);
    if (!t || Math.abs(t.getBoundingClientRect().top - y) > 2) W.fail("P8", `was at ${at}, now ${pe.scrollTop}; the tile you were at moved ${t ? t.getBoundingClientRect().top - y : "away"}`);
    if (now.length !== n + 7 || idIn(now[0]) !== "newupload01") W.fail("P8", `${n} videos, then ${now.length} (7 new)`); await settle(W); } },
  { name: "Cmd-click in the sidebar with Podcasts open", url: "/#podcasts", run: async (W) => {
    const p = W.page; await wait(W, 6000); press(p, p.$('ytd-guide-entry-renderer a[href="/"]'), { metaKey: true }); await wait(W, 1000); if (!isOpen(p) || p.hash !== "#podcasts") W.fail("N6", p.url); } },
  { name: "Refresh while more is loading", url: "/#podcasts", run: async (W) => {
    const p = W.page; await wait(W, 9000); W.latency = () => 3000; const b = p.$$(".ytpod-more").find((x) => !x.hidden && !x.disabled); if (!b) throw new Error("nothing more to load"); b.click(); await wait(W, 500);
    const n = () => (W.count["req:home"] || 0) + (W.count["req:subs"] || 0), had = n(); await does(W, "refresh"); await wait(W, 30000); if (n() - had !== 2) W.fail("P9", `${n() - had} of 2 tabs fetched again`); delete W.latency; await settle(W); } },
  { name: "marking one of two channels with the same name", url: "/#podcasts", run: async (W) => {
    const [a, b] = [W.channels[5], W.channels[7]]; b.name = a.name; await setOverrides(W, {}); let p = W.page; const of = (ch) => subsTiles(p).filter((x) => W.byId.get(idIn(x)).ch === ch), n = of(b).length;
    if (!n || !of(a).length) return; press(p, of(a)[0].querySelectorAll(".ytpod-btn")[1]); await wait(W, 500); p.applyMarks([["channels", a.i, "not"]]);
    if (of(a).length || of(b).length !== n) W.fail("P3", `${of(a).length} left of the marked channel, ${of(b).length} of ${n} of the other`);
    // The same, as saved by 1.18.3: under the handle and the name.
    await setOverrides(W, { videos: {}, channels: { "@hubermanlab": "not", "huberman lab": "not" }, info: { "@hubermanlab": { name: "Huberman Lab", handle: "@hubermanlab" } } }); p = W.page; if (of(a).length || !of(b).length) W.fail("P3", "marks saved by an older version"); } },
  { name: "a script channel listed by name, then marked and cleared", url: "/#podcasts", run: async (W) => {
    const j = W.channels[2], v = W.playable.find((x) => x.dur >= 2400 && x.ch !== j); v.ch = j; for (const x of W.playable) if (x.ch === j && x !== v) x.ch = W.channels[6]; v.ageSec = 60; v.ageText = "1 minute ago"; v.years = 0;
    await setOverrides(W, { videos: {}, channels: { "digital foundry": "pod" }, info: {} }); const p = W.page, tile = () => subsTiles(p).find((x) => idIn(x) === v.id), saved = () => JSON.parse(W.ls.get("ytpod:overrides")).channels;
    if (!tile() || saved()["@pretendfoundry"] !== "pod" || saved()["digital foundry"]) return W.fail("P3", "old mark by name: " + JSON.stringify(saved()));
    press(p, tile().querySelectorAll(".ytpod-btn")[0]); await wait(W, 300); if (!tile() || saved()["@pretendfoundry"] !== "none") W.fail("P3", "cleared: " + JSON.stringify(saved()));
    press(p, p.$$(".ytpod-head-actions button")[0]); if (p.$$(".ytpod-dialog li").some((x) => /digital foundry|pretendfoundry/i.test(x.textContent))) W.fail("P3", "still in the list"); key(p, "Escape");
    press(p, tile().querySelectorAll(".ytpod-btn")[1]); await wait(W, 300); if (tile() || saved()["@pretendfoundry"] !== "not") W.fail("P3", "marked: " + JSON.stringify(saved())); } },
  { name: "Watch later list while watching for half an hour", run: async (W) => {
    await wait(W, 4000); await openWith(W, []); const p = W.page, n = () => W.count["req:wl"] || 0, had = n(); p.player.media.dur = 1e5; await wait(W, 1800000); if (n() - had > 2) W.fail("W7", `${n() - had} times in 30 min`);
    p.toBackground(true); await wait(W, 1200000); const away = n(); p.toBackground(false); await wait(W, 3000); if (n() - away !== 1) W.fail("W7", `${n() - away} times on coming back to the tab`); if (away - n() > 1) W.fail("W7", "in a background tab"); } },
  { name: "Watch later button on a mix", run: async (W) => {
    await wait(W, 6000); const p = W.page, mix = W.videos.find((v) => v.kind === "mix"), t = p.$$("ytd-rich-item-renderer").find((x) => W.byId.get(idIn(x))?.kind === "video" && p.visible(x) && !x.closest("#ytpod-cw")); p.fillItem(t, mix, "lockup"); await settle(W);
    if (idIn(t) !== mix.id) throw new Error("tile changed"); if (t.querySelector(".ytpod-wl")) W.fail("W3", "a mix has one"); } },
  { name: "removing a video with the ✕ on YouTube's own tile", run: async (W) => {
    await wait(W, 9000); const p = W.page, id = idIn(rowTiles(p)[1]); W.removed.add(id); p.lastCw = id; press(p, rowTiles(p)[1].querySelector(".ytpod-cw-x")); await wait(W, 3000); if (rowTiles(p).some((t) => idIn(t) === id)) W.fail("CW13", id);
    if (!rowTiles(p)[0].querySelector("ytd-rich-item-renderer")) W.fail("CW14", "after removing"); await does(W, "undo"); await settle(W); if (!rowTiles(p).some((t) => idIn(t) === id)) W.fail("CW7", id); } },
  { name: "quality after an ad before the video", run: async (W) => { await wait(W, 4000); W.forceAd = true; await openWith(W, []); W.forceAd = false; await wait(W, 3000); if (W.page.player.quality !== "hd1440") W.fail("Q1", W.page.player.quality); } },
  { name: "sponsor straight after an ad", env: { quiet: true, churn: false }, expects: ["W1"], run: async (W) => {
    await wait(W, 4000); await openWith(W, []); await wait(W, 9000); const v = W.playable[6]; v.dur = 600; v.segs = [{ start: 3, end: 60, cat: "sponsor", type: "skip", uuid: "ad" }]; W.watched(v.id, 0); W.forceAd = W.lateAdEnd = true;
    W.intent = { url: "/watch?v=" + v.id }; W.page.navigate("/watch?v=" + v.id, { push: true }); await wait(W, 40000); if (!W.count.sponsorSkip) W.fail("S3", "not skipped"); } },
  { name: "Home opened in a background tab", run: async (W) => {
    W.openInBackground = true; await does(W, "reload"); await wait(W, 30000); W.openInBackground = false; const p = W.page; p.toBackground(false); await wait(W, 5000);
    if (!rowTiles(p).length || rowTiles(p).some((t) => !t.querySelector("ytd-rich-item-renderer"))) W.fail("CW14", rowTiles(p).length + " tiles"); await settle(W); } },
  { name: "Home when the Continue watching code breaks", patch: ["function drawContinueWatching() {", "function drawContinueWatching() { null.x;"], expects: ["X2", "CW5"], run: async (W) => { await wait(W, 12000); } },
  { name: "Back to Podcasts when the sidebar code breaks", env: { hashMode: "drop" }, patch: ["function ensureGuideEntries() {", "function ensureGuideEntries() { if (document.documentElement.dataset.broken) null.x;"], expects: ["X2"], run: async (W) => {
    await wait(W, 4000); await does(W, "podcasts"); await wait(W, 3000); await does(W, "search"); await wait(W, 6000); W.page.d.documentElement.dataset.broken = "1"; await does(W, "back"); await settle(W); } },
  { name: "History asked for at once on Home", run: async (W) => { if (!W.count["req:history"]) W.fail("CW10", "not asked for at the start"); await settle(W); } },
  { name: "tiles that arrived while their page was hidden", env: { quiet: true, churn: false }, expects: ["W1"], run: async (W) => {
    await wait(W, 6000); const p = W.page; await openWith(W, []); await wait(W, 3000); p.moreGrid("home"); await wait(W, 3000); const n = p.$$("ytd-rich-item-renderer .ytpod-wl").length; p.shownAt = W.now;
    W.intent = { url: "/" }; p.r.chance = () => true; p.navMs = 0; p.traverse(-1); for (let i = 0; i < 40 && (p.pending || p.shown !== "/"); i++) await wait(W, 50); delete p.r.chance; await wait(W, 700); for (const t of allTiles(p)) if (W.byId.get(idIn(t)).kind === "video" && !t.querySelector(".ytpod-wl")) W.fail("W3", "no button on " + idIn(t)); checkTiles(W, p, p.grid("home"), 0); } },
  { name: "short clip with a podcast title", url: "/#podcasts", run: async (W) => {
    const [a, b] = W.playable.filter((v) => v.ch.i > 3); Object.assign(a, { title: "podcast clip", dur: 120, badge: false, ageSec: 60, ageText: "1 minute ago", years: 0 }); Object.assign(b, { title: "podcast", dur: 600, badge: false, ageSec: 60, ageText: "1 minute ago", years: 0 });
    await does(W, "reload"); await wait(W, 9000); const ids = subsTiles(W.page).map(idIn); if (ids.includes(a.id) || !ids.includes(b.id)) W.fail("P2", `clip ${ids.includes(a.id)}, 10 minutes ${ids.includes(b.id)}`); } },
  { name: "channel link on a podcast, then Back", url: "/#podcasts", run: async (W) => {
    const p = W.page; await wait(W, 8000); await does(W, "channel"); const url = W.intent.url; await wait(W, 5000); if (W.count.hardNav || p.path !== url || isOpen(p)) W.fail("N2", `${p.url}, ${W.count.hardNav || 0} full page loads`); await does(W, "back"); await settle(W); } },
  { name: "a leftover Shorts link", expects: ["H1"], run: async (W) => {
    await wait(W, 6000); const p = W.page, id = W.playable[2].id, a = p.mk("a", { href: "/shorts/" + id }, "x"); p.app.append(a); W.intent = { url: "/watch?v=" + id }; press(p, a); await wait(W, 5000); if (W.count.hardNav || p.path !== W.intent.url) W.fail("N2", `${p.url}, ${W.count.hardNav || 0} full page loads`); a.remove(); } },
  { name: "sharp thumbnail, or the small one if there's none", url: "/#podcasts", run: async (W) => {
    await wait(W, 8000); const p = W.page, shot = (t) => t.querySelector(".ytpod-thumb img"), ts = subsTiles(p), say = (img, type, w) => { Object.defineProperty(img, "naturalWidth", { value: w, configurable: true }); img.dispatchEvent(new p.w.Event(type)); };
    if (ts.length < 3) throw new Error("too few tiles"); const small = (img) => /\/mqdefault\.jpg$/.test(img.src), big = (img) => img.src.endsWith("/hq720.jpg"), reset = (img) => { img.src = img.src.replace("mqdefault", "hq720"); };
    const [a, b, c] = ts.map(shot); for (const x of [a, b, c]) { if (!big(x) && !small(x)) W.fail("P10", x.src); reset(x); }
    say(a, "load", 1280); if (!big(a)) W.fail("P10", "a sharp one was replaced"); say(b, "load", 120); if (!small(b)) W.fail("P10", "placeholder kept"); say(c, "error", 0); if (!small(c)) W.fail("P10", "broken one kept");
    const was = c.src; say(c, "error", 0); if (c.src !== was) W.fail("P10", "tried again"); } },
  { name: "u pressed long after a skip", run: async (W) => {
    await wait(W, 4000); await openWith(W, [[5, 20, "sponsor"], [100, 120, "sponsor"]]); await wait(W, 60000); const P = W.page.player; if (!P.lastSkip) throw new Error("no skip"); await ACTIONS.undoSkip(W, W.page); if (P.now() < 60) W.fail("S6", "thrown back");
    P.userSeek(98); await wait(W, 6000); await does(W, "undoSkip"); if (!W.count.skipUndone || P.now() > 105) W.fail("S6", "no undo just after a skip"); await wait(W, 4000); } },
  { name: "Home refilled behind the Podcasts page", env: { quiet: true, churn: false }, run: async (W) => {
    await wait(W, 6000); const p = W.page; await does(W, "podcasts"); await wait(W, 5000); const ts = [...p.grid("home").children].filter((t) => W.byId.get(idIn(t))?.kind === "video" && t.querySelector(".ytpod-wl")), vids = W.videos.filter((v) => v.kind === "video" && !v.years).slice(-ts.length);
    if (ts.length < 5) throw new Error("no tiles with buttons"); ts.forEach((t, i) => p.fillItem(t, vids[i % vids.length], "lockup")); await wait(W, 3000); press(p, p.$('ytd-guide-entry-renderer a[href="/"]')); await wait(W, 40); if (isOpen(p)) throw new Error("still open");
    const bad = ts.filter((t) => t.querySelector(".ytpod-wl").dataset.id !== idIn(t)); if (bad.length) W.fail("W1", `${bad.length} of ${ts.length} buttons, 40 ms after closing Podcasts`); } },
  { name: "Podcasts clicked while another page is still loading", run: async (W) => {
    await wait(W, 6000); W.navMs = 1500; await does(W, "video"); await wait(W, 200); await does(W, "podcasts"); await settle(W); } },
  { name: "channels marked in two browser tabs", url: "/#podcasts", run: async (W) => {
    await wait(W, 8000); await does(W, "otherTab"); await wait(W, 1000); await does(W, "mark"); await wait(W, 500); await does(W, "reload"); await wait(W, 800); await settle(W); } },
  { name: "Watch later clicked just after YouTube reuses the tile", run: async (W) => {
    await wait(W, 6000); const p = W.page; p.loadGrid("home", true); await drain();
    const t = allTiles(p).find((x) => x.querySelector(".ytpod-wl") && W.now - (x.__reusedAt ?? -1e9) < 300); if (!t) throw new Error("no reused tile");
    p.lastEdit = null; press(p, t.querySelector(".ytpod-wl")); await drain();
    if (p.lastEdit?.id !== idIn(t)) W.fail("W2", `the tile shows ${idIn(t)}, but ${p.lastEdit?.id} was sent`); } },
  { name: "searching within 4 s of going Back to Podcasts", run: async (W) => {
    await wait(W, 4000); await does(W, "podcasts"); await wait(W, 3000); await does(W, "search"); await wait(W, 6000);
    W.page.navigate = ((old) => function (url, o) { return o.push ? old.call(this, url, o) : undefined; })(Page.prototype.navigate); // YouTube does nothing on Back
    await does(W, "back"); await wait(W, 1300); delete W.page.navigate; await does(W, "search"); await settle(W); } },
  { name: "Back to Podcasts when YouTube takes over 4 s and drops the #", env: { hashMode: "drop" }, run: async (W) => {
    await wait(W, 4000); await does(W, "podcasts"); await wait(W, 3000); await does(W, "search"); await wait(W, 6000); W.navMs = 5000; await does(W, "back"); await settle(W); } },
  { name: "undoing a skip where two segments overlap", run: async (W) => {
    await wait(W, 4000); await openWith(W, [[20, 40, "sponsor"], [30, 50, "selfpromo"]]); await wait(W, 3000); W.page.player.userSeek(18); await wait(W, 4000); await does(W, "undoSkip"); await wait(W, 4000); } },
  { name: "moving into a segment before SponsorBlock has answered", run: async (W) => {
    await wait(W, 4000); W.sbMs = 3000; await openWith(W, [[20, 60, "sponsor"]]); await wait(W, 1200); W.page.player.userSeek(25); await wait(W, 4000); } },
  { name: "moving into a segment just as the playback clock ticks", run: async (W) => {
    await wait(W, 4000); await openWith(W, [[100, 140, "sponsor"]]); await wait(W, 4000); const P = W.page.player; P.userSeek(110); P.ev("timeupdate"); await wait(W, 4000); } },
  { name: "leaving for a video that has a sponsor at the start", env: { scriptWorld: "content", push: "start" }, run: async (W) => {
    await wait(W, 4000); await openWith(W, []); await wait(W, 3000); const v = W.playable[6]; v.dur = 600; v.segs = [{ start: 0, end: 60, cat: "sponsor", type: "skip", uuid: "next" }];
    W.navMs = 4000; W.watched(v.id, 0); W.intent = { url: "/watch?v=" + v.id }; W.page.navigate("/watch?v=" + v.id, { push: true }); await wait(W, 12000); } },
  { name: "Watch later saved, but YouTube's answer got lost", run: async (W) => {
    await wait(W, 8000); W.loseEdit = true; await does(W, "wl"); await wait(W, 20000); await settle(W); } },
  { name: "Save to Watch later on a video that's already saved", env: { native: "broken" }, run: async (W) => {
    for (const x of W.history) W.wl.add(x.id); await wait(W, 9000); const id = await menuPick(W, /^Save/); await wait(W, 2500); if (!W.wl.has(id)) W.fail("W6", id); } },
  { name: "removing a video while storage is full", env: { native: "broken", storage: "full" }, run: async (W) => {
    await wait(W, 9000); await menuPick(W, /^Remove/); await wait(W, 1000); await does(W, "link"); await wait(W, 66000); await does(W, "logo"); await settle(W); } },
  { name: "three-dots menu open when you swipe Back", url: "/feed/subscriptions", env: { native: "broken" }, run: async (W) => {
    await wait(W, 4000); await does(W, "logo"); await wait(W, 9000); press(W.page, simpleTile(W).querySelector(".ytpod-cw-dots")); await wait(W, 300); await does(W, "back"); await wait(W, 4000); } },
  { name: "saved list from older settings (9 videos, one twice)", env: { storage: "outdated", net: "slow" }, run: async (W) => { await wait(W, 20000); } },
  { name: "damaged saved list while History is failing", env: { storage: "damaged", damageKey: "cw", damageVal: "[null]", net: "down" }, run: async (W) => { await wait(W, 12000); } },
  { name: "damaged list of removed videos", env: { storage: "damaged", damageKey: "cwHidden", damageVal: "{}", native: "broken" }, run: async (W) => { await wait(W, 9000); await settle(W); } },
  { name: "damaged podcast choices (null)", env: { storage: "damaged", damageKey: "overrides", damageVal: "null" }, run: async (W) => { await wait(W, 3000); } },
  { name: "damaged podcast choices ([])", url: "/#podcasts", env: { storage: "damaged", damageKey: "overrides", damageVal: "[]" }, run: async (W) => {
    await wait(W, 8000); await does(W, "mark"); await wait(W, 500); await does(W, "reload"); await wait(W, 800); await settle(W); } },
  { name: "damaged preferences (null)", env: { storage: "damaged", damageKey: "prefs", damageVal: "null" }, run: async (W) => { await wait(W, 3000); } },
  { name: "a reused tile's link changes before its age", env: { staged: true }, run: async (W) => { await wait(W, 5000); for (let i = 0; i < 6; i++) { await does(W, "chip"); await wait(W, 4000); } } },
  { name: "a tile reused before the script first saw it, link before age", env: { staged: true }, run: async (W) => {
    await wait(W, 6000); const p = W.page, vids = (old) => W.videos.filter((v) => v.kind === "video" && (old ? v.years >= 2 : !v.years)), [olds, news] = [vids(true), vids(false)], c = p.grid("home"), at = c.children.length;
    for (let i = 0; i < 8; i++) p.place(c, at + i, olds[i % olds.length]); await wait(W, 10); for (let i = 0; i < 8; i++) p.fillItem(c.children[at + i], news[i % news.length], "lockup"); await wait(W, 6000); } },
  { name: "thumbnails set to lazy before their address", url: "/#podcasts", run: async (W) => {
    await wait(W, 8000); const imgs = W.page.$$("#ytpod-page .ytpod-thumb img"); if (!imgs.length) throw new Error("no thumbnails"); // Safari ignores lazy after src
    for (const img of imgs) { const names = [...img.attributes].map((a) => a.name); if (img.getAttribute("loading") !== "lazy" || names.indexOf("loading") > names.indexOf("src")) return W.fail("P11", names.join(" ")); } } },
  { name: "Home shows as soon as the row's tiles have drawn", run: async (W) => {
    let drawn = 0; for (let i = 0; i < 600; i++) {
      const p = W.page, c = p?.app && p.grid("home"), row = c && [...p.$$("#ytpod-cw > .ytpod-grid:not(.ytpod-cw-stage) > *")];
      if (row?.length && c.children.length) { if (!drawn && row.every(idIn)) drawn = W.now; if (p.visible(c)) { if (drawn && W.now - drawn > 60) W.fail("CW15", `${W.now - drawn} ms later`); return; } }
      await wait(W, 10); }
    W.fail("CW8", "never shown"); } },
  { name: "small thumbnails beside the video from the first paint", run: async (W) => {
    await wait(W, 4000); await openWith(W, []); const p = W.page, box = p.mk("div", { class: "ytLockupViewModelContentImage" }), side = p.$("#secondary"); if (!side.closest("ytd-watch-flexy")) throw new Error("no watch page");
    side.append(p.mk("div", { class: "ytLockupViewModelHorizontal" }, box)); const w = p.w.getComputedStyle(box).width; if (w !== "200px") W.fail("H8", w); box.parentElement.remove(); } },
  { name: "IF YouTube reuses tiles with no other page activity", env: { quiet: true, churn: false }, run: async (W) => {
    await wait(W, 5000); await does(W, "video"); await wait(W, 12000); const p = W.page; p.rel = p.rel.slice().reverse(); p.drawRelated(); await wait(W, 4000); } },
];
