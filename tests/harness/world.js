"use strict";
/* The pretend world around the page: numbered randomness, a controllable
 * clock, YouTube's servers, and this browser's storage. Nothing here touches
 * the real network, the real clock or real storage. */

// ---------- numbered randomness: the same run number always gives the same run ----------
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
class Rng {
  constructor(seed) { this.a = typeof seed === "number" ? (seed ^ 0x9e3779b9) >>> 0 : hashStr(String(seed)); for (let i = 0; i < 4; i++) this.next(); }
  next() { this.a = (this.a + 0x6d2b79f5) >>> 0; let t = this.a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  int(a, b) { return a + Math.floor(this.next() * (b - a + 1)); }
  chance(p) { return this.next() < p; }
  pick(list) { return list[Math.floor(this.next() * list.length)]; }
  weighted(pairs) { let sum = 0; for (const [w] of pairs) sum += w; let x = this.next() * sum; for (const [w, v] of pairs) if ((x -= w) < 0) return v; return pairs[pairs.length - 1][1]; }
  shuffle(list) { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = this.int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; }
}

// ---------- lets every pending promise finish before the clock moves on ----------
const drain = (() => {
  const ch = new MessageChannel(); let done = null;
  ch.port1.onmessage = () => { const d = done; done = null; d(); };
  return () => new Promise((r) => { done = r; ch.port2.postMessage(0); });
})();

// ---------- SHA-1 / SHA-256, synchronous, so hashing can't add real-time randomness ----------
function shaPad(bytes) { const n = bytes.length, len = ((n + 8) >> 6 << 6) + 64, b = new Uint8Array(len); b.set(bytes); b[n] = 0x80; new DataView(b.buffer).setUint32(len - 4, n * 8); return new DataView(b.buffer); }
const SHA256_K = (() => { const k = []; for (let n = 2; k.length < 64; n++) { let p = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { p = false; break; } if (p) k.push(Math.floor((Math.cbrt(n) % 1) * 4294967296) | 0); } return k; })();
const SHA256_H = [2, 3, 5, 7, 11, 13, 17, 19].map((p) => Math.floor((Math.sqrt(p) % 1) * 4294967296) | 0);
function sha256(bytes) {
  const v = shaPad(bytes), H = SHA256_H.slice(), w = new Int32Array(64), rr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < v.byteLength; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = v.getInt32(o + i * 4);
    for (let i = 16; i < 64; i++) { const a = w[i - 15], b = w[i - 2]; w[i] = (w[i - 16] + (rr(a, 7) ^ rr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rr(b, 17) ^ rr(b, 19) ^ (b >>> 10))) | 0; }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) | 0;
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((x, i) => { H[i] = (H[i] + x) | 0; });
  }
  const out = new Uint8Array(32), dv = new DataView(out.buffer); H.forEach((x, i) => dv.setInt32(i * 4, x)); return out;
}
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");

// ---------- the world ----------
const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const CHANNELS = [
  { name: "MrBeast", handle: "@MrBeast", script: "not" }, { name: "Johnny Harris", handle: "@johnnyharris", script: "not" },
  { name: "Digital Foundry", handle: "@pretendfoundry", script: "not" }, { name: "Vox", handle: "@Vox", script: "not" },
  { name: "Lex Fridman", handle: "@lexfridman" }, { name: "Huberman Lab", handle: "@hubermanlab" },
  { name: "Cooking Corner", handle: "@cookingcorner" }, { name: "Vilnius Vlogs", handle: "@vilniusvlogs" },
  { name: "Žalias Miškas", handle: "@%C5%BDaliasMi%C5%A1kas" }, { name: "Deep Talks", handle: "@deeptalks" },
  { name: "Bike Repair & Co", handle: "@bikerepairco" }, { name: "Space Stuff", handle: "@spacestuff" },
];
const WORDS = "river stone quick garden bridge summer engine paper silver winter market signal copper forest window planet".split(" ");

class World {
  constructor(seed, opts = {}) {
    this.seed = seed; this.opts = opts;
    this.now = T0; this.seq = 0; this.timers = []; this.trace = []; this.fails = []; this.failKeys = new Set(); this.count = {}; this.notes = {};
    const r = this.r = this.rng("setup");
    this.env = Object.assign(this.makeEnv(r), opts.env || {});
    this.net = this.env.net; this.reqNo = 0;
    this.storageFull = false;
    this.ls = new Map();
    this.page = null; this.pages = new Set(); this.docSeq = 0;
    this.stack = []; this.ptr = -1; // this tab's back/forward list
    this.marks = { videos: {}, channels: {} }; this.removed = new Set(); this.otherTabUsed = false;
    this.makeCatalog(this.rng("catalog"));
    this.feeds = new Map(); this.sessions = 0;
  }
  rng(name) { return new Rng(this.seed + "|" + name); }
  log(...a) { if (this.opts.trace) this.trace.push(`${((this.now - T0) / 1000).toFixed(2).padStart(8)}  ${a.join(" ")}`); this.h = hashStr((this.h || 0) + a.join("|") + this.now); }
  tally(k, n = 1) { this.count[k] = (this.count[k] || 0) + n; }
  note(k) { this.notes[k] = (this.notes[k] || 0) + 1; }
  fail(code, detail) {
    this.log("FAIL", code, detail || "");
    if (this.failKeys.has(code)) return;
    this.failKeys.add(code); this.fails.push({ code, detail: String(detail || "").slice(0, 400), t: Math.round((this.now - T0) / 10) / 100, step: this.step });
  }

  makeEnv(r) {
    const env = {
      profile: r.weighted([[22, "mixed"], [18, "cw"], [18, "podcasts"], [12, "home"], [14, "player"], [10, "nav"], [10, "wl"]]),
      scriptWorld: r.chance(0.82) ? "page" : "content",
      push: r.chance(0.7) ? "data" : "start", // when YouTube changes the address: once the data is there, or on the click
      hashMode: r.weighted([[4, "ignore"], [3, "keep"], [3, "drop"]]), // what YouTube does on Back to "#podcasts"
      ytIgnoresEvent: r.chance(0.04),
      native: r.weighted([[60, "ok"], [20, "slow"], [15, "broken"], [5, "throws"]]), // YouTube's own tiles in our row
      staged: r.chance(0.2), // YouTube updates a reused tile's link and text at different moments
      reuse: r.chance(0.65) ? "inplace" : "rebuild",
      churn: r.chance(0.85),
      tiles: r.chance(0.8) ? "lockup" : "classic",
      net: r.weighted([[50, "good"], [22, "slow"], [28, "flaky"]]),
      storage: r.weighted([[52, "clean"], [22, "valid"], [8, "outdated"], [11, "damaged"], [7, "full"]]),
      htmlVariant: r.int(0, 2), history: r.weighted([[70, "normal"], [12, "few"], [10, "empty"], [8, "allwatched"]]),
      emptyPages: r.chance(0.12), stuckToken: r.chance(0.06), dupPages: r.chance(0.3),
      cachedHome: r.chance(0.6), lateBody: r.chance(0.5),
      quiet: r.chance(0.08), // YouTube redraws reused tiles with no other page activity at all
    };
    // Four runs in ten are everyday conditions: nothing damaged, nothing failing.
    if (r.chance(0.4)) Object.assign(env, { scriptWorld: "page", ytIgnoresEvent: false, native: "ok", staged: false, quiet: false, net: r.chance(0.8) ? "good" : "slow", storage: r.chance(0.8) ? "valid" : "clean", stuckToken: false, emptyPages: false, everyday: true });
    else if (env.profile === "cw" && r.chance(0.5)) env.native = "broken"; // our own tiles, which have the Remove menu
    return env;
  }
  /** An everyday situation: nothing damaged, nothing failing, YouTube behaving normally. */
  get ordinary() {
    const e = this.env;
    return e.scriptWorld === "page" && !e.ytIgnoresEvent && e.native === "ok" && !e.staged && !e.quiet && e.net !== "flaky" && !this.wasFlaky &&
      ["clean", "valid"].includes(e.storage) && !this.everFull && !e.stuckToken && !e.emptyPages;
  }

  // ---- clock ----
  addTimer(owner, ms, fn, kind) { const t = { id: ++this.seq, at: this.now + Math.max(0, Number(ms) || 0), owner, fn, kind }; this.timers.push(t); return t.id; }
  clearTimer(id) { const i = this.timers.findIndex((t) => t.id === id); if (i >= 0) this.timers.splice(i, 1); }
  async advance(ms) {
    const end = this.now + ms;
    for (;;) {
      let best = null;
      for (const t of this.timers) if (t.at <= end && (!best || t.at < best.at || (t.at === best.at && t.id < best.id))) best = t;
      if (!best) break;
      this.timers.splice(this.timers.indexOf(best), 1);
      if (best.owner && best.owner.dead) continue;
      this.now = Math.max(this.now, best.at);
      if (++this.events > 25000) throw new Error("run never settles (over 25,000 events; a normal run has about 1,000)");
      try { best.fn(); } catch (e) {
        if (best.kind === "script") this.crash(e); else throw e;
      }
      await drain();
    }
    this.now = end;
  }
  events = 0;
  crash(e) { this.fail("X1", `script error: ${e?.name || ""} ${e?.message || e} @ ${String(e?.stack || "").split("\n").slice(0, 3).join(" < ")}`); }

  // ---- videos ----
  makeCatalog(r) {
    this.channels = CHANNELS.map((c, i) => ({ ...c, i, handle: c.handle.replace("%C5%BD", "Ž").replace("%C5%A1", "š"), url: "/" + c.handle }));
    this.videos = []; this.byId = new Map();
    const ABC = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
    const add = (kind) => {
      let id; do { id = Array.from({ length: 11 }, () => r.pick(ABC)).join(""); } while (this.byId.has(id));
      const ch = r.pick(this.channels), words = r.shuffle(WORDS).slice(0, r.int(2, 5)).join(" ");
      const kw = r.chance(0.12);
      const title = kw ? r.pick([`${words} podcast`, `Episode ${r.int(1, 99)}: ${words}`, `${words} Ep. ${r.int(1, 99)}`, `${words} #${r.int(1, 999)}`]) : words;
      const dur = r.chance(0.06) ? r.pick([2399, 2400, 2401]) : r.chance(0.4) ? r.int(2400, 14000) : r.int(61, 2390);
      const [unit, max] = r.weighted([[10, ["hour", 23]], [25, ["day", 6]], [20, ["week", 4]], [25, ["month", 11]], [20, ["year", 9]]]);
      const n = r.int(1, max);
      const short = { hour: "h", day: "d", week: "w", month: "mo", year: "y" }[unit];
      const ageText = (r.chance(0.1) ? "Streamed " : "") + (r.chance(0.6) ? `${n} ${unit}${n > 1 ? "s" : ""} ago` : `${n}${short} ago`);
      const v = { id, kind, title, kw, ch, dur, ageText, ageSec: n * { hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 }[unit], years: unit === "year" ? n : 0, badge: r.chance(0.03), views: `${r.int(1, 999)}K views` };
      if (kind === "upcoming" || kind === "mix") { v.ageText = ""; v.years = 0; }
      if (kind === "upcoming") v.title = "Live podcast tomorrow"; // would count as a podcast by its title
      if (kind === "live") { v.ageText = ""; v.years = 0; v.ageSec = null; }
      this.videos.push(v); this.byId.set(id, v); return v;
    };
    for (let i = 0; i < 110; i++) add("video");
    for (let i = 0; i < 6; i++) add("live");
    for (let i = 0; i < 14; i++) add("short");
    for (let i = 0; i < 4; i++) add("upcoming");
    for (let i = 0; i < 4; i++) add("mix");
    const vids = this.videos.filter((v) => v.kind === "video");
    // SponsorBlock: segments per video, some overlapping or back to back.
    const CATS = ["sponsor", "selfpromo", "interaction", "intro", "filler"];
    for (const v of vids) {
      v.segs = []; if (!r.chance(0.8)) continue;
      const D = Math.min(v.dur, 900); let t = r.chance(0.2) ? 0 : r.chance(0.3) ? r.int(1, 6) : r.int(5, 30), n = r.int(1, 4);
      while (n-- && t < D - 12) {
        const len = r.chance(0.06) ? 0.3 : r.int(4, 25) + r.int(0, 9) / 10, end = Math.min(v.dur, t + len);
        v.segs.push({ start: t, end, cat: r.weighted([[6, CATS[0]], [3, CATS[1]], [3, CATS[2]], [1, CATS[3]], [1, CATS[4]]]), type: r.chance(0.92) ? "skip" : "mute", uuid: `u${v.id}${v.segs.length}` });
        const how = r.next();
        t = how < 0.12 ? t + len / 2 : how < 0.24 ? end : end + r.int(6, 60);
      }
    }
    // What the server knows about you.
    const hist = r.shuffle([...vids, ...this.videos.filter((v) => v.kind === "live").slice(0, 5)]);
    const size = { normal: 24, few: r.int(1, 3), empty: 0, allwatched: 15 }[this.env.history];
    this.history = hist.slice(0, size).map((v) => ({ id: v.id, progress: this.env.history === "allwatched" ? r.pick([100, 99, 96]) : r.chance(0.3) ? r.pick([0, 1, 2, 95, 96, 100]) : r.int(3, 94) }));
    this.wl = new Set(r.shuffle(vids).slice(0, r.int(0, 45)).map((v) => v.id));
    this.playable = vids;
  }
  progressOf(id) { return this.history.find((x) => x.id === id)?.progress || 0; }
  watched(id, progress) { // the server moves a video to the top of History as you watch
    const i = this.history.findIndex((x) => x.id === id); if (i >= 0) this.history.splice(i, 1);
    this.history.unshift({ id, progress: Math.max(0, Math.min(100, Math.round(progress))) });
  }
  /** Overlapping segments joined into one: skipping each, or all of them in one go, is equally right. */
  blocks(v) {
    const out = [];
    for (const s of this.eligibleSegs(v).slice().sort((a, b) => a.start - b.start)) { const l = out[out.length - 1]; if (l && s.start < l.end) { l.end = Math.max(l.end, s.end); l.uuids.push(s.uuid); } else out.push({ start: s.start, end: s.end, uuid: s.uuid, uuids: [s.uuid] }); }
    return out;
  }
  eligibleSegs(v) { return (v?.segs || []).filter((s) => s.type === "skip" && ["sponsor", "selfpromo", "interaction"].includes(s.cat) && s.end - s.start >= 0.5); }

  // ---- what's right (written from the CONFIG comments, not from the script's code) ----
  isPodcast(v, marks) {
    if (v.years >= 1) return false; // podcastsHideOlderThanYears: also on channels you marked
    const m = marks.videos[v.id] || marks.channels[v.ch.i];
    if (m === "pod") return true; if (m === "not") return false;
    if (m !== "none" && v.ch.script === "not") return false;
    return v.badge || (v.kind !== "live" && v.dur >= 2400) || (v.kw && (v.kind === "live" || v.dur >= 600));
  }
  continueWatching(snapshot, removed) {
    const seen = new Set();
    return snapshot.filter((x) => { const v = this.byId.get(x.id); if (seen.has(x.id) || v.kind !== "video") return false; seen.add(x.id); return x.progress >= 2 && x.progress <= 95 && !removed.has(x.id); }).slice(0, 5).map((x) => x.id);
  }

  // ---- YouTube's JSON ----
  lockup(v, progress) {
    const overlays = [{ thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text: v.kind === "live" ? "LIVE" : clock(v.dur) } }] } },
      { thumbnailHoverOverlayToggleActionsViewModel: { buttons: [{ toggleButtonViewModel: { title: "Watch later" } }] } }];
    if (progress) overlays.push({ thumbnailOverlayProgressBarViewModel: { startPercent: progress } });
    const rows = [{ metadataParts: [{ text: { content: v.ch.name, commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: "UC" + v.ch.i, canonicalBaseUrl: v.ch.url } } } }] } }] },
      { metadataParts: [{ text: { content: v.kind === "live" ? "1.2K watching" : v.views } }, ...(v.ageText ? [{ text: { content: v.ageText } }] : [])] }];
    if (v.kind === "upcoming") { overlays[0].thumbnailOverlayBadgeViewModel.thumbnailBadges[0].thumbnailBadgeViewModel.text = "Upcoming"; rows[1].metadataParts = [{ text: { content: "Scheduled for 12/25/26, 6:00 PM" } }]; }
    if (v.badge) rows.push({ badges: [{ badgeViewModel: { badgeText: "Podcast" } }] });
    return { lockupViewModel: { contentId: v.id, contentType: v.kind === "mix" ? "LOCKUP_CONTENT_TYPE_PLAYLIST" : "LOCKUP_CONTENT_TYPE_VIDEO",
      contentImage: { thumbnailViewModel: { image: { sources: [{ url: "x" }] }, overlays } },
      metadata: { lockupMetadataViewModel: { title: { content: v.title }, metadata: { contentMetadataViewModel: { metadataRows: rows } } } } } };
  }
  renderer(v, progress) {
    const r = { videoId: v.id, title: { runs: [{ text: v.title }] }, shortViewCountText: { simpleText: v.views },
      ownerText: { runs: [{ text: v.ch.name, navigationEndpoint: { browseEndpoint: { browseId: "UC" + v.ch.i, canonicalBaseUrl: v.ch.url } } }] },
      thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: v.kind === "live" ? { style: "LIVE", text: { simpleText: "LIVE" } } : { style: "DEFAULT", text: { simpleText: clock(v.dur) } } },
        { thumbnailOverlayToggleButtonRenderer: { isToggled: false } }] };
    if (v.ageText) r.publishedTimeText = { simpleText: v.ageText };
    if (v.kind !== "live") r.lengthText = { simpleText: clock(v.dur) };
    if (v.kind === "upcoming") r.upcomingEventData = { startTime: "1" };
    if (v.badge) r.badges = [{ metadataBadgeRenderer: { label: "Podcast" } }];
    if (progress) r.thumbnailOverlays.push({ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: progress } });
    return { videoRenderer: r };
  }
  entry(v, progress, style) {
    if (v.kind === "short") return { shortsLockupViewModel: { entityId: v.id, onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: v.id } } } } };
    if (v.kind === "upcoming") return style === "classic" ? this.renderer(v, 0) : this.lockup(v, 0);
    if (v.kind === "mix") return this.lockup(v, 0);
    return style === "classic" ? this.renderer(v, progress) : this.lockup(v, progress);
  }
  /** One visit's worth of a feed: pages of videos, each ending in a "next page" token. */
  openFeed(kind) {
    const s = ++this.sessions, r = this.rng(`feed${kind}${s}`);
    let list = r.shuffle(this.videos);
    if (kind === "subs") list = list.filter((v) => v.ageSec != null || v.kind === "live").sort((a, b) => (a.ageSec || 0) - (b.ageSec || 0)).slice(0, 80);
    const pages = []; let i = 0;
    while (i < list.length && pages.length < 12) { const n = r.int(6, 14); pages.push(list.slice(i, i + n)); i += n; }
    if (this.env.dupPages) for (let p = 1; p < pages.length; p++) if (r.chance(0.5)) pages[p] = [pages[p - 1][0], ...pages[p]];
    if (this.env.emptyPages) pages.splice(r.int(1, pages.length - 1), 0, []);
    const feed = { kind, s, pages, stuckAt: this.env.stuckToken ? r.int(1, 3) : -1 };
    this.feeds.set(s, feed); return feed;
  }
  feedPage(feed, n) {
    const r = this.rng(`page${feed.s}/${n}`), vids = feed.pages[n] || [];
    const next = n + 1 < feed.pages.length ? `tok:${feed.s}:${n === feed.stuckAt ? n : n + 1}` : null;
    const items = vids.map((v) => ({ richItemRenderer: { content: this.entry(v, this.progressOf(v.id), r.chance(0.85) ? this.env.tiles : "classic") } }));
    if (r.chance(0.4)) items.splice(r.int(0, items.length), 0, { richItemRenderer: { content: { adSlotRenderer: { x: this.renderer(this.playable[0], 0) } } } });
    if (next) items.push({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: next } } } });
    const json = n === 0 ? { contents: { richGridRenderer: { contents: items } } } : { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: items } }] };
    return { json, truth: { kind: feed.kind, s: feed.s, fresh: n === 0, ids: vids.filter((v) => ["video", "live"].includes(v.kind)).map((v) => v.id), next, token: n ? `tok:${feed.s}:${n}` : null } };
  }
  html(json) {
    const cfg = `<script>ytcfg.set({"INNERTUBE_CONTEXT":{"client":{"clientVersion":"2.2026","visitorData":"v}{"}},"INNERTUBE_API_KEY":"k","SESSION_INDEX":0});</script>`;
    const s = JSON.stringify(json);
    const data = this.env.htmlVariant === 0 ? `var ytInitialData = ${s};` : this.env.htmlVariant === 1 ? `window["ytInitialData"] = ${s};`
      : `var ytInitialData = '${s.replace(/[\\'"<>{}\[\]]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"))}';`;
    return `<!doctype html><html><head>${cfg}</head><body><script>${data}</script></body></html>`;
  }

  // ---- network, as the script sees it ----
  latency(r) { return this.net === "good" ? r.int(40, 600) : this.net === "slow" ? (r.chance(0.12) ? r.int(9000, 25000) : r.int(1500, 9000)) : r.chance(0.5) ? r.int(40, 900) : r.int(1500, 12000); }
  serve(page, url, opts) {
    const no = ++this.reqNo, r = this.rng("req" + no), W = page.w;
    const body = opts?.body ? JSON.parse(opts.body) : null;
    const kind = url === "/" ? "home" : url === "/feed/subscriptions" ? "subs" : url === "/feed/history" ? "history" : url === "/playlist?list=WL" ? "wl"
      : url.includes("browse/edit_playlist") ? "edit" : url.includes("/youtubei/v1/browse") ? (body.continuation.startsWith("wl:") ? "wlMore" : "more") : url.startsWith("https://sponsor.ajay.app/") ? "sb" : "?";
    if (kind === "?") throw new Error("unexpected request " + url);
    const lat = kind === "sb" && this.sbMs ? this.sbMs : this.latency(r), bad = this.net === "down" || (this.net === "flaky" && r.chance(0.3));
    if (this.net !== "good" && this.net !== "slow") this.wasFlaky = true;
    const lose = kind === "edit" && this.loseEdit; if (lose) this.loseEdit = false;
    const how = lose ? "lost" : bad ? r.weighted([[5, "offline"], [4, "http"], [2, "nodata"], [kind === "edit" ? 2 : 0, "lost"]]) : "ok";
    this.log("→", `#${no}`, kind, body?.continuation || (body?.actions ? JSON.stringify(body.actions[0]) : "") || (kind === "sb" ? url.slice(42, 46) : ""), how === "ok" ? "" : `(will fail: ${how})`, `${lat}ms`);
    this.tally("req:" + kind); page.onRequest(kind, body, url);
    return new W.Promise((resolve, reject) => {
      let reply = null;
      const atServer = () => { if (!bad || how === "lost") reply = this.handle(kind, url, body, r, page); };
      this.addTimer(page, lat * (0.2 + r.next() * 0.6), atServer, "net");
      this.addTimer(page, lat, () => {
        if (how === "offline" || how === "lost") { if (how === "lost") (this.lostReply ||= new Set()).add(body.actions[0].addedVideoId || body.actions[0].removedVideoId); this.log("←", `#${no}`, "network error"); page.onFailed(kind, no, body); return reject(new W.TypeError("Load failed")); }
        const status = how === "http" ? r.pick([429, 500, 503]) : reply?.status || 200;
        if (status !== 200 && status !== 404) page.onFailed(kind, no, body);
        const give = (as) => () => new W.Promise((res, rej) => this.addTimer(page, r.int(0, 60), () => {
          if (how === "nodata") { page.onFailed(kind, no, body); return as === "json" ? rej(new W.SyntaxError("Unexpected token <")) : res("<html>Before you continue to YouTube</html>"); }
          this.log("←", `#${no}`, kind, "delivered"); page.onDelivered(kind, reply.truth, body, no);
          res(as === "json" ? W.JSON.parse(JSON.stringify(reply.json)) : this.html(reply.json));
        }, "net"));
        if (status !== 200) this.log("←", `#${no}`, "HTTP", status);
        if (status === 404 && kind === "sb") page.onDelivered(kind, reply.truth, body, no);
        resolve({ ok: status === 200, status, json: give("json"), text: give("text") });
      }, "net");
    });
  }
  handle(kind, url, body, r) {
    if (kind === "home" || kind === "subs") return this.feedPage(this.openFeed(kind), 0);
    if (kind === "more") { const [, s, n] = body.continuation.split(":"); return this.feedPage(this.feeds.get(Number(s)), Number(n)); }
    if (kind === "history") {
      const snap = r.chance(this.net === "flaky" ? 0.15 : 0) ? [] : this.history.slice(0, 30).map((x) => ({ ...x }));
      if (snap.length > 4 && r.chance(0.15)) snap.splice(r.int(2, 4), 0, { ...snap[r.int(0, 1)] }); // the same video can be listed under two days
      return { json: { contents: snap.map((x) => this.entry(this.byId.get(x.id), x.progress, r.chance(0.7) ? this.env.tiles : "classic")).concat([{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "hist" } } } }]) }, truth: snap };
    }
    if (kind === "wl" || kind === "wlMore") {
      const all = kind === "wl" ? [...this.wl] : this.wlSnap, from = kind === "wl" ? 0 : Number(body.continuation.slice(3)); if (kind === "wl") this.wlSnap = all;
      const items = all.slice(from, from + 20).map((id) => ({ playlistVideoRenderer: { videoId: id } }));
      const more = from + 20 < all.length; if (more) items.push({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "wl:" + (from + 20) } } } });
      return { json: { contents: items }, truth: { more } };
    }
    if (kind === "edit") {
      const a = body.actions[0]; if (a.addedVideoId) this.wl.add(a.addedVideoId); else this.wl.delete(a.removedVideoId);
      return { json: { status: "STATUS_SUCCEEDED" }, truth: a };
    }
    const prefix = url.slice("https://sponsor.ajay.app/api/skipSegments/".length).slice(0, 4);
    const hits = this.playable.filter((v) => v.segs.length && (v.sha ||= hex(sha256(new TextEncoder().encode(v.id)))).startsWith(prefix));
    if (!hits.length) return { status: 404, truth: prefix };
    const decoy = { videoID: "AAAAAAAAAAA", segments: [{ segment: [1, 400], category: "sponsor", actionType: "skip", UUID: "decoy" }] };
    return { json: [decoy, ...hits.map((v) => ({ videoID: v.id, segments: this.rng("seg" + v.id).shuffle(v.segs).map((s) => ({ segment: [s.start, s.end], category: s.cat, actionType: s.type, UUID: s.uuid })) }))], truth: prefix };
  }

  // ---- storage ----
  storageFor(page) {
    const W = this;
    return {
      getItem: (k) => (W.ls.has(String(k)) ? W.ls.get(String(k)) : null),
      setItem: (k, v) => {
        if (W.storageFull) { W.note("save refused: " + k); page.saveFailed.add(k); throw new page.w.DOMException("The quota has been exceeded.", "QuotaExceededError"); }
        page.saveFailed.delete(k); W.ls.set(String(k), String(v));
      },
      removeItem: (k) => { W.ls.delete(String(k)); },
    };
  }
  /** Storage as a previous visit (or an accident) might have left it. */
  seedStorage() {
    const r = this.rng("storage"), P = "ytpod:";
    const asItem = (x) => { const v = this.byId.get(x.id); return { id: v.id, title: v.title, channel: v.ch.name, channelUrl: v.ch.url, durationText: clock(v.dur), durationSec: v.dur, publishedText: v.ageText, viewsText: v.views, progress: x.progress, badges: [clock(v.dur)] }; };
    const save = (list, raw = true) => { this.ls.set(P + "cw", JSON.stringify(list.map(asItem))); if (raw) this.ls.set(P + "cwRaw", JSON.stringify(Object.fromEntries(list.map((x) => [x.id, this.lockup(this.byId.get(x.id), x.progress)])))); };
    const good = this.history.filter((x) => this.byId.get(x.id).kind === "video" && x.progress >= 2 && x.progress <= 95);
    const st = this.env.storage;
    if (st === "valid" || st === "full") save(r.shuffle(good).slice(0, 5), r.chance(0.9));
    if (st === "full") this.storageFull = this.everFull = true;
    if (st === "outdated") { // saved by an older version or other settings
      const old = this.history.filter((x) => this.byId.get(x.id).kind === "video").slice(0, 9); save(r.chance(0.5) && old.length ? [...old, old[0]] : old, r.chance(0.5)); this.outdated = true;
    }
    if (st === "damaged") {
      const key = this.env.damageKey || r.pick(["cw", "cw", "cw", "cwRaw", "cwHidden", "overrides", "prefs"]);
      const val = this.env.damageVal || r.pick(key === "cw" ? ["[null]", '[{"id":5}]', "[1,2]", '{"a":1}', '[{"id":"abc', "null", "[[]]"]
        : key === "cwRaw" ? ["null", "[]", '"x"', "5", '{"abc'] : ["null", "[]", '"x"', "5", '{"abc', "{}"]);
      if (key !== "cw") save(good.slice(0, 5));
      if (key === "cwRaw" && r.chance(0.5)) this.ls.set(P + "cwRaw", JSON.stringify(Object.fromEntries(good.slice(0, 5).map((x) => [x.id, null]))));
      else this.ls.set(P + key, val);
      this.damage = `${key}=${val}`;
    }
    this.log("storage", st, this.damage || "");
  }
}
function clock(s) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (x) => String(x).padStart(2, "0"); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; }
