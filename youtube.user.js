// ==UserScript==
// @name         YouTube Tweaks (Podcasts page, player, compact Home)
// @description  Separate "Podcasts" page in the sidebar, between plain "Subscriptions" and "Watch later" / "History" / "Playlists" entries; trimmed player (no subtitles/AirPlay, highest quality up to 1440p, minimal settings menu, Picture-in-Picture button, "s" toggles a 1-hour sleep timer); SponsorBlock skipping ("u" undoes), with what's skipped in yellow on the timeline; Watch later button next to the three-dots menu; compact Home grid with a "Continue watching" row.
// @version      1.23.2
// @updateURL    https://raw.githubusercontent.com/thombuilds/Userscripts/main/youtube.user.js
// @downloadURL  https://raw.githubusercontent.com/thombuilds/Userscripts/main/youtube.user.js
// @match        https://www.youtube.com/*
// @run-at       document-start
// @inject-into  auto
// @noframes
// @grant        none
// ==/UserScript==

/*
 * HOW THIS FILE IS ORGANIZED
 *   1. CONFIG              – the knobs you'll want to tweak (channels, min duration, keywords…)
 *   2. STORAGE             – localStorage helpers (your overrides, prefs)
 *   3. SMALL UTILITIES     – element builder, time/duration parsing, tree walking
 *   4. YOUTUBE DATA        – pulling videos out of ytInitialData / continuation JSON / tiles
 *   5. CLASSIFIER          – "is this a podcast?" + your per-tile overrides
 *   6. CLEANUP             – deletes the Home cache older versions saved (nothing is saved now)
 *   7. FETCHING            – background fetch of /feed/subscriptions and /, plus "load more"
 *   8. CSS                 – styles (uses YouTube's own CSS variables → dark/light for free)
 *   9. SIDEBAR ENTRY       – Subscriptions / Podcasts / Watch later / History / Playlists in the left guide, Podcasts in the mini-guide
 *  10. PODCASTS PAGE       – the overlay page, sections, tiles, buttons, toast
 *  11. NAVIGATION          – #podcasts hash, back/forward, YouTube SPA events
 *  12. PLAYER              – hide subtitles/AirPlay, force highest quality, trim the settings menu, PiP button
 *  12b. SPONSORBLOCK      – skip sponsor segments (SponsorBlock API), "u" to undo a skip, yellow marks on the timeline
 *  12c. WATCH LATER       – add/remove Watch later button next to each video's three-dots menu
 *  13. SHORTS              – hide Shorts everywhere, open /shorts/ links in the normal player
 *  14. GRID LAYOUT         – 5 tiles per row on every YouTube video grid, same as the Podcasts page
 *  14b. CONTINUE WATCHING – row of half-watched videos (from History) at the top of Home
 *  15. BOOT                – start-up + one throttled MutationObserver
 *
 * Every id / class we add starts with "ytpod-" so it never clashes with YouTube.
 *
 * WHY NO innerHTML: YouTube enforces Trusted Types, so assigning HTML strings
 * throws when this runs in the page world. Everything is built with
 * createElement (see h() below).
 *
 * WHY localStorage (not GM storage): with "@inject-into auto" the script may run
 * in the page world, where the Userscripts app gives no GM_* APIs. localStorage
 * works in both worlds and is shared with youtube.com only.
 *
 * Anything marked "UNSURE" depends on YouTube internals (JSON paths, element
 * names) that I couldn't verify and that YouTube changes now and then. If
 * something breaks, start there. With CONFIG.debug = true, `ytpod` is
 * exposed in the console (page world only), e.g.
 * ytpod.collectVideos(ytInitialData).
 */

(() => {
  "use strict";

  if (window.top !== window) return; // never inside iframes (embeds, chat…)
  if (window.__ytpodLoaded) return; // guard against double injection
  window.__ytpodLoaded = true;

  /* ======================================================================
   * 1. CONFIG
   * ==================================================================== */
  const CONFIG = {
    // Channel names (as shown on YouTube) or handles ("@lexfridman"). Case-insensitive.
    // These lists are what every computer shares. The "Always podcast" / "Not a
    // podcast" buttons only save in this browser; on the Podcasts page, "Not
    // podcasts" → "Copy for script" gives both lines to paste over these two.
    podcastChannels: [
      // "Lex Fridman",
      // "@hubermanlab",
    ],
    notPodcastChannels: [
      "@Dovydas.", "@Poatan.AlexPereira", "@DronAndrej", "@AurimasValujavicius", "@deermeatfordinner",
      "digital foundry", "@DitterBitter", "@DovydasSimasius", "@emilisjokubas", "@EnesYilmazer",
      "@GazasDugnasTV", "@Happery", "@heboxjonge", "@J1mmy", "@Jesse", "@johnnyharris", "@JonOlsson",
      "@KillTony", "Kostas Vainauskas and Mijo", "@Limpwurt", "@MatArmstrongbmx", "@matarmstrongmk2",
      "Mat Armstrong MK2", "@MrBallen", "@MrBeast", "@MyNameIsB0aty", "@N3on", "@Nadeshot", "@ohnepixelraw",
      "@OutdoorBoys", "@outdoortom9675", "@Pauliussamoska", "@pipOSRS", "@Ryantwomeyy", "@Settledrs",
      "@ShortCircuit", "@TheHamiltonCollection", "@thisis", "@TrentTheTraveler", "Trent The Traveler",
      "@unsettledrs", "@Vox", "Vox", "@whistlindiesel", "@xQcOW", "@xqcvodsandgames", "@YesTheory",
    ],

    // A video at least this long counts as a podcast.
    minDurationMinutes: 40,

    // A title matching any of these counts as a podcast, if the video is at
    // least titleMinMinutes long (so not a 2-minute clip or trailer; 0 = any length).
    titleMinMinutes: 10,
    titleKeywords: [
      /\bpodcast/i, // podcast, podcasts
      /\bepisode\b/i,
      /\bep\./i, // "Ep. 12"
      /#\d+/, // "#123"
    ],

    // Count YouTube's own "Podcast" badge (when it shows one).
    useYouTubeBadge: true,

    // What the "Always podcast" / "Not a podcast" buttons save:
    //   "channel" → applies to every video from that channel
    //   "video"   → applies to that one video only
    // Option(Alt)-click a button to use the other scope for that one click.
    overrideScope: "channel",


    // "Load more" (and the first load) keeps fetching continuation pages until it
    // finds this many new podcasts, or has fetched pagesPerLoad pages.
    minNewPerLoad: 8,
    pagesPerLoad: 3,

    // Re-fetch the feeds on opening the page if the last fetch is older than this.
    // (Coming Back to it keeps your place: see ensureFeedsLoaded.)
    refetchAfterMinutes: 10,

    // URL hash of the Podcasts page (youtube.com/#podcasts).
    hash: "podcasts",

    // Podcasts page: load more automatically when you scroll near the bottom.
    infiniteScroll: true,
    autoLoadMarginPx: 1200, // start loading this far before the actual bottom
    // Podcasts page (both tabs): hide videos labeled "N years ago" with N at
    // least this. Same rule as homeHideOlderThanYears below; 0 = show everything.
    podcastsHideOlderThanYears: 1,

    // ---- Player ----
    // Rounded corners on the video player (px). 0 = YouTube's own square corners.
    // Normal and theater mode (there the video itself, not the glow); not in fullscreen.
    playerRadius: 12,
    hideSubtitles: true, // CC button + the captions themselves
    hideAirPlay: true,
    forceHighestQuality: true,
    // Cap for that: the highest quality at or below this many lines (1440 = 1440p).
    // 0 = no cap (as high as the video goes).
    maxQuality: 1440,
    // Settings (gear) menu: only items whose label starts with one of these stay.
    // Labels are as shown in YouTube's UI language (English here).
    playerSettingsKeep: ["Quality", "Sleep timer"],
    // Picture-in-Picture button in the player controls (next to fullscreen),
    // plus the "p" key as a shortcut (ignored while typing in a text field).
    pipButton: true,
    pipKey: "p",
    // Press this key on a video to set YouTube's sleep timer (via the gear menu); press again to turn it off.
    // Set sleepKey: "" to turn it off. sleepMinutes must be one of the menu's options.
    sleepKey: "s",
    sleepMinutes: 60,
    // Scrolling the volume (two fingers on the trackpad, or a wheel) shows the
    // level in a bubble with a moving bar at the top of the video.
    volumeBubble: true,
    // Watch page: the recommended videos on the right scroll on their own,
    // so the video stays in view while you browse them.
    scrollableSidebar: true,
    // Width of the recommended videos' thumbnails, so more fit on screen.
    // 0 = YouTube's own size.
    sidebarThumbWidth: 200,
    // SponsorBlock (see section 12b): skip these segment categories automatically.
    // Others: "intro", "outro", "preview", "filler", "music_offtopic".
    // sponsorBlockUndoKey jumps back to the last skipped segment and stops skipping it;
    // only while you're within sponsorBlockUndoSeconds of where the skip landed (0 = always).
    // Channels in sponsorBlockAllowChannels are never skipped (name or @handle).
    sponsorBlock: true,
    sponsorBlockCategories: ["sponsor", "selfpromo", "interaction"],
    sponsorBlockUndoKey: "u",
    sponsorBlockUndoSeconds: 30,
    sponsorBlockAllowChannels: [],
    // What gets skipped is this color on the video's timeline ("" = no marks).
    sponsorBlockMarkColor: "#ffd600",
    // A clock button next to each video's three-dots menu (a blue check when the
    // video is already in Watch later): click to add / remove it.
    watchLaterButton: true,

    // ---- Shorts ----
    // Hide Shorts everywhere (sidebar, shelves, tiles, tabs, chips) and turn
    // /shorts/ links and pages into the normal player.
    hideShorts: true,
    shortsLabel: "Shorts", // as written in YouTube's UI language
    // Shelves (sections with a heading, e.g. "Most relevant" on Subscriptions)
    // to hide, by their title as written in YouTube's UI language.
    hideShelves: ["Most relevant", "Breaking news", "YouTube Playables"],
    // The games section ("YouTube Playables"), recognized by its links, so it never flashes.
    hidePlayables: true,
    // Left sidebar sections to hide, by their heading as written in YouTube's UI
    // language ("Subscriptions" = the list of your channels; the plain
    // Subscriptions entry below Podcasts stays).
    // "You" = Your channel, Liked videos, Your videos…; "Report history" is the
    // section with just that entry. (Watch later, History and Playlists are
    // shown below Podcasts instead.) "More" = the fold-out with Premium, Music, Gaming…
    hideGuideSections: ["Subscriptions", "You", "Explore", "More from YouTube", "Report history", "More"],
    // The links under the sidebar (About, Press, Copyright… © Google LLC).
    hideGuideFooter: true,

    // ---- Home feed ----
    // Hide Home ("For you") videos YouTube labels "N years ago" with N at least
    // this. YouTube goes from "11 months ago" to "1 year ago", so 1 = older than
    // a year. 0 = show everything. English UI only.
    homeHideOlderThanYears: 1,
    // A "Continue watching" row at the top of Home: videos from your History
    // you stopped partway through (progress between the two percentages),
    // most recently watched first, at most continueWatchingMax of them.
    continueWatching: true,
    continueWatchingMax: 5,
    continueWatchingMinPercent: 2,
    continueWatchingMaxPercent: 95,

    // ---- Grids (Home, Subscriptions, channel pages, and our Podcasts page) ----
    // Every video grid shows tilesPerRow tiles per row. In a narrow window it
    // drops columns rather than make tiles narrower than tileMinWidth px.
    // Set uniformGrids: false to leave YouTube's own grids alone.
    uniformGrids: true,
    tilesPerRow: 5,
    tileMinWidth: 200,
    tileGapX: 16,
    tileGapY: 36,

    debug: false,
  };

  const VERSION = "1.23.2"; // keep in sync with @version; shown on the Podcasts page and in the console
  const HASH = "#" + CONFIG.hash;
  const log = (...a) => CONFIG.debug && console.log("[YT Podcasts]", ...a);

  /* ======================================================================
   * 2. STORAGE
   * ==================================================================== */
  const PREFIX = "ytpod:";
  const unsaved = new Map(); // key → JSON that didn't fit (storage full): used until the page is reloaded
  const store = {
    get(key, fallback) {
      try {
        const raw = unsaved.get(key) ?? localStorage.getItem(PREFIX + key);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      const raw = JSON.stringify(value);
      try {
        localStorage.setItem(PREFIX + key, raw);
        unsaved.delete(key);
      } catch (e) {
        unsaved.set(key, raw);
        console.warn("[YT Podcasts] could not save", key, e);
      }
    },
  };

  // Saved data can be damaged or from an older version: anything of the wrong kind counts as empty.
  const normName = (s) => String(s || "").trim().toLowerCase();
  const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
  const asObj = (x) => (isObj(x) ? x : {});
  const pickEntries = (x, ok) => Object.fromEntries(Object.entries(asObj(x)).filter(([, v]) => ok(v)));

  // Your button choices. videos: { videoId: "pod" | "not" }, channels: { key: "pod" | "not" | "none" }
  // info: display info for channels marked with the buttons, keyed by the channel's
  // main key (its @handle, else its name): { name, handle }.
  const isMark = (x) => x === "pod" || x === "not" || x === "none";
  function readOverrides() {
    const o = asObj(store.get("overrides", null));
    const out = { ...o, videos: pickEntries(o.videos, isMark), channels: pickEntries(o.channels, isMark), info: pickEntries(o.info, isObj) };
    // Before 1.18.4 a mark was saved under the channel's handle and also its name,
    // which marked every other channel with that name too: keep only the handle.
    for (const [key, info] of Object.entries(out.info)) {
      const name = normName(info.name);
      if (key.startsWith("@") && name !== key && out.channels[name] && out.channels[name] === out.channels[key]) delete out.channels[name];
    }
    return out;
  }
  let overrides = readOverrides();
  const saveOverrides = () => store.set("overrides", overrides);
  // You marked something in another YouTube tab: show it here too.
  window.addEventListener("storage", (e) => {
    if (e.key !== PREFIX + "overrides") return;
    overrides = readOverrides();
    if (state.open) render();
  });

  const prefs = asObj(store.get("prefs", null));
  delete prefs.showHidden; // the "Show non-podcasts" toggle is gone (1.9)
  const savePrefs = () => store.set("prefs", prefs);

  /* ======================================================================
   * 3. SMALL UTILITIES
   * ==================================================================== */

  /** Tiny element builder: h("a", {class, href, onclick, text, style:{}}, ...children) */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false || kid === "") continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // Material "podcasts" icon, drawn as an SVG (no innerHTML).
  const PODCAST_ICON_PATH =
    "M14 12c0 .74-.4 1.38-1 1.72V22h-2v-8.28c-.6-.35-1-.98-1-1.72 0-1.1.9-2 2-2s2 .9 2 2zm-2-6c-3.31 0-6 2.69-6 6 0 1.74.75 3.31 1.94 4.4l1.42-1.42C8.53 14.25 8 13.19 8 12c0-2.21 1.79-4 4-4s4 1.79 4 4c0 1.19-.53 2.25-1.36 2.98l1.42 1.42C17.25 15.31 18 13.74 18 12c0-3.31-2.69-6-6-6zm0-4C6.48 2 2 6.48 2 12c0 2.85 1.2 5.41 3.11 7.24l1.42-1.42C4.98 16.36 4 14.29 4 12c0-4.41 3.59-8 8-8s8 3.59 8 8c0 2.29-.98 4.36-2.53 5.82l1.42 1.42C20.8 17.41 22 14.85 22 12c0-5.52-4.48-10-10-10z";
  // Material "subscriptions" icon.
  const SUBS_ICON_PATH =
    "M20 8H4V6h16v2zm-2-6H6v2h12V2zm4 10v8c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2v-8c0-1.1.9-2 2-2h16c1.1 0 2 .9 2 2zm-6 4-6-3.27v6.53L16 16z";
  // Material "watch_later" icon.
  const WL_ICON_PATH =
    "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm4.2 14.2L11 13V7h1.5v5.2l4.5 2.7-.8 1.3z";
  // Material "history" icon.
  const HISTORY_ICON_PATH =
    "M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z";
  // Material "playlist_play" icon.
  const PLAYLISTS_ICON_PATH = "M3 10h11v2H3zm0-4h11v2H3zm0 8h7v2H3zm13-1v8l6-4z";
  const podcastIcon = () => svgIcon(PODCAST_ICON_PATH);
  function svgIcon(d) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }

  /**
   * A video's thumbnail: 1280 px wide, or 320 px for videos that have no large
   * one (YouTube then sends a 120 px placeholder).
   */
  function thumbImg(id) {
    const url = (name) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${name}.jpg`;
    // loading before src: Safari ignores "lazy" once src is set, and fetches every thumbnail at once.
    const img = h("img", { loading: "lazy", src: url("hq720"), alt: "" });
    const small = () => { if (!img.src.includes("/mqdefault")) img.src = url("mqdefault"); };
    img.addEventListener("load", () => img.naturalWidth <= 120 && small());
    img.addEventListener("error", small);
    return img;
  }

  // "1:02:33" / "45:10"
  const DUR_RE = /^\d{1,3}(?::\d{2}){1,2}$/;
  const parseDuration = (t) =>
    t && DUR_RE.test(t.trim()) ? t.trim().split(":").reduce((a, b) => a * 60 + Number(b), 0) : null;

  // "3 days ago", "Streamed 2 weeks ago", and YouTube's newer short forms
  // "3d ago", "22h ago", "1mo ago", "5m ago" (m = minutes, mo = months).
  // English UI only; other languages just show YouTube's text and sort after the dated ones.
  const AGO_RE =
    /(\d+)\s*(seconds?|secs?|minutes?|mins?|months?|mos?|hours?|hrs?|days?|weeks?|wks?|years?|yrs?|s|m|h|d|w|y)\s+ago\b/i;
  // "862K views", "1 view", "1.2K watching" (live). English UI only.
  // Newer layouts drop the word and show just "862K" after a play icon.
  const VIEWS_RE = /\b(views?|watching)\b/i;
  const BARE_COUNT_RE = /^\d[\d.,]*\s*[KMB]?$/i;
  function viewsFrom(parts) {
    const worded = parts.find((t) => /\d/.test(t) && VIEWS_RE.test(t));
    if (worded) return worded;
    const bare = parts.find((t) => BARE_COUNT_RE.test(t.trim()));
    return bare ? `${bare.trim()} views` : "";
  }
  const UNIT_SEC = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
  function unitOf(u) {
    u = u.toLowerCase();
    if (u.startsWith("mo")) return "month";
    if (u.startsWith("m")) return "minute";
    return { s: "second", h: "hour", d: "day", w: "week", y: "year" }[u[0]];
  }
  function ageToTimestamp(text, base) {
    const m = AGO_RE.exec(text || "");
    return m ? base - Number(m[1]) * UNIT_SEC[unitOf(m[2])] * 1000 : null;
  }
  /** The unit of "3 days ago" ("day"), or null. Tells how exact publishedAt really is. */
  function ageUnit(text) {
    const m = AGO_RE.exec(text || "");
    return m ? unitOf(m[2]) : null;
  }
  /** "Nov 18" (adds the year if it isn't this year). */
  function shortDate(ts) {
    const d = new Date(ts);
    const opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString("en-US", opts);
  }
  function formatAgo(ms) {
    const s = Math.max(0, ms / 1000);
    for (const u of ["year", "month", "week", "day", "hour", "minute"]) {
      const n = Math.floor(s / UNIT_SEC[u]);
      if (n >= 1) return `${n} ${u}${n > 1 ? "s" : ""} ago`;
    }
    return "just now";
  }

  /** Depth-first walk over a JSON tree. visit(obj) returns true to skip that obj's children. */
  function walk(node, visit) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node) walk(x, visit);
      return;
    }
    if (visit(node)) return;
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === "object") walk(v, visit);
    }
  }

  /** YouTube text objects: {simpleText} | {runs:[{text}]} | {content} | "string" */
  function textOf(t) {
    if (!t) return "";
    if (typeof t === "string") return t;
    if (typeof t.simpleText === "string") return t.simpleText;
    if (Array.isArray(t.runs)) return t.runs.map((r) => r.text || "").join("");
    if (typeof t.content === "string") return t.content;
    return "";
  }

  function waitFor(fn, timeout = 10000) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      (function poll() {
        const r = fn();
        if (r || Date.now() - t0 > timeout) return resolve(r);
        setTimeout(poll, 200);
      })();
    });
  }

  // Page world = we can see YouTube's own JS objects (ytcfg, Polymer .data).
  const inPageWorld = () => {
    try {
      return typeof window.ytcfg?.get === "function";
    } catch {
      return false;
    }
  };

  /* ======================================================================
   * 4. YOUTUBE DATA
   *    Every source ends up as the same plain "video" object:
   *    { id, title, channel, channelUrl, channelId, durationText, durationSec,
   *      publishedText, viewsText, progress (0-100), badges: [strings] }
   * ==================================================================== */

  function makeVideo(o) {
    if (!o.id) return null;
    const durationText = (o.durationText || "").trim();
    return {
      id: o.id,
      title: (o.title || "").trim(),
      channel: (o.channel || "").trim(),
      channelUrl: o.channelUrl || "",
      channelId: o.channelId || "", // "UC…": needed to open the channel without a page reload
      durationText,
      durationSec: parseDuration(durationText),
      publishedText: (o.publishedText || "").trim(),
      viewsText: (o.viewsText || "").trim(), // "862K views" / "1.2K watching"
      progress: Number(o.progress) || 0,
      badges: (o.badges || []).map((b) => String(b).trim()).filter(Boolean),
    };
  }

  /** Classic videoRenderer / gridVideoRenderer. UNSURE: paths as of 2024-2026. */
  function fromVideoRenderer(r) {
    if (!r?.videoId) return null;
    if (r.upcomingEventData) return null; // scheduled premieres / streams: not watchable yet
    const overlays = r.thumbnailOverlays || [];
    const timeOv = overlays.find((o) => o.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer;
    const resume = overlays.find((o) => o.thumbnailOverlayResumePlaybackRenderer)?.thumbnailOverlayResumePlaybackRenderer;
    const owner = r.ownerText || r.shortBylineText || r.longBylineText;
    const ownerNav = owner?.runs?.[0]?.navigationEndpoint;
    const badges = [...(r.badges || []), ...(r.ownerBadges || [])]
      .map((b) => b.metadataBadgeRenderer?.label || b.metadataBadgeRenderer?.tooltip || "")
      .filter(Boolean);
    if (timeOv?.style === "LIVE") badges.push("LIVE");
    return makeVideo({
      id: r.videoId,
      title: textOf(r.title) || r.title?.accessibility?.accessibilityData?.label,
      channel: textOf(owner),
      channelUrl: ownerNav?.browseEndpoint?.canonicalBaseUrl || ownerNav?.commandMetadata?.webCommandMetadata?.url,
      channelId: ownerNav?.browseEndpoint?.browseId,
      durationText: textOf(r.lengthText) || textOf(timeOv?.text),
      publishedText: textOf(r.publishedTimeText),
      viewsText: textOf(r.shortViewCountText) || textOf(r.viewCountText),
      progress: resume?.percentDurationWatched,
      badges,
    });
  }

  /** Newer lockupViewModel (Home and Subscriptions are moving to it). UNSURE: all paths. */
  function fromLockup(l) {
    if (!l?.contentId) return null;
    if (l.contentType && l.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO") return null; // playlists, mixes…
    const md = l.metadata?.lockupMetadataViewModel || {};
    const rows = md.metadata?.contentMetadataViewModel?.metadataRows || [];
    const firstRow = rows[0]?.metadataParts || [];
    const parts = rows.flatMap((r) => (r.metadataParts || []).map((p) => textOf(p.text)).filter(Boolean));

    let owner = null;
    walk([md.image, firstRow], (o) => {
      if (o.browseEndpoint?.canonicalBaseUrl) owner ||= o.browseEndpoint;
      return false;
    });

    // Thumbnail overlays: duration badge + watched progress bar. UNSURE: names.
    const badgeTexts = [];
    let progress = 0;
    walk(l.contentImage, (o) => {
      if (o.thumbnailBadgeViewModel) badgeTexts.push(textOf(o.thumbnailBadgeViewModel.text));
      if (typeof o.startPercent === "number") progress = Math.max(progress, o.startPercent);
      if (typeof o.percentDurationWatched === "number") progress = Math.max(progress, o.percentDurationWatched);
      return false;
    });
    // Badges in the metadata area (e.g. "New"; maybe "Podcast"). UNSURE.
    walk(md, (o) => {
      if (o.badgeViewModel) badgeTexts.push(textOf(o.badgeViewModel.badgeText));
      return false;
    });

    // Scheduled premieres / streams: not watchable yet. English UI only.
    if (badgeTexts.some((t) => /^upcoming$/i.test(t.trim())) || parts.some((t) => /^(?:scheduled for|premieres)\b.*\d/i.test(t))) return null;

    return makeVideo({
      id: l.contentId,
      title: textOf(md.title),
      channel: textOf(firstRow[0]?.text),
      channelUrl: owner?.canonicalBaseUrl,
      channelId: owner?.browseId,
      durationText: badgeTexts.find((t) => DUR_RE.test(t.trim())) || "",
      publishedText: parts.find((t) => AGO_RE.test(t)) || "",
      viewsText: viewsFrom(parts),
      progress,
      badges: [...badgeTexts, ...parts.filter((t) => t.length <= 20)],
    });
  }

  /**
   * Find every video plus the "next page" token anywhere in a ytInitialData or
   * browse-continuation response. Shorts (reelItemRenderer /
   * shortsLockupViewModel) are not video renderers, so they're skipped.
   */
  function collectVideos(root) {
    const videos = [];
    const seen = new Set();
    let token = null;
    walk(root, (o) => {
      // UNSURE: ad wrapper names. Skip them so promoted videos never show up.
      if (o.adSlotRenderer || o.promotedVideoRenderer || o.inFeedAdLayoutRenderer) return true;
      if (o.continuationItemRenderer) {
        walk(o.continuationItemRenderer, (c) => {
          if (c.continuationCommand?.token) token = c.continuationCommand.token;
          return false;
        });
        return true;
      }
      let v;
      if (o.videoRenderer) v = fromVideoRenderer(o.videoRenderer);
      else if (o.gridVideoRenderer) v = fromVideoRenderer(o.gridVideoRenderer);
      else if (o.lockupViewModel) v = fromLockup(o.lockupViewModel);
      else return false;
      if (v && !seen.has(v.id)) {
        seen.add(v.id);
        videos.push(v);
      }
      return true;
    });
    return { videos, token };
  }

  /** Slice a balanced {...} JSON object out of a big string, starting at a "{". */
  function sliceBalanced(s, start) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        depth--;
        if (depth === 0) return s.slice(start, i + 1);
      }
    }
    return null;
  }

  /** Decode a single-quoted JS string literal body ('\x7b\x22…'). */
  function decodeJsString(raw) {
    const simple = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", 0: "\0" };
    return raw.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g, (_, e) => {
      if (e.length === 3 && e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
      if (e.length === 5 && e[0] === "u") return String.fromCharCode(parseInt(e.slice(1), 16));
      return simple[e] ?? e;
    });
  }

  /** ytInitialData from a fetched HTML page. UNSURE: marker spellings. */
  function parseInitialData(html) {
    for (const marker of ["var ytInitialData = ", 'window["ytInitialData"] = ', "ytInitialData = "]) {
      const i = html.indexOf(marker);
      if (i < 0) continue;
      let j = i + marker.length;
      while (html[j] === " ") j++;
      try {
        if (html[j] === "{") {
          const s = sliceBalanced(html, j);
          if (s) return JSON.parse(s);
        } else if (html[j] === "'") {
          // Some variants ship it as an escaped string literal.
          let k = j + 1;
          while (k < html.length && !(html[k] === "'" && html[k - 1] !== "\\")) k++;
          return JSON.parse(decodeJsString(html.slice(j + 1, k)));
        }
      } catch (e) {
        log("ytInitialData parse failed for marker", marker, e);
      }
    }
    return null;
  }

  /** All ytcfg.set({...}) blocks of a fetched page, merged. Needed for continuation requests. */
  function parseYtcfg(html) {
    const out = {};
    let i = 0;
    while ((i = html.indexOf("ytcfg.set({", i)) >= 0) {
      const s = sliceBalanced(html, i + 10);
      if (s) {
        try {
          Object.assign(out, JSON.parse(s));
        } catch {
          /* not every block is strict JSON; fine */
        }
      }
      i += 10;
    }
    return out;
  }

  /* ======================================================================
   * 5. CLASSIFIER
   *    Order: your button override (video, then channel) → notPodcastChannels →
   *    podcastChannels → YouTube "Podcast" badge → duration → title keywords.
   * ==================================================================== */

  /**
   * What a channel can be listed under: its @handle, then its name. Different
   * channels can share a name, so your marks are saved under the handle
   * (mainKey) whenever it's known. Names are for the script's lists, and for
   * marks and videos that come without a handle.
   */
  function channelKeys(v) {
    const name = normName(v.channel);
    return [normName(channelHandle(v)) || handleNamed(name), name].filter(Boolean);
  }

  /** The handle of a channel you marked, by its name; "" if there's none. */
  function handleNamed(name) {
    return (name && Object.keys(overrides.info).find((k) => k.startsWith("@") && normName(overrides.info[k].name) === name)) || "";
  }

  /** "@handle" from the channel URL, or "". */
  function channelHandle(v) {
    const m = /\/(@[^/?#]+)/.exec(v.channelUrl || "");
    return m ? decodeURIComponent(m[1]) : "";
  }

  /** The key a channel's mark is saved under: its @handle if known, else its name. */
  const mainKey = (v) => channelKeys(v)[0] || "";

  const inList = (list, v) => {
    const keys = channelKeys(v);
    return list.some((x) => keys.includes(normName(x)));
  };

  // The script's lists as { key: "pod" | "not" } (notPodcastChannels wins a tie).
  const scriptMarks = {};
  for (const x of CONFIG.podcastChannels) scriptMarks[normName(x)] = "pod";
  for (const x of CONFIG.notPodcastChannels) scriptMarks[normName(x)] = "not";

  /**
   * What applies to this tile: your button choice (video, then channel), else
   * the script's lists. Local "none" means "you removed it; ignore the script's
   * list for this channel". → { val: "pod" | "not", scope, from } or null
   */
  function overrideFor(v) {
    if (overrides.videos[v.id]) return { val: overrides.videos[v.id], scope: "video", from: "you" };
    const keys = channelKeys(v);
    for (const k of keys) {
      const val = overrides.channels[k];
      if (val === "none") return null;
      if (val) return { val, scope: "channel", from: "you" };
    }
    for (const k of keys) if (scriptMarks[k]) return { val: scriptMarks[k], scope: "channel", from: "script" };
    return null;
  }

  /** → { isPodcast, reason } */
  function classify(v) {
    const ov = overrideFor(v);
    if (ov?.from === "you") return { isPodcast: ov.val === "pod", reason: `Marked by you (${ov.scope === "video" ? "this video" : "channel"})` };
    if (ov) return { isPodcast: ov.val === "pod", reason: ov.val === "pod" ? "In podcastChannels" : "In notPodcastChannels" };
    // UNSURE: whether/where YouTube exposes a "Podcast" label on feed tiles.
    if (CONFIG.useYouTubeBadge && v.badges?.some((b) => /^podcast$/i.test(b))) return { isPodcast: true, reason: "YouTube Podcast badge" };
    if (v.durationSec != null && v.durationSec >= CONFIG.minDurationMinutes * 60)
      return { isPodcast: true, reason: `≥ ${CONFIG.minDurationMinutes} min` };
    const longEnough = v.durationSec == null || v.durationSec >= CONFIG.titleMinMinutes * 60; // null: live
    const kw = longEnough && CONFIG.titleKeywords.find((re) => re.test(v.title || ""));
    if (kw) return { isPodcast: true, reason: `Title: “${(v.title.match(kw) || [""])[0]}”` };
    return { isPodcast: false, reason: "No podcast signal" };
  }

  /** Too old for the Podcasts page (CONFIG.podcastsHideOlderThanYears)? No upload time (live…) = no. */
  function tooOldForPodcasts(v) {
    const minYears = CONFIG.podcastsHideOlderThanYears;
    const m = minYears ? AGO_RE.exec(v.publishedText || "") : null;
    return !!m && unitOf(m[2]) === "year" && Number(m[1]) >= minYears;
  }

  /** Remember a channel's name and handle so the Marked channels list can show it. → changed? */
  function rememberChannel(v) {
    const key = mainKey(v);
    if (!key) return false;
    const info = { name: v.channel || "", handle: channelHandle(v) || (key.startsWith("@") ? overrides.info[key]?.handle || key : "") };
    const old = overrides.info[key];
    if (old && old.name === info.name && old.handle === info.handle) return false;
    overrides.info[key] = info;
    return true;
  }

  /** Drop your choice for this video's channel; if the script lists it, store "none" so it stays off. */
  function clearChannel(v) {
    const keys = channelKeys(v); // before the info goes: a missing handle is looked up there
    for (const k of keys) if (k === keys[0] || overrides.channels[k] !== "none") delete overrides.channels[k];
    const info = overrides.info[keys[0]] || { name: v.channel || "", handle: channelHandle(v) };
    delete overrides.info[keys[0]];
    if (!overrides.channels[keys[1]] && keys.some((k) => scriptMarks[k])) {
      overrides.channels[keys[0]] = "none";
      overrides.info[keys[0]] = info;
    }
  }

  /** The same for an entry of the Marked channels list, under every key it's known by. */
  function clearChannelKeys(keys) {
    for (const k of keys) {
      delete overrides.channels[k];
      delete overrides.info[k];
    }
    if (keys.some((k) => scriptMarks[k])) for (const k of keys) overrides.channels[k] = "none";
  }

  /** Change overrides (fn returns the toast message), save, re-render, and offer Undo. */
  function changeOverrides(fn) {
    overrides = readOverrides(); // another tab may have saved choices since
    const before = JSON.parse(JSON.stringify(overrides));
    const msg = fn();
    const after = JSON.parse(JSON.stringify(overrides));
    saveOverrides();
    render();
    toast(msg, () => {
      // Put back only what this change touched, so choices made elsewhere meanwhile stay.
      overrides = readOverrides();
      for (const part of ["videos", "channels", "info"]) {
        for (const k of Object.keys({ ...before[part], ...after[part] })) {
          if (JSON.stringify(before[part][k]) === JSON.stringify(after[part][k])) continue;
          if (k in before[part]) overrides[part][k] = before[part][k];
          else delete overrides[part][k];
        }
      }
      saveOverrides();
      render();
    });
  }

  /**
   * Button handler. Clicking the button that's already on clears the override.
   * Clicking with Alt flips CONFIG.overrideScope for that one click.
   */
  function setOverride(v, val, flipScope) {
    const scope = (CONFIG.overrideScope === "video") !== !!flipScope ? "video" : "channel";
    const current = overrideFor(v);
    changeOverrides(() => {
      if (current?.val === val) {
        // Toggle off whatever made this button "on".
        if (current.scope === "video") delete overrides.videos[v.id];
        else clearChannel(v);
        return "Override cleared";
      }
      delete overrides.videos[v.id];
      if (scope === "video") {
        overrides.videos[v.id] = val;
        return `This video → ${val === "pod" ? "always podcast" : "not a podcast"}`;
      }
      const key = mainKey(v);
      const info = overrides.info[key];
      clearChannel(v);
      if (key) overrides.channels[key] = val;
      if (info) overrides.info[key] = info;
      rememberChannel(v);
      return `${v.channel || "Channel"} → ${val === "pod" ? "always podcast" : "not a podcast"}`;
    });
  }

  /**
   * Channels marked "pod" or "not", one entry per channel, from your buttons
   * and the script's lists. → [{ keys, name, handle, label, inScript }]
   */
  function markedChannels(val) {
    // Every known key (name or handle) → the channel's main key.
    const alias = {};
    for (const [key, info] of Object.entries(overrides.info)) {
      alias[key] = key;
      if (info.name) alias[normName(info.name)] ||= key;
      if (info.handle) alias[normName(info.handle)] ||= key;
    }
    // Old marks saved by name only ("digital foundry"): match them to a known
    // handle spelled the same without spaces ("@digitalfoundry", "@outdoortom9675").
    const handles = [...Object.keys(scriptMarks), ...Object.keys(overrides.channels)].filter((k) => k.startsWith("@"));
    for (const k of Object.keys(overrides.channels)) {
      if (alias[k] || k.startsWith("@")) continue;
      const squashed = k.replace(/[^a-z0-9]/g, "");
      const hit = squashed && handles.find((hk) => {
        const bare = hk.slice(1).replace(/[^a-z0-9]/g, "");
        return bare === squashed || (bare.startsWith(squashed) && /^\d+$/.test(bare.slice(squashed.length)));
      });
      if (hit) alias[k] = alias[hit] || hit;
    }
    const byKey = new Map();
    const add = (rawKey, label, fromScript) => {
      const key = alias[rawKey] || rawKey;
      let e = byKey.get(key);
      if (!e) {
        const info = overrides.info[key] || {};
        e = { keys: new Set([key]), name: info.name || "", handle: info.handle || (label.startsWith("@") ? label : ""), label, inScript: false };
        byKey.set(key, e);
      }
      e.keys.add(rawKey);
      if (fromScript) e.inScript = true;
    };
    for (const [k, v] of Object.entries(overrides.channels)) if (v === val) add(k, k, false);
    const list = val === "pod" ? CONFIG.podcastChannels : CONFIG.notPodcastChannels;
    for (const x of list) {
      const k = normName(x);
      const mine = overrides.channels[k] ?? overrides.channels[alias[k]];
      if (scriptMarks[k] === val && (!mine || mine === val)) add(k, x.trim(), true);
    }
    const out = [...byKey.values()].map((e) => ({ ...e, keys: [...e.keys] }));
    // Include every key that points at the same channel, so removing clears them all.
    for (const e of out) for (const [k, main] of Object.entries(alias)) if (main === e.keys[0] && !e.keys.includes(k)) e.keys.push(k);
    for (const e of out) e.display = e.name || e.label;
    return out.sort((a, b) => a.display.localeCompare(b.display, undefined, { sensitivity: "base" }));
  }

  /** The two CONFIG lines with everything currently marked. */
  function configLines() {
    const line = (name, val) => {
      const items = markedChannels(val).map((e) => e.handle || e.name || e.label);
      return `${name}: [${[...new Set(items)].map((x) => JSON.stringify(x)).join(", ")}],`;
    };
    return line("podcastChannels", "pod") + "\n" + line("notPodcastChannels", "not");
  }

  // Copy text to the clipboard; true if it worked.
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = h("textarea", { style: { position: "fixed", top: "0", left: "0", opacity: "0" } });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        /* no luck */
      }
      ta.remove();
      return ok;
    }
  }

  /* ======================================================================
   * 6. CLEANUP
   *    Versions before 1.6 remembered podcast tiles seen on Home. Recommended
   *    now comes only from a fresh load of your Home feed, so delete that list.
   * ==================================================================== */
  try {
    localStorage.removeItem(PREFIX + "cache");
  } catch {
    /* ignore */
  }

  /* ======================================================================
   * 7. FETCHING
   * ==================================================================== */

  let parsedCfg = {}; // ytcfg read from fetched HTML (fallback for the content world)
  function cfg(key) {
    try {
      const v = window.ytcfg?.get?.(key);
      if (v != null) return v;
    } catch {
      /* content world */
    }
    return parsedCfg[key];
  }

  async function sha1Hex(str) {
    const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** Signed-in innertube requests need SAPISIDHASH auth. UNSURE: exact current format. */
  async function authHeader() {
    const cookies = {};
    for (const c of document.cookie.split(/;\s*/)) {
      const i = c.indexOf("=");
      if (i > 0) cookies[c.slice(0, i)] = c.slice(i + 1);
    }
    const ts = Math.floor(Date.now() / 1000);
    const make = async (name, val) => (val ? `${name} ${ts}_${await sha1Hex(`${ts} ${val} ${location.origin}`)}` : null);
    const parts = await Promise.all([
      make("SAPISIDHASH", cookies.SAPISID || cookies["__Secure-3PAPISID"]),
      make("SAPISID1PHASH", cookies["__Secure-1PAPISID"]),
      make("SAPISID3PHASH", cookies["__Secure-3PAPISID"]),
    ]);
    return parts.filter(Boolean).join(" ") || null;
  }

  /** GET an HTML page (same origin, your cookies) → its ytInitialData. */
  async function fetchInitialData(path) {
    const res = await fetch(path, { credentials: "include", headers: { Accept: "text/html" } });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
    const html = await res.text();
    Object.assign(parsedCfg, parseYtcfg(html));
    const data = parseInitialData(html);
    if (!data) throw new Error("Couldn't find ytInitialData (consent page, or YouTube changed?)");
    return data;
  }

  /** POST /youtubei/v1/browse with a continuation token → next page JSON. */
  function fetchContinuation(token) {
    return innertubePost("browse", { continuation: token });
  }

  /** POST /youtubei/v1/<endpoint> as the signed-in user → response JSON. UNSURE: headers. */
  async function innertubePost(endpoint, body) {
    const context = cfg("INNERTUBE_CONTEXT");
    if (!context) throw new Error("Missing INNERTUBE_CONTEXT");
    const headers = {
      "Content-Type": "application/json",
      "X-Youtube-Client-Name": String(cfg("INNERTUBE_CONTEXT_CLIENT_NAME") ?? 1),
      "X-Youtube-Client-Version": cfg("INNERTUBE_CLIENT_VERSION") || context.client?.clientVersion || "",
      "X-Origin": location.origin,
      "X-Goog-AuthUser": String(cfg("SESSION_INDEX") ?? 0),
    };
    const visitor = context.client?.visitorData || cfg("VISITOR_DATA");
    if (visitor) headers["X-Goog-Visitor-Id"] = visitor;
    const pageId = cfg("DELEGATED_SESSION_ID"); // brand accounts
    if (pageId) headers["X-Goog-PageId"] = pageId;
    const auth = await authHeader();
    if (auth) headers.Authorization = auth;
    const key = cfg("INNERTUBE_API_KEY");
    const url = `/youtubei/v1/${endpoint}?prettyPrint=false${key ? "&key=" + encodeURIComponent(key) : ""}`;
    const res = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ context, ...body }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${endpoint}`);
    return res.json();
  }

  // loading: false, or what's being loaded: "first" (a new first page), "more" or "top" (see refreshOnTop).
  // again: you clicked Refresh meanwhile, so load a new first page after that.
  const newFeed = (path) => ({ path, items: new Map(), token: null, loading: false, again: false, error: null, fetchedAt: 0, baseTime: 0, dryAutoLoads: 0 });

  const state = {
    open: false,
    savedScroll: 0,
    order: 0, // running counter = feed order, used as a sort tiebreaker
    feeds: { subs: newFeed("/feed/subscriptions"), home: newFeed("/") },
  };

  /**
   * Load a feed. more=false: fresh first page (replaces what we had).
   * Either way, keep fetching continuation pages until minNewPerLoad new
   * podcasts turn up or pagesPerLoad pages have been fetched.
   * auto=true: triggered by scrolling (see maybeAutoLoad).
   * top=true: only add what's new on top of the list (see refreshOnTop).
   */
  async function loadFeed(kind, { more = false, auto = false, top = false } = {}) {
    const f = state.feeds[kind];
    if (f.loading) {
      if (!more && !top && f.loading !== "first") f.again = true;
      return;
    }
    f.loading = top ? "top" : more ? "more" : "first";
    f.error = null;
    render();
    let newPods = 0;
    const ingest = (videos) => {
      for (const v of videos) {
        if (f.items.has(v.id)) continue;
        v.order = ++state.order;
        stampAge(v, f.baseTime);
        f.items.set(v.id, v);
        if (classify(v).isPodcast && !tooOldForPodcasts(v)) newPods++;
      }
    };
    try {
      let pages = 0;
      if (top) {
        await refreshOnTop(f);
        renderInPlace();
        return;
      }
      if (!more) {
        const data = await fetchInitialData(f.path);
        f.items = new Map();
        f.baseTime = f.fetchedAt = Date.now();
        const { videos, token } = collectVideos(data);
        f.token = token;
        ingest(videos);
        pages = 1;
        if (!videos.length && !token)
          throw new Error(kind === "subs" ? "No videos found. Are you signed in?" : "No videos found on Home.");
        render();
      }
      while (f.token && pages < CONFIG.pagesPerLoad && newPods < CONFIG.minNewPerLoad && !f.again) {
        const { videos, token } = collectVideos(await fetchContinuation(f.token));
        f.token = token;
        ingest(videos);
        pages++;
        render();
        if (!videos.length) break;
      }
    } catch (e) {
      console.warn("[YT Podcasts]", kind, e);
      if (!top) f.error = e.message || String(e); // else the list is still there, just not updated
    } finally {
      f.loading = false;
      // Several automatic loads in a row with no podcasts: stop auto-loading
      // (the button still works, and clicking it re-enables auto-loading).
      f.dryAutoLoads = auto && newPods === 0 ? f.dryAutoLoads + 1 : 0;
      const again = f.again;
      f.again = false;
      render();
      if (again) loadFeed(kind);
      else setTimeout(maybeAutoLoad, 300); // still at the bottom (or page not full yet)? keep going
    }
  }

  function stampAge(v, base) {
    v.publishedAt = ageToTimestamp(v.publishedText, base);
    v.publishedUnit = ageUnit(v.publishedText);
  }

  /**
   * You came Back to an old list: fetch the newest page and put it on top, so
   * your place further down stays. "Load more" still continues where the old
   * list ended. If the new pages don't reach the old list (within
   * pagesPerLoad), there would be a gap, so they replace it.
   */
  async function refreshOnTop(f) {
    let { videos, token } = collectVideos(await fetchInitialData(f.path));
    if (!videos.length) return;
    const base = Date.now();
    const fresh = new Map();
    const meets = () => {
      for (const v of videos) {
        stampAge(v, base);
        if (!fresh.has(v.id)) fresh.set(v.id, v);
      }
      // The feed is newest first, so nothing new comes after a video we had. Live ones (no upload time) can be anywhere.
      return videos.some((v) => v.publishedAt != null && f.items.has(v.id));
    };
    let joined = meets();
    for (let pages = 1; !joined && token && pages < CONFIG.pagesPerLoad; pages++) {
      ({ videos, token } = collectVideos(await fetchContinuation(token)));
      joined = meets();
    }
    const old = joined ? [...f.items.values()].filter((v) => !fresh.has(v.id)) : [];
    if (!joined) {
      f.token = token;
      f.baseTime = base;
    }
    f.items = new Map([...fresh.values(), ...old].map((v) => [v.id, v]));
    for (const v of f.items.values()) v.order = ++state.order;
    f.fetchedAt = base;
  }

  /** Infinite scroll: load more for the visible tab when you're near the bottom of our page. */
  function maybeAutoLoad() {
    if (!CONFIG.infiniteScroll || !state.open || !pageEl) return;
    const f = state.feeds[prefs.tab === "subs" ? "subs" : "home"];
    if (f.loading || !f.token || !f.fetchedAt || f.error || f.dryAutoLoads >= 3) return;
    if (pageEl.scrollTop + pageEl.clientHeight < pageEl.scrollHeight - CONFIG.autoLoadMarginPx) return;
    loadFeed(prefs.tab === "subs" ? "subs" : "home", { more: true, auto: true });
  }

  /**
   * force: you clicked Refresh. back: you came Back to the page (from a video,
   * say), so your place in the lists matters: Subscriptions only gets what's
   * new on top, and Recommended (different every time) stays as you left it.
   */
  function ensureFeedsLoaded({ force = false, back = false } = {}) {
    const staleMs = CONFIG.refetchAfterMinutes * 60000;
    for (const kind of ["subs", "home"]) {
      const f = state.feeds[kind];
      const stale = Date.now() - f.fetchedAt > staleMs;
      if (force || !f.fetchedAt || (stale && !back)) loadFeed(kind);
      else if (stale && kind === "subs") loadFeed(kind, { top: true });
    }
  }

  /* ======================================================================
   * 8. CSS
   *    YouTube's --yt-spec-* variables switch with dark/light mode, so we use
   *    them, with fallbacks for light (default) and dark (html[dark]).
   * ==================================================================== */
  const CSS = `
    #ytpod-page, #ytpod-cw, .ytpod-guide-entry, .ytpod-mini-entry, #ytpod-toast {
      --ytpod-text:  var(--yt-spec-text-primary, #0f0f0f);
      --ytpod-text2: var(--yt-spec-text-secondary, #606060);
      --ytpod-hover: var(--yt-spec-10-percent-layer, rgba(0,0,0,.1));
      --ytpod-chip:  var(--yt-spec-badge-chip-background, rgba(0,0,0,.05));
      --ytpod-bg:    var(--yt-spec-base-background, #fff);
      --ytpod-red:   var(--yt-spec-static-brand-red, #f00);
      --ytpod-blue:  var(--yt-spec-call-to-action, #065fd4);
    }
    html[dark] #ytpod-page, html[dark] #ytpod-cw, html[dark] .ytpod-guide-entry, html[dark] .ytpod-mini-entry, html[dark] #ytpod-toast {
      --ytpod-text:  var(--yt-spec-text-primary, #f1f1f1);
      --ytpod-text2: var(--yt-spec-text-secondary, #aaa);
      --ytpod-hover: var(--yt-spec-10-percent-layer, rgba(255,255,255,.1));
      --ytpod-chip:  var(--yt-spec-badge-chip-background, rgba(255,255,255,.1));
      --ytpod-bg:    var(--yt-spec-base-background, #0f0f0f);
      --ytpod-blue:  var(--yt-spec-call-to-action, #3ea6ff);
    }

    /* The full guide stays invisible until our entries are in it (see ensureGuideEntries),
       so it doesn't draw once without them and then jump. Fallback: shown after 3 s (boot). */
    html:not(.ytpod-guide-ready) ytd-guide-renderer { visibility: hidden !important; }

    /* ---- sidebar entry (full guide), sized like ytd-guide-entry-renderer ---- */
    .ytpod-guide-entry {
      display: flex; align-items: center; gap: 24px;
      height: 40px; padding: 0 12px; border-radius: 10px; box-sizing: border-box;
      color: var(--ytpod-text); text-decoration: none;
      font: 400 14px/20px Roboto, Arial, sans-serif; cursor: pointer;
    }
    .ytpod-guide-entry:hover { background: var(--ytpod-hover); }
    .ytpod-guide-entry.ytpod-active { background: var(--ytpod-hover); font-weight: 500; }
    .ytpod-guide-entry svg { width: 24px; height: 24px; fill: currentColor; flex: none; }

    /* ---- collapsed mini-guide entry ---- */
    .ytpod-mini-entry {
      display: flex; flex-direction: column; align-items: center; gap: 6px;
      width: 64px; padding: 16px 0 14px; border-radius: 10px; box-sizing: border-box;
      color: var(--ytpod-text); text-decoration: none;
      font: 400 10px/14px Roboto, Arial, sans-serif; cursor: pointer;
    }
    .ytpod-mini-entry:hover, .ytpod-mini-entry.ytpod-active { background: var(--ytpod-hover); }
    .ytpod-mini-entry svg { width: 24px; height: 24px; fill: currentColor; }

    /* While our page is open, un-highlight YouTube's active entry (e.g. Home). UNSURE: selectors. */
    html.ytpod-open ytd-guide-entry-renderer[active],
    html.ytpod-open ytd-guide-entry-renderer[active] #endpoint,
    html.ytpod-open ytd-guide-entry-renderer[active] tp-yt-paper-item,
    html.ytpod-open ytd-mini-guide-entry-renderer[aria-selected="true"],
    html.ytpod-open ytd-mini-guide-entry-renderer[aria-selected="true"] a { background-color: transparent !important; }
    html.ytpod-open ytd-guide-entry-renderer[active] .title,
    html.ytpod-open ytd-guide-entry-renderer[active] yt-formatted-string { font-weight: 400 !important; }

    /* ---- the page: a fixed panel over YouTube's content area.
       top/left are set by positionPage() (below the masthead, right of the sidebar). ---- */
    #ytpod-page { display: none; }
    html.ytpod-open #ytpod-page { display: block; }
    /* Hide YouTube's own page underneath (stops its infinite scroll, no double scrollbars). */
    html.ytpod-open #page-manager > * { display: none !important; }
    /* On Home, the masthead's blurred backdrop grows to cover the chip bar and
       would sit on top of our header. UNSURE: id. */
    html.ytpod-open #frosted-glass { height: var(--ytd-masthead-height, 56px) !important; }
    #ytpod-page {
      position: fixed; top: 56px; left: 0; right: 0; bottom: 0; z-index: 1000;
      overflow-y: auto; overscroll-behavior: contain; overflow-anchor: none; /* renderInPlace does that */
      background: var(--ytpod-bg); color: var(--ytpod-text); font-family: Roboto, Arial, sans-serif;
      padding: 16px 24px 80px; box-sizing: border-box;
    }
    .ytpod-head { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 8px; }
    .ytpod-tabs { display: flex; gap: 12px; flex-wrap: wrap; margin: 12px 0 16px; }
    .ytpod-tab {
      border: none; border-radius: 8px; height: 32px; padding: 0 12px; cursor: pointer;
      background: var(--ytpod-chip); color: var(--ytpod-text); font: 500 14px/32px Roboto, Arial, sans-serif;
    }
    .ytpod-tab:hover { background: var(--ytpod-hover); }
    .ytpod-tab.ytpod-on { background: var(--ytpod-text); color: var(--ytpod-bg); }
    .ytpod-tab-count { margin-left: 6px; font-weight: 400; opacity: .7; }
    .ytpod-status-row { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
    .ytpod-head h1 { display: flex; align-items: center; gap: 12px; margin: 0; font: 700 28px/36px Roboto, Arial, sans-serif; }
    .ytpod-version { font: 400 12px/1 Roboto, Arial, sans-serif; color: var(--ytpod-text2); align-self: flex-end; margin-bottom: 6px; }
    .ytpod-head h1 svg { width: 32px; height: 32px; fill: currentColor; }
    .ytpod-head-actions { margin-left: auto; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }

    .ytpod-status { font-size: 13px; color: var(--ytpod-text2); min-height: 18px; }
    .ytpod-status.ytpod-error { color: var(--ytpod-red); }

    .ytpod-grid {
      display: grid; gap: ${CONFIG.tileGapY}px ${CONFIG.tileGapX}px;
      /* Exactly tilesPerRow columns, fewer only if tiles would get narrower than tileMinWidth. */
      grid-template-columns: repeat(auto-fill, minmax(max(${CONFIG.tileMinWidth}px, calc((100% - ${(CONFIG.tilesPerRow - 1) * CONFIG.tileGapX}px) / ${CONFIG.tilesPerRow})), 1fr));
    }

    /* ---- tiles ---- */
    .ytpod-tile { min-width: 0; transition: opacity .15s; }
    .ytpod-thumb {
      position: relative; display: block; aspect-ratio: 16 / 9; overflow: hidden;
      border-radius: 12px; background: var(--ytpod-chip);
    }
    .ytpod-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }

    /* ---- Watch later button next to the three-dots menu ---- */
    .ytpod-wl {
      flex: none; align-self: flex-start; width: 36px; height: 36px; padding: 6px; margin: 0; box-sizing: border-box;
      display: flex; align-items: center; justify-content: center;
      border: none; border-radius: 50%; cursor: pointer;
      background: none; color: #0f0f0f;
    }
    html[dark] .ytpod-wl { color: #f1f1f1; }
    .ytpod-wl.ytpod-wl-abs { position: absolute; top: -4px; right: 30px; z-index: 1; }
    .ytpod-wl.ytpod-wl-corner { position: absolute; top: -6px; right: -8px; z-index: 1; }
    /* Room for the button is reserved up front on YouTube's own classes, so
       titles don't re-wrap (and the page jump) when the button is added. */
    .ytpod-wl-pad, yt-lockup-metadata-view-model.ytLockupMetadataViewModelHorizontal { position: relative; }
    .ytpod-wl-pad > [class*="TextContainer"], .ytpod-wl-pad > [class*="text-container"],
    .ytLockupMetadataViewModelHost > .ytLockupMetadataViewModelTextContainer { box-sizing: border-box; }
    .ytpod-wl-pad-beside > [class*="TextContainer"], .ytpod-wl-pad-beside > [class*="text-container"],
    .ytLockupMetadataViewModelVertical.ytLockupMetadataViewModelHasMenuButton > .ytLockupMetadataViewModelTextContainer { padding-right: 40px; }
    .ytpod-wl-pad-corner > [class*="TextContainer"], .ytpod-wl-pad-corner > [class*="text-container"],
    .ytLockupMetadataViewModelHorizontal > .ytLockupMetadataViewModelTextContainer { padding-right: 28px; }
    .ytLockupMetadataViewModelHorizontal.ytpod-wl-pad-beside > .ytLockupMetadataViewModelTextContainer { padding-right: 72px; }
    /* The icon is drawn with CSS, not SVG: in Safari something kept smearing
       the SVG clock a moment after it appeared. Ring + two hands; a check when saved. */
    .ytpod-wl-icon {
      position: relative; display: block; flex: none; width: 20px; height: 20px; box-sizing: border-box;
      border: 2px solid currentColor; border-radius: 50%; pointer-events: none;
    }
    .ytpod-wl-icon::before, .ytpod-wl-icon::after { content: ""; position: absolute; background: currentColor; border-radius: 1px; }
    .ytpod-wl-icon::before { left: 7px; top: 3px; width: 2px; height: 6px; }  /* minute hand, up */
    .ytpod-wl-icon::after { left: 7px; top: 7px; width: 5px; height: 2px; }   /* hour hand, right */
    .ytpod-wl-on .ytpod-wl-icon { border-color: transparent; }
    .ytpod-wl-on .ytpod-wl-icon::before { display: none; }
    .ytpod-wl-on .ytpod-wl-icon::after {
      left: 5px; top: 0; width: 6px; height: 12px; background: none; border-radius: 0;
      border: solid currentColor; border-width: 0 2.5px 2.5px 0; transform: rotate(45deg);
    }
    .ytpod-wl:hover { background: var(--yt-spec-10-percent-layer, rgba(128,128,128,.2)); }
    .ytpod-wl.ytpod-wl-on, html[dark] .ytpod-wl.ytpod-wl-on { color: #3ea6ff; }
    .ytpod-wl.ytpod-wl-busy { opacity: .5; cursor: progress; }
    .ytpod-actions .ytpod-wl { width: 30px; height: 30px; padding: 4px; }
    .ytpod-dur {
      position: absolute; right: 8px; bottom: 8px; padding: 1px 4px; border-radius: 4px;
      background: rgba(0,0,0,.8); color: #fff; font: 500 12px/18px Roboto, Arial, sans-serif;
    }
    .ytpod-thumb.ytpod-has-prog .ytpod-dur { bottom: 12px; }
    .ytpod-prog { position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: rgba(255,255,255,.45); }
    .ytpod-prog > div { height: 100%; background: var(--ytpod-red); }

    .ytpod-meta { margin-top: 12px; padding-right: 8px; }
    .ytpod-title {
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
      color: var(--ytpod-text); text-decoration: none; font: 500 16px/22px Roboto, Arial, sans-serif;
    }
    .ytpod-sub { margin-top: 4px; font: 400 14px/20px Roboto, Arial, sans-serif; color: var(--ytpod-text2); }
    .ytpod-sub a { color: inherit; text-decoration: none; }
    .ytpod-sub a:hover { color: var(--ytpod-text); }
    .ytpod-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .ytpod-reason { font-size: 12px; color: var(--ytpod-text2); }

    /* ---- buttons (YouTube-style pills) ---- */
    .ytpod-btn {
      border: none; border-radius: 16px; padding: 5px 10px; cursor: pointer;
      background: var(--ytpod-chip); color: var(--ytpod-text);
      font: 500 12px/16px Roboto, Arial, sans-serif;
    }
    .ytpod-btn:hover { background: var(--ytpod-hover); }
    .ytpod-btn.ytpod-on { background: var(--ytpod-text); color: var(--ytpod-bg); }
    .ytpod-btn.ytpod-big { font-size: 14px; padding: 8px 16px; border-radius: 18px; }
    .ytpod-btn[disabled] { opacity: .5; cursor: default; }
    .ytpod-link { border: none; background: none; padding: 0; cursor: pointer; font-size: 13px; color: var(--ytpod-blue); }
    .ytpod-foot { display: flex; justify-content: center; margin-top: 24px; }
    .ytpod-more {
      border: 1px solid var(--ytpod-hover); background: transparent; color: var(--ytpod-blue);
      border-radius: 18px; padding: 8px 20px; cursor: pointer; font: 500 14px/20px Roboto, Arial, sans-serif;
    }
    .ytpod-more:hover { background: var(--ytpod-chip); }
    .ytpod-more[disabled] { opacity: .6; cursor: default; }
    .ytpod-empty { grid-column: 1 / -1; font-size: 14px; color: var(--ytpod-text2); }

    /* ---- "Marked channels" dialog ---- */
    .ytpod-dialog-back {
      position: fixed; inset: 0; z-index: 2000; background: rgba(0,0,0,.5);
      display: flex; align-items: flex-start; justify-content: center; padding: 72px 16px 16px;
    }
    .ytpod-dialog {
      width: min(520px, 100%); max-height: calc(100vh - 100px); overflow-y: auto; box-sizing: border-box;
      background: var(--ytpod-bg); color: var(--ytpod-text); border-radius: 12px; padding: 16px 20px 20px;
      box-shadow: 0 8px 32px rgba(0,0,0,.35);
    }
    .ytpod-dialog-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
    .ytpod-dialog h2 { margin: 0; font: 700 20px/28px Roboto, Arial, sans-serif; }
    .ytpod-dialog h3 { margin: 16px 0 6px; font: 500 16px/22px Roboto, Arial, sans-serif; }
    .ytpod-dialog ul { list-style: none; margin: 0; padding: 0; }
    .ytpod-dialog li {
      display: flex; align-items: center; gap: 8px; padding: 6px 0;
      border-bottom: 1px solid var(--ytpod-hover); font: 400 14px/20px Roboto, Arial, sans-serif;
    }
    .ytpod-dialog li > a, .ytpod-dialog li > span:first-child { color: var(--ytpod-text); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ytpod-dialog li > a:hover { text-decoration: underline; }
    .ytpod-dialog li > button { margin-left: auto; flex: none; }
    .ytpod-handle { color: var(--ytpod-text2); font-size: 12px; white-space: nowrap; }
    .ytpod-tag { flex: none; font-size: 11px; padding: 1px 6px; border-radius: 8px; background: var(--ytpod-chip); color: var(--ytpod-text2); }
    .ytpod-dialog-empty { margin: 0; font-size: 14px; color: var(--ytpod-text2); }
    .ytpod-dialog-foot { margin-top: 20px; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
    .ytpod-dialog-foot p { margin: 0; font-size: 13px; line-height: 18px; color: var(--ytpod-text2); }

    /* ---- toast with Undo ---- */
    #ytpod-toast {
      position: fixed; left: 24px; bottom: 24px; z-index: 9999;
      display: flex; align-items: center; gap: 16px; padding: 12px 16px; border-radius: 8px;
      background: var(--ytpod-text); color: var(--ytpod-bg);
      font: 400 14px/20px Roboto, Arial, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.3);
    }
    #ytpod-toast button { border: none; background: none; cursor: pointer; font: 500 14px Roboto, Arial; color: #3ea6ff; }
    html[dark] #ytpod-toast button { color: #065fd4; }
  `;

  function injectStyles() {
    if (document.getElementById("ytpod-style")) return;
    const style = document.createElement("style");
    style.id = "ytpod-style";
    style.textContent = CSS + playerCss() + versionCss() + shortsCss() + gridCss() + guideCss() + shelfHoldCss() + playablesCss() + cwCss(); // textContent on <style> is fine under Trusted Types
    (document.head || document.documentElement).appendChild(style);
  }

  /* ======================================================================
   * 9. SIDEBAR ENTRY
   *    Our own <a> placed after YouTube's Subscriptions entry. (A cloned Polymer
   *    element would render empty.) YouTube can re-render the guide, so the
   *    observer calls ensureGuideEntries() again whenever ours is gone.
   * ==================================================================== */

  /**
   * Is this entry part of a normal vertical list? In the current guide,
   * "Subscriptions >" is a section *heading* built from the same
   * ytd-guide-entry-renderer (id="header-entry"), sitting in a horizontal row.
   * Inserting next to it puts us sideways in the heading. So besides skipping
   * known heading ids, we refuse any parent that lays its children out in a row.
   * UNSURE: the heading ids.
   */
  function isListEntry(el) {
    if (!el || el.id === "header-entry" || el.closest("#header-entry, #header")) return false;
    if (el.tagName === "YTD-MINI-GUIDE-ENTRY-RENDERER") return true;
    const parent = el.parentElement;
    if (!parent) return false;
    const cs = getComputedStyle(parent);
    const isRow = /flex/.test(cs.display) && !/column/.test(cs.flexDirection);
    return !isRow;
  }

  /**
   * Where "Podcasts" goes: after the Subscriptions entry if that's a list item
   * (older guide); otherwise (current guide, where Subscriptions is only a
   * heading) at the end of Home's group, i.e. after Shorts.
   * Re-checked on every tick: the guide stamps its entries lazily, so Shorts
   * may show up after we've inserted ours, and then we move.
   */
  function desiredAnchor(tag) {
    // The link first: isListEntry reads styles, so ask it only about the one or two that match.
    const entries = [...document.querySelectorAll(tag)];
    const subs = entries.find((el) => el.querySelector('a[href^="/feed/subscriptions"]') && isListEntry(el));
    if (subs) return subs;
    const home = entries.find((el) => el.querySelector('a[href="/"]') && isListEntry(el));
    if (!home) return null;
    const group = [...home.parentElement.children].filter((el) => el.tagName === home.tagName);
    return group[group.length - 1];
  }

  /** The box (offset, width, height, radius) of YouTube's own entry; null while the guide is hidden. */
  function entryBox(anchor) {
    const ref = anchor.querySelector("tp-yt-paper-item") || anchor.querySelector("a") || anchor;
    const r = ref.getBoundingClientRect();
    if (!r.width) return null;
    const radius = getComputedStyle(ref).borderRadius;
    return { r, radius, key: [r.left, r.width, r.height, radius].join() };
  }

  /** Give our entry that box. Once it fits, it isn't measured again until YouTube's own entry changes. */
  function syncEntryBox(el, { r, radius, key }) {
    if (el.ytpodBox === key) return;
    const cur = el.getBoundingClientRect();
    const margin = (parseFloat(el.style.marginLeft) || 0) + (r.left - cur.left);
    const off = (a, b) => Math.abs(a - b) > 0.5;
    if (off(r.left, cur.left)) el.style.marginLeft = margin + "px";
    if (off(r.width, cur.width)) el.style.width = r.width + "px";
    if (r.height && off(r.height, cur.height)) el.style.height = r.height + "px";
    if (radius && radius !== "0px") el.style.borderRadius = radius;
    if (!off(r.left, cur.left) && !off(r.width, cur.width) && !(r.height && off(r.height, cur.height))) el.ytpodBox = key;
  }

  const podcastEntry = (id) => h("a", { id, class: id, href: HASH, title: "Podcasts" }, podcastIcon(), h("span", {}, "Podcasts"));
  const linkEntry = (id, href, title, iconPath) =>
    h("a", { id, class: "ytpod-guide-entry ytpod-link-entry", href, title }, svgIcon(iconPath), h("span", {}, title));

  /** Put els right after anchor, in this order (only moves what's out of place). */
  function placeChain(anchor, els) {
    let prev = anchor;
    for (const el of els) {
      if (prev.nextElementSibling !== el) {
        prev.after(el);
        el.ytpodBox = "";
      }
      prev = el;
    }
    const box = entryBox(anchor);
    if (box) for (const el of els) syncEntryBox(el, box);
  }

  /**
   * Our plain links in the full guide. Watch later, History and Playlists are
   * copies; YouTube's own in the You section are hidden by guideCss().
   * UNSURE: browseId / rootVe values (if YouTube ignores them we load the page normally).
   */
  const LINK_ENTRIES = [
    { id: "ytpod-subs-entry", title: "Subscriptions", icon: SUBS_ICON_PATH, url: "/feed/subscriptions",
      browseId: "FEsubscriptions", webPageType: "WEB_PAGE_TYPE_BROWSE", rootVe: 96368 },
    { id: "ytpod-wl-entry", title: "Watch later", icon: WL_ICON_PATH, url: "/playlist?list=WL",
      browseId: "VLWL", webPageType: "WEB_PAGE_TYPE_PLAYLIST", rootVe: 5754 },
    { id: "ytpod-history-entry", title: "History", icon: HISTORY_ICON_PATH, url: "/feed/history",
      browseId: "FEhistory", webPageType: "WEB_PAGE_TYPE_BROWSE", rootVe: 6827 },
    { id: "ytpod-playlists-entry", title: "Playlists", icon: PLAYLISTS_ICON_PATH, url: "/feed/playlists",
      browseId: "FEplaylist_aggregation", webPageType: "WEB_PAGE_TYPE_BROWSE", rootVe: 6827 },
  ];
  const linkEl = (e) => document.getElementById(e.id) || linkEntry(e.id, e.url, e.title, e.icon);
  const onLinkPage = (e) => location.pathname + (e.url.includes("?") ? location.search : "") === e.url;

  /**
   * Full guide: Subscriptions, Podcasts, Watch later, History, Playlists, after
   * the anchor (the end of Home's group). The current guide only has
   * "Subscriptions >" as a heading over your channel list, so we add a plain
   * Subscriptions entry; when the guide has a normal Subscriptions entry it is
   * the anchor, and ours is left out.
   * Mini-guide: just Podcasts, after its Subscriptions.
   */
  function ensureGuideEntries() {
    const anchor = desiredAnchor("ytd-guide-entry-renderer");
    if (anchor) {
      const [subsE, ...rest] = LINK_ENTRIES;
      const hasSubs = !!anchor.querySelector('a[href^="/feed/subscriptions"]');
      if (hasSubs) document.getElementById(subsE.id)?.remove();
      const pod = document.getElementById("ytpod-guide-entry") || podcastEntry("ytpod-guide-entry");
      placeChain(anchor, [hasSubs ? null : linkEl(subsE), pod, ...rest.map(linkEl)].filter(Boolean));
      document.documentElement.classList.add("ytpod-guide-ready");
    }
    const mini = desiredAnchor("ytd-mini-guide-entry-renderer");
    if (mini) placeChain(mini, [document.getElementById("ytpod-mini-entry") || podcastEntry("ytpod-mini-entry")]);

    for (const id of ["ytpod-guide-entry", "ytpod-mini-entry"])
      document.getElementById(id)?.classList.toggle("ytpod-active", state.open);
    for (const e of LINK_ENTRIES)
      document.getElementById(e.id)?.classList.toggle("ytpod-active", !state.open && onLinkPage(e));
  }

  /** If the guide is a pop-over drawer (narrow window / watch page), close it. UNSURE. */
  function closeDrawerIfOverlay() {
    const app = document.querySelector("ytd-app");
    const drawer = document.querySelector("tp-yt-app-drawer#guide");
    if (!drawer?.hasAttribute("opened") || app?.hasAttribute("guide-persistent-and-visible")) return;
    const btn = drawer.querySelector("#guide-button button, #guide-button") ||
      document.querySelector("ytd-masthead #guide-button button, ytd-masthead #guide-button");
    btn?.click();
  }

  /* ======================================================================
   * 10. PODCASTS PAGE
   * ==================================================================== */

  let pageEl = null;
  const sections = {}; // kind → { el, status, grid, more }
  const tabs = {}; // kind → { btn, count }
  const TAB_TITLES = { subs: "From your subscriptions", rec: "Recommended" };
  if (!TAB_TITLES[prefs.tab]) prefs.tab = "subs";

  let markedBtn = null; // header button "Marked channels (N)"
  let markedDialog = null; // the open list, or null

  function buildPage() {
    markedBtn = h("button", {
      class: "ytpod-btn ytpod-big",
      title: "Channels you marked as not a podcast (or always a podcast)",
      onclick: openMarked,
    });

    pageEl = h("div", { id: "ytpod-page" },
      h("div", { class: "ytpod-head" },
        h("h1", {}, podcastIcon(), "Podcasts", h("span", { class: "ytpod-version", title: "Script version" }, "v" + VERSION)),
        h("div", { class: "ytpod-head-actions" },
          markedBtn,
          h("button", { class: "ytpod-btn ytpod-big", onclick: () => ensureFeedsLoaded({ force: true }) }, "Refresh"))),
      h("div", { class: "ytpod-tabs" }, buildTab("subs"), buildTab("rec")),
      buildSection("subs"),
      buildSection("rec"));
    let scrollTimer = 0;
    pageEl.addEventListener("scroll", () => {
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = 0;
        maybeAutoLoad();
      }, 150);
    }, { passive: true });
  }

  /** YouTube-style chip that switches between the two sections. */
  function buildTab(kind) {
    const t = { count: h("span", { class: "ytpod-tab-count" }) };
    t.btn = h("button", {
      class: "ytpod-tab",
      onclick: () => {
        prefs.tab = kind;
        savePrefs();
        pageEl.scrollTop = 0;
        render();
        maybeAutoLoad();
      },
    }, TAB_TITLES[kind], t.count);
    tabs[kind] = t;
    return t.btn;
  }

  function buildSection(kind) {
    const s = {
      tileCache: new Map(), // video id → { el, sig } (see renderSection)
      status: h("div", { class: "ytpod-status" }),
      grid: h("div", { class: "ytpod-grid" }),
      more: h("button", { class: "ytpod-more", onclick: () => loadFeed(kind === "subs" ? "subs" : "home", { more: true }) }, "Load more"),
    };
    s.el = h("section", { class: "ytpod-section" },
      h("div", { class: "ytpod-status-row" }, s.status),
      s.grid,
      h("div", { class: "ytpod-foot" }, s.more));
    sections[kind] = s;
    return s.el;
  }

  /**
   * The page is a fixed panel appended to <body>. Living inside YouTube's
   * #page-manager let YouTube's layout CSS shift it and its blurred masthead
   * backdrop cover it, so we position it ourselves instead.
   */
  function mountPage() {
    if (!pageEl) buildPage();
    if (pageEl.parentNode !== document.body) document.body.appendChild(pageEl);
    positionPage();
  }

  /** top = bottom of the masthead; left = right edge of the docked sidebar (full or mini). UNSURE: selectors. */
  function positionPage() {
    if (!pageEl || !state.open) return;
    const mast = document.querySelector("ytd-masthead") || document.querySelector("#masthead-container");
    const top = Math.round(mast?.getBoundingClientRect().bottom || 0) || 56;
    let left = 0;
    // Only a *docked* guide pushes content right; the pop-over drawer floats above us.
    for (const el of document.querySelectorAll("tp-yt-app-drawer#guide[persistent][opened] #contentContainer, ytd-mini-guide-renderer")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.left < 5) left = Math.max(left, r.right);
    }
    if (!left) {
      // Fallback: YouTube offsets #page-manager by the sidebar width.
      const pm = document.querySelector("#page-manager");
      left = pm ? Math.max(0, pm.getBoundingClientRect().left) : 0;
    }
    const t = top + "px";
    const l = Math.round(left) + "px";
    if (pageEl.style.top !== t) pageEl.style.top = t;
    if (pageEl.style.left !== l) pageEl.style.left = l;
  }
  window.addEventListener("resize", positionPage);

  // Newest first. Items without a parseable date go last, in feed order.
  function byNewest(a, b) {
    const pa = a.publishedAt ?? -Infinity;
    const pb = b.publishedAt ?? -Infinity;
    if (pa !== pb) return pb - pa;
    const oa = a.order ?? Infinity;
    const ob = b.order ?? Infinity;
    return oa - ob;
  }

  const withClass = (list) => list.map((v) => ({ v, cls: classify(v) }));

  function subsList() {
    return withClass([...state.feeds.subs.items.values()].sort(byNewest));
  }

  /**
   * Your Home feed exactly as YouTube serves it right now, in YouTube's own
   * order. Videos that are also in the Subscriptions tab stay too, as on Home.
   * Nothing is saved.
   */
  function recList() {
    return withClass([...state.feeds.home.items.values()]);
  }

  function render() {
    if (!pageEl || !state.open) return;
    const subs = subsList();
    const rec = recList();
    backfillChannelInfo([...subs, ...rec]);
    renderSection("subs", subs, state.feeds.subs);
    renderSection("rec", rec, state.feeds.home);
    markedBtn.textContent = `Not podcasts (${markedChannels("not").length})`;
    if (markedDialog) renderMarked();
    runStep(ensureGuideEntries);
  }

  /** render(), but the tile at the top of the screen stays where it is when others go in above it. */
  function renderInPlace() {
    if (!pageEl || !state.open) return;
    const s = sections[prefs.tab];
    const top = pageEl.getBoundingClientRect().top;
    const first = pageEl.scrollTop > 0 && [...s.grid.children].find((el) => el.getBoundingClientRect().bottom > top);
    const id = first && [...s.tileCache].find(([, t]) => t.el === first)?.[0];
    const y = first && first.getBoundingClientRect().top;
    render();
    const el = id && s.tileCache.get(id)?.el; // may be a new element
    if (el?.isConnected) pageEl.scrollTop += el.getBoundingClientRect().top - y;
  }

  /**
   * Marks saved without the channel's name/handle (before 1.9, or from a video
   * that came without a handle): fill it in when one of its videos shows up,
   * and move a mark saved under the name to the handle.
   */
  function backfillChannelInfo(list) {
    const isSet = (k) => overrides.channels[k] === "pod" || overrides.channels[k] === "not";
    const missing = ({ v }) => {
      const [key, name] = channelKeys(v);
      return isSet(key) ? !overrides.info[key] : !!name && !overrides.channels[key] && isSet(name);
    };
    if (!list.some(missing)) return;
    overrides = readOverrides(); // another tab may have saved choices since
    let changed = false;
    for (const { v } of list) {
      if (!missing({ v })) continue;
      const [key, name] = channelKeys(v);
      if (!isSet(key)) {
        overrides.channels[key] = overrides.channels[name];
        delete overrides.channels[name];
        delete overrides.info[name];
      }
      changed = rememberChannel(v) || changed;
    }
    if (changed) saveOverrides();
  }

  /* ---- "Not podcasts" list ---- */

  function openMarked() {
    if (markedDialog) return closeMarked();
    markedDialog = h("div", { class: "ytpod-dialog-back", onclick: (e) => e.target === markedDialog && closeMarked() });
    pageEl.appendChild(markedDialog);
    document.addEventListener("keydown", onMarkedKey, true);
    renderMarked();
  }

  function closeMarked() {
    markedDialog?.remove();
    markedDialog = null;
    document.removeEventListener("keydown", onMarkedKey, true);
  }

  function onMarkedKey(e) {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    closeMarked();
  }

  function renderMarked() {
    const group = (val, title, empty) => {
      const list = markedChannels(val);
      return h("div", { class: "ytpod-dialog-group" },
        h("h3", {}, title, h("span", { class: "ytpod-tab-count" }, String(list.length))),
        list.length
          ? h("ul", {}, list.map((e) => h("li", {},
              e.handle ? h("a", { href: `/${encodeURIComponent(e.handle).replace(/^%40/, "@")}`, onclick: closeMarked }, e.display) : h("span", {}, e.display),
              e.handle && e.name && h("span", { class: "ytpod-handle" }, e.handle),
              e.inScript && h("span", { class: "ytpod-tag", title: "In the script's CONFIG, so it applies on every computer" }, "in script"),
              h("button", {
                class: "ytpod-btn",
                title: "Remove (back to automatic detection)",
                onclick: () => changeOverrides(() => {
                  clearChannelKeys(e.keys);
                  return `${e.display} removed`;
                }),
              }, "Remove"))))
          : h("p", { class: "ytpod-dialog-empty" }, empty));
    };
    const copyBtn = h("button", { class: "ytpod-btn ytpod-big" }, "Copy for script");
    copyBtn.addEventListener("click", async () => {
      copyBtn.textContent = (await copyText(configLines())) ? "Copied" : "Copy failed";
      setTimeout(() => (copyBtn.textContent = "Copy for script"), 1500);
    });
    const notLocal = (val) => markedChannels(val).filter((e) => !e.inScript).length;
    const pending = notLocal("not") + notLocal("pod");
    markedDialog.replaceChildren(h("div", { class: "ytpod-dialog", role: "dialog", "aria-label": "Marked channels" },
      h("div", { class: "ytpod-dialog-head" },
        h("h2", {}, "Marked channels"),
        h("button", { class: "ytpod-btn", onclick: closeMarked, "aria-label": "Close" }, "✕")),
      group("not", "Not podcasts", "None yet. Use “Not a podcast” on a tile."),
      group("pod", "Always podcast", "None."),
      h("div", { class: "ytpod-dialog-foot" },
        h("p", {}, pending
          ? `${pending} saved only in this browser. To use them on every computer, copy them and paste over podcastChannels / notPodcastChannels in the script's CONFIG.`
          : "Everything here is in the script, so it's the same on every computer."),
        copyBtn)));
  }

  function renderSection(kind, list, feed) {
    const s = sections[kind];
    const podcasts = list.filter((x) => x.cls.isPodcast && !tooOldForPodcasts(x.v));
    const shown = podcasts;

    tabs[kind].count.textContent = feed.loading && !podcasts.length ? "…" : String(podcasts.length);
    tabs[kind].btn.classList.toggle("ytpod-on", prefs.tab === kind);
    s.el.hidden = prefs.tab !== kind;

    let status;
    if (feed.error) status = `Couldn't load: ${feed.error}`;
    else if (feed.loading) status = "Loading…";
    else if (kind === "subs") status = feed.fetchedAt ? `Checked the latest ${feed.items.size} videos from your subscriptions` : "";
    else status = feed.fetchedAt ? `From your Home feed, in YouTube's order (${feed.items.size} videos checked)` : "";
    s.status.textContent = status;
    s.status.classList.toggle("ytpod-error", !!feed.error);

    // Reuse tiles whose content hasn't changed, so "Load more" and the buttons
    // don't rebuild (and flicker) the whole grid. One cache per section: a video
    // can be in both tabs, and one element can't sit in two grids.
    const tiles = shown.map((x) => {
      const sig = tileSig(x);
      const hit = s.tileCache.get(x.v.id);
      if (hit && hit.sig === sig) return hit.el;
      const el = renderTile(x);
      s.tileCache.set(x.v.id, { el, sig });
      return el;
    });
    for (const id of s.tileCache.keys()) if (!feed.items.has(id)) s.tileCache.delete(id); // gone from the feed
    if (!tiles.length && !feed.loading)
      tiles.push(h("div", { class: "ytpod-empty" }, feed.token ? "No podcasts here yet. Try “Load more”." : "No podcasts found."));
    const current = s.grid.children;
    if (tiles.length !== current.length || tiles.some((el, i) => current[i] !== el)) s.grid.replaceChildren(...tiles);

    s.more.hidden = !feed.token;
    s.more.disabled = feed.loading;
    s.more.textContent = feed.loading ? "Loading…" : "Load more";
  }

  /** Everything a tile shows that can change; same string → the cached tile is still right. */
  function tileSig({ v, cls }) {
    const ov = overrideFor(v);
    return JSON.stringify([ov?.val, ov?.scope, cls.reason, v.progress, v.title, whenText(v),
      v.channel, v.channelUrl, v.viewsText, v.durationText, CONFIG.overrideScope]);
  }

  const showsDate = (v) => ["hour", "day", "week"].includes(v.publishedUnit);
  /**
   * Upload time: "3 days ago · Nov 18" (approximate: YouTube only gives "3d ago").
   * The date only for hours/days/weeks; from "1 month ago" on it would look
   * far more exact than it is, so just the "N months ago" text.
   */
  function whenText(v) {
    if (v.publishedAt == null) return v.publishedText;
    const streamed = /^streamed/i.test(v.publishedText || "") ? "Streamed " : "";
    return `${streamed}${formatAgo(Date.now() - v.publishedAt)}${showsDate(v) ? ` · ${shortDate(v.publishedAt)}` : ""}`;
  }

  function renderTile({ v, cls }) {
    const url = `/watch?v=${encodeURIComponent(v.id)}`;
    const ov = overrideFor(v);
    const progress = Math.min(100, v.progress || 0);
    const scopeText = CONFIG.overrideScope === "video" ? "this video" : "this channel";
    const otherText = CONFIG.overrideScope === "video" ? "the whole channel" : "this video only";
    const when = whenText(v);
    const whenTitle = v.publishedAt == null ? null
      : showsDate(v) ? `Uploaded around ${new Date(v.publishedAt).toLocaleString()}` : v.publishedText || null;

    // Watched videos are never hidden; they just get the red progress bar.
    return h("div", { class: "ytpod-tile ytpod-wl-host" },
      h("a", { class: "ytpod-thumb" + (progress > 0 ? " ytpod-has-prog" : ""), href: url, onclick: (e) => onWatchClick(e, v) },
        thumbImg(v.id),
        v.durationText && h("span", { class: "ytpod-dur" }, v.durationText),
        progress > 0 && h("div", { class: "ytpod-prog" }, h("div", { style: { width: progress + "%" } }))),
      h("div", { class: "ytpod-meta" },
        h("a", { class: "ytpod-title", href: url, title: v.title, onclick: (e) => onWatchClick(e, v) }, v.title || "(untitled)"),
        h("div", { class: "ytpod-sub", title: whenTitle },
          channelLink(v),
          [v.viewsText, when].filter(Boolean).map((t, i) => (i || v.channel ? " • " : "") + t).join("")),
        h("div", { class: "ytpod-actions" },
          wlButton(v.id),
          h("button", {
            class: "ytpod-btn" + (ov?.val === "pod" ? " ytpod-on" : ""),
            title: `Always treat ${scopeText} as a podcast. Option-click: ${otherText}. Click again to undo.`,
            onclick: (e) => setOverride(v, "pod", e.altKey),
          }, "Always podcast"),
          h("button", {
            class: "ytpod-btn" + (ov?.val === "not" ? " ytpod-on" : ""),
            title: `Never treat ${scopeText} as a podcast. Option-click: ${otherText}. Click again to undo.`,
            onclick: (e) => setOverride(v, "not", e.altKey),
          }, "Not a podcast"),
          h("span", { class: "ytpod-reason", title: "Why the classifier decided this" }, cls.reason))));
  }

  let toastTimer = 0;
  function toast(message, undo) {
    document.getElementById("ytpod-toast")?.remove();
    clearTimeout(toastTimer);
    const el = h("div", { id: "ytpod-toast" },
      h("span", {}, message),
      undo && h("button", { onclick: () => { el.remove(); undo(); } }, "Undo"));
    document.body.appendChild(el);
    toastTimer = setTimeout(() => el.remove(), 5000);
  }

  /* ======================================================================
   * 11. NAVIGATION
   *    Opening pushes "<current url>#podcasts", so Back closes the page and
   *    Forward reopens it. YouTube's SPA events close it when you navigate away.
   * ==================================================================== */

  // After you open our page (or go Back to it), YouTube may still finish loading
  // another page and drop the hash. For up to a minute (reopenUntil) we then stay
  // open and restore the hash, unless you started going somewhere else (youActed).
  const NAV_MAX_MS = 60000; // a page load still unfinished after this has failed
  let reopenUntil = 0;
  let youActed = false; // a click or key press since reopenUntil was set
  let lastInputAt = 0; // your last click or key press
  const keepOpen = () => { reopenUntil = Date.now() + NAV_MAX_MS; youActed = false; };
  let navStartedAt = 0; // YouTube is loading a page since then; 0 = it isn't
  const navPending = () => navStartedAt > 0 && Date.now() - navStartedAt < NAV_MAX_MS;
  for (const type of ["pointerdown", "mousedown", "keydown"]) {
    document.addEventListener(type, () => { youActed = true; lastInputAt = Date.now(); }, true);
  }
  const addressVideoId = () => (location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") || "" : "");
  let loadedVideoId = addressVideoId(); // the address's video when YouTube last finished a page
  const urlWithoutHash = () => location.pathname + location.search;

  function openPodcasts({ push = true } = {}) {
    // history.state is copied so YouTube's own popstate handling still recognizes the entry. UNSURE.
    if (push && location.hash !== HASH) history.pushState(history.state, "", urlWithoutHash() + HASH);
    if (!state.open) {
      state.savedScroll = window.scrollY;
      if (location.pathname.startsWith("/watch")) document.querySelector("video")?.pause();
      state.open = true;
      document.documentElement.classList.add("ytpod-open");
      // Follow the sidebar collapsing/expanding (attribute changes the observer doesn't see).
      clearInterval(state.posTimer);
      state.posTimer = setInterval(positionPage, 500);
    }
    mountPage();
    if (push) pageEl.scrollTop = 0; // fresh open from the sidebar; Back keeps your place
    ensureFeedsLoaded({ back: !push });
    render();
  }

  function closePodcasts({ restoreScroll = true } = {}) {
    closeMarked();
    if (!state.open) return;
    state.open = false;
    clearInterval(state.posTimer);
    document.documentElement.classList.remove("ytpod-open");
    runStep(ensureGuideEntries);
    runStep(ensureWlButtons); // YouTube's page is back on screen, maybe with other videos in it
    scheduleTick();
    if (restoreScroll) requestAnimationFrame(() => window.scrollTo(0, state.savedScroll));
  }

  function stripHash() {
    if (location.hash === HASH) history.replaceState(history.state, "", urlWithoutHash());
  }

  /** Clicking a tile: close our page (hash stays, so Back returns here) and go to the video. */
  function onWatchClick(e, v) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab etc.: browser default
    e.preventDefault();
    const url = `/watch?v=${encodeURIComponent(v.id)}`;
    reopenUntil = 0;
    closePodcasts({ restoreScroll: false });
    spaNavigate(url, v.id);
  }

  /** The channel name in our tiles, as a link if we know where to. */
  const channelLink = (v) => (v.channelUrl ? h("a", { href: v.channelUrl, onclick: (e) => onChannelClick(e, v) }, v.channel) : v.channel);

  function onChannelClick(e, v) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!v.channelId) return; // not known (a row saved by an older version): normal page load
    e.preventDefault();
    openChannel(v);
  }

  /** Go to a video's channel, without a full page reload if possible. UNSURE: rootVe value. */
  function openChannel(v) {
    if (!v.channelId) {
      location.href = v.channelUrl;
      return;
    }
    reopenUntil = 0;
    closePodcasts({ restoreScroll: false });
    spaNavigateTo(v.channelUrl, {
      commandMetadata: { webCommandMetadata: { url: v.channelUrl, webPageType: "WEB_PAGE_TYPE_CHANNEL", rootVe: 3611 } },
      browseEndpoint: { browseId: v.channelId, canonicalBaseUrl: v.channelUrl },
    });
  }

  /**
   * Open a video through YouTube's SPA router (no full reload) if possible.
   * UNSURE: event shape; this is what yt-simple-endpoint fires.
   */
  function spaNavigate(url, videoId) {
    spaNavigateTo(url, {
      commandMetadata: { webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_WATCH", rootVe: 3832 } },
      watchEndpoint: { videoId },
    });
  }

  /**
   * Navigate inside YouTube's SPA; a normal page load if that isn't possible
   * (content world) or YouTube ignores our event. Once any navigation has
   * started, the fallback is off: the page may just be slow, or you clicked
   * something else meanwhile.
   */
  let navRequest = 0; // goes up when you ask for another page, ours included
  function spaNavigateTo(url, endpoint) {
    const app = document.querySelector("ytd-app");
    if (!app || !inPageWorld()) {
      location.href = url;
      return;
    }
    const request = ++navRequest;
    let started = false;
    const onStart = () => { started = true; };
    document.addEventListener("yt-navigate-start", onStart);
    window.addEventListener("popstate", onStart);
    const finish = () => {
      document.removeEventListener("yt-navigate-start", onStart);
      window.removeEventListener("popstate", onStart);
      if (started || request !== navRequest) return;
      if (location.pathname + location.search !== url) location.href = url;
      else if (!state.open) stripHash(); // already there, behind our page
    };
    try {
      app.dispatchEvent(new CustomEvent("yt-navigate", { bubbles: true, composed: true, detail: { endpoint } }));
      setTimeout(finish, 1500);
    } catch {
      finish();
    }
  }

  /** Our link entries (LINK_ENTRIES): open the page in the SPA if possible. */
  function openLinkEntry(id) {
    const { url, browseId, webPageType, rootVe } = LINK_ENTRIES.find((e) => e.id === id);
    spaNavigateTo(url, {
      commandMetadata: { webCommandMetadata: { url, webPageType, rootVe } },
      browseEndpoint: { browseId },
    });
  }

  const closeCwMenu = () => document.getElementById("ytpod-cw-menu")?.ytpodClose();

  function onHistoryChange(e) {
    closeCwMenu();
    if (location.hash === HASH) {
      keepOpen();
      openPodcasts({ push: false });
      return;
    }
    // You went on to another page: don't re-open ours there. Only on popstate:
    // a late hashchange can also mean YouTube itself dropped the hash.
    if (e.type === "popstate") reopenUntil = 0;
    if (state.open) closePodcasts();
  }
  window.addEventListener("popstate", onHistoryChange);
  window.addEventListener("hashchange", onHistoryChange);

  // YouTube SPA navigation. UNSURE: event names are stable for years but undocumented.
  document.addEventListener("yt-navigate-start", () => {
    navStartedAt = Date.now();
    closeCwMenu();
    if (Date.now() < reopenUntil && !youActed) return; // YouTube's own doing
    reopenUntil = 0;
    if (state.open) closePodcasts({ restoreScroll: false });
  });
  document.addEventListener("yt-navigate-finish", () => {
    navStartedAt = 0;
    loadedVideoId = addressVideoId();
    closeCwMenu();
    // Each on its own: if one breaks, the Podcasts page must still open / close below.
    runStep(redirectShorts);
    runStep(syncSideWheel);
    if (location.pathname === "/") loadContinueWatching();
    runStep(ensureGuideEntries);
    // This page may have been hidden until now, and hidden pages are left alone.
    runStep(hideOldHomeVideos);
    runStep(ensureWlButtons);
    scheduleTick();
    if (location.pathname.startsWith("/watch")) runStep(applyHighestQuality);
    if (location.hash === HASH || Date.now() < reopenUntil) {
      if (location.hash !== HASH) history.replaceState(history.state, "", urlWithoutHash() + HASH);
      openPodcasts({ push: false });
    } else if (state.open) {
      closePodcasts({ restoreScroll: false });
    }
  });

  // Clicks: our sidebar entries open the page; other sidebar/logo links close it.
  document.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const linkEntryEl = target.closest(".ytpod-link-entry");
    if (linkEntryEl) {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      reopenUntil = 0;
      if (state.open) {
        closePodcasts({ restoreScroll: false });
        stripHash();
      }
      closeDrawerIfOverlay();
      openLinkEntry(linkEntryEl.id);
      return;
    }
    const ours = target.closest(".ytpod-guide-entry, .ytpod-mini-entry");
    if (ours) {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      navRequest++;
      keepOpen();
      closeDrawerIfOverlay();
      closeCwMenu();
      openPodcasts();
      return;
    }
    if (!state.open || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return; // new tab: this one stays as it is
    const link = target.closest("a[href]");
    if (link && link.closest("ytd-guide-renderer, ytd-mini-guide-renderer, ytd-topbar-logo-renderer")) {
      reopenUntil = 0;
      closePodcasts({ restoreScroll: false });
      stripHash();
    }
  }, true);

  /* ======================================================================
   * 12. PLAYER
   * ==================================================================== */

  // Script version under the YouTube logo in the top bar, on every page.
  function versionCss() {
    return `
      #masthead ytd-topbar-logo-renderer a#logo { position: relative !important; }
      #masthead ytd-topbar-logo-renderer a#logo::after {
        content: "v${VERSION}";
        position: absolute; left: 16px; top: 39px;
        font: 500 10px/12px Roboto, Arial, sans-serif; color: #aaa;
        pointer-events: none; white-space: nowrap;
      }`;
  }

  // UNSURE: YouTube's theater / fullscreen attributes and class names
  const THEATER_BOX_SEL =
    "ytd-watch-flexy[theater]:not([fullscreen]) #movie_player:not(:fullscreen):not(.ytp-fullscreen) .html5-video-container.ytpod-video-box";

  /*
   * Theater mode corners. In Safari YouTube makes the <video> as wide as the
   * whole player and centers the picture inside it (object-fit: contain), so
   * rounding the <video> only rounds its empty outer corners. Work out where the
   * picture is and give the video's wrapper that box; playerCss rounds it.
   */
  let fittedVideo = null;
  const videoStyleObserver = new MutationObserver(() => fitVideoBox());

  function fitVideoBox() {
    const v = fittedVideo;
    const box = v?.parentElement;
    if (!box?.classList.contains("html5-video-container")) return;
    // YouTube's own inline numbers: they stay the same when our CSS overrides them.
    const px = (k) => (v.style[k].endsWith("px") ? parseFloat(v.style[k]) : NaN);
    const scale = Math.min(px("width") / v.videoWidth, px("height") / v.videoHeight);
    const width = Math.round(v.videoWidth * scale);
    const height = Math.round(v.videoHeight * scale);
    const rect = {
      left: Math.round(px("left") + (px("width") - width) / 2),
      top: Math.round(px("top") + (px("height") - height) / 2),
      width, height,
    };
    const placed = Object.values(rect).every(Number.isFinite) && // not finite: size not known yet
      !box.querySelector("canvas"); // 360° videos draw on a canvas here: leave those alone
    if (placed) for (const k in rect) box.style.setProperty(`--ytpod-video-${k}`, `${rect[k]}px`);
    box.classList.toggle("ytpod-video-box", placed);
  }

  // The picture's shape changed (an ad and the video can differ).
  document.addEventListener("resize", (e) => {
    if (e.target === fittedVideo) fitVideoBox();
  }, true);

  function watchVideoBox() {
    if (!CONFIG.playerRadius) return;
    const video = document.querySelector("#movie_player .html5-video-container > video");
    if (!video) return;
    if (video !== fittedVideo) {
      fittedVideo = video;
      videoStyleObserver.disconnect();
      videoStyleObserver.observe(video, { attributes: true, attributeFilter: ["style"] });
    }
    fitVideoBox();
  }

  function playerCss() {
    let css = `
      /* Settings menu items we filtered out (see filterSettingsMenus). */
      .ytpod-hide { display: none !important; }
      /* Our Picture-in-Picture button (see ensurePipButtons). */
      .ytpod-pip-button {
        display: inline-flex !important; align-items: center; justify-content: center;
        vertical-align: top; padding: 0 !important;
      }
      .ytpod-pip-button svg { width: 24px; height: 24px; flex: none; }
      /* Sleep-timer hotkey clicks through the gear menu; keep that invisible. */
      html.ytpod-sleep-auto .ytp-settings-menu, html.ytpod-sleep-auto .ytp-popup { opacity: 0 !important; }
      .ytpod-player-toast, .ytpod-volume {
        position: absolute; top: 10%; left: 50%; transform: translateX(-50%); z-index: 80;
        padding: 10px 20px; border-radius: 20px; pointer-events: none; white-space: nowrap;
        background: rgba(0,0,0,.7); color: #fff; font: 500 18px/24px Roboto, Arial, sans-serif;
        transition: opacity .4s;
      }
      .ytpod-player-toast.ytpod-fade, .ytpod-volume.ytpod-fade { opacity: 0; }
      .ytpod-volume { display: flex; align-items: center; gap: 12px; }
      .ytpod-volume-bar { width: 140px; height: 4px; border-radius: 2px; overflow: hidden; background: rgba(255,255,255,.3); }
      .ytpod-volume-fill {
        width: 100%; height: 100%; background: #fff; transform: scaleX(0); transform-origin: left;
        transition: transform .12s ease-out;
      }
      .ytpod-volume-text { min-width: 46px; text-align: right; font-variant-numeric: tabular-nums; }
      /* YouTube's own "Sleep timer set" notification (bottom left) after our hotkey. UNSURE: element names. */
      html.ytpod-quiet-toast tp-yt-paper-toast, html.ytpod-quiet-toast yt-notification-action-renderer,
      html.ytpod-quiet-toast yt-snackbar-container, html.ytpod-quiet-toast snackbar-container { display: none !important; }
    `;
    if (CONFIG.scrollableSidebar) // UNSURE: ytd-watch-flexy attribute / ids
      css += `
      ytd-watch-flexy[is-two-columns_] #secondary {
        position: sticky; top: var(--ytd-masthead-height, 56px); align-self: flex-start;
        max-height: calc(100vh - var(--ytd-masthead-height, 56px)); box-sizing: border-box;
        overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
      }
      html.ytpod-side-scrolling ytd-video-preview,
      html.ytpod-side-scrolling #video-preview { display: none !important; }`;
    if (CONFIG.sidebarThumbWidth) { // UNSURE: lockup class names (as of Dec 2026); compactSidebar is the backup
      const w = CONFIG.sidebarThumbWidth;
      css += `
      ytd-watch-flexy #secondary .ytLockupViewModelHorizontal .ytLockupViewModelContentImage {
        width: ${w}px !important; min-width: ${w}px !important; max-width: ${w}px !important; flex: none !important;
      }
      .ytpod-side-thumb {
        width: ${w}px !important; min-width: ${w}px !important; max-width: ${w}px !important; flex: 0 0 ${w}px !important;
      }
      .ytpod-side-row[data-ytpod-grid] { grid-template-columns: ${w}px minmax(0, 1fr) !important; }
      ytd-watch-flexy #secondary ytd-compact-video-renderer ytd-thumbnail {
        width: ${w}px !important; flex: none !important;
      }
      ytd-watch-flexy #secondary yt-lockup-view-model h3,
      ytd-watch-flexy #secondary yt-lockup-view-model h3 * { font-size: 14px !important; line-height: 20px !important; }`;
    }
    if (CONFIG.playerRadius) { // UNSURE: ytd-watch-flexy's fullscreen attribute
      const r = CONFIG.playerRadius;
      css += `
      /* The box, not the <video>: a video that isn't exactly the box's shape
         leaves black bars, and rounding the video alone showed them as a strip.
         Normal mode only: in theater mode this box is the full width, glow included. */
      ytd-watch-flexy:not([fullscreen]):not([theater]) #ytd-player,
      ytd-watch-flexy:not([fullscreen]):not([theater]) #movie_player:not(:fullscreen) {
        border-radius: ${r}px !important; overflow: hidden !important;
      }
      /* Theater mode: the video's own wrapper, sized to the picture by fitVideoBox. */
      ${THEATER_BOX_SEL} {
        position: absolute !important; isolation: isolate;
        left: var(--ytpod-video-left) !important; top: var(--ytpod-video-top) !important;
        width: var(--ytpod-video-width) !important; height: var(--ytpod-video-height) !important;
        border-radius: ${r}px !important; overflow: hidden !important;
      }
      ${THEATER_BOX_SEL} > video {
        left: 0 !important; top: 0 !important; width: 100% !important; height: 100% !important;
        object-fit: cover !important; /* the box is rounded to whole pixels: no hairline bars */
      }`;
    }
    if (CONFIG.sponsorBlock && CONFIG.sponsorBlockMarkColor)
      css += `
      /* Over the played part (34) and the hover shade (35), under the handle: see sbMarks. */
      .ytpod-sb-mark {
        position: absolute; top: 0; height: 100%; z-index: 36; pointer-events: none;
        background: ${CONFIG.sponsorBlockMarkColor};
      }
      :is(.ad-showing, .ad-interrupting) .ytpod-sb-mark { display: none; }`;
    if (CONFIG.hideSubtitles)
      css += `
      .ytp-subtitles-button,
      .ytp-caption-window-container { display: none !important; }`;
    if (CONFIG.hideAirPlay) // UNSURE: class name; the aria-label match is the backup
      css += `
      .ytp-airplay-button,
      .ytp-chrome-controls button[aria-label*="AirPlay" i] { display: none !important; }`;
    return css;
  }

  /*
   * Highest quality.
   * Page world: the player's own API (getAvailableQualityLevels lists the
   * best first). Once per video, so picking a quality by hand still sticks.
   * Both worlds: also store YouTube's quality preference in localStorage,
   * which the player reads at start-up. UNSURE: that key's format.
   */
  let qualityDoneFor = "";
  let qualityTimer = 0;
  function applyHighestQuality(attempt = 0) {
    clearTimeout(qualityTimer);
    if (!CONFIG.forceHighestQuality) return;
    const p = document.getElementById("movie_player");
    if (!p || typeof p.getAvailableQualityLevels !== "function") return; // content world / no player
    // During an ad the levels can be the ad's: wait for the video itself. UNSURE: class name
    if (p.classList.contains("ad-showing")) {
      if (location.pathname.startsWith("/watch")) qualityTimer = setTimeout(applyHighestQuality, 1000);
      return;
    }
    let vid = "";
    try {
      vid = p.getVideoData?.()?.video_id || "";
    } catch {
      /* ignore */
    }
    if (!vid || vid === qualityDoneFor) return;
    const levels = (p.getAvailableQualityLevels() || []).filter((q) => q !== "auto");
    if (!levels.length) {
      if (attempt < 20) qualityTimer = setTimeout(() => applyHighestQuality(attempt + 1), 500); // not known yet
      return;
    }
    // Best first. With a cap, the best one not above it (or the lowest, if all are above).
    const cap = CONFIG.maxQuality || Infinity;
    const best = levels.find((q) => qualityHeight(q) <= cap) || levels[levels.length - 1];
    try {
      p.setPlaybackQualityRange?.(best, best);
      p.setPlaybackQuality?.(best);
      qualityDoneFor = vid;
      log("quality →", best, "for", vid);
    } catch (e) {
      log("could not set quality", e);
    }
  }

  /** YouTube's quality names → lines. UNSURE: names beyond hd2160 ("hd2880", "highres"). */
  const QUALITY_HEIGHT = { highres: 4320, hd2880: 2880, hd2160: 2160, hd1440: 1440, hd1080: 1080, hd720: 720, large: 480, medium: 360, small: 240, tiny: 144 };
  const qualityHeight = (q) => QUALITY_HEIGHT[q] ?? (parseInt(String(q).replace(/\D/g, ""), 10) || 0);

  function storeQualityPreference() {
    if (!CONFIG.forceHighestQuality) return;
    try {
      const now = Date.now();
      localStorage.setItem("yt-player-quality", JSON.stringify({
        data: JSON.stringify({ quality: CONFIG.maxQuality || 4320, previousQuality: 1080 }), // 4320 = 8K, i.e. "as high as it goes"
        expiration: now + 365 * 86400000,
        creation: now,
      }));
    } catch {
      /* ignore */
    }
  }

  // Media events don't bubble, but a capturing listener on document still sees them.
  // "loadeddata" fires for every new video, including autoplay-next and SPA navigation.
  document.addEventListener("loadeddata", (e) => {
    if (!(e.target instanceof HTMLVideoElement) || !e.target.closest("#movie_player")) return;
    applyHighestQuality();
    runStep(watchVideoBox);
    loadedVideoId = addressVideoId();
    sbSync(e.target); // SponsorBlock: new video → fetch its segments
  }, true);

  /*
   * Settings (gear) menu: keep only CONFIG.playerSettingsKeep.
   *
   * This deliberately doesn't depend on the menu's class names: the newer
   * player changed them and the class-based version silently did nothing.
   * Instead:
   *   1. Find every menu item inside a player (ARIA roles, plus .ytp-menuitem).
   *   2. The ones labelled like a keep entry ("Quality", "Sleep timer") are anchors.
   *   3. From an anchor, walk up to the first ancestor holding 3+ menu items:
   *      that's the main settings list.
   *   4. Hide every item in that list whose label doesn't start with a keep entry.
   * Submenus are safe: no item in the quality list, the sleep-timer options or
   * the speed list is labelled "Quality" or "Sleep timer", so none becomes an
   * anchor.
   */
  const MENU_ITEM_SEL = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], .ytp-menuitem';
  const PLAYER_MENU_ITEM_SEL = `:is(.html5-video-player, #movie_player) :is(${MENU_ITEM_SEL})`;

  function menuLabel(item) {
    const label = item.querySelector(".ytp-menuitem-label") || item;
    return (label.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function hideEl(el, hide) {
    if (hide) {
      el.classList.add("ytpod-hide");
      // Inline !important as well, in case a stylesheet out-ranks our class.
      if (el.style.getPropertyPriority("display") !== "important") el.style.setProperty("display", "none", "important");
    } else if (el.classList.contains("ytpod-hide")) {
      el.classList.remove("ytpod-hide");
      el.style.removeProperty("display");
    }
  }

  function filterSettingsMenus() {
    const keep = (CONFIG.playerSettingsKeep || []).map((k) => k.toLowerCase());
    if (!keep.length) return;
    const isKept = (item) => keep.some((k) => menuLabel(item).startsWith(k));
    const lists = new Set();
    for (const item of document.querySelectorAll(PLAYER_MENU_ITEM_SEL)) {
      if (!isKept(item) || item.parentElement?.closest(MENU_ITEM_SEL)) continue;
      let list = item.parentElement;
      while (list && list !== document.body && list.querySelectorAll(MENU_ITEM_SEL).length < 3) list = list.parentElement;
      if (list && list !== document.body) lists.add(list);
    }
    for (const list of lists) {
      // Only items at the top level of the list (not parts nested inside an item).
      const items = [...list.querySelectorAll(MENU_ITEM_SEL)].filter((item) => {
        const outer = item.parentElement?.closest(MENU_ITEM_SEL);
        return !(outer && list.contains(outer));
      });
      // Must really be the main menu: it has toggle switches (Stable Volume,
      // Ambient mode…) or both kept entries. A submenu whose "‹ Quality" back
      // button happens to be a menu item has neither, so the quality list is safe.
      const hasToggle = items.some((item) => item.getAttribute("role") === "menuitemcheckbox");
      if (!hasToggle && items.filter(isKept).length < Math.min(2, keep.length)) continue;
      for (const item of items) hideEl(item, !isKept(item));
      fitMenuHeight(list, items);
    }
  }

  /**
   * Make the trimmed menu compact.
   *
   * YouTube sizes the menu (and its panel / item list) in pixels for all 8
   * items, and the newer player stretches the remaining items to fill that
   * space: 2 items → two half-height rows with a big gap. So:
   *   1. Measure one item's natural height with an invisible, absolutely
   *      positioned copy (absolute = can't be stretched). Cached per list.
   *   2. Pin the kept items to that height (no stretching).
   *   3. Shrink every box YouTube sized in pixels to
   *      rows × row height + paddings.
   * Never height:auto: the panels are absolutely positioned, so the menu would
   * collapse to 0px (that was the v1.3 bug). Only shrinks, and re-running
   * changes nothing, so it can't fight YouTube in a loop. Skipped while closed.
   */
  function naturalRowHeight(list, sample) {
    if (list.dataset.ytpodRowH) return Number(list.dataset.ytpodRowH);
    const copy = sample.cloneNode(true);
    copy.removeAttribute("id");
    copy.classList.remove("ytpod-hide");
    copy.style.cssText +=
      `;position:absolute !important;visibility:hidden !important;left:0 !important;top:0 !important;` +
      `flex:none !important;height:auto;width:${sample.getBoundingClientRect().width}px !important;`;
    copy.style.removeProperty("height"); // let YouTube's stylesheet height (if any) apply
    sample.parentElement.appendChild(copy);
    let rowH = copy.getBoundingClientRect().height;
    copy.remove();
    if (!(rowH >= 24 && rowH <= 96)) rowH = 48; // implausible → a typical row height
    list.dataset.ytpodRowH = String(rowH);
    return rowH;
  }

  function fitMenuHeight(list, items) {
    const visible = items.filter((i) => !i.classList.contains("ytpod-hide"));
    const listRect = list.getBoundingClientRect();
    if (!visible.length || !listRect.height) return; // menu closed
    const px = (v) => parseFloat(v) || 0;
    const rowH = naturalRowHeight(list, visible[0]);

    // 2. Kept items: natural height, no stretching. rowH is a border-box
    //    height; for content-box items subtract padding/border, or they grow.
    for (const item of visible) {
      const ics = getComputedStyle(item);
      const extra = ics.boxSizing === "border-box" ? 0 :
        px(ics.paddingTop) + px(ics.paddingBottom) + px(ics.borderTopWidth) + px(ics.borderBottomWidth);
      const itemH = Math.max(0, rowH - extra) + "px";
      if (item.style.getPropertyValue("height") !== itemH) {
        item.style.setProperty("flex", "0 0 auto", "important");
        item.style.setProperty("height", itemH, "important");
      }
    }

    // 3. Target border-box height of the list itself.
    const lcs = getComputedStyle(list);
    const listWant = rowH * visible.length + px(lcs.rowGap) * (visible.length - 1) +
      px(lcs.paddingTop) + px(lcs.paddingBottom) + px(lcs.borderTopWidth) + px(lcs.borderBottomWidth);

    const changes = [];
    let below = 0; // padding/border of wrappers below the list, accumulated outwards
    let el = list;
    for (let n = 0; el && n < 4; n++, el = el.parentElement) {
      if (el.matches(".html5-video-player, #movie_player, body")) break;
      // Stop at a box that also shows other menu items (a submenu sliding in):
      // shrinking it would clip the submenu.
      if (el !== list && [...el.querySelectorAll(MENU_ITEM_SEL)].some((i) => !list.contains(i) && i.getClientRects().length)) break;
      const cs = getComputedStyle(el);
      if (el !== list) below += px(cs.paddingBottom) + px(cs.borderBottomWidth);
      if (!/px$/.test(el.style.height)) continue; // only boxes YouTube sized explicitly
      let want = listRect.top - el.getBoundingClientRect().top + listWant + below; // border-box
      if (cs.boxSizing !== "border-box") want -= px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
      if (want > 0 && px(el.style.height) - want > 1) changes.push([el, Math.ceil(want) + "px"]);
    }
    for (const [box, boxH] of changes) box.style.height = boxH; // measure everything first, then apply
  }

  // Run often enough to catch the menu before you see it, cheaply:
  //  - on the regular tick (YouTube builds the menu when the player loads),
  //  - every frame for 1.5 s after any click inside the player (opening the gear,
  //    going into a submenu and back),
  //  - on any change inside the player, at most once per frame.
  let menuRaf = 0;
  const scheduleMenuFilter = () => {
    if (!menuRaf) menuRaf = requestAnimationFrame(() => { menuRaf = 0; filterSettingsMenus(); });
  };
  let menuLoopRaf = 0;
  let menuLoopUntil = 0;
  function menuLoop() {
    menuLoopRaf = Date.now() < menuLoopUntil ? requestAnimationFrame(menuLoop) : 0;
    filterSettingsMenus();
  }
  document.addEventListener("click", (e) => {
    if (!(e.target instanceof Element) || !e.target.closest(".html5-video-player, #movie_player")) return;
    menuLoopUntil = Date.now() + 1500; // another click just extends the running loop
    if (!menuLoopRaf) menuLoop();
  }, true);

  const isElement = (n) => n.nodeType === Node.ELEMENT_NODE;
  const hasElementChange = (m) => [...m.addedNodes].some(isElement) || [...m.removedNodes].some(isElement);

  function watchPlayers() {
    for (const player of document.querySelectorAll(".html5-video-player")) {
      if (player.dataset.ytpodWatched) continue;
      player.dataset.ytpodWatched = "1";
      // The time display rewrites its text every second; that shows up as
      // text nodes added/removed. Only element changes can be a menu opening.
      new MutationObserver((muts) => {
        if (!muts.some(hasElementChange)) return;
        scheduleMenuFilter();
        if (player.id === "movie_player") runStep(sbMarks); // the timeline may have been rebuilt (chapters came in)
        // The main observer ignores the player, so ask for a tick here while the
        // controls still lack our PiP button (player just built or rebuilt them).
        if (CONFIG.pipButton && !player.querySelector(".ytpod-pip-button")) scheduleTick();
      }).observe(player, { childList: true, subtree: true });
    }
  }

  /*
   * Picture-in-Picture.
   * A button in .ytp-right-controls, before fullscreen. Uses the standard
   * requestPictureInPicture(), falling back to Safari's webkitSetPresentationMode.
   */
  const PIP_ICON_PATH =
    "M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z";

  function pipSupported(video) {
    return (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") ||
      typeof video.webkitSetPresentationMode === "function";
  }

  function inPip(video) {
    return document.pictureInPictureElement === video || video.webkitPresentationMode === "picture-in-picture";
  }

  async function togglePip(video) {
    if (!video) return;
    video.removeAttribute("disablepictureinpicture");
    video.disablePictureInPicture = false;
    try {
      if (typeof video.requestPictureInPicture === "function" && document.pictureInPictureEnabled) {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
      } else if (typeof video.webkitSetPresentationMode === "function") {
        video.webkitSetPresentationMode(inPip(video) ? "inline" : "picture-in-picture");
      }
    } catch (err) {
      console.warn("[YT Tweaks] Picture-in-Picture failed:", err);
    }
  }

  // Sized to match the fullscreen button (the newer player's buttons are a
  // different size from the old 36x36 ones), centred with flexbox.
  function pipButtonFor(player, fullscreen) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", PIP_ICON_PATH);
    path.setAttribute("fill", "#fff");
    svg.append(path);
    const label = `Picture-in-picture (${CONFIG.pipKey})`;
    const button = h("button", {
      class: "ytp-button ytpod-pip-button",
      title: label,
      "aria-label": label,
      onclick: (e) => {
        e.stopPropagation();
        togglePip(player.querySelector("video"));
      },
    }, svg);
    if (fullscreen) {
      const cs = getComputedStyle(fullscreen);
      if (parseFloat(cs.width) > 0) button.style.width = cs.width;
      if (parseFloat(cs.height) > 0) button.style.height = cs.height;
      button.style.margin = cs.margin;
    }
    return button;
  }

  function ensurePipButtons() {
    if (!CONFIG.pipButton) return;
    for (const player of document.querySelectorAll(".html5-video-player")) {
      try {
        const video = player.querySelector("video");
        if (!video || !pipSupported(video)) continue;
        if (player.querySelector(".ytpod-pip-button")) continue;
        // The newer player (rounded control pill) nests the buttons a level
        // deeper, so insert next to the fullscreen button in *its* parent.
        const fullscreen = player.querySelector(".ytp-fullscreen-button");
        if (fullscreen && fullscreen.parentNode) {
          fullscreen.parentNode.insertBefore(pipButtonFor(player, fullscreen), fullscreen);
          continue;
        }
        const controls = player.querySelector(".ytp-right-controls");
        if (controls) controls.append(pipButtonFor(player));
      } catch (err) {
        if (CONFIG.debug) console.warn("[YT Tweaks] PiP button:", err);
      }
    }
  }

  document.addEventListener("keydown", (e) => {
    if (!CONFIG.pipButton || !CONFIG.pipKey) return;
    if (e.key.toLowerCase() !== CONFIG.pipKey.toLowerCase() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.shiftKey || e.repeat) return; // Shift+P is YouTube's "previous video in playlist"
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const video = document.querySelector("#movie_player video") || document.querySelector(".html5-video-player video");
    if (!video || !pipSupported(video)) return;
    e.preventDefault();
    e.stopPropagation();
    togglePip(video);
  }, true);

  /*
   * Sleep timer hotkey. YouTube has no API for it, so this clicks through the
   * gear menu: Settings → Sleep timer → "60 minutes", then closes the menu.
   * The menu is made invisible meanwhile. UNSURE: option labels ("60 minutes",
   * "1 hour"); matched loosely.
   */
  const visible = (el) => el.getClientRects().length > 0;
  function waitForEl(fn, timeout = 2000) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      (function poll() {
        const r = fn();
        if (r || Date.now() - t0 > timeout) return resolve(r || null);
        setTimeout(poll, 40);
      })();
    });
  }
  const visibleMenuItems = (root) => [...root.querySelectorAll(MENU_ITEM_SEL)].filter(visible);

  let sleepBusy = false;
  let quietToastTimer = 0;
  let sleepUntil = 0; // when the timer we set runs out (backup if the menu doesn't show the current value)

  /** A short message at the top centre of the video, like YouTube's own volume/speed bubble. */
  function playerToast(player, message) {
    player.querySelector(".ytpod-player-toast")?.remove();
    const el = h("div", { class: "ytpod-player-toast", role: "status" }, message);
    player.appendChild(el);
    setTimeout(() => el.classList.add("ytpod-fade"), 1800);
    setTimeout(() => el.remove(), 2200);
  }

  /*
   * Volume bubble. YouTube changes the volume when you scroll over its volume
   * control but doesn't show it moving. This only watches: a volume change
   * right after scrolling on the player shows the new level.
   */
  let volumeWheelAt = 0;
  let volumeEl = null;
  let volumeFadeTimer = 0;
  function showVolume(player, percent) {
    if (!volumeEl || volumeEl.parentElement !== player) {
      volumeEl?.remove();
      volumeEl = h("div", { class: "ytpod-volume ytpod-fade", "aria-hidden": "true" },
        h("div", { class: "ytpod-volume-bar" }, h("div", { class: "ytpod-volume-fill" })),
        h("div", { class: "ytpod-volume-text" }));
      player.appendChild(volumeEl);
    }
    volumeEl.querySelector(".ytpod-volume-fill").style.transform = `scaleX(${percent / 100})`;
    volumeEl.querySelector(".ytpod-volume-text").textContent = `${percent}%`;
    volumeEl.classList.remove("ytpod-fade");
    clearTimeout(volumeFadeTimer);
    volumeFadeTimer = setTimeout(() => volumeEl?.classList.add("ytpod-fade"), 900);
  }
  if (CONFIG.volumeBubble) {
    document.addEventListener("wheel", (e) => {
      if (e.target instanceof Element && e.target.closest("#movie_player")) volumeWheelAt = Date.now();
    }, { capture: true, passive: true });
    // Media events don't bubble, but they can be caught on the way down.
    document.addEventListener("volumechange", (e) => {
      if (Date.now() - volumeWheelAt > 500 || !(e.target instanceof HTMLVideoElement)) return;
      const player = e.target.closest("#movie_player");
      if (!player) return;
      // The player's own number when we can reach it: video.volume can be lower (loudness leveling).
      const level = typeof player.getVolume === "function" ? player.getVolume() : e.target.volume * 100;
      const muted = typeof player.isMuted === "function" ? player.isMuted() : e.target.muted;
      showVolume(player, muted ? 0 : Math.max(0, Math.min(100, Math.round(level) || 0)));
    }, true);
  }

  /** Hotkey: sleep timer off → set it to sleepMinutes; on → turn it off. */
  async function toggleSleepTimer() {
    if (sleepBusy) return;
    const player = document.getElementById("movie_player") || document.querySelector(".html5-video-player");
    const gear = player?.querySelector(".ytp-settings-button");
    if (!gear) return;
    const mins = CONFIG.sleepMinutes;
    const wantOn = new RegExp(`^(${mins}\\s*min|${mins % 60 === 0 ? `${mins / 60}\\s*(hour|hr)` : "$^"})`, "i");
    const wantOff = /^off\b/i;
    sleepBusy = true;
    document.documentElement.classList.add("ytpod-sleep-auto", "ytpod-quiet-toast");
    clearTimeout(quietToastTimer);
    let result = null; // "on" | "off" | null (failed)
    try {
      if (gear.getAttribute("aria-expanded") === "true") gear.click(); // start from a closed menu
      gear.click();
      const entry = await waitForEl(() => visibleMenuItems(player).find((i) => menuLabel(i).startsWith("sleep timer")));
      if (entry) {
        // The entry shows the current value ("Off", "60 minutes"…). If it doesn't, use what we remember.
        const current = (entry.textContent || "").replace(/\s+/g, " ").trim().replace(/^sleep timer/i, "").trim();
        const isOn = current ? !wantOff.test(current) : Date.now() < sleepUntil;
        const target = isOn ? wantOff : wantOn;
        entry.click();
        const option = await waitForEl(() => visibleMenuItems(player).find((i) => target.test(menuLabel(i))));
        if (option) {
          option.click();
          result = isOn ? "off" : "on";
        }
      }
    } finally {
      await new Promise((r) => setTimeout(r, 150));
      if (gear.getAttribute("aria-expanded") === "true") gear.click(); // close what's left open
      document.documentElement.classList.remove("ytpod-sleep-auto");
      sleepBusy = false;
    }
    // YouTube's notification stays up a few seconds; keep it hidden until it's gone.
    quietToastTimer = setTimeout(() => document.documentElement.classList.remove("ytpod-quiet-toast"), 6000);
    if (result) sleepUntil = result === "on" ? Date.now() + mins * 60000 : 0;
    const label = mins % 60 === 0 ? `${mins / 60} hour${mins > 60 ? "s" : ""}` : `${mins} minutes`;
    playerToast(player, result === "on" ? `Sleep timer: ${label}` : result === "off" ? "Sleep timer off" : "Couldn't change the sleep timer");
  }

  document.addEventListener("keydown", (e) => {
    if (!CONFIG.sleepKey || e.key.toLowerCase() !== CONFIG.sleepKey.toLowerCase()) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (!location.pathname.startsWith("/watch") || state.open) return;
    e.preventDefault();
    e.stopPropagation();
    toggleSleepTimer();
  }, true);

  /*
   * Scrollable sidebar, part 2. Hovering a thumbnail puts YouTube's preview
   * player on top of it; that overlay lives outside the sidebar, so the wheel
   * scrolled the (sticky) page instead of the list. Any wheel over the
   * sidebar's area that didn't start inside it is passed to the sidebar,
   * except over YouTube's popups (notifications, menus, dialogs). Attached on
   * watch pages only: a non-passive wheel listener can slow down scrolling.
   * UNSURE: popup element names.
   */
  const SIDE_POPUPS = "ytd-popup-container, tp-yt-iron-dropdown, tp-yt-paper-dialog, ytd-masthead";
  function onSideWheel(e) {
    if (!CONFIG.scrollableSidebar || e.ctrlKey || !location.pathname.startsWith("/watch") || state.open) return;
    const side = document.querySelector("ytd-watch-flexy[is-two-columns_] #secondary");
    if (!side || !(e.target instanceof Element) || side.contains(e.target)) return; // inside: native scrolling works
    if (e.target.closest(".ytp-popup, .ytp-settings-menu")) return; // player menus scroll themselves
    if (e.target.closest(SIDE_POPUPS) && !e.target.closest("ytd-video-preview, #video-preview")) return;
    const r = side.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? side.clientHeight : 1;
    e.preventDefault();
    side.scrollBy(e.deltaX * unit, e.deltaY * unit);
  }
  /** Attach / detach it for the current page (adding the same listener twice does nothing). */
  function syncSideWheel() {
    if (CONFIG.scrollableSidebar && location.pathname.startsWith("/watch"))
      document.addEventListener("wheel", onSideWheel, { capture: true, passive: false });
    else document.removeEventListener("wheel", onSideWheel, true);
  }

  /*
   * Part 3. That preview is placed where the thumbnail was and doesn't follow
   * the list when it scrolls, so it sat over the wrong tiles. Hide it while
   * the list scrolls; it comes back once you move the mouse after scrolling
   * stops (YouTube then shows it over the right thumbnail). UNSURE: preview element names.
   */
  let sideScrollTimer = 0;
  let sideScrollStill = false;
  document.addEventListener("scroll", (e) => {
    if (!CONFIG.scrollableSidebar || !(e.target instanceof Element) || e.target.id !== "secondary") return;
    document.documentElement.classList.add("ytpod-side-scrolling");
    sideScrollStill = false;
    clearTimeout(sideScrollTimer);
    sideScrollTimer = setTimeout(() => (sideScrollStill = true), 150);
  }, true);
  document.addEventListener("mousemove", () => {
    if (sideScrollStill) {
      sideScrollStill = false;
      document.documentElement.classList.remove("ytpod-side-scrolling");
    }
  }, { passive: true });

  /* ======================================================================
   * 12b. SPONSORBLOCK
   *    Skips sponsor segments using the public SponsorBlock API
   *    (sponsor.ajay.app). No extension, no key. Privacy: only the first 4
   *    hex chars of the video ID's SHA-256 are sent; the server answers with
   *    every video sharing that prefix and we keep ours.
   *    Plain fetch works in both worlds: the API sends
   *    Access-Control-Allow-Origin: *, and YouTube's CSP has no connect-src.
   *
   *    Skips only when playback runs into a segment. Seeking into one yourself
   *    (dragging the progress bar there) plays it. The undo key jumps back to
   *    the start of the last skipped segment and stops skipping it for this
   *    video, if the skip was just now (sponsorBlockUndoSeconds of video ago).
   *
   *    Segments sent in for another length of the video are ignored: it has been
   *    cut since, so they'd skip the wrong part (see sbPick).
   *
   *    What's skipped is yellow on the timeline, like in the Playback app: also
   *    over the played part, so you can find it to go back to.
   * ==================================================================== */

  const SB_API = "https://sponsor.ajay.app/api/skipSegments/";
  const SB_LABELS = {
    sponsor: "sponsor", selfpromo: "self-promotion", interaction: "interaction reminder",
    intro: "intro", outro: "outro", preview: "preview", filler: "filler", music_offtopic: "non-music part",
  };
  const sbCache = new Map(); // video id → Promise<[{ start, end, category, uuid, recorded }]>
  const sb = {
    videoId: "",
    found: null, // everything SponsorBlock has for sb.videoId (null = no answer yet)
    segments: [], // the ones to skip (see sbPick), sorted by start, none overlapping
    pickedFor: 0, // the video length they were picked for
    loaded: false, // segments are in and picked
    since: 0, // when sb.videoId became the current video
    movedTo: null, // where you moved the playhead before the segments were in
    disabled: new Set(), // segment UUIDs not to skip again (undone)
    lastSkip: null, // the last segment we skipped
    userInside: "", // UUID of a segment you seeked into yourself (not skipped until you leave it)
    ourSeek: -1, // where our own jump went: the "seeking" event there isn't you
    timer: 0,
  };

  const sbWarn = (...a) => CONFIG.debug && console.warn("[YT Tweaks] SponsorBlock:", ...a);

  async function sha256Hex(str) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** Segments of one video (cached; a failed fetch is forgotten so it can be retried). */
  function sbSegments(id) {
    if (sbCache.has(id)) return sbCache.get(id);
    const p = (async () => {
      const cats = CONFIG.sponsorBlockCategories || [];
      if (!cats.length) return [];
      const prefix = (await sha256Hex(id)).slice(0, 4);
      const url = `${SB_API}${prefix}?categories=${encodeURIComponent(JSON.stringify(cats))}` +
        `&actionTypes=${encodeURIComponent(JSON.stringify(["skip"]))}`;
      const res = await fetch(url, { credentials: "omit" });
      if (res.status === 404) return []; // no segments for any video with this prefix
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const entry = (await res.json()).find((x) => x.videoID === id);
      // UNSURE: response shape { videoID, segments: [{ segment: [start, end], category, actionType, UUID }] }.
      return (entry?.segments || [])
        .filter((s) => s.actionType === "skip" && cats.includes(s.category) && Array.isArray(s.segment))
        .map((s) => ({ start: Number(s.segment[0]), end: Number(s.segment[1]), category: s.category, uuid: s.UUID,
          recorded: Number(s.videoDuration) || 0 })) // the video's length when it was sent in, 0 = unknown
        .filter((s) => s.end - s.start >= 0.5)
        .sort((a, b) => a.start - b.start);
    })();
    sbCache.set(id, p);
    p.catch((e) => {
      sbCache.delete(id);
      sbWarn("fetch failed for", id, e);
    });
    return p;
  }

  /** The video playing in the main player: the player API, else ?v= in the URL. */
  function sbCurrentId() {
    const p = document.getElementById("movie_player");
    try {
      const id = p?.getVideoData?.()?.video_id;
      if (id) return id;
    } catch {
      /* content world */
    }
    // Only the address to go by: while YouTube loads the next page it can already
    // be the next video's, but the old one is still playing.
    return navPending() ? loadedVideoId : addressVideoId();
  }

  /**
   * Live streams and premieres have no segments. Not judged by video.duration:
   * YouTube streams through MediaSource, whose duration can still be Infinity
   * when an ordinary video's first data arrives (that wrongly skipped every
   * fetch in 1.10.0). UNSURE: getVideoData's isLive, the ytp-live class.
   */
  function sbIsLive(video) {
    const player = video.closest(".html5-video-player");
    try {
      if (player?.getVideoData?.()?.isLive) return true;
    } catch {
      /* content world */
    }
    return !!player?.classList.contains("ytp-live");
  }

  /** Channel in sponsorBlockAllowChannels? Read from the watch page. UNSURE: selectors. */
  function sbChannelAllowed() {
    const list = CONFIG.sponsorBlockAllowChannels || [];
    if (!list.length) return false;
    const a = document.querySelector("ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a, ytd-video-owner-renderer a[href^='/@']");
    let channel = (a?.textContent || "").trim();
    try {
      channel ||= document.getElementById("movie_player")?.getVideoData?.()?.author || "";
    } catch {
      /* content world */
    }
    return inList(list, { channel, channelUrl: a?.getAttribute("href") || "" });
  }

  /** Called on every new video (loadeddata) and on each tick: switch state to the current video. */
  function sbSync(video) {
    if (!CONFIG.sponsorBlock) return;
    video ||= document.querySelector("#movie_player video"); // also the mini player on other pages
    if (!video) return;
    sbAttach(video);
    // During an ad the player may report the ad's video id; keep the real video's state. UNSURE: class name
    if (video.closest(".html5-video-player")?.classList.contains("ad-showing")) return;
    const id = sbCurrentId();
    if (!id || id === sb.videoId) return;
    sb.videoId = id;
    sb.found = null;
    sb.segments = [];
    sb.pickedFor = 0;
    sb.loaded = false;
    sb.since = Date.now();
    sb.movedTo = null;
    sb.disabled = new Set();
    sb.lastSkip = null;
    sb.userInside = "";
    clearTimeout(sb.timer);
    runStep(sbMarks); // the last video's go
    if (sbIsLive(video)) return;
    sbLoad(video, id);
  }

  /** Fetch the segments; if that fails, try again after 5, 10 and 15 s. */
  function sbLoad(video, id, attempt = 1) {
    sbSegments(id).then((segs) => {
      if (sb.videoId !== id) return; // moved on meanwhile
      sb.found = segs;
      sbPick(video);
      runStep(sbMarks);
      sbCheck(video);
    }, () => {
      if (attempt > 3) return;
      setTimeout(() => {
        if (sb.videoId === id) sbLoad(video, id, attempt + 1);
      }, attempt * 5000);
    });
  }

  const SB_LENGTH_SLACK = 2; // seconds: lengths are only given to the second or so

  /**
   * Pick the segments that are for the video as it is now. One sent in when the
   * video had another length is likely somewhere else since. Needs the video's
   * length, so it's done once that's known, and again if it changes.
   */
  function sbPick(video) {
    const duration = video.duration;
    if (!sb.found || duration === sb.pickedFor || !(duration > 0) || !Number.isFinite(duration)) return;
    if (video.closest(".html5-video-player")?.classList.contains("ad-showing")) return; // the ad's length
    if (sb.videoId !== sbCurrentId()) return; // the next video's length
    const current = sb.found.filter((s) => !s.recorded || Math.abs(s.recorded - duration) <= SB_LENGTH_SLACK);
    const before = sb.loaded ? sb.segments.length : -1;
    // Overlapping segments count as one, so a skip (and its undo) covers all of them.
    sb.segments = current.reduce((out, s) => {
      const last = out[out.length - 1];
      if (last && s.start < last.end) last.end = Math.max(last.end, s.end);
      else out.push({ ...s }); // a copy: sb.found stays as it came
      return out;
    }, []);
    sb.pickedFor = duration;
    if (!sb.loaded && sb.movedTo !== null) sb.userInside = sbSegmentAt(sb.movedTo)?.uuid || "";
    sb.loaded = true;
    // Always printed (one line per video), so you can see it's working.
    const n = sb.segments.length;
    const outdated = sb.found.length - current.length;
    if (n !== before) {
      console.info(`[YT Tweaks] SponsorBlock: ${n} segment${n === 1 ? "" : "s"} to skip in ${sb.videoId}` +
        (outdated ? ` (${outdated} ignored: for another length of the video)` : ""));
    }
  }

  /** Listen to one <video> element (YouTube usually keeps the same one across videos). */
  function sbAttach(video) {
    if (video.dataset.ytpodSb) return;
    video.dataset.ytpodSb = "1";
    video.addEventListener("timeupdate", () => sbCheck(video));
    video.addEventListener("play", () => sbCheck(video));
    video.addEventListener("ratechange", () => sbSchedule(video));
    video.addEventListener("durationchange", () => {
      sbPick(video);
      runStep(sbMarks);
    });
    video.addEventListener("pause", () => clearTimeout(sb.timer));
    video.addEventListener("seeking", () => {
      const ours = Math.abs(video.currentTime - sb.ourSeek) < 0.1;
      sb.ourSeek = -1;
      if (ours) return;
      // You moved the playhead: if it landed inside a segment, let that segment play.
      // Not in yet: remember the spot (if it was you, not YouTube resuming the video).
      if (!sb.loaded) {
        const ad = video.closest(".html5-video-player")?.classList.contains("ad-showing");
        if (!ad && lastInputAt > sb.since) sb.movedTo = video.currentTime;
        return;
      }
      sb.userInside = sbSegmentAt(video.currentTime)?.uuid || "";
    });
    video.addEventListener("seeked", () => sbSchedule(video));
  }

  const sbSegmentAt = (t) => sb.segments.find((s) => t >= s.start && t < s.end - 0.2);

  /** Skip if playback is inside a segment we should skip; then plan the next check. */
  function sbCheck(video) {
    if (!CONFIG.sponsorBlock) return;
    // Another video than we know of (its start was missed: right after an ad, say).
    if (sb.videoId !== sbCurrentId()) return sbSync(video);
    sbPick(video);
    runStep(sbMarks);
    if (!sb.segments.length) return;
    if (video.seeking) return; // the playhead just moved: the "seeking" listener first notes whether that was you
    const player = video.closest(".html5-video-player");
    if (player?.classList.contains("ad-showing")) return; // an ad plays in the same element. UNSURE: class name
    const t = video.currentTime;
    const seg = sbSegmentAt(t);
    if (sb.userInside && seg?.uuid !== sb.userInside) sb.userInside = ""; // you left the one you seeked into
    if (seg && !video.paused && seg.uuid !== sb.userInside && !sb.disabled.has(seg.uuid) && !sbChannelAllowed()) {
      sb.ourSeek = seg.end;
      video.currentTime = seg.end; // UNSURE: player.seekTo() might keep YouTube's UI more in sync
      sb.lastSkip = seg;
      playerToast(player || video.parentElement,
        `Skipped ${SB_LABELS[seg.category] || seg.category} (${fmtClock(seg.end - seg.start)})` +
        (CONFIG.sponsorBlockUndoKey ? ` · ${CONFIG.sponsorBlockUndoKey} to undo` : ""));
    }
    sbSchedule(video);
  }

  /** timeupdate fires only ~4 times a second; a timer catches the next segment start on time. */
  function sbSchedule(video) {
    clearTimeout(sb.timer);
    if (video.paused || !sb.segments.length) return;
    const t = video.currentTime;
    const next = sb.segments.find((s) => s.start > t && !sb.disabled.has(s.uuid));
    if (!next) return;
    const ms = ((next.start - t) / (video.playbackRate || 1)) * 1000;
    if (ms < 5000) sb.timer = setTimeout(() => sbCheck(video), Math.max(0, ms) + 20); // farther away: timeupdate reschedules
  }

  const SB_MARK_MIN = 3; // px, so a short one in a long video is still seen
  let sbMarkEls = [];
  let sbMarksKey = ""; // what the marks were last drawn for

  /**
   * Mark what's skipped on the timeline. Each chapter has its own bar
   * (.ytp-progress-list), and the marks go inside those: they get thicker with
   * it on hover, and the gaps between chapters stay. Called often; only draws
   * when something changed. UNSURE: the progress bar's class names, and the
   * chapters' inline widths (only used to notice a change).
   */
  function sbMarks() {
    if (!CONFIG.sponsorBlock || !CONFIG.sponsorBlockMarkColor) return;
    const player = document.getElementById("movie_player");
    const video = player?.querySelector("video");
    if (!video || player.classList.contains("ad-showing")) return; // the ad's length; the marks are hidden meanwhile
    const duration = video.duration;
    const segments = duration > 0 && Number.isFinite(duration) && !sbChannelAllowed()
      ? sb.segments.filter((s) => s.start < duration) : [];
    const lists = segments.length ? [...player.querySelectorAll(".ytp-progress-bar .ytp-progress-list")] : [];
    const key = !lists.length ? "" : [sb.videoId, duration, segments.length, video.style.width,
      ...lists.map((l) => l.closest(".ytp-chapter-hover-container")?.style.width)].join("|");
    if (key === sbMarksKey && sbMarkEls.every((el) => el.isConnected)) return;

    for (const el of sbMarkEls) el.remove();
    sbMarkEls = [];
    sbMarksKey = "";
    if (!lists.length) return;
    const bar = lists[0].closest(".ytp-progress-bar").getBoundingClientRect();
    if (!bar.width) return; // not on screen: the next call tries again
    const spans = segments.map((s) => {
      const start = Math.min((s.start / duration) * bar.width, bar.width - SB_MARK_MIN);
      return [start, Math.max(Math.min(s.end / duration, 1) * bar.width, start + SB_MARK_MIN)];
    });
    const drawn = [];
    for (const list of lists) {
      const box = list.getBoundingClientRect();
      const left = box.left - bar.left;
      for (const [start, end] of spans) {
        const from = Math.max(start - left, 0);
        const to = Math.min(end - left, box.width);
        if (to - from < 0.5) continue; // not in this chapter
        const el = h("div", { class: "ytpod-sb-mark" });
        el.style.left = `${(from / box.width) * 100}%`; // in %: right while the player is being resized, too
        el.style.width = `${((to - from) / box.width) * 100}%`;
        drawn.push([list, el]);
      }
    }
    for (const [list, el] of drawn) list.append(el);
    sbMarkEls = drawn.map(([, el]) => el);
    sbMarksKey = key;
  }

  /** "1:18", "12:05", "1:02:33" */
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const hh = Math.floor(sec / 3600);
    const mm = Math.floor((sec % 3600) / 60);
    const ss = String(sec % 60).padStart(2, "0");
    return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
  }

  document.addEventListener("keydown", (e) => {
    const key = CONFIG.sponsorBlockUndoKey;
    if (!CONFIG.sponsorBlock || !key || e.key.toLowerCase() !== key.toLowerCase()) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (!location.pathname.startsWith("/watch") || state.open || !sb.lastSkip) return;
    const video = document.querySelector("#movie_player video");
    if (!video || sb.videoId !== sbCurrentId()) return;
    const seg = sb.lastSkip;
    const limit = CONFIG.sponsorBlockUndoSeconds;
    if (limit && Math.abs(video.currentTime - seg.end) > limit) return; // long past it: a late press shouldn't throw you back
    e.preventDefault();
    e.stopPropagation();
    sb.lastSkip = null;
    sb.disabled.add(seg.uuid);
    sb.ourSeek = seg.start;
    video.currentTime = seg.start;
    playerToast(video.closest(".html5-video-player") || video.parentElement,
      `Back to ${SB_LABELS[seg.category] || seg.category} · won't skip it again`);
  }, true);

  /* ======================================================================
   * 12c. WATCH LATER
   *    A clock button next to each video's three-dots menu toggles the video in your Watch
   *    later playlist (innertube browse/edit_playlist, same call YouTube's
   *    "Save to Watch later" menu item makes). To know which videos are
   *    already in it, the WL playlist is fetched once, and again when it's
   *    older than wlRefreshMs, when you come back to the tab (wlBackMs) and
   *    after YouTube's own menus changed a playlist. UNSURE: edit_playlist
   *    action names; the tile / menu selectors in WL_TILES and WL_MENUS.
   * ==================================================================== */

  const wl = { ids: new Set(), loadedAt: 0, loading: null, failed: false, busy: new Set(),
    changed: new Map(), // id → added? for your clicks while the list is loading
    editedAt: 0 }; // when our own last change was done
  const wlRefreshMs = 15 * 60 * 1000;
  const wlBackMs = 2 * 60 * 1000; // also how soon to try again after a failure
  const wlAge = () => Date.now() - wl.loadedAt;

  function wlCollectIds(data, ids) {
    let token = null;
    walk(data, (o) => {
      if (o.playlistVideoRenderer?.videoId) { ids.add(o.playlistVideoRenderer.videoId); return true; }
      if (o.lockupViewModel?.contentId && o.lockupViewModel.contentType !== "LOCKUP_CONTENT_TYPE_PLAYLIST") {
        ids.add(o.lockupViewModel.contentId);
      }
      if (o.continuationCommand?.token) token = o.continuationCommand.token;
      return false;
    });
    return token;
  }

  function wlLoad(force = false) {
    if (wl.loading) return wl.loading;
    if (!force && (document.hidden || (wl.loadedAt && wlAge() < (wl.failed ? wlBackMs : wlRefreshMs)))) return Promise.resolve();
    wl.changed.clear();
    wl.loading = (async () => {
      const ids = new Set();
      let token = wlCollectIds(await fetchInitialData("/playlist?list=WL"), ids);
      for (let page = 0; token && page < 30; page++) token = wlCollectIds(await fetchContinuation(token), ids);
      // The pages may have been fetched before a click made meanwhile: your click wins.
      for (const [id, added] of wl.changed) {
        if (added) ids.add(id);
        else ids.delete(id);
      }
      wl.ids = ids;
      wl.loadedAt = Date.now();
      wl.failed = false;
      syncWlButtons();
    })()
      .catch((err) => { wl.loadedAt = Date.now(); wl.failed = true; if (CONFIG.debug) console.warn("[YT Tweaks] Watch later list:", err); })
      .finally(() => { wl.loading = null; });
    return wl.loading;
  }

  // "Save to Watch later" in YouTube's own menus: we can't see the click, but we
  // can see its request (and, just after one of our own, ignore that).
  try {
    new PerformanceObserver((list) => {
      if (!wl.loadedAt || wl.busy.size || Date.now() - wl.editedAt < 3000) return;
      if (list.getEntries().some((e) => e.name.includes("/browse/edit_playlist"))) wlLoad(true);
    }).observe({ type: "resource" });
  } catch {
    /* not supported: the list is just refreshed later */
  }

  function wlVideoId(a) {
    try {
      const u = new URL(a.getAttribute("href") || "", location.origin);
      return u.pathname === "/watch" ? u.searchParams.get("v") : null;
    } catch {
      return null;
    }
  }

  /**
   * The video a tile's link is for. A mix or playlist tile also links to its
   * first video, but there "Watch later" would save just that one: null.
   * (A video inside a playlist has its place in it, index=, in the link.)
   */
  function wlTileId(a) {
    const id = wlVideoId(a);
    return id && /[?&]list=/.test(a.getAttribute("href")) && !/[?&]index=/.test(a.getAttribute("href")) ? null : id;
  }

  function setWlIcon(btn, on) {
    if (!btn.firstChild) btn.append(h("span", { class: "ytpod-wl-icon" }));
    btn.classList.toggle("ytpod-wl-on", on);
    const label = on ? "Remove from Watch later" : "Add to Watch later";
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }

  /** The video in this button's tile right now (YouTube reuses tiles for other videos). */
  function wlButtonId(btn) {
    const a = btn.closest(".ytpod-wl-host")?.querySelector('a[href*="/watch?v="]');
    return a && wlTileId(a);
  }

  function syncWlButtons(parts = [document]) {
    for (const btn of parts.flatMap((part) => [...part.querySelectorAll(".ytpod-wl")])) {
      const id = wlButtonId(btn);
      if (!id) { btn.remove(); continue; }
      const on = wl.ids.has(id);
      if (btn.dataset.id !== id || btn.classList.contains("ytpod-wl-on") !== on) {
        btn.dataset.id = id;
        setWlIcon(btn, on);
      }
      btn.classList.toggle("ytpod-wl-busy", wl.busy.has(id));
    }
  }

  /** A save or removal whose answer got lost may still have worked: fetch the list to find out. */
  async function wlRecheck(attempt = 1) {
    if (wl.loading) await wl.loading; // that one may have started before your click
    await wlLoad(true);
    if (wl.failed && attempt < 4) setTimeout(() => wlRecheck(attempt + 1), attempt * 5000);
  }

  /** The three-dots menu's "Save to Watch later": only ever saves. */
  async function saveWatchLater(id) {
    await wlLoad(wlAge() > wlBackMs); // is it in there already?
    if (wl.ids.has(id)) toast("Already in Watch later");
    else toggleWatchLater(id);
  }

  async function toggleWatchLater(id, { quiet = false } = {}) {
    if (!id || wl.busy.has(id)) return;
    const add = !wl.ids.has(id);
    wl.busy.add(id);
    syncWlButtons();
    try {
      const action = add
        ? { action: "ACTION_ADD_VIDEO", addedVideoId: id }
        : { action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: id };
      const res = await innertubePost("browse/edit_playlist", { playlistId: "WL", actions: [action] });
      if (res?.status && res.status !== "STATUS_SUCCEEDED") throw new Error(res.status);
      if (add) wl.ids.add(id);
      else wl.ids.delete(id);
      if (wl.loading) wl.changed.set(id, add);
      if (!quiet) toast(add ? "Saved to Watch later" : "Removed from Watch later", () => toggleWatchLater(id, { quiet: true }));
    } catch (err) {
      console.warn("[YT Tweaks] Watch later:", err);
      toast(`Couldn't ${add ? "save to" : "remove from"} Watch later (signed in?)`);
      wlRecheck();
    } finally {
      wl.busy.delete(id);
      wl.editedAt = Date.now();
      syncWlButtons();
    }
  }

  /** id: for our own tiles, which are drawn with the button already in them (syncWlButtons fills in the others). */
  function wlButton(id) {
    if (!CONFIG.watchLaterButton) return null;
    const btn = h("button", { class: "ytpod-wl", type: "button", "data-id": id });
    if (id) {
      setWlIcon(btn, wl.ids.has(id));
      btn.classList.toggle("ytpod-wl-busy", wl.busy.has(id));
    }
    // Inside a link: keep the click (and the press) from opening the video.
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    btn.addEventListener("mousedown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      stop(e);
      toggleWatchLater(wlButtonId(btn)); // not dataset.id: that can still be the tile's previous video
    });
    return btn;
  }

  /**
   * The parts of the document you can see. YouTube keeps the pages you came
   * from in it, hidden: while you watch a video, hundreds of Home tiles.
   * UNSURE: that it hides them with the "hidden" attribute (if not, all are searched).
   */
  function shownParts() {
    if (state.open && pageEl) return [pageEl];
    const shown = [...(document.querySelector("#page-manager")?.children || [])].filter((el) => !el.hidden);
    if (!shown.length) return [document];
    const mini = document.querySelector("ytd-miniplayer"); // has a playlist of its own
    return mini ? [...shown, mini] : shown;
  }

  // Video tiles (new lockup + older renderers + our Podcasts tiles) and, inside
  // each, the three-dots menu our button goes in front of.
  const WL_TILES = [
    "yt-lockup-view-model", "ytd-rich-grid-media", "ytd-compact-video-renderer", "ytd-video-renderer",
    "ytd-grid-video-renderer", "ytd-playlist-video-renderer", "ytd-playlist-panel-video-renderer", ".ytpod-tile",
  ].join(", ");
  const WL_MENUS = [
    ".ytLockupMetadataViewModelMenuButton", ".yt-lockup-metadata-view-model__menu-button", ".yt-lockup-metadata-view-model-wiz__menu-button",
    '[class*="lockup-metadata"][class*="menu-button"]', '[class*="LockupMetadataViewModelMenuButton"]',
    "ytd-menu-renderer", "#menu",
  ];

  /** full=false (every frame while the page changes): only sync when buttons were added. */
  function ensureWlButtons(full = true) {
    if (!CONFIG.watchLaterButton) return;
    let any = false;
    const todo = []; // [tile, menu] still without a button
    const parts = shownParts();
    for (const tile of parts.flatMap((part) => [...part.querySelectorAll(WL_TILES)])) {
      if (tile.querySelector(".ytpod-wl")) { any = true; continue; } // has its button: the usual case, so checked first
      if (tile.parentElement?.closest(WL_TILES)) continue; // a renderer wrapping a lockup: use the inner one
      const a = tile.querySelector('a[href*="/watch?v="]');
      if (!a || !wlTileId(a)) continue;
      any = true;
      let menu = null;
      for (const sel of WL_MENUS) if ((menu = tile.querySelector(sel))) break;
      if (!menu?.parentNode) continue;
      // ytd-menu-renderer sits inside #menu in the older layouts: go in front of #menu itself.
      if (menu.matches("ytd-menu-renderer") && menu.parentElement?.id === "menu") menu = menu.parentElement;
      todo.push([tile, menu]);
    }
    // First measure all, then add all. Measuring after each button would make
    // the browser lay out the page again for every tile.
    const spots = todo.map(([, menu]) => {
      const cs = getComputedStyle(menu);
      return cs.position === "absolute" && { top: parseFloat(cs.top) || 0, right: parseFloat(cs.right) || 0, width: menu.offsetWidth || 40 };
    });
    todo.forEach(([tile, menu], i) => {
      const spot = spots[i];
      tile.classList.add("ytpod-wl-host");
      const btn = wlButton();
      // The new lockup pins the menu to the top-right with position: absolute
      // over a full-width title, so pin ours just left of it and make the
      // title leave room for both.
      // Where the menu sits differs per page: top-right in grids and the
      // History list, but vertically centered (and hover-only) in the list
      // beside the player. Read its spot and go just left of it; if it isn't
      // at the top, take the top-right corner instead.
      if (spot) {
        const corner = spot.top > 16;
        if (corner) btn.classList.add("ytpod-wl-corner");
        else {
          btn.classList.add("ytpod-wl-abs");
          btn.style.top = `${spot.top + 2}px`;
          btn.style.right = `${spot.right + spot.width}px`;
        }
        menu.parentElement.classList.add("ytpod-wl-pad", corner ? "ytpod-wl-pad-corner" : "ytpod-wl-pad-beside");
      }
      menu.parentNode.insertBefore(btn, menu);
    });
    if (any && (full || todo.length)) {
      syncWlButtons(parts);
      wlLoad();
    }
  }

  const addWlButtons = () => ensureWlButtons(false);

  /** On the next frame, so the buttons (and the Continue watching row) arrive with the tiles, not 500 ms later. */
  let wlRaf = 0;
  function scheduleWlButtons() {
    wlRaf ||= requestAnimationFrame(() => {
      wlRaf = 0;
      runStep(addWlButtons);
      if (!cw.el?.isConnected || cwReadyToShow()) runStep(ensureContinueWatching);
    });
  }

  /* ======================================================================
   * 13. SHORTS
   *    CSS hides anything that is or links to a Short (needs :has, Safari 15.4+).
   *    JS hides things only recognizable by their text ("Shorts" chips/tabs),
   *    and sends /shorts/<id> links and pages to /watch?v=<id>.
   *    UNSURE: element names and attributes.
   * ==================================================================== */

  function shortsCss() {
    if (!CONFIG.hideShorts) return "";
    return `
      /* Sidebar + collapsed sidebar entry */
      ytd-guide-entry-renderer:has(a[href^="/shorts"]),
      ytd-guide-entry-renderer:has(a[title="${CONFIG.shortsLabel}"]),
      ytd-mini-guide-entry-renderer:has(a[href^="/shorts"]),
      ytd-mini-guide-entry-renderer[aria-label="${CONFIG.shortsLabel}"],
      /* Shorts shelves (Home, Subscriptions, search, channel pages) */
      ytd-rich-shelf-renderer[is-shorts],
      ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]),
      ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2),
      grid-shelf-view-model:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2),
      ytd-reel-shelf-renderer,
      /* Single Shorts anywhere: grids, search, watch-page sidebar, notifications */
      ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2,
      ytd-rich-item-renderer:has(a[href^="/shorts/"]),
      ytd-video-renderer:has(a[href^="/shorts/"]),
      ytd-grid-video-renderer:has(a[href^="/shorts/"]),
      ytd-compact-video-renderer:has(a[href^="/shorts/"]),
      yt-lockup-view-model:has(a[href^="/shorts/"]),
      ytd-notification-renderer:has(a[href^="/shorts/"]),
      /* Channel page tab */
      yt-tab-shape[tab-title="${CONFIG.shortsLabel}"] { display: none !important; }
    `;
  }

  /** Things only recognizable by their label: filter chips, tabs, sidebar entries. */
  function hideShortsByText() {
    if (!CONFIG.hideShorts) return;
    const label = CONFIG.shortsLabel.toLowerCase();
    const sel = "yt-chip-cloud-chip-renderer, chip-shape, yt-tab-shape, tp-yt-paper-tab, ytd-search-filter-renderer, " +
      "ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer";
    for (const el of document.querySelectorAll(sel)) {
      const text = (el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (text === label) {
        el.classList.add("ytpod-hide");
        el.dataset.ytpodShorts = "1";
      } else if (text && el.dataset.ytpodShorts) { // YouTube reused it for something else
        el.classList.remove("ytpod-hide");
        delete el.dataset.ytpodShorts;
      }
    }
  }

  /**
   * Shelves listed in CONFIG.hideShelves, matched by their heading text.
   * On Subscriptions and Home, CSS (shelfHoldCss) keeps every shelf hidden until this
   * has checked it, so "Most relevant" or "Breaking news" never flashes. A shelf whose heading
   * hasn't rendered yet stays held; one with no heading at all is let through
   * after 2 s. Checked again every time, as YouTube may reuse a shelf.
   */
  function hideShelvesByTitle() {
    if (!CONFIG.hideShelves.length) return;
    const titles = CONFIG.hideShelves.map((t) => t.toLowerCase());
    const now = Date.now();
    let pending = false;
    for (const sec of document.querySelectorAll("ytd-rich-section-renderer, ytd-shelf-renderer")) {
      const heading = sec.querySelector("#title, h2, [role='heading']");
      const text = heading && (heading.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      const hidden = sec.classList.contains("ytpod-hide");
      if (text ? titles.includes(text) : hidden) {
        if (!hidden) sec.classList.add("ytpod-hide");
        continue;
      }
      if (hidden) sec.classList.remove("ytpod-hide");
      if (sec.dataset.ytpodShelf) continue;
      if (text || now - (sec.ytpodSeen ||= now) > 2000) sec.dataset.ytpodShelf = "ok";
      else pending = true;
    }
    if (pending) setTimeout(scheduleTick, 2100); // let a heading-less shelf through even if nothing else changes
  }

  /**
   * Home feed: hide tiles older than CONFIG.homeHideOlderThanYears, read from
   * the tile's "3 years ago" text. Only whole metadata pieces are matched
   * ("2 years ago", "Streamed 2 years ago"), never the title. Rechecked when
   * YouTube reuses a tile for another video, and until its link has been the
   * same for 3 s: the link may change before the age does. UNSURE: element names.
   */
  const AGE_ONLY_RE = new RegExp(`^(?:streamed\\s+|premiered\\s+)?${AGO_RE.source}$`, "i");
  let ageTimer = 0;
  function hideOldHomeVideos() {
    const minYears = CONFIG.homeHideOlderThanYears;
    if (!minYears) return;
    const now = Date.now();
    let settling = false;
    const forget = (tile) => {
      delete tile.dataset.ytpodAge;
      hideEl(tile, false);
    };
    // Only while Home is on screen: YouTube keeps it, hidden, behind the page you go to.
    for (const tile of document.querySelectorAll('ytd-browse[page-subtype="home"]:not([hidden]) ytd-rich-item-renderer')) {
      if (tile.closest("#ytpod-cw")) continue; // Continue watching: any age is fine
      const href = tile.querySelector('a[href*="/watch?v="]')?.getAttribute("href") || "";
      if (href !== tile.ytpodHref) { // new here, or reused for something else
        tile.ytpodHref = href;
        tile.ytpodSureAt = now + 3000;
        if (tile.dataset.ytpodAge) forget(tile);
      }
      if (!href) continue;
      const sure = now >= tile.ytpodSureAt;
      if (sure && tile.dataset.ytpodAge === href) continue;
      if (!sure) settling = true;
      let age = null; // null = no upload time rendered yet (or none: mixes, live)
      for (const el of tile.querySelectorAll("span, yt-formatted-string")) {
        if (el.closest("#video-title, h3")) continue;
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        const m = AGE_ONLY_RE.exec(text);
        if (!m) continue;
        age = unitOf(m[2]) === "year" ? Number(m[1]) : 0;
        break;
      }
      if (age === null) { // try again on the next tick
        if (tile.dataset.ytpodAge) forget(tile); // the age it had was the previous video's
        continue;
      }
      tile.dataset.ytpodAge = href;
      hideEl(tile, age >= minYears);
    }
    if (settling) ageTimer ||= setTimeout(() => { ageTimer = 0; scheduleTick(); }, 1000);
  }

  // UNSURE: the games' link format and element names (hideShelves matches the heading as a backup).
  const playablesCss = () => CONFIG.hidePlayables ? `
      :is(ytd-rich-section-renderer, ytd-shelf-renderer):has(a[href^="/playables"], ytd-mini-game-card-view-model, mini-game-card-view-model) { display: none !important; }` : "";

  // UNSURE: page-subtype attribute.
  const shelfHoldCss = () => CONFIG.hideShelves.length ? `
      ytd-browse:is([page-subtype="subscriptions"], [page-subtype="home"]) :is(ytd-rich-section-renderer, ytd-shelf-renderer):not([data-ytpod-shelf]) { display: none !important; }` : "";

  /**
   * Sidebar sections listed in CONFIG.hideGuideSections.
   * CSS (from the first paint, so they never flash): recognized by the links
   * inside them, for the three default sections. JS (below): by heading text,
   * for anything else you list. Never the section holding Home / our Podcasts entry.
   * Since Dec 2026 YouTube puts You, Subscriptions and More as fold-outs
   * (ytd-guide-collapsible-section-entry-renderer) inside Home's own section, so
   * those are hidden one by one, by their heading link's title.
   * UNSURE: links and element names.
   */
  const GUIDE_SECTION_LINKS = {
    subscriptions: ['#header-entry a[href^="/feed/channels"]', '#header-entry a[href^="/feed/subscriptions"]', "#header-entry a[title=\"Subscriptions\"]"],
    explore: ['a[href^="/feed/trending"]', 'a[href^="/gaming"]', 'a[href^="/feed/storefront"]', 'a[href^="/feed/explore"]', "#header-entry a[title=\"Explore\"]"],
    // Not studio.youtube.com: "Your videos" in the You section links there too.
    "more from youtube": ['a[href*="music.youtube.com"]', 'a[href*="youtubekids.com"]', 'a[href^="/labs"]'],
    you: ['a[href^="/feed/you"]'],
    "report history": ['a[href^="/reporthistory"]'],
  };
  function guideCss() {
    // YouTube's own Watch later / History / Playlists entries (ours sit below Podcasts). UNSURE: link format.
    let wl = `
      ytd-guide-entry-renderer:has(a[href^="/playlist?list=WL"]),
      ytd-guide-entry-renderer:has(a[href^="/feed/history"]),
      ytd-guide-entry-renderer:has(a[href^="/feed/playlists"]) { display: none !important; }`;
    const sels = (CONFIG.hideGuideSections || []).flatMap((t) => GUIDE_SECTION_LINKS[t.toLowerCase()] || []);
    // UNSURE: footer id.
    if (CONFIG.hideGuideFooter) wl += `
      ytd-guide-renderer #footer { display: none !important; }`;
    const foldouts = (CONFIG.hideGuideSections || []).map((t) => `:has(#header-entry a[title=${JSON.stringify(t)} i])`);
    if (foldouts.length) wl += `
      ytd-guide-collapsible-section-entry-renderer:is(${foldouts.join(", ")}) { display: none !important; }`;
    if (!sels.length) return wl;
    return wl + `
      ytd-guide-section-renderer:not(:has(#ytpod-guide-entry, a[href="/"])):is(${sels.map((x) => `:has(${x})`).join(", ")}) { display: none !important; }`;
  }

  function hideGuideSections() {
    const titles = (CONFIG.hideGuideSections || []).map((t) => t.toLowerCase());
    if (!titles.length) return;
    const clean = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
    for (const sec of document.querySelectorAll("ytd-guide-section-renderer, ytd-guide-collapsible-section-entry-renderer")) {
      if (sec.classList.contains("ytpod-hide") || sec.querySelector('#ytpod-guide-entry, a[href="/"]')) continue;
      // The heading may hold extra text (a tooltip, the ">" icon's label), so
      // check each likely title element and link title on its own.
      const candidates = [...sec.querySelectorAll("#guide-section-title, #header-entry .title, #header-entry yt-formatted-string, #header-entry a, h3")];
      const hit = candidates.some((el) => titles.includes(clean(el.textContent)) || titles.includes(clean(el.getAttribute("title"))));
      if (hit) sec.classList.add("ytpod-hide");
    }
  }

  const shortsId = (path) => (/^\/shorts\/([\w-]{6,})/.exec(path) || [])[1];

  /** On a /shorts/ page → the same video in the normal player. */
  function redirectShorts() {
    if (!CONFIG.hideShorts) return;
    const id = shortsId(location.pathname);
    if (id) location.replace(`/watch?v=${id}`);
  }

  // Clicking any leftover /shorts/ link opens it in the normal player instead.
  document.addEventListener("click", (e) => {
    if (!CONFIG.hideShorts || !(e.target instanceof Element)) return;
    const a = e.target.closest('a[href^="/shorts/"], a[href*="youtube.com/shorts/"]');
    const id = a && shortsId(new URL(a.href, location.origin).pathname);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    const url = `/watch?v=${id}`;
    if (e.metaKey || e.ctrlKey) window.open(url, "_blank");
    else spaNavigate(url, id);
  }, true);

  /* ======================================================================
   * 14. GRID LAYOUT
   *    YouTube's grids (<ytd-rich-grid-renderer>: Home, Subscriptions, channel
   *    Videos tabs…) pick tiles-per-row in JS and store it in the inline
   *    variable --ytd-rich-grid-items-per-row. We measure each grid, compute
   *    the column count the same way our Podcasts grid does (tilesPerRow, or
   *    fewer if tiles would be narrower than tileMinWidth), put it in data-ytpod-cols, and a stylesheet rule with
   *    !important (beats YouTube's inline value) applies it. YouTube also
   *    wraps tiles in row elements; "display: contents" flattens those so
   *    tiles flow freely. UNSURE: these internals.
   * ==================================================================== */

  function gridCss() {
    if (!CONFIG.uniformGrids) return "";
    // Applies to every grid from the first paint; no need to wait for JS.
    const G = "ytd-rich-grid-renderer";
    let css = `
      ${G} ytd-rich-grid-row,
      ${G} ytd-rich-grid-row > #contents { display: contents !important; }
      ${G} {
        --ytd-rich-grid-item-margin: ${CONFIG.tileGapX}px !important;
        --ytd-rich-grid-item-min-width: 0px !important;
        --ytd-rich-grid-item-max-width: 9999px !important;
      }
      ${G} ytd-rich-item-renderer { margin-bottom: ${CONFIG.tileGapY}px !important; }
    `;
    // Two mechanisms, in case YouTube no longer derives tile width from the
    // variable: set the variable AND size the grid's own tiles directly
    // (child combinators, so shelves like Shorts keep their own layout).
    const half = CONFIG.tileGapX / 2;
    const columns = (R, n) => `
      ${R} { --ytd-rich-grid-items-per-row: ${n} !important; }
      ${R} > #contents > ytd-rich-item-renderer,
      ${R} > #contents > ytd-rich-grid-row > #contents > ytd-rich-item-renderer {
        width: calc(100% / ${n} - ${CONFIG.tileGapX}px - 0.01px) !important;
        min-width: 0 !important; max-width: none !important;
        margin-left: ${half}px !important; margin-right: ${half}px !important;
      }`;

    // First paint, before JS has measured the grid: guess the column count
    // from the window width (window minus a collapsed sidebar + page margins),
    // so tiles appear at their final size straight away. Later rules win.
    const chrome = 120; // ≈ mini sidebar (72px) + grid side margins (48px)
    for (let n = 1; n <= CONFIG.tilesPerRow; n++) {
      const minWindow = n === 1 ? 0 : n * (CONFIG.tileMinWidth + CONFIG.tileGapX) - CONFIG.tileGapX + chrome;
      css += `
      @media (min-width: ${minWindow}px) {${columns(`${G}:not([data-ytpod-cols])`, n)}
      }`;
    }
    // Once measured (sizeGrid), the exact count takes over.
    for (let n = 1; n <= 12; n++) css += columns(`${G}[data-ytpod-cols="${n}"]`, n);
    return css;
  }


  const gridResizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver((entries) => {
    for (const entry of entries) sizeGrid(entry.target);
  }) : null;

  function sizeGrid(grid) {
    const width = grid.getBoundingClientRect().width;
    if (!width) return; // hidden page
    // Same rule as the Podcasts grid: tilesPerRow, fewer only if tiles would drop below tileMinWidth.
    const fit = Math.floor((width + CONFIG.tileGapX) / (CONFIG.tileMinWidth + CONFIG.tileGapX));
    const cols = String(Math.max(1, Math.min(12, CONFIG.tilesPerRow, fit)));
    if (grid.dataset.ytpodCols !== cols) grid.dataset.ytpodCols = cols;
    // Also inline (YouTube may overwrite this one; the stylesheet rule still wins).
    if (grid.style.getPropertyValue("--ytd-rich-grid-items-per-row") !== cols)
      grid.style.setProperty("--ytd-rich-grid-items-per-row", cols, "important");
  }

  /*
   * Watch-page sidebar thumbnails (see sidebarThumbWidth). The CSS guesses at
   * class names; this finds the thumbnail box by layout instead: from each
   * big image, walk up to the element that sits side by side with the
   * title/text in a row, and tag it (the CSS then sizes it).
   */
  function compactSidebar() {
    if (!CONFIG.sidebarThumbWidth || !location.pathname.startsWith("/watch")) return;
    const side = document.querySelector("ytd-watch-flexy #secondary");
    if (!side) return;
    const found = []; // [img, its thumbnail box, the row that's in]: all measured first, then tagged (see ensureWlButtons)
    for (const img of side.querySelectorAll("img")) {
      if (img.dataset.ytpodSide || img.closest(".ytpod-side-thumb")) continue;
      if (img.getBoundingClientRect().width < 100) continue; // avatars, icons, not laid out yet
      const hit = [img];
      found.push(hit);
      let el = img;
      for (let n = 0; n < 10 && el.parentElement && el.parentElement !== side; n++) {
        const row = el.parentElement;
        const cs = getComputedStyle(row);
        const isRow = (/flex/.test(cs.display) && !/column/.test(cs.flexDirection)) || /grid/.test(cs.display);
        const hasText = [...row.children].some((c) => c !== el && (c.textContent || "").trim().length > 10);
        if (isRow && hasText) {
          hit.push(el, row, /grid/.test(cs.display));
          break;
        }
        el = row;
      }
    }
    for (const [img, thumb, row, isGrid] of found) {
      img.dataset.ytpodSide = "1";
      if (!thumb) continue;
      thumb.classList.add("ytpod-side-thumb");
      row.classList.add("ytpod-side-row");
      if (isGrid) row.dataset.ytpodGrid = "1";
    }
  }

  function watchGrids() {
    if (!CONFIG.uniformGrids) return;
    for (const grid of document.querySelectorAll("ytd-rich-grid-renderer")) {
      if (grid.dataset.ytpodGrid) continue;
      grid.dataset.ytpodGrid = "1";
      sizeGrid(grid);
      gridResizeObserver?.observe(grid);
    }
  }

  /* ======================================================================
   * 14b. CONTINUE WATCHING
   *    A row at the top of Home with the videos you stopped partway through,
   *    taken from the first page of /feed/history (most recent first; its
   *    tiles carry the red progress bar's percentage). Refetched each time
   *    you come back to Home (at most once a minute). The last list is
   *    saved, so the row draws straight away from it and only updates in
   *    place. Home's videos stay hidden until the row is in (at most
   *    cwHoldMs), so the grid never jumps down under it; the row itself also stays hidden until its tiles have drawn. UNSURE: Home's
   *    element names.
   * ==================================================================== */
  /** Ids you removed from the row. */
  function cwHidden() {
    const ids = store.get("cwHidden", null);
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  }

  /** The videos that belong in the row: partway through, not live, not removed by you, no repeats. */
  function cwPick(videos) {
    const skip = new Set(cwHidden()); // each id once it's in the row, too
    return videos
      .filter((v) => v.progress >= CONFIG.continueWatchingMinPercent && v.progress <= CONFIG.continueWatchingMaxPercent)
      .filter((v) => !v.badges.some((b) => /^live$/i.test(b)))
      .filter((v) => !skip.has(v.id) && skip.add(v.id))
      .slice(0, CONFIG.continueWatchingMax);
  }

  /** The saved row, checked like a fresh one (it can be damaged, or saved under other settings). → videos or null */
  function cwReadSaved() {
    const saved = store.get("cw", null);
    if (!Array.isArray(saved)) return null;
    const usable = saved.filter((v) => isObj(v) && typeof v.id === "string" && v.id && typeof v.title === "string" && v.title);
    if (saved.length && !usable.length) return null;
    return cwPick(usable.map((v) => ({ ...v, badges: Array.isArray(v.badges) ? v.badges : [] })));
  }
  const cwSaved = cwReadSaved();
  // raw: video id → its renderer JSON from History ({ lockupViewModel } or
  // { videoRenderer }), saved with the list. native: draw YouTube's own tiles
  // (hover preview, three-dots menu…) from it; false once they failed to
  // render, then our own tiles (cwTile) are used instead.
  const cw = {
    items: cwSaved || [],
    raw: new Map(Object.entries(pickEntries(store.get("cwRaw", null), isObj))),
    known: !!cwSaved, // a list (saved or fetched) is there to draw
    fetchedAt: 0, failures: 0, loading: false, el: null, grid: null, sig: "", holdSince: 0, native: null, drawnAt: 0,
    stage: null, stageAt: 0, // refreshed tiles drawing out of sight, swapped in once filled
  };
  const cwHoldMs = 2500;

  async function loadContinueWatching() {
    if (!CONFIG.continueWatching || cw.loading || Date.now() - cw.fetchedAt < 60000) return;
    cw.loading = true;
    try {
      const data = await fetchInitialData("/feed/history");
      const { videos } = collectVideos(data);
      const raw = new Map();
      walk(data, (o) => {
        const id = o.lockupViewModel?.contentId || o.videoRenderer?.videoId;
        if (id && !raw.has(id)) raw.set(id, o.lockupViewModel ? { lockupViewModel: o.lockupViewModel } : { videoRenderer: o.videoRenderer });
        return !!id;
      });
      cw.items = cwPick(videos);
      cw.fetchedAt = Date.now();
      cw.failures = 0;
      cw.known = true;
      cw.raw = new Map(cw.items.filter((v) => raw.has(v.id)).map((v) => [v.id, raw.get(v.id)]));
      store.set("cw", cw.items);
      store.set("cwRaw", Object.fromEntries(cw.raw));
    } catch (e) {
      console.warn("[YT Tweaks] Continue watching:", e);
      cw.fetchedAt = Date.now() - 50000; // allow a retry in 10 s, not on every tick
      if (++cw.failures <= 5) setTimeout(() => { if (location.pathname === "/") loadContinueWatching(); }, 10500);
      cw.known = true; // don't keep Home hidden waiting for it
    } finally {
      cw.loading = false;
      runStep(ensureContinueWatching);
    }
  }

  /**
   * A tile that behaves like YouTube's: hover lifts the thumbnail, then a
   * muted preview plays from where you stopped; Watch later button and a
   * three-dots menu.
   */
  function cwTile(v) {
    const url = `/watch?v=${encodeURIComponent(v.id)}`;
    const progress = Math.min(100, v.progress || 0);
    const thumb = h("a", { class: "ytpod-thumb ytpod-has-prog", href: url, onclick: (e) => onWatchClick(e, v) },
      thumbImg(v.id),
      v.durationText && h("span", { class: "ytpod-dur" }, v.durationText),
      h("div", { class: "ytpod-prog" }, h("div", { style: { width: progress + "%" } })));
    const tile = h("div", { class: "ytpod-tile ytpod-wl-host ytpod-cw-tile" },
      thumb,
      h("div", { class: "ytpod-meta ytpod-cw-meta" },
        h("div", { class: "ytpod-cw-text" },
          h("a", { class: "ytpod-title", href: url, title: v.title, onclick: (e) => onWatchClick(e, v) }, v.title || "(untitled)"),
          h("div", { class: "ytpod-sub" },
            channelLink(v),
            v.durationSec ? `${v.channel ? " • " : ""}${Math.max(1, Math.round(v.durationSec * (1 - progress / 100) / 60))} min left` : "")),
        h("div", { class: "ytpod-actions" },
          wlButton(v.id),
          h("button", {
            class: "ytpod-cw-dots", type: "button", title: "More actions", "aria-label": "More actions",
            onclick: (e) => { e.preventDefault(); e.stopPropagation(); cwMenu(e.currentTarget, v); },
          }, h("span", {}), h("span", {}), h("span", {})))));
    let timer = 0;
    thumb.addEventListener("mouseenter", () => {
      clearTimeout(timer);
      timer = setTimeout(() => cwPreview(thumb, v), 700);
    });
    thumb.addEventListener("mouseleave", () => {
      clearTimeout(timer);
      thumb.classList.remove("ytpod-cw-playing");
      thumb.querySelector(".ytpod-cw-preview")?.remove();
    });
    return tile;
  }

  /**
   * Muted preview from the point you stopped at. youtube-nocookie embed: not
   * signed in, so it doesn't move your resume point or touch your History.
   */
  function cwPreview(thumb, v) {
    if (!thumb.matches(":hover") || thumb.querySelector(".ytpod-cw-preview")) return;
    const start = v.durationSec ? Math.floor(v.durationSec * Math.min(100, v.progress || 0) / 100) : 0;
    const params = new URLSearchParams({
      autoplay: 1, mute: 1, controls: 0, disablekb: 1, playsinline: 1, rel: 0, iv_load_policy: 3, fs: 0, start,
    });
    const frame = h("iframe", {
      class: "ytpod-cw-preview", src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.id)}?${params}`,
      allow: "autoplay; encrypted-media", tabindex: "-1", "aria-hidden": "true",
    });
    frame.addEventListener("load", () => setTimeout(() => thumb.classList.add("ytpod-cw-playing"), 400));
    thumb.appendChild(frame);
  }

  /**
   * YouTube's own Home tile, fed the History entry's data: same hover
   * preview, three-dots menu and Watch later button as the rest of Home.
   * Needs the page world (Polymer reads .data). UNSURE: that a History entry
   * renders as a Home tile.
   */
  function cwNativeTile(v) {
    const content = cw.raw.get(v.id);
    if (!content) return cwTile(v);
    const el = document.createElement("ytd-rich-item-renderer");
    el.classList.add("ytpod-cw-native");
    try {
      el.data = { content: withoutHoverButtons(content) };
    } catch {
      return cwTile(v);
    }
    // In a box of our own, so YouTube drawing its tile can't touch the ✕.
    return h("div", { class: "ytpod-cw-cell" }, el,
      h("button", {
        class: "ytpod-cw-x", type: "button", title: "Remove from Continue watching", "aria-label": "Remove from Continue watching",
        onclick: () => cwRemove(v),
      }, "✕"));
  }

  /** Take a video out of the row, with Undo. */
  function cwRemove(v) {
    store.set("cwHidden", [...cwHidden().filter((id) => id !== v.id), v.id].slice(-200));
    cw.items = cw.items.filter((x) => x.id !== v.id);
    store.set("cw", cw.items);
    // Gone at once, also while the new row is still drawing out of sight.
    for (const tile of [...cw.grid.children]) {
      const a = tile.querySelector('a[href*="/watch?v="]');
      if (a && wlVideoId(a) === v.id) tile.remove();
    }
    runStep(ensureContinueWatching);
    toast("Removed from Continue watching", () => {
      store.set("cwHidden", cwHidden().filter((id) => id !== v.id));
      cw.fetchedAt = 0;
      loadContinueWatching();
    });
  }

  /**
   * History entries carry "Watch later" / "Add to queue" buttons that show on
   * the thumbnail on hover; Home's tiles don't (and our Watch later button
   * already sits by the three dots). A copy with those overlays dropped.
   * UNSURE: overlay names (older renderer and newer view model).
   */
  const HOVER_BUTTON_KEYS = ["thumbnailOverlayToggleButtonRenderer", "thumbnailHoverOverlayToggleActionsViewModel"];
  function withoutHoverButtons(content) {
    const copy = JSON.parse(JSON.stringify(content));
    const isHoverButton = (x) => x && typeof x === "object" && Object.keys(x).some((k) => HOVER_BUTTON_KEYS.includes(k));
    walk(copy, (o) => {
      for (const k in o) {
        if (Array.isArray(o[k])) o[k] = o[k].filter((x) => !isHoverButton(x));
        else if (HOVER_BUTTON_KEYS.includes(k)) delete o[k];
      }
      return false;
    });
    return copy;
  }

  /** Three-dots menu: one popup at a time, closed by any outside click, Escape or scroll. */
  function cwMenu(btn, v) {
    const open = document.getElementById("ytpod-cw-menu");
    open?.ytpodClose();
    if (open?.dataset.id === v.id) return; // second click on the same dots: just close
    const url = `${location.origin}/watch?v=${encodeURIComponent(v.id)}`;
    const item = (label, fn) => h("button", { type: "button", onclick: (e) => { e.stopPropagation(); shut(); fn(); } }, label);
    const menu = h("div", { id: "ytpod-cw-menu", role: "menu", dataset: { id: v.id } },
      item("Save to Watch later", () => saveWatchLater(v.id)),
      item("Open in new tab", () => window.open(url, "_blank")),
      v.channelUrl && item("Go to channel", () => openChannel(v)),
      item("Copy link", () => navigator.clipboard?.writeText(url).then(() => toast("Link copied"))),
      item("Remove from Continue watching", () => cwRemove(v)));
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    const left = Math.min(r.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8);
    const below = r.bottom + 4 + menu.offsetHeight < innerHeight;
    menu.style.left = Math.max(8, left) + "px";
    menu.style.top = (below ? r.bottom + 4 : r.top - menu.offsetHeight - 4) + "px";
    const close = (e) => {
      if (e.type === "keydown" && e.key !== "Escape") return;
      // On the dots themselves: the click that follows closes it.
      if (e.type === "mousedown" && (menu.contains(e.target) || btn.contains(e.target))) return;
      shut();
    };
    const shut = menu.ytpodClose = () => {
      menu.remove();
      document.removeEventListener("mousedown", close, true);
      document.removeEventListener("keydown", close, true);
      window.removeEventListener("scroll", close, true);
    };
    document.addEventListener("mousedown", close, true);
    document.addEventListener("keydown", close, true);
    window.addEventListener("scroll", close, true);
  }

  /** Has YouTube filled in this tile yet (link and title), or is it still a blank shell? */
  function cwTileDrawn(cell) {
    const el = cell.querySelector(".ytpod-cw-native");
    return !el || (!!el.querySelector('a[href*="/watch?v="]') && el.textContent.replace(/\s+/g, "").length > 0);
  }

  const showHome = () => document.documentElement.classList.add("ytpod-cw-ready");

  /** Is something still kept out of sight (Home, or refreshed tiles) though its tiles have all drawn by now? */
  function cwReadyToShow() {
    if (location.pathname !== "/") return false;
    if (cw.stage) return [...cw.stage.children].every(cwTileDrawn);
    return cw.known && !document.documentElement.classList.contains("ytpod-cw-ready") && [...cw.grid.children].every(cwTileDrawn);
  }

  /** Put (or keep) the row above Home's grid, with the current list. If that breaks, Home must still show. */
  function ensureContinueWatching() {
    try {
      drawContinueWatching();
    } catch (e) {
      showHome();
      throw e;
    }
  }

  function drawContinueWatching() {
    if (!CONFIG.continueWatching) return;
    if (location.pathname !== "/") return; // Home stays in the DOM while hidden: keep the row in it
    const grid = document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer');
    const contents = grid?.querySelector(":scope > #contents");
    if (!contents) return;
    if (!cw.fetchedAt) loadContinueWatching();
    if (!cw.el) {
      cw.grid = h("div", { class: "ytpod-grid" });
      cw.el = h("section", { id: "ytpod-cw" },
        h("div", { class: "ytpod-cw-head" }, h("h2", {}, "Continue watching")),
        cw.grid);
    }
    if (cw.native === null) cw.native = inPageWorld();
    // YouTube's tiles didn't draw (no video link after 3 s): use ours from now on.
    // Not judged in a background tab, where YouTube may put off drawing (see cwTabShown).
    if (cw.native && cw.drawnAt && !document.hidden && Date.now() - cw.drawnAt > 3000 &&
        [...cw.grid.children].some((el) => !cwTileDrawn(el))) {
      console.warn("[YT Tweaks] Continue watching: YouTube's tiles didn't render, using simple tiles");
      cw.native = false;
      cw.sig = "";
    }
    const sig = (cw.native ? "n:" : "s:") + cw.items.map((v) => v.id + ":" + Math.round(v.progress)).join(",");
    if (sig !== cw.sig) {
      cw.sig = sig;
      const tiles = cw.items.map(cw.native ? cwNativeTile : cwTile);
      cw.stage?.remove();
      cw.stage = null;
      if (cw.native && cw.grid.childElementCount) {
        // Tiles already showing (saved list, then History came back changed):
        // draw the new ones out of sight and swap them in once filled, so the
        // row never goes blank while YouTube renders them.
        cw.stage = h("div", { class: "ytpod-grid ytpod-cw-stage", "aria-hidden": "true" }, ...tiles);
        cw.stageAt = Date.now();
        cw.el.appendChild(cw.stage);
      } else {
        cw.grid.replaceChildren(...tiles);
        cw.drawnAt = Date.now();
      }
      if (cw.native) setTimeout(scheduleTick, 3100); // run the check above even if nothing else changes
    }
    if (cw.stage) {
      if ([...cw.stage.children].every(cwTileDrawn)) {
        cw.grid.replaceChildren(...cw.stage.children);
        cw.stage.remove();
        cw.stage = null;
      } else if (Date.now() - cw.stageAt > 3000 && !document.hidden) {
        // YouTube's tiles never filled: keep the old row, use simple tiles from now on.
        console.warn("[YT Tweaks] Continue watching: YouTube's tiles didn't render, using simple tiles");
        cw.stage.remove();
        cw.stage = null;
        cw.native = false;
        cw.sig = "";
        setTimeout(scheduleTick, 0);
      } else setTimeout(scheduleTick, 200);
    }
    cw.el.hidden = !cw.items.length;
    if (cw.el.parentNode !== grid || cw.el.nextElementSibling !== contents) grid.insertBefore(cw.el, contents);
    // Line up with the tiles: same side margins as the grid's #contents, plus half the tile gap.
    const cs = getComputedStyle(contents);
    const half = CONFIG.tileGapX / 2;
    const ml = `calc(${cs.marginLeft} + ${cs.paddingLeft} + ${half}px)`;
    const mr = `calc(${cs.marginRight} + ${cs.paddingRight} + ${half}px)`;
    if (cw.el.style.marginLeft !== ml) cw.el.style.marginLeft = ml;
    if (cw.el.style.marginRight !== mr) cw.el.style.marginRight = mr;
    // Let Home's videos (and the row) show once the row is in with a list and
    // YouTube's tiles in it have drawn, or after cwHoldMs. Until then both stay
    // hidden, so you never see the heading over an empty row.
    const root = document.documentElement;
    if (!root.classList.contains("ytpod-cw-ready")) {
      cw.holdSince ||= Date.now();
      const drawn = [...cw.grid.children].every(cwTileDrawn);
      const late = Date.now() - cw.holdSince > cwHoldMs && !document.hidden;
      if (late && cw.known && !drawn) {
        // YouTube's tiles are still blank: switch to ours now rather than show an empty row.
        console.warn("[YT Tweaks] Continue watching: YouTube's tiles were slow, using simple tiles");
        cw.native = false;
        cw.sig = "s:" + cw.items.map((v) => v.id + ":" + Math.round(v.progress)).join(",");
        cw.grid.replaceChildren(...cw.items.map(cwTile));
      }
      if ((cw.known && drawn) || late) showHome();
      else setTimeout(scheduleTick, late ? 100 : cwHoldMs + 100);
    }
  }

  /** The tab came to the front: YouTube starts drawing only now, so give its tiles their time from here. */
  function cwTabShown() {
    const now = Date.now();
    if (cw.holdSince) cw.holdSince = now;
    if (cw.stage) cw.stageAt = now;
    if (cw.native && cw.drawnAt) {
      cw.drawnAt = now;
      setTimeout(scheduleTick, 3100);
    }
  }

  const cwCss = () => CONFIG.continueWatching ? `
      #ytpod-cw { margin-top: 8px; margin-bottom: ${CONFIG.tileGapY}px; padding-bottom: ${CONFIG.tileGapY}px;
        border-bottom: 1px solid var(--yt-spec-10-percent-layer, rgba(128,128,128,.25)); }
      #ytpod-cw[hidden] { display: none; }
      #ytpod-cw { position: relative; }
      #ytpod-cw .ytpod-cw-stage { position: absolute; left: 0; right: 0; top: 0; visibility: hidden !important; pointer-events: none; }
      #ytpod-cw .ytpod-cw-head { display: flex; align-items: baseline; gap: 16px; margin-bottom: 16px; }
      #ytpod-cw h2 { margin: 0; font: 700 20px/28px Roboto, Arial, sans-serif; color: var(--ytpod-text); }
      html:not(.ytpod-cw-ready) ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents,
      html:not(.ytpod-cw-ready) #ytpod-cw { visibility: hidden !important; }
      #ytpod-cw .ytpod-grid { grid-template-columns: repeat(${CONFIG.tilesPerRow}, minmax(0, 1fr)); }
      /* YouTube's own tiles sit in our grid, not theirs: let the grid size them. */
      #ytpod-cw ytd-rich-item-renderer { width: auto !important; min-width: 0 !important; max-width: none !important; margin: 0 !important; }
      #ytpod-cw .ytpod-cw-cell { position: relative; align-self: start; min-width: 0; }
      /* Bottom right, below the three dots: over the thumbnail YouTube's hover preview would cover it. */
      #ytpod-cw .ytpod-cw-x {
        position: absolute; right: -4px; bottom: 0; z-index: 1; width: 30px; height: 30px; padding: 0;
        border: none; border-radius: 50%; background: none; color: var(--ytpod-text2); cursor: pointer;
        font: 400 14px/30px Roboto, Arial, sans-serif; opacity: 0; transition: opacity .15s;
      }
      #ytpod-cw .ytpod-cw-cell:hover .ytpod-cw-x, #ytpod-cw .ytpod-cw-x:focus-visible { opacity: 1; }
      #ytpod-cw .ytpod-cw-x:hover { background: var(--ytpod-hover); color: var(--ytpod-text); }
      /* Our fallback tiles, made to look like YouTube's: thumbnail lifts and zooms a touch on hover, the preview fades in over it. */
      #ytpod-cw .ytpod-cw-tile { position: relative; isolation: isolate; }
      #ytpod-cw .ytpod-cw-tile::before {
        content: ""; position: absolute; inset: -8px; border-radius: 16px; z-index: -1;
        background: var(--ytpod-hover); opacity: 0; transition: opacity .2s ease;
      }
      #ytpod-cw .ytpod-cw-tile:hover::before { opacity: .5; }
      #ytpod-cw .ytpod-thumb { transition: border-radius .2s ease, box-shadow .2s ease; isolation: isolate; }
      #ytpod-cw .ytpod-thumb img { transition: transform .3s ease; }
      #ytpod-cw .ytpod-thumb:hover { box-shadow: 0 4px 16px rgba(0,0,0,.25); }
      #ytpod-cw .ytpod-thumb:hover img { transform: scale(1.03); }
      #ytpod-cw .ytpod-thumb.ytpod-cw-playing { border-radius: 4px; }
      #ytpod-cw .ytpod-cw-preview {
        position: absolute; inset: 0; width: 100%; height: 100%; border: 0; z-index: 1;
        pointer-events: none; opacity: 0; transition: opacity .25s ease;
      }
      #ytpod-cw .ytpod-cw-playing .ytpod-cw-preview { opacity: 1; }
      #ytpod-cw .ytpod-cw-playing .ytpod-dur { opacity: 0; }
      #ytpod-cw .ytpod-prog { z-index: 2; }
      #ytpod-cw .ytpod-cw-meta { display: flex; align-items: flex-start; gap: 4px; padding-right: 0; }
      #ytpod-cw .ytpod-cw-text { flex: 1; min-width: 0; }
      #ytpod-cw .ytpod-actions { flex: none; flex-wrap: nowrap; gap: 0; margin: -4px -8px 0 0; }
      #ytpod-cw .ytpod-actions .ytpod-wl, #ytpod-cw .ytpod-cw-dots { opacity: 0; transition: opacity .15s; }
      #ytpod-cw .ytpod-cw-tile:hover :is(.ytpod-wl, .ytpod-cw-dots), #ytpod-cw .ytpod-wl.ytpod-wl-on { opacity: 1; }
      #ytpod-cw .ytpod-cw-dots {
        width: 30px; height: 30px; padding: 0; border: none; border-radius: 50%; background: none; cursor: pointer;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; color: var(--ytpod-text);
      }
      #ytpod-cw .ytpod-cw-dots:hover { background: var(--ytpod-hover); }
      #ytpod-cw .ytpod-cw-dots span { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
      #ytpod-cw-menu {
        position: fixed; z-index: 3000; min-width: 220px; padding: 8px 0; border-radius: 12px;
        background: var(--yt-spec-menu-background, #fff); color: var(--yt-spec-text-primary, #0f0f0f);
        box-shadow: 0 4px 32px rgba(0,0,0,.2);
      }
      html[dark] #ytpod-cw-menu { background: var(--yt-spec-menu-background, #282828); color: var(--yt-spec-text-primary, #f1f1f1); }
      #ytpod-cw-menu button {
        display: block; width: 100%; padding: 0 16px; height: 36px; border: none; background: none; color: inherit;
        text-align: left; font: 400 14px/36px Roboto, Arial, sans-serif; cursor: pointer;
      }
      #ytpod-cw-menu button:hover { background: var(--yt-spec-10-percent-layer, rgba(128,128,128,.15)); }
      @media (max-width: ${CONFIG.tilesPerRow * (CONFIG.tileMinWidth + CONFIG.tileGapX) + 300}px) {
        #ytpod-cw .ytpod-grid { grid-template-columns: repeat(auto-fill, minmax(${CONFIG.tileMinWidth}px, 1fr)); }
      }` : "";

  /* ======================================================================
   * 15. BOOT
   * ==================================================================== */

  // One observer for everything: YouTube renders lazily (guide, Home tiles), so
  // we re-check at most every 500 ms while the DOM keeps changing.
  const TICK_STEPS = [
    ensureGuideEntries, watchPlayers, watchVideoBox, ensurePipButtons, ensureWlButtons, filterSettingsMenus, watchGrids,
    hideShortsByText, hideShelvesByTitle, hideOldHomeVideos, ensureContinueWatching, hideGuideSections,
    compactSidebar, sbSync,
    function remountPage() { if (state.open) mountPage(); }, // in case YouTube rebuilt #page-manager
  ];
  /** Run one step; if it breaks (YouTube changed something), the others still run. Warns once per step. */
  const brokenSteps = new Set();
  function runStep(step) {
    try {
      step();
    } catch (e) {
      if (brokenSteps.has(step.name)) return;
      brokenSteps.add(step.name);
      console.warn(`[YT Tweaks] ${step.name} failed:`, e);
    }
  }

  let tickTimer = 0;
  function scheduleTick() {
    if (tickTimer) return;
    tickTimer = setTimeout(() => {
      tickTimer = 0;
      for (const step of TICK_STEPS) runStep(step);
    }, 500);
  }

  /** You switched to this tab. */
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    cwTabShown();
    if (CONFIG.watchLaterButton && wl.loadedAt && wlAge() > wlBackMs) wlLoad(true);
    scheduleTick();
  });

  function boot() {
    // Whatever else breaks: never keep the sidebar or Home hidden for good.
    setTimeout(() => document.documentElement.classList.add("ytpod-guide-ready"), 3000);
    setTimeout(() => {
      if (!cw.el && !document.hidden && document.querySelector('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents')) showHome();
    }, 6000);
    runStep(injectStyles);
    runStep(storeQualityPreference);
    runStep(syncSideWheel);
    runStep(applyHighestQuality); // a video may already be playing
    runStep(ensureGuideEntries);
    // Skip changes inside a player (its clock ticks every second while playing);
    // the player has its own observer (watchPlayers).
    // Sidebar changes (and anything while our entries aren't placed yet) also
    // place the entries on the next frame, not after the 500 ms tick, so they
    // appear together with YouTube's own.
    let guideRaf = 0;
    new MutationObserver((muts) => {
      let tick = false;
      let guide = !document.getElementById("ytpod-guide-entry")?.isConnected;
      for (const m of muts) {
        const el = m.target instanceof Element ? m.target : m.target.parentElement;
        if (el?.closest(".html5-video-player")) continue;
        tick = true;
        if (!guide && el?.closest("ytd-guide-renderer, ytd-mini-guide-renderer")) guide = true;
      }
      if (tick) scheduleTick();
      if (tick && guide && !guideRaf) guideRaf = requestAnimationFrame(() => { guideRaf = 0; runStep(ensureGuideEntries); });
      if (tick) scheduleWlButtons();
    }).observe(document.documentElement, { childList: true, subtree: true });
    scheduleTick(); // first pass right away, not only after the next DOM change
    if (location.hash === HASH) {
      waitFor(() => document.querySelector("#page-manager"), 10000).then(() => openPodcasts({ push: false }));
    }
    // Always printed, so you can check which version Safari is actually running.
    console.info(`[YT Tweaks] v${VERSION} running in the ${inPageWorld() ? "page" : "content"} world`);
    if (CONFIG.debug) {
      window.ytpod = { CONFIG, collectVideos, classify, parseInitialData, overrides: () => overrides, state };
    }
  }

  // Styles go in immediately (document-start: before YouTube draws anything,
  // so tiles never flash at YouTube's size first); the rest waits for <body>.
  redirectShorts(); // before the Shorts page has loaded
  injectStyles();
  if (location.pathname === "/") loadContinueWatching(); // doesn't need the page: have History ready when Home's grid is
  if (document.body) boot();
  else document.addEventListener("DOMContentLoaded", boot, { once: true });
})();
