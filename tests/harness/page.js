"use strict";
/* One loaded youtube.com page. The script under test runs inside a real
 * WebKit document; only the clock, network, storage, address bar and video
 * playback are pretend. */

const HOST = "https://www.youtube.com";
const BASE_CSS = `
  [hidden] { display: none !important; } body { margin: 0; font: 14px/20px Arial; }
  ytd-app, ytd-browse, ytd-search, ytd-watch-flexy, ytd-page-manager, ytd-rich-grid-renderer, ytd-rich-item-renderer, ytd-rich-grid-media, ytd-video-renderer, yt-lockup-view-model,
  yt-lockup-metadata-view-model, ytd-guide-renderer, ytd-guide-section-renderer, ytd-guide-entry-renderer, ytd-mini-guide-renderer, ytd-mini-guide-entry-renderer, ytd-masthead,
  ytd-rich-section-renderer, ytd-rich-shelf-renderer, ytd-thumbnail, ytd-menu-renderer, tp-yt-app-drawer, ytm-shorts-lockup-view-model, ytd-topbar-logo-renderer { display: block; }
  ytd-masthead { position: fixed; top: 0; left: 0; right: 0; height: 56px; z-index: 2020; background: #fff; }
  tp-yt-app-drawer #contentContainer { position: fixed; left: 0; top: 56px; bottom: 0; width: 240px; overflow: auto; }
  #page-manager { margin: 56px 0 0 240px; }
  ytd-guide-entry-renderer a { display: block; height: 40px; }
  ytd-rich-grid-renderer > #contents { display: flex; flex-wrap: wrap; margin: 0 16px; }
  .thumb { display: block; aspect-ratio: 16/9; background: #ccc; }
  .ytLockupMetadataViewModelHost { position: relative; display: block; min-height: 80px; }
  .ytLockupMetadataViewModelMenuButton { position: absolute; top: 4px; right: 0; width: 40px; height: 40px; }
  #secondary .ytLockupMetadataViewModelMenuButton { top: 40px; }
  #secondary yt-lockup-view-model { height: 110px; } #secondary .thumb { width: 168px; float: left; }
  #columns { display: flex; } #columns > #primary { flex: 1; } #columns > #secondary { width: 400px; }
  #movie_player { position: relative; height: 500px; } #movie_player video { width: 100%; height: 100%; display: block; }
  ytd-video-preview { position: fixed; right: 60px; top: 200px; width: 168px; height: 94px; display: block; }`;

class Page {
  constructor(world, tab, opts = {}) {
    this.world = world; this.tab = tab; this.docId = ++world.docSeq; this.opts = opts;
    tab.stack[tab.ptr].doc = this.docId;
    world.pages.add(this);
    this.r = world.rng("page" + this.docId);
    this.frame = document.createElement("iframe"); this.frame.style.cssText = "width:1500px;height:900px;border:0;position:absolute;left:0;top:0";
    document.body.append(this.frame);
    const w = this.w = this.frame.contentWindow, d = this.d = w.document;
    this.background = !!world.openInBackground; this.whenShown = []; // a tab you haven't switched to yet
    this.saveFailed = new Set(); this.scrollY = 0; this.shown = ""; this.navSeq = 0; this.truth = new WeakMap(); this.alive = true;
    // What the script has been given, for working out what it should show.
    this.exp = { feeds: { home: null, subs: null }, cw: null, cwAt: 0, sb: new Map(), wlOk: false, wlTouched: new Set() };
    this.marks = JSON.parse(JSON.stringify(world.marks)); this.auto = { dry: 0 }; this.undoCw = null; this.undoMark = null;
    d.head.append(this.mk("base", { href: HOST + "/" }));
    this.shim();
    this.body = d.body; if (world.env.lateBody) d.body.remove();
    this.yt();
    const go = () => {
      if (!d.body) { d.documentElement.append(this.body); d.dispatchEvent(new w.Event("DOMContentLoaded", { bubbles: true })); }
      this.later(this.r.int(10, 500), () => this.skeleton());
    };
    this.runScript();
    this.later(world.env.lateBody ? this.r.int(1, 200) : 1, go);
    world.log("page", this.docId, "loads", this.url);
  }
  get url() { const e = this.tab.stack[this.tab.ptr]; return e.url; }
  get path() { return this.url.split("#")[0]; }
  get hash() { const i = this.url.indexOf("#"); return i < 0 ? "" : this.url.slice(i); }
  get dead() { return !this.alive; }
  later(ms, fn) { return this.world.addTimer(this, ms, fn, "yt"); }
  mk(tag, attrs = {}, ...kids) { const el = this.d.createElement(tag); for (const k in attrs) if (attrs[k] != null) el.setAttribute(k, attrs[k]); el.append(...kids.filter((x) => x != null)); return el; }
  destroy() { this.alive = false; this.world.pages.delete(this); this.world.timers = this.world.timers.filter((t) => t.owner !== this); this.frame.remove(); }
  /** You switch to another browser tab (true) or back to this one (false). */
  toBackground(on) { this.world.log(on ? "YOU switch to another tab" : "YOU switch to this tab"); this.background = on; if (!on) for (const f of this.whenShown.splice(0)) f(); this.d.dispatchEvent(new this.w.Event("visibilitychange")); }
  $(sel) { return this.d.querySelector(sel); }
  $$(sel) { return [...this.d.querySelectorAll(sel)]; }
  visible(el) { return !!el && el.isConnected && el.checkVisibility({ visibilityProperty: true }); }

  // ---------- browser pieces the script touches ----------
  shim() {
    const { w, d, world } = this, page = this, def = (k, v) => Object.defineProperty(w, k, { configurable: true, writable: true, value: v });
    w.addEventListener("error", (e) => { if (e.error || e.message) world.crash(e.error || e.message); e.preventDefault(); });
    w.addEventListener("unhandledrejection", (e) => { world.fail("X1", "unhandled rejection: " + (e.reason?.message || e.reason) + " @ " + String(e.reason?.stack || "").split("\n").slice(0, 3).join(" < ")); e.preventDefault(); });
    // Real scroll events follow the screen's refresh, not our clock: drop them, send our own.
    for (const t of ["scroll", "resize"]) w.addEventListener(t, (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);
    Object.defineProperty(d, "hidden", { get: () => page.background }); Object.defineProperty(d, "visibilityState", { get: () => page.background ? "hidden" : "visible" });
    const RealDate = w.Date;
    def("Date", class Date extends RealDate { constructor(...a) { if (a.length) super(...a); else super(world.now); } static now() { return world.now; } });
    def("setTimeout", (f, ms, ...a) => world.addTimer(page, ms, () => f(...a), "script"));
    def("clearTimeout", (id) => world.clearTimer(id));
    def("setInterval", (f, ms) => { const h = { }; const run = () => { h.id = world.addTimer(page, ms, run, "script"); ids.set(key, h); f(); }; const key = ++world.seq + 1e9; h.id = world.addTimer(page, ms, run, "script"); ids.set(key, h); return key; });
    const ids = new Map();
    def("clearInterval", (key) => { const h = ids.get(key); if (h) { world.clearTimer(h.id); ids.delete(key); } });
    def("requestAnimationFrame", (f) => world.addTimer(page, 16 - ((world.now - T0) % 16), () => f(world.now - T0), "script"));
    def("cancelAnimationFrame", (id) => world.clearTimer(id));
    this.resizers = [];
    def("ResizeObserver", class { constructor(cb) { this.cb = cb; this.els = new Set(); page.resizers.push(this); } observe(el) { this.els.add(el); } unobserve(el) { this.els.delete(el); } disconnect() { this.els.clear(); } });
    def("fetch", (url, o) => world.serve(page, String(url), o));
    def("localStorage", world.storageFor(this));
    def("crypto", { subtle: { digest: (alg, data) => w.Promise.resolve(sha256(new Uint8Array(data)).buffer) } }); // SHA-1 values are never checked
    this.warnings = [];
    def("console", { log() {}, info() {}, debug() {}, error: (...a) => world.fail("X1", "console.error " + a.join(" ")), warn: (...a) => this.onWarn(a) });
    def("open", (u) => { world.log("new tab", u); return null; });
    this.location = {
      get pathname() { return page.path.split("?")[0]; }, get search() { const i = page.path.indexOf("?"); return i < 0 ? "" : page.path.slice(i); },
      get hash() { return page.hash; }, get origin() { return HOST; }, get href() { return HOST + page.url; },
      set href(u) { page.hardNav(u, "push"); }, assign: (u) => page.hardNav(u, "push"), replace: (u) => page.hardNav(u, "replace"), reload: () => page.hardNav(page.url, "reload"),
      toString() { return HOST + page.url; },
    };
    this.history = {
      get state() { return page.tab.stack[page.tab.ptr].state; }, get length() { return page.tab.stack.length; },
      pushState: (s, _, u) => { const e = { url: page.resolve(u), state: s, doc: page.docId }; page.tab.stack.length = page.tab.ptr + 1; page.tab.stack.push(e); page.tab.ptr++; world.log("pushState", e.url); },
      replaceState: (s, _, u) => { const e = page.tab.stack[page.tab.ptr]; e.state = s; if (u != null) e.url = page.resolve(u); world.log("replaceState", e.url); },
      back: () => page.traverse(-1), forward: () => page.traverse(1),
    };
    this.ytcfg = world.env.scriptWorld === "page" ? { get: (k) => ({ INNERTUBE_CONTEXT: { client: { clientVersion: "2.2026" } }, INNERTUBE_API_KEY: "k" })[k] } : undefined;
    const own = { addEventListener: w.addEventListener.bind(w), removeEventListener: w.removeEventListener.bind(w), scrollTo: (x, y) => { page.scrollY = y; }, open: w.open };
    this.facade = new Proxy({}, {
      get: (o, k) => k === "top" || k === "window" || k === "self" ? this.facade : k === "ytcfg" ? this.ytcfg : k === "scrollY" ? this.scrollY : k === "location" ? this.location : k === "history" ? this.history : k in own ? own[k] : k in o ? o[k] : w[k],
    });
  }
  onWarn(a) {
    const s = a.map((x) => x?.message || String(x)).join(" "); this.world.log("warn", s);
    if (/\w+ failed:/.test(s) && !/Picture-in-Picture/.test(s)) { const e = a.find((x) => x?.stack); this.world.fail("X2", s + " @ " + String(e?.stack || "").split("\n").slice(0, 3).join(" < ")); }
    else if (a.some((x) => x?.name === "TypeError" && !/Load failed/.test(x.message)) || a.some((x) => x?.name === "ReferenceError")) { const e = a.find((x) => x?.stack); this.world.fail("X2", s + " @ " + String(e?.stack || "").split("\n").slice(0, 3).join(" < ")); }
  }
  resolve(u) { u = String(u); if (u.startsWith(HOST)) u = u.slice(HOST.length) || "/"; if (u.startsWith("#")) u = this.path + u; if (u.startsWith("?")) u = this.location.pathname + u; return u; }
  runScript() {
    try { new this.w.Function("window", "location", "history", this.world.opts.source)(this.facade, this.location, this.history); } catch (e) { this.world.fail("X0", `the whole script stopped at start-up: ${e?.message} @ ${String(e?.stack || "").split("\n").slice(0, 2).join(" < ")}`); this.scriptDead = true; }
  }

  // ---------- address bar ----------
  hardNav(u, how) {
    const url = this.resolve(u);
    if (how !== "reload" && url.split("#")[0] === this.path && url.includes("#")) { this.history.pushState(null, "", url); this.later(1, () => this.w.dispatchEvent(new this.w.HashChangeEvent("hashchange"))); return; }
    this.world.log("full page load:", how, url); this.world.tally("hardNav");
    if (this.hard) this.world.clearTimer(this.hard.t);
    this.hard = { t: this.later(this.r.int(50, 400), () => {
      const t = this.tab;
      if (how === "push") { t.stack.length = t.ptr + 1; t.stack.push({ url, state: null }); t.ptr++; } else if (how === "replace") t.stack[t.ptr] = { url, state: null };
      this.reborn();
    }) };
  }
  reborn() {
    const { world, tab } = this; this.destroy();
    if (this.saveFailed.has("ytpod:cwHidden")) world.removed = new Set(JSON.parse(world.ls.get("ytpod:cwHidden") || "[]")); // storage was full: a removal can't outlive the page
    const p = new Page(world, tab, this.opts); if (world.page === this) world.page = p; tab.page = p; }
  traverse(n) {
    const to = this.tab.ptr + n; if (to < 0 || to >= this.tab.stack.length) return false;
    this.later(this.r.int(2, 25), () => {
      const i = this.tab.ptr + n; if (i < 0 || i >= this.tab.stack.length) return;
      const from = this.url; this.tab.ptr = i; const e = this.tab.stack[i]; this.world.log(n < 0 ? "back to" : "forward to", e.url);
      if (this.world.page === this && this.world.intent) { const pod = e.url.endsWith("#podcasts"); this.world.intent = pod ? { pod, why: this.world.intent.why } : { url: e.url }; } // where you really landed
      if (e.doc !== this.docId) return this.reborn();
      this.w.dispatchEvent(new this.w.PopStateEvent("popstate", { state: e.state }));
      if (from.split("#")[0] === this.path && from !== this.url) this.later(0, () => this.w.dispatchEvent(new this.w.HashChangeEvent("hashchange")));
    });
    return true;
  }

  // ---------- YouTube's own code ----------
  yt() {
    const { w, d, world } = this;
    w.addEventListener("popstate", () => {
      const same = this.path === this.shown && !this.pending;
      if (same && world.env.hashMode === "ignore") return;
      this.navigate(this.path, { push: false, drop: world.env.hashMode === "drop" });
    });
    // Clicks nobody stopped: YouTube's own links go through its router, plain links load the page.
    w.addEventListener("click", (e) => {
      if (e.defaultPrevented || !(e.target instanceof w.Element)) return;
      const a = e.target.closest("a[href]"); if (!a) return;
      e.preventDefault(); if (e.metaKey || e.ctrlKey) return world.log("opened in a new tab");
      const href = a.getAttribute("href");
      if (a.classList.contains("yt-simple-endpoint")) this.navigate(href, { push: true }); else this.hardNav(href, "push");
    });
    const page = this;
    w.customElements.define("ytd-rich-item-renderer", class extends w.HTMLElement {
      set data(x) {
        const mode = world.env.native; if (mode === "throws") throw new w.TypeError("read only");
        const ms = mode === "slow" ? page.r.int(1500, 6000) : page.r.int(0, 500); world.tally("nativeTile");
        if (mode === "broken") return;
        const c = x.content, v = world.byId.get(c.lockupViewModel?.contentId || c.videoRenderer?.videoId);
        const fill = () => page.later(ms, () => { page.fillItem(this, v, c.lockupViewModel ? "lockup" : "classic"); });
        if (page.background) page.whenShown.push(fill); else fill(); // YouTube puts off drawing while the tab is in the background
      }
    });
    if (world.env.churn) { const beat = () => { if (this.d.body && this.app) { const x = this.mk("div"); this.app.append(x); x.remove(); } this.later(this.r.int(400, 4000), beat); }; this.later(1000, beat); }
  }
  /** Redrawing comes with other page activity (spinner going away, comments…), except in "quiet" runs. */
  settleDown() { if (!this.world.env.quiet) this.later(this.r.int(20, 600), () => this.churn()); }
  churn() { if (this.app) { const x = this.mk("div"); this.app.append(x); x.remove(); } }

  guideEntry(title, href, tag = "ytd-guide-entry-renderer") { return this.mk(tag, { "aria-label": title }, this.mk("a", { id: "endpoint", class: "yt-simple-endpoint", href, title }, this.mk("span", { class: "title" }, title))); }
  buildGuide() {
    const head = (t, href) => this.mk("div", { id: "header" }, (() => { const e = this.guideEntry(t, href); e.id = "header-entry"; return e; })());
    const sec = (...k) => this.mk("ytd-guide-section-renderer", {}, ...k.slice(0, -1), this.mk("div", { id: "items" }, ...k[k.length - 1]));
    return [sec([this.guideEntry("Home", "/"), this.guideEntry("Shorts", "/shorts/")]), sec(head("Subscriptions", "/feed/channels"), [this.guideEntry("Lex Fridman", "/@lexfridman")]),
      sec(head("You", "/feed/you"), [this.guideEntry("History", "/feed/history"), this.guideEntry("Watch later", "/playlist?list=WL")]), sec([this.guideEntry("Report history", "/reporthistory")])];
  }
  buildMini() { return [this.guideEntry("Home", "/", "ytd-mini-guide-entry-renderer"), this.guideEntry("Subscriptions", "/feed/subscriptions", "ytd-mini-guide-entry-renderer")]; }
  restampGuide() { this.world.log("YouTube redraws the sidebar"); this.guide.replaceChildren(...this.buildGuide()); this.mini?.replaceChildren(...this.buildMini()); }

  skeleton() {
    const m = this.mk.bind(this);
    this.d.head.prepend(m("style", {}, BASE_CSS));
    this.guide = m("div", { id: "sections" }); this.pm = m("ytd-page-manager", { id: "page-manager" });
    this.app = m("ytd-app", { "guide-persistent-and-visible": "" },
      m("div", { id: "masthead-container" }, m("ytd-masthead", { id: "masthead" }, m("ytd-topbar-logo-renderer", { id: "logo" }, m("a", { id: "logo", class: "yt-simple-endpoint", href: "/" }, "YouTube")), m("input", { id: "search" }))),
      m("tp-yt-app-drawer", { id: "guide", persistent: "", opened: "" }, m("div", { id: "contentContainer" }, m("ytd-guide-renderer", {}, this.guide))),
      this.pm, m("ytd-popup-container"), m("ytd-video-preview"));
    this.app.addEventListener("yt-navigate", (e) => {
      const url = e.detail?.endpoint?.commandMetadata?.webCommandMetadata?.url;
      if (this.world.env.ytIgnoresEvent) return this.world.log("YouTube ignores the script's request for", url);
      this.navigate(url, { push: true });
    });
    this.d.body.append(this.app);
    this.later(this.r.int(0, 900), () => this.guide.replaceChildren(...this.buildGuide()));
    this.show(this.path, true);
    this.later(this.r.int(50, 400), () => this.fire("yt-navigate-finish"));
  }
  fire(name) { this.world.log(name, this.url); if (name === "yt-navigate-finish" && this.path === "/") this.homeFinish = this.world.now; this.d.dispatchEvent(new this.w.CustomEvent(name, { bubbles: true })); }

  /** YouTube's router. A newer navigation cancels an unfinished one. */
  navigate(url, { push, drop = false }) {
    const id = ++this.navSeq, e = this.world.env; url = this.resolve(url);
    this.pending = { id, url }; this.world.log("YouTube starts going to", url); this.world.tally("nav");
    this.fire("yt-navigate-start");
    const doPush = () => { if (push && this.url !== url) this.history.pushState({ yt: id }, "", url); };
    if (e.push === "start") doPush();
    const cached = !push && this.r.chance(0.6), slow = this.world.net !== "good";
    const lat = cached ? this.r.int(0, 60) : slow && this.r.chance(0.6) ? this.r.int(1500, 7000) : this.r.int(80, 900);
    this.later(this.world.navMs ?? lat, () => {
      if (this.navSeq !== id) return;
      if (e.push !== "start") doPush();
      if (drop && this.hash) this.history.replaceState(this.history.state, "", this.path);
      this.show(url.split("#")[0], false, cached);
      this.later(this.r.int(0, 150), () => { if (this.navSeq !== id) return; this.pending = null; if (!e.quiet) this.d.title = url + " - YouTube"; this.fire("yt-navigate-finish"); });
    });
  }

  // ---------- pages ----------
  show(path, first, cached) {
    const was = this.shown; this.shown = path; const [p] = path.split("?"), m = this.mk.bind(this);
    for (const el of this.pm.children) el.hidden = true;
    const need = (key, make) => { this.views ||= {}; const had = !!this.views[key]; if (!had) { this.views[key] = make(); this.pm.append(this.views[key]); } this.views[key].hidden = false; return had; };
    if (p !== "/watch" && this.player) this.player.stop();
    if (p === "/") {
      const had = need("home", () => this.gridPage("home"));
      if (!had || (!cached && this.r.chance(this.world.env.cachedHome ? 0.25 : 0.8))) this.loadGrid("home", had);
      if (!had && !first) this.lastArrive = this.world.now;
    } else if (p === "/feed/subscriptions") { const had = need("subs", () => this.gridPage("subscriptions")); if (!had || !cached) this.loadGrid("subs", had); }
    else if (p === "/watch") { need("watch", () => this.watchPage()); const id = new URLSearchParams(path.split("?")[1]).get("v"); this.loadWatch(id, was); }
    else { const had = need("list", () => m("ytd-search", {}, m("div", { id: "contents" }))); if (!had || !cached) this.fillList(p); }
  }
  gridPage(sub) {
    const m = this.mk.bind(this), c = m("div", { id: "contents" }), g = m("ytd-rich-grid-renderer", {}, m("div", { id: "header" }, m("yt-chip-cloud-chip-renderer", {}, "All")), c);
    return m("ytd-browse", { "page-subtype": sub }, m("div", { id: "primary" }, g));
  }
  grid(kind) { return this.views?.[kind]?.querySelector("ytd-rich-grid-renderer > #contents"); }
  /** YouTube's own feed for Home/Subscriptions; reuses the tiles already on the page. */
  loadGrid(kind, again) {
    const f = this.world.openFeed(kind); this[kind + "Feed"] = { f, n: 0 }; this.world.log("YouTube fills", kind, again ? "(reusing tiles)" : "");
    const vids = f.pages[0], c = this.grid(kind); let i = 0;
    const entries = kind === "home" && this.r.chance(0.3) ? [...vids.slice(0, 5), "shelf", ...vids.slice(5)] : kind === "subs" ? ["relevant", ...vids] : vids;
    const step = () => {
      for (let k = 0; k < 8 && i < entries.length; k++, i++) this.place(c, i, entries[i]);
      if (i < entries.length) return this.later(this.r.int(16, 120), step);
      while (c.children.length > entries.length) c.lastElementChild.remove();
      this.settleDown();
    };
    if (again) step(); else this.later(this.r.int(0, 300), step);
  }
  place(c, i, what) {
    const m = this.mk.bind(this); let el = c.children[i];
    if (typeof what === "string") {
      if (el && el.tagName === "YTD-RICH-SECTION-RENDERER") return;
      const s = what === "shelf" ? m("ytd-rich-section-renderer", {}, m("ytd-rich-shelf-renderer", { "is-shorts": "" }, m("h2", {}, "Shorts"), m("ytm-shorts-lockup-view-model", {}, m("a", { href: "/shorts/abcdefghijk" }, "short"))))
        : m("ytd-rich-section-renderer", {}, m("h2", {}, "Most relevant"), m("div", {}, "shelf"));
      if (el) el.replaceWith(s); else c.append(s); return;
    }
    const style = what.kind === "short" ? "short" : this.world.env.tiles;
    if (!el || el.tagName !== "YTD-RICH-ITEM-RENDERER") { const x = m("ytd-rich-item-renderer"); if (el) el.replaceWith(x); else c.append(x); el = x; }
    this.fillItem(el, what, style);
  }
  moreGrid(kind) {
    const s = this[kind + "Feed"]; if (!s || s.n + 1 >= s.f.pages.length || s.busy) return false;
    s.busy = true; this.world.tally("ytMore");
    this.later(this.r.int(80, 900), () => { s.busy = false; if (this[kind + "Feed"] !== s) return; s.n++; const c = this.grid(kind); for (const v of s.f.pages[s.n]) this.place(c, c.children.length, v); });
    return true;
  }
  /** Draw a video into a tile; if the tile already shows one, update it the way YouTube does. */
  fillItem(item, v, style) {
    if (!v) return; const old = this.truth.get(item); this.truth.set(item, v); item.__v = v;
    const inner = item.firstElementChild, same = old && inner && item.__style === style && style !== "short";
    if (same && old.id === v.id) return;
    if (same && this.world.env.reuse === "inplace") { this.world.tally("tileReused"); item.__reusedAt = this.world.now; return this.updateInner(inner, v, style); }
    if (old) { this.world.tally("tileReused"); item.__reusedAt = this.world.now; }
    item.__style = style;
    const body = style === "short" ? this.mk("div", { id: "content" }, this.mk("ytm-shorts-lockup-view-model", {}, this.mk("a", { href: "/shorts/" + v.id, class: "yt-simple-endpoint" }, v.title))) : this.mk("div", { id: "content" }, style === "classic" ? this.classic(v, "ytd-rich-grid-media") : this.lockupEl(v));
    item.replaceChildren(body);
  }
  href(v) { return v.kind === "mix" ? `/watch?v=${v.id}&list=RD${v.id}` : "/watch?v=" + v.id; }
  lockupEl(v, side) {
    const m = this.mk.bind(this), href = this.href(v);
    return m("yt-lockup-view-model", {}, m("div", { class: "ytLockupViewModelHost" }, m("a", { class: "ytLockupViewModelContentImage yt-simple-endpoint", href }, m("div", { class: "thumb" })),
      m("yt-lockup-metadata-view-model", { class: "ytLockupMetadataViewModelHost " + (side ? "ytLockupMetadataViewModelHorizontal" : "ytLockupMetadataViewModelVertical ytLockupMetadataViewModelHasMenuButton") },
        m("div", { class: "ytLockupMetadataViewModelTextContainer" }, m("h3", {}, m("a", { class: "yt-simple-endpoint t-title", href }, m("span", {}, v.title))),
          m("div", { class: "meta-row" }, m("span", { class: "t-ch" }, v.ch.name)), m("div", { class: "meta-row" }, m("span", { class: "t-views" }, v.views), m("span", { class: "t-age" }, v.kind === "mix" ? "" : v.ageText))),
        m("div", { class: "ytLockupMetadataViewModelMenuButton" }, m("button", {}, "⋮")))));
  }
  classic(v, tag) {
    const m = this.mk.bind(this), href = this.href(v);
    return m(tag, {}, m("ytd-thumbnail", {}, m("a", { id: "thumbnail", class: "yt-simple-endpoint", href }, m("div", { class: "thumb" }))),
      m("div", { id: "details" }, m("div", { id: "meta" }, m("h3", {}, m("a", { id: "video-title-link", class: "yt-simple-endpoint t-title", href }, m("yt-formatted-string", { id: "video-title" }, v.title))),
        m("div", { id: "metadata-line" }, m("span", { class: "t-ch" }, v.ch.name), m("span", { class: "t-views" }, v.views), m("span", { class: "t-age" }, v.kind === "mix" ? "" : v.ageText))), m("div", { id: "menu" }, m("ytd-menu-renderer", {}, m("button", {}, "⋮")))));
  }
  /** In place: attributes and text only, no elements added or removed. */
  updateInner(root, v) {
    const href = this.href(v), text = (sel, t) => { const el = root.querySelector(sel); if (!el) return; const leaf = el.firstElementChild && !el.firstElementChild.classList.contains("ytpod-wl") ? el.firstElementChild : el; if (leaf.firstChild) leaf.firstChild.nodeValue = t; else leaf.append(t); };
    const links = () => { for (const a of root.querySelectorAll('a[href*="/watch"]')) a.setAttribute("href", href); };
    const texts = () => { text(".t-title", v.title); text(".t-ch", v.ch.name); text(".t-views", v.views); };
    const age = () => text(".t-age", v.kind === "mix" ? "" : v.ageText);
    const item = root.parentElement, now = () => this.truth.get(item) === v || !item || !this.truth.has(item);
    if (!this.world.env.staged) { links(); texts(); age(); return; }
    const steps = this.r.chance(0.5) ? [links, texts, age] : [texts, age, links]; steps[0]();
    item.__settlesAt = this.world.now + 800;
    const gap = this.r.int(20, 700); this.later(gap, () => now() && steps[1]()); this.later(gap + this.r.int(0, 60), () => { if (now()) { steps[2](); this.churn(); } });
  }
  fillList(p) {
    const c = this.views.list.firstElementChild, vids = p === "/feed/history" ? this.world.history.slice(0, 12).map((x) => this.world.byId.get(x.id)) : this.r.shuffle(this.world.playable).slice(0, 12);
    c.replaceChildren(...vids.map((v) => { const el = this.classic(v, "ytd-video-renderer"); this.truth.set(el, v); el.__v = v; return el; }));
  }

  // ---------- watch page ----------
  watchPage() {
    const m = this.mk.bind(this); this.related = m("div", { id: "related" }); this.side = m("div", { id: "secondary" }, this.related);
    const video = m("video"), fs = m("button", { class: "ytp-fullscreen-button ytp-button" });
    const mp = m("div", { id: "movie_player", class: "html5-video-player" }, video, m("div", { class: "ytp-right-controls" }, fs));
    this.player = new Player(this, mp, video);
    return m("ytd-watch-flexy", { "is-two-columns_": "" }, m("div", { id: "columns" }, m("div", { id: "primary" }, m("div", { id: "ytd-player" }, mp), m("ytd-watch-metadata")), this.side));
  }
  loadWatch(id, was) {
    const v = this.world.byId.get(id); this.watching = v; if (!(was === this.shown && this.player.media === v && !this.player.ad)) this.player.load(v);
    const set = this.relSeq = (this.relSeq || 0) + 1, list = this.rel = this.r.shuffle(this.world.playable); this.relN = 0;
    this.later(this.r.int(50, 700), () => { if (this.relSeq === set) { if (this.side.scrollTop > 200) this.world.note("recommended column still scrolled down on a new video"); this.relN = 18; this.drawRelated(); this.settleDown(); } });
    return list;
  }
  drawRelated() {
    const c = this.related, vids = this.rel.slice(0, this.relN);
    vids.forEach((v, i) => { let el = c.children[i]; if (!el) { el = this.mk("div", { class: "rel-item" }); c.append(el); } if (this.truth.get(el)?.id === v.id) return;
      const had = this.truth.has(el); this.truth.set(el, v); el.__v = v; if (had) { this.world.tally("tileReused"); el.__reusedAt = this.world.now; }
      if (had && this.world.env.reuse === "inplace") this.updateInner(el.firstElementChild, v); else el.replaceChildren(this.lockupEl(v, true)); });
    while (c.children.length > vids.length) c.lastElementChild.remove();
  }
  columnScrolled() { // YouTube loads more when you get near the end of the column
    this.side.dispatchEvent(new this.w.Event("scroll"));
    const s = this.side; if (s.scrollTop + s.clientHeight < s.scrollHeight - 300 || this.relBusy || this.relN >= this.rel.length || !this.relN) return;
    this.relBusy = true; const set = this.relSeq; this.later(this.r.int(80, 900), () => { this.relBusy = false; if (set !== this.relSeq) return; this.relN = Math.min(this.rel.length, this.relN + 12); this.drawRelated(); this.world.tally("columnMore"); });
  }

  // ---------- bookkeeping of what the script was given ----------
  onRequest(kind, body, url) {
    const ex = this.exp, W = this.world;
    if (/^(home|subs|more)$/.test(kind)) { this.feedBusy = (this.feedBusy || 0) + 1; this.feedAt = W.now; }
    if (kind === "subs") this.askedFull = this.wantFull !== false; // going Back to Podcasts only adds what's new
    if (kind === "more") {
      const f = W.feeds.get(Number(body.continuation.split(":")[1])), st = ex.feeds[f.kind];
      if (!st?.chains.some((c) => c.next === body.continuation)) W.fail("P5", `asked for page ${body.continuation}, but the next page of ${f.kind} is ${st?.chains.map((c) => c.next)}`);
      if (st) { st.sinceUser = (st.sinceUser || 0) + 1; if (st.sinceUser > 40) W.fail("P4", "over 40 pages loaded without you doing anything"); }
    }
    if (kind === "sb") (this.sbAsked ||= new Set()).add(url.slice(42, 46));
    if (kind === "edit") { const a = body.actions[0], id = a.addedVideoId || a.removedVideoId; this.lastEdit = { id, add: !!a.addedVideoId }; }
  }
  onFailed(kind) { if (/^(home|subs|more)$/.test(kind)) { this.feedBusy--; this.feedAt = this.world.now; } if (kind === "history") this.cwFails = (this.cwFails || 0) + 1; if (kind === "wl" || kind === "wlMore") this.exp.wlOk = false; }
  onDelivered(kind, truth, body) {
    const ex = this.exp, W = this.world;
    if (/^(home|subs|more)$/.test(kind)) { this.feedBusy--; this.feedAt = W.now; }
    // chains: the feed as fetched last, then (after going Back) the lists it may have been put on top of.
    if (kind === "home" || kind === "subs") { const c = { s: truth.s, at: W.now, ids: [...new Set(truth.ids)], next: truth.next }; ex.feeds[kind] = { chains: [c, ...(kind === "subs" && !this.askedFull ? ex.feeds.subs?.chains || [] : [])], sinceUser: 0 }; }
    if (kind === "more") { const c = ex.feeds[truth.kind]?.chains.find((x) => x.s === truth.s); if (c) { for (const id of truth.ids) if (!c.ids.includes(id)) c.ids.push(id); c.next = truth.next; W.tally("podcastPagesLoaded"); } }
    if (kind === "history") { ex.cw = W.continueWatching(truth, W.removed); ex.cwSnap = truth; ex.cwAt = W.now; W.tally("historyOk"); }
    if (kind === "sb") ex.sb.set(truth, W.now);
    if (kind === "wl") ex.wlOk = !truth.more; if (kind === "wlMore" && !truth.more) ex.wlOk = true;
    if (kind === "edit") ex.wlTouched.add(truth.addedVideoId || truth.removedVideoId);
  }
}

/** The video player. `media` is what is really playing; getVideoData can be ahead of it. */
class Player {
  constructor(page, el, video) {
    Object.assign(this, { page, el, video, media: null, dataId: "", playing: false, rate: 1, base: 0, baseAt: 0, ad: false, seq: 0, userIn: new Set(), undone: new Set(), lastSkip: null });
    const P = this, w = page.w;
    const def = (k, get, set) => Object.defineProperty(video, k, { configurable: true, get, set: set || (() => {}) });
    def("currentTime", () => P.now(), (t) => P.scriptSeek(Number(t)));
    def("seeking", () => !!P.seeking); def("paused", () => !P.playing); def("duration", () => P.ad ? 15 : P.media?.dur ?? NaN); def("playbackRate", () => P.rate);
    video.pause = () => P.pause(); video.play = () => { P.play(); return w.Promise.resolve(); };
    if (page.world.env.scriptWorld === "page") {
      el.getVideoData = () => ({ video_id: P.dataId, isLive: false, author: page.world.byId.get(P.dataId)?.ch.name });
      el.getAvailableQualityLevels = () => (P.ad ? ["hd720", "large", "auto"] : P.ready ? ["hd2160", "hd1440", "hd1080", "auto"] : []); el.setPlaybackQualityRange = () => {}; el.setPlaybackQuality = (q) => { P.quality = q; };
    }
  }
  now() { if (!this.media) return 0; const t = this.base + (this.playing ? ((this.page.world.now - this.baseAt) / 1000) * this.rate : 0); return Math.min(t, this.ad ? 15 : this.media.dur); }
  ev(name) { this.video.dispatchEvent(new this.page.w.Event(name)); }
  load(v) {
    const { page } = this, W = page.world, id = ++this.seq; if (!v) return;
    this.save(); this.dataId = v.id; this.ready = false; this.dying = true;
    const r = page.r, startAt = (() => { const p = W.progressOf(v.id); return p > 2 && p < 95 && r.chance(0.6) ? Math.floor((v.dur * p) / 100) : 0; })();
    page.later(r.int(20, 400), () => {
      if (this.seq !== id) return; this.stopClock(); this.ad = false; this.el.classList.remove("ad-showing"); const same = this.media === v; if (!same) this.undone = new Set(); this.media = v; this.undoAt = 0; this.dying = false; this.base = startAt; this.playing = false; this.lastSkip = null; this.heldSince = 0;
      const inside = () => { if (same) return; this.userIn = new Set(W.eligibleSegs(v).filter((s) => this.base > 0 && this.base >= s.start && this.base < s.end).map((s) => s.uuid)); this.userAt = 0; }; // resuming inside a segment: skipping or playing it are both fine
      const content = () => { inside(); if (startAt) this.ev("seeking"); this.ready = true; this.loadedAt = W.now; this.ev("loadeddata"); this.play(); W.tally("videoLoaded"); };
      if (r.chance(0.2) || W.forceAd) this.startAd(content, true); else content();
    });
  }
  startAd(then, preroll) {
    const { page } = this, W = page.world, id = this.seq; if (this.ad) return; this.page.world.log("ad starts");
    this.keep = this.now(); this.stopClock(); this.ad = true; this.el.classList.add("ad-showing"); this.base = 0; this.ev("loadeddata"); this.play();
    page.later(page.r.int(5000, 15000), () => { if (this.seq !== id) return; this.ad = false; if (W.lateAdEnd) page.later(100, () => this.el.classList.remove("ad-showing")); else this.el.classList.remove("ad-showing"); this.stopClock(); this.base = this.keep; this.page.world.log("ad ends"); if (preroll) then(); else { this.userIn = new Set(W.eligibleSegs(this.media).filter((s) => this.base >= s.start && this.base < s.end).map((s) => s.uuid)); this.userAt = 0; this.ev("seeking"); this.ev("loadeddata"); this.play(); } });
  }
  play() { if (this.playing || !this.media) return; this.playing = true; this.baseAt = this.page.world.now; this.ev("play"); this.beat(); }
  pause() { if (!this.playing) return; this.stopClock(); this.ev("pause"); }
  stopClock() { this.base = this.now(); this.playing = false; this.baseAt = this.page.world.now; if (this.timer) this.page.world.clearTimer(this.timer); this.timer = 0; }
  beat() { // "timeupdate" four times a second while playing
    this.timer = this.page.later(this.page.world.coarse ? 1000 : 250, () => {
      this.timer = 0; if (!this.playing) return; this.check(); this.ev("timeupdate");
      if (!this.playing) return;
      if (!this.ad && this.now() >= this.media.dur - 0.01) { this.stopClock(); this.ev("pause"); this.ev("ended"); this.save(); const id = this.seq;
        this.page.later(3000, () => { if (this.seq === id && this.page.shown.startsWith("/watch") && !this.page.pending && this.page.rel?.[0] && this.page.path === this.page.shown && !this.page.hash) { const n = this.page.rel.find((x) => x.id !== this.media.id); this.page.world.log("autoplay next"); this.page.world.intent = { url: "/watch?v=" + n.id }; this.page.navigate("/watch?v=" + n.id, { push: true }); } }); return; }
      this.beat();
    });
  }
  moved() { const id = this.seq, n = this.seekNo = (this.seekNo || 0) + 1; this.seeking = true; this.page.later(1, () => { if (this.seq === id) this.ev("seeking"); }); this.page.later(this.page.r.int(30, 200), () => { if (this.seekNo === n) this.seeking = false; if (this.seq === id) { this.ev("seeked"); this.ev("timeupdate"); } }); }
  jump(t) { this.base = Math.max(0, Math.min(t, this.media.dur)); this.baseAt = this.page.world.now; }
  userSeek(t) { const W = this.page.world; this.undoAt = 0; this.el.dispatchEvent(new this.page.w.MouseEvent("mousedown", { bubbles: true })); W.log("you seek to", t.toFixed(1), "in", this.media.id); this.jump(t); this.heldSince = 0; this.userIn = new Set(W.eligibleSegs(this.media).filter((s) => t >= s.start - 0.01 && t < s.end).map((s) => s.uuid)); this.userAt = W.now; this.lastSkip && (this.lastSkip = null, this.skipGone = true); this.moved(); }
  /** The script moved the playhead. Was it right to? */
  scriptSeek(t) {
    const W = this.page.world, from = this.now(), v = this.media; if (!v) return;
    W.log("script moves playhead", from.toFixed(1), "→", t.toFixed(1), "in", v.id);
    if (this.undoing) { this.undoing.to = t; this.base = t; this.baseAt = W.now; this.moved(); return; }
    if (this.ad) W.fail("S5", `jumped to ${t} during an ad`);
    else if (!this.dying) {
      const fits = (s) => Math.abs(s.end - t) < 0.02 && from >= s.start - 0.05 && from <= s.end, seg = W.eligibleSegs(v).find(fits) || W.blocks(v).find(fits);
      if (!seg) W.fail("S1", `jumped ${from.toFixed(1)} → ${t} in ${v.id}, which isn't one of this video's segments`);
      else {
        W.tally("sponsorSkip");
        if (this.undoAt && W.now - this.undoAt < 2500) W.fail("S2", `undone, then skipped again after ${W.now - this.undoAt} ms (${from.toFixed(1)} → ${t})`);
        if ((seg.uuids || [seg.uuid]).some((u) => this.userIn.has(u)) && W.now - this.userAt < 2500) W.fail("S4", `you moved into a segment yourself, and it was skipped at ${from.toFixed(1)} anyway ${(this.page.exp.sb.get(v.sha?.slice(0, 4)) || 0) > this.userAt ? "(SponsorBlock answered after you moved)" : "(overlapping segments)"}`);
        this.lastSkip = { seg, from }; this.userIn = new Set(); this.heldSince = 0;
      }
    }
    this.jump(t); this.moved();
  }
  /** Should this moment have been skipped? */
  check() {
    const W = this.page.world, p = this.page, v = this.media; if (this.ad || this.dying || !v || !p.shown.startsWith("/watch") || p.path !== p.shown || p.hash || p.scriptDead) { this.heldSince = 0; return; }
    const t = this.now(); v.sha ||= hex(sha256(new TextEncoder().encode(v.id)));
    if (!p.sbAsked?.has(v.sha.slice(0, 4)) && W.now - this.loadedAt > 5000) W.fail("S3", `never asked SponsorBlock about ${v.id}`);
    const got = p.exp.sb.get(v.sha.slice(0, 4)), segs = W.eligibleSegs(v).filter((s) => t >= s.start + 0.05 && t < s.end - 0.3);
    const block = W.blocks(v).find((b) => t >= b.start - 0.5 && t < b.end); // you chose to watch part of it: the rest of it may play too
    if (!block) this.free = null; else if (block.uuids.some((u) => this.userIn.has(u) || this.undone.has(u))) this.free = v.id + block.start;
    for (const u of [...this.userIn]) { const s = v.segs.find((x) => x.uuid === u); if (!s || t < s.start - 0.5 || t >= s.end) this.userIn.delete(u); }
    const should = !(block && this.free === v.id + block.start) && got && W.now - got > 1500 && segs.length && !segs.some((s) => this.userIn.has(s.uuid) || this.undone.has(s.uuid));
    if (!should) { this.heldSince = 0; return; }
    this.heldSince ||= W.now; if (W.now - this.heldSince > 2500) W.fail("S3", `played ${((W.now - this.heldSince) / 1000).toFixed(1)} s of a segment it should have skipped (${t.toFixed(1)} in ${v.id}, ${JSON.stringify(segs)})`);
  }
  save() { if (this.media && !this.ad) { const pct = (this.now() / this.media.dur) * 100; if (this.now() > 3) this.page.world.watched(this.media.id, pct); } }
  stop() { if (this.media) { this.save(); this.seq++; this.stopClock(); this.ad = false; this.el.classList.remove("ad-showing"); } }
}
