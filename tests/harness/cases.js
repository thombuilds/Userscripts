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

const CASES = [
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
  { name: "IF YouTube updates a reused tile's link before its age", env: { staged: true }, run: async (W) => { await wait(W, 5000); for (let i = 0; i < 6; i++) { await does(W, "chip"); await wait(W, 4000); } } },
  { name: "IF YouTube reuses tiles with no other page activity", env: { quiet: true, churn: false }, run: async (W) => {
    await wait(W, 5000); await does(W, "video"); await wait(W, 12000); const p = W.page; p.rel = p.rel.slice().reverse(); p.drawRelated(); await wait(W, 4000); } },
];
