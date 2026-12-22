"use strict";
/* Bugs planted on purpose, in memory only (youtube.user.js itself is never
 * touched), to prove the checks can catch them. `find` must occur once. */
const MUTANTS = [
  { name: "a new row each time instead of moving it", find: 'grid.insertBefore(cw.el, contents);', put: 'grid.insertBefore(cw.el.cloneNode(true), contents);', expect: ["CW1"] },
  { name: "row below Home's videos", find: 'grid.insertBefore(cw.el, contents);', put: 'grid.appendChild(cw.el);', expect: ["CW2"] },
  { name: "repeated History entries kept", find: 'if (v && !seen.has(v.id)) {', put: 'if (v) {', also: ['!skip.has(v.id) && skip.add(v.id)', '!skip.has(v.id)'], expect: ["CW3"] },
  { name: "finished videos allowed in the row", find: 'v.progress <= CONFIG.continueWatchingMaxPercent', put: 'v.progress <= 100', env: { history: 'allwatched' }, expect: ["CW4"] },
  { name: "live videos allowed in the row", find: '.filter((v) => !v.badges.some((b) => /^live$/i.test(b)))', put: '', env: {}, runs: 24, expect: ["CW4"] },
  { name: "oldest first in the row", find: '.slice(0, CONFIG.continueWatchingMax);', put: '.reverse().slice(0, CONFIG.continueWatchingMax);', env: {}, expect: ["CW5"] },
  { name: "removal ignored by a request already running", find: 'new Set(cwHidden());', put: 'new Set(globalThis.__early || cwHidden());', also: ['cw.loading = true;', 'cw.loading = true; globalThis.__early = cwHidden();'], env: { profile: 'cw', native: 'broken', net: 'slow', storage: 'valid' }, runs: 72, expect: ["CW6", "CW12"] },
  { name: "Undo doesn't ask History again", find: 'cw.fetchedAt = 0;\n      loadContinueWatching();', put: '', env: { profile: 'cw', native: 'broken', storage: 'valid' }, runs: 72, expect: ["CW7"] },
  { name: "Home waits for History with no time limit", find: 'if ((cw.known && drawn) || late) showHome();', put: 'if (cw.known && drawn) showHome();', env: { net: 'slow', storage: 'clean' }, expect: ["CW8"] },
  { name: "blank YouTube tiles count as drawn", find: 'return !el || (!!el.querySelector', put: 'return true || (!!el.querySelector', env: { native: 'broken' }, expect: ["CW9"] },
  { name: "row never refreshed on coming Home", find: 'if (location.pathname === "/") loadContinueWatching();\n    runStep(ensureGuideEntries);', put: 'runStep(ensureGuideEntries);', env: { profile: 'cw' }, runs: 24, expect: ["CW10"] },
  { name: "Recommended shows the Subscriptions videos", find: 'renderSection("rec", rec, state.feeds.home)', put: 'renderSection("rec", subs, state.feeds.home)', expect: ["P2"] },
  { name: "first podcast shown twice", find: 'const shown = podcasts;', put: 'const shown = podcasts.concat(podcasts.slice(0, 1).map((x) => ({ ...x }))); s.tileCache.set = () => {};', expect: ["P1"] },
  { name: "choices not saved", find: 'saveOverrides();\n    render();\n    toast(msg', put: 'render();\n    toast(msg', env: { profile: 'podcasts' }, expect: ["P3"] },
  { name: "auto-loading never gives up", find: 'f.dryAutoLoads >= 3', put: 'f.dryAutoLoads >= 1e9', env: { profile: 'podcasts', stuckToken: true }, expect: ["P4"] },
  { name: "every other loaded page dropped", find: 'ingest(videos);\n        pages++;', put: 'if (pages % 2) ingest(videos);\n        pages++;', expect: ["P2"] },
  { name: "oldest subscriptions first", find: 'if (pa !== pb) return pb - pa;', put: 'if (pa !== pb) return pa - pb;', expect: ["P7"] },
  { name: "Shorts not hidden", find: 'if (!CONFIG.hideShorts) return "";', put: 'return "";', expect: ["H1"] },
  { name: "reused tile keeps the old video's age verdict", find: 'if (href !== tile.ytpodHref) {', put: 'if (!tile.ytpodHref) {', also: ['if (sure && tile.dataset.ytpodAge === href) continue;', 'if (tile.dataset.ytpodAge) continue;'], env: { profile: 'home', reuse: 'inplace' }, expect: ["H2", "H3"] },
  { name: "old-video hiding reaches Continue watching", find: 'if (tile.closest("#ytpod-cw")) continue;', put: '', expect: ["H4"] },
  { name: "column scrolling set up only on the first page", find: 'runStep(syncSideWheel);\n    if (location.pathname === "/")', put: 'if (location.pathname === "/")', env: { profile: 'player' }, expect: ["H5"] },
  { name: "late SponsorBlock reply used for the next video", find: 'if (sb.videoId !== id) return; // moved on meanwhile', put: '', env: { profile: 'player', net: 'slow' }, runs: 72, expect: ["S1"] },
  { name: "undone segment not remembered", find: 'sb.disabled.add(seg.uuid);', put: '', env: { profile: 'player' }, runs: 24, expect: ["S2"] },
  { name: "segments never loaded", find: 'if (sbIsLive(video)) return;\n    sbLoad(video, id);', put: '', env: { profile: 'player' }, expect: ["S3"] },
  { name: "skipping during ads", find: 'if (player?.classList.contains("ad-showing")) return; // an ad', put: '// an ad', env: { profile: 'player' }, runs: 72, expect: ["S5"] },
  { name: "Back doesn't close Podcasts", find: 'if (state.open) closePodcasts();\n  }', put: '}', env: { profile: 'nav', hashMode: 'ignore' }, runs: 48, expect: ["N1", "N2"] },
  { name: "sidebar links added again and again", find: 'const linkEl = (e) => document.getElementById(e.id) || linkEntry', put: 'const linkEl = (e) => linkEntry', expect: ["N3"] },
  { name: "Watch later button not updated on reused tiles", find: 'if (btn.dataset.id !== id || btn.classList.contains("ytpod-wl-on") !== on) {', put: 'if (!btn.dataset.id || btn.classList.contains("ytpod-wl-on") !== on) {', env: { profile: 'wl', reuse: 'inplace' }, expect: ["W1", "W2"] },
  { name: "second Watch later button on every check", find: 'if (tile.querySelector(".ytpod-wl")) { any = true; continue; }', put: 'if (tile.querySelectorAll(".ytpod-wl").length > 1) { any = true; continue; }', expect: ["W3"] },
  { name: "click while the Watch later list loads is forgotten", find: 'if (wl.loading) wl.changed.set(id, add);', put: '', env: { profile: 'wl', net: 'slow' }, runs: 72, expect: ["W4"] },
  { name: "Watch later button stays busy after a failure", find: '} finally {\n      wl.busy.delete(id);', put: 'wl.busy.add(id); } finally {\n      if (!wl.busy.has(id) || Math.max(0, 1)) wl.ids.size;', env: { profile: 'wl', net: 'flaky' }, expect: ["W5"] },
  { name: "one page step throws", find: 'function compactSidebar() {', put: 'function compactSidebar() { null.x;', expect: ["X2"] },
];
/** Started by runner.swift for every job. */
async function runJob(job) {
  let source = window.__source;
  if (job.mutant) { const m = MUTANTS.find((x) => x.name === job.mutant); job.env = m.env; if (source.split(m.find).length !== 2) throw new Error("planted bug doesn't fit the script: " + m.name); if (!job.control) source = source.replace(m.find, () => m.put); if (m.also && !job.control) { if (source.split(m.also[0]).length !== 2) throw new Error("planted bug doesn't fit the script: " + m.name); source = source.replace(m.also[0], () => m.also[1]); } }
  const opts = { source, trace: job.trace, env: job.env, steps: job.steps, skip: job.skip ? new Set(job.skip) : null, noTail: job.noTail, url: job.url };
  let c = null; if (job.case) { c = CASES.find((x) => x.name === job.case); Object.assign(opts, { env: { ...CALM, ...c.env }, url: c.url || "/", script: c.run });
    if (c.patch) { if (source.split(c.patch[0]).length !== 2) throw new Error("the case's change doesn't fit the script"); opts.source = source.replace(c.patch[0], () => c.patch[1]); } } // breaks something on purpose
  const out = await runOne(job.seed, opts); out.job = job; if (c?.expects) out.fails = out.fails.filter((f) => !c.expects.includes(f.code)); return out;
}
