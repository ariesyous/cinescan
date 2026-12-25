// Builds the deployable site into an output directory (default `_site/`)
// for .github/workflows/pages.yml. The checkout itself stays a working,
// build-free site served as-is; this only adds what search engines need on
// top of it:
//
// - A static page per theatre at theatres/<slug>/ with its own title,
//   description, canonical URL, structured data and a crawlable now-playing
//   list. Each is the same app as index.html (app.js swaps in the full
//   calendar on load), so these are real entry points, not doorway pages.
// - A static page per movie at movies/<slug>/ listing every theatre showing
//   it, with each format combination's dates, plus a movies/ index. These
//   don't load app.js; movie.js adds format filters (and, on movie pages,
//   reopens the visitor's province) on top. Each movie page also gets a
//   movies/<slug>/showtimes.json with every session's time and ticket link,
//   which movie.js fetches to list showtimes under each theatre, so the
//   page itself stays small and crawlable. Hovering a time previews its seat
//   map (seatmap.js, which movie pages load first), read from the theatre's
//   own data file only when asked.
// - An About page, a guides/ index, a sourced comparison of IMAX, UltraAVX,
//   ScreenX and 4DX and a Toronto premium-screen guide (build-guides.mjs, from
//   content/*.json). They're static pages that link into the theatre and movie
//   pages with ?formats=, and their facts each name a source.
// - A crawlable directory of every theatre in each page's footer, since the
//   region picker is built from buttons rather than links.
// - A redirect to each theatre page from the URL its name gives, where that
//   isn't its slug (theatres/cineplex-cinemas-yonge-dundas-and-vip/ for
//   .../yongedundas-and-vip/); see nameSlug.
// - sitemap.xml listing every page and a root robots.txt advertising it.
// - The IndexNow key file, if the repo root has one (see KEY_FILE below).
//
// Every generated page carries <meta name="cinescan-routing" content="path">,
// which tells app.js to use theatres/<slug>/ URLs instead of ?theatre=<slug>
// and to link movie titles to their movies/<slug>/ pages.
//
// Run from the repo root after `data-snapshot.mjs restore`. A theatre whose
// data file is missing still gets a page, just without a now-playing list.
//
//   node scripts/build-site.mjs [out-dir]

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildGuidePages, loadContent } from "./build-guides.mjs";

const SITE_URL = "https://cinescan.app/";
const COPY = ["app.js", "movie.js", "seatmap.js", "notfound.js", "style.css", "assets", "data"];

// The IndexNow key file: <key>.txt holding just the key, which IndexNow
// engines fetch from the site root to check that we own the site. The key is
// public by design, so it's checked in at the repo root. Same pattern as
// KEY_FILE in indexnow.mjs, which sends the notifications; keep them identical.
const KEY_FILE = /^([0-9a-f]{32})\.txt$/;

const PROVINCE_NAMES = {
  AB: "Alberta",
  BC: "British Columbia",
  MB: "Manitoba",
  NB: "New Brunswick",
  NL: "Newfoundland and Labrador",
  NS: "Nova Scotia",
  ON: "Ontario",
  PE: "Prince Edward Island",
  QC: "Quebec",
  SK: "Saskatchewan",
};

// Same as PROVINCE_TIME_ZONES in app.js, which uses it to find today at a
// theatre; here it tells movie.js which sessions have already started.
const PROVINCE_TIME_ZONES = {
  AB: "America/Edmonton",
  BC: "America/Vancouver",
  MB: "America/Winnipeg",
  NB: "America/Moncton",
  NL: "America/St_Johns",
  NS: "America/Halifax",
  ON: "America/Toronto",
  PE: "America/Halifax",
  QC: "America/Toronto",
  SK: "America/Regina",
};

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Escapes "<" so a value can't close the surrounding <script> element.
function jsonLd(value) {
  const json = JSON.stringify(value, null, 2).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">\n${json}\n</script>`;
}

// Fails the build (and therefore the deploy, leaving the previous one live)
// if index.html no longer contains what this script expects to rewrite.
function replaceOnce(html, pattern, replacement, label) {
  let matched = false;
  const out = html.replace(pattern, (...args) => {
    matched = true;
    return replacement(...args);
  });
  if (!matched) {
    throw new Error(`index.html: couldn't find ${label}; update build-site.mjs to match`);
  }
  return out;
}

function extract(html, pattern, label) {
  const match = html.match(pattern);
  if (!match) throw new Error(`index.html: couldn't find ${label}; update build-site.mjs to match`);
  return match[0];
}

function setMeta(html, key, value) {
  const pattern = new RegExp(`(<meta\\s+(?:name|property)="${key}"\\s+content=")[^"]*(")`);
  return replaceOnce(html, pattern, (_, start, end) => start + escapeHtml(value) + end, `meta ${key}`);
}

function setPageMeta(html, { title, description, url }) {
  html = replaceOnce(html, /<title>[^<]*<\/title>/, () => `<title>${escapeHtml(title)}</title>`, "<title>");
  html = replaceOnce(
    html,
    /<link rel="canonical" href="[^"]*" \/>/,
    () => `<link rel="canonical" href="${escapeHtml(url)}" />`,
    "canonical link"
  );
  html = setMeta(html, "description", description);
  html = setMeta(html, "og:url", url);
  html = setMeta(html, "og:title", title);
  html = setMeta(html, "og:description", description);
  html = setMeta(html, "twitter:title", title);
  html = setMeta(html, "twitter:description", description);
  return html;
}

function injectSiteHead(html, baseHref, structuredData) {
  return replaceOnce(
    html,
    /<!--SITE_HEAD-->/,
    () =>
      [
        `<base href="${baseHref}" />`,
        `<meta name="cinescan-routing" content="path" />`,
        jsonLd(structuredData),
      ].join("\n  "),
    "<!--SITE_HEAD--> placeholder"
  );
}

// A page that shares index.html's <head> (analytics, styles, social tags),
// brand line and footer, but has its own body instead of the theatre app.
// `scripts` are the page's own, in the order they load.
function staticPage(
  template,
  { title, description, url, baseHref, structuredData, heading, intro, main, scripts = ["movie.js"] }
) {
  const brand = extract(template, /<p class="brand">[\s\S]*?<\/p>/, "brand line");
  const footer = extract(template, /<footer class="site-footer">[\s\S]*?<\/footer>/, "site footer");
  let html = setPageMeta(template, { title, description, url });
  html = injectSiteHead(html, baseHref, structuredData);
  return replaceOnce(
    html,
    /<body>[\s\S]*<\/body>/,
    () =>
      [
        `<body>`,
        `  <header>`,
        `    ${brand}`,
        `    <h1>${heading}</h1>`,
        intro,
        `  </header>`,
        ``,
        `  ${main}`,
        ``,
        `  ${footer}`,
        ``,
        ...scripts.map((src) => `  <script src="${src}"></script>`),
        `</body>`,
      ].join("\n"),
    "<body>"
  );
}

// ["a", "b", "c"] -> "a, b and c"
function listJoin(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function provinceName(code) {
  return PROVINCE_NAMES[code] || code || "Other";
}

function theatrePath(theatre) {
  return `theatres/${theatre.slug}/`;
}

// A theatre's slug as someone would write it from the name: accents dropped
// and every run of other characters a hyphen. The real slugs come from
// Cineplex's own theatre URLs, which drop some punctuation instead
// ("Yonge-Dundas" is "yongedundas", "St. John's" is "st-johns"), so a URL
// written from the name, by a person or an assistant, used to 404. Changing
// this changes the redirects below, and a URL that someone has saved stops
// working, so only ever add to it.
function nameSlug(name) {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Slugs for a theatre as people (and assistants) half-remember its name, all
// seen among the site's 404s: without "and VIP", the age limit or the
// entertainment centre, without the trailing "Cinemas", and with a Cineplex
// theatre's old brand swapped for "Cineplex Cinemas" or just "Cineplex"
// ("Cineplex Odeon Eglinton Town Centre Cinemas" is asked for as
// "cineplex-cinemas-eglinton-town-centre"). As with nameSlug, only ever add.
function nearMissSlugs(theatre, theatres) {
  const bare = nameSlug(theatre.name)
    .replace(/-age-restricted-\d+$/, "")
    .replace(/-and-xscape-entertainment-centre$/, "");
  const core = bare.replace(/(-and|-et)?-vip$/, "");
  const forms = new Set([core, core.replace(/^(silvercity-.+|cineplex-odeon-.+)-cinemas$/, "$1")]);

  const place = core.match(/^cineplex-(?:cinemas|odeon|vip-cinemas)-(.+?)(?:-cinemas)?$/)?.[1];
  // "Cineplex Victoria" could be any of the city's theatres, not just the one
  // named after it.
  const cityHasOthers = theatres.some((t) => t !== theatre && nameSlug(t.city || "") === place);
  if (place && !cityHasOthers) {
    forms.add(`cineplex-cinemas-${place}`);
    forms.add(`cineplex-${place}`);
  }

  const hasVip = /(^|-)vip(-|$)/.test(bare);
  const vipForms = hasVip ? [...forms].flatMap((form) => [`${form}-and-vip`, `${form}-vip`]) : [];
  return [bare, ...forms, ...vipForms];
}

// Addresses to redirect to each theatre's page: theatres/<nameSlug>/ where the
// name doesn't give the theatre's slug, and its near misses. None that's
// another theatre's slug, or that two theatres could claim; and a near miss
// never takes a name that's exactly another theatre's.
function theatreAliases(theatres) {
  const taken = new Set(theatres.map((t) => t.slug));
  const aliases = [];
  for (const slugsOf of [(t) => [nameSlug(t.name)], (t) => nearMissSlugs(t, theatres)]) {
    const claims = new Map();
    for (const theatre of theatres) {
      for (const alias of new Set(slugsOf(theatre))) {
        if (!alias || taken.has(alias)) continue;
        claims.set(alias, claims.has(alias) ? null : theatre);
      }
    }
    for (const [alias, theatre] of claims) {
      taken.add(alias);
      if (theatre) aliases.push({ alias, theatre });
    }
  }
  return aliases;
}

// Titles say a film is subtitled as "w/e.s.t." or "w.e.s.t.", which slugs to
// "w-e-s-t" and gets written back as "west".
function movieAliases(movies) {
  return [...movies.values()]
    .map((movie) => ({ alias: movie.slug.replace(/-w-e-s-t(?=-|$)/, "-west"), movie }))
    .filter(({ alias }) => !movies.has(alias));
}

// GitHub Pages can't send a 301, so an alias gets a page that redirects at
// once: Google and Bing take a meta refresh with no delay as a permanent
// redirect, and the canonical link names the page to index. The script keeps
// a ?movie=/?formats= query and #fragment, which the meta refresh would drop.
// No analytics here, so a redirected visit counts once, on the page it's for.
function redirectPage({ slug, name: plainName, path: pagePath, title }) {
  const target = `../${slug}/`;
  const name = escapeHtml(plainName);
  return [
    `<!doctype html>`,
    `<html lang="en">`,
    `<head>`,
    `  <meta charset="utf-8" />`,
    `  <title>${escapeHtml(title)}</title>`,
    `  <link rel="canonical" href="${SITE_URL}${pagePath}" />`,
    `  <meta http-equiv="refresh" content="0; url=${target}" />`,
    `  <script>location.replace("${target}" + location.search + location.hash);</script>`,
    `</head>`,
    `<body>`,
    `  <p>This page has moved to <a href="${target}">${name}</a>.</p>`,
    `</body>`,
    `</html>`,
    ``,
  ].join("\n");
}

// Same as movieSlug in app.js, which links calendar titles to these pages;
// keep the two identical. Titles that slug the same share one page.
function movieSlug(title) {
  return (
    title
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "movie"
  );
}

function moviePath(slug) {
  return `movies/${slug}/`;
}

function showtimesPath(slug) {
  return `${moviePath(slug)}showtimes.json`;
}

// Same as tagSlug in app.js, for the shared .tag-* badge colours.
function tagSlug(tag) {
  return tag
    .toLowerCase()
    .replace(/\+/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function renderBadges(formats) {
  const badges = formats.map(
    (tag) => `<span class="format-badge tag-${tagSlug(tag)}">${escapeHtml(tag)}</span>`
  );
  return `<span class="format-badges">${badges.join("")}</span>`;
}

// "YYYY-MM-DD" for today in Toronto, matching the dates the scraper writes.
function todayInToronto() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
}

function formatDate(dateStr, { weekday = true } = {}) {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString("en-CA", {
    timeZone: "UTC",
    ...(weekday ? { weekday: "short" } : {}),
    month: "short",
    day: "numeric",
  });
}

function formatDateRange(dates) {
  const first = dates[0];
  const last = dates.at(-1);
  if (first === last) return `${formatDate(first)} only`;
  const range = `${formatDate(first, { weekday: false })} – ${formatDate(last, { weekday: false })}`;
  return `${range} · ${dates.length} days`;
}

function formatRuntime(minutes) {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

// Tags sorted by how often they occur, most common first.
function byFrequency(counts) {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
}

function bump(counts, key, by = 1) {
  counts.set(key, (counts.get(key) || 0) + by);
}

// One entry per movie still showing today or later, with every format it
// plays in and the first date it does.
function summarizeMovies(data, today) {
  const movies = new Map();
  const formatCounts = new Map();
  for (const day of data?.days ?? []) {
    if (day.date < today) continue;
    for (const movie of day.movies) {
      let entry = movies.get(movie.title);
      if (!entry) {
        entry = { title: movie.title, firstDate: day.date, formats: new Set() };
        movies.set(movie.title, entry);
      }
      if (day.date < entry.firstDate) entry.firstDate = day.date;
      for (const session of movie.sessions) {
        for (const tag of session.formats) {
          entry.formats.add(tag);
          bump(formatCounts, tag);
        }
      }
    }
  }
  const sorted = [...movies.values()].sort(
    (a, b) => a.firstDate.localeCompare(b.firstDate) || a.title.localeCompare(b.title)
  );
  return { movies: sorted, formats: byFrequency(formatCounts) };
}

// Every movie showing today or later across all theatres, keyed by slug:
// which theatres show it, and on which dates in each format combination.
function collectMovies(theatres, dataBySlug, today) {
  const movies = new Map();
  for (const theatre of theatres) {
    const data = dataBySlug.get(theatre.slug);
    for (const day of data?.days ?? []) {
      if (day.date < today) continue;
      for (const movie of day.movies) {
        const slug = movieSlug(movie.title);
        let entry = movies.get(slug);
        if (!entry) {
          entry = {
            slug,
            titleCounts: new Map(),
            poster: "",
            runtimeMinutes: 0,
            dates: new Set(),
            updatedAt: "",
            theatres: new Map(),
            formatTheatres: new Map(), // tag -> Set of theatre slugs
          };
          movies.set(slug, entry);
        }
        bump(entry.titleCounts, movie.title);
        entry.poster ||= movie.poster || "";
        entry.runtimeMinutes ||= movie.runtimeMinutes || 0;
        entry.dates.add(day.date);
        if (data.updatedAt > entry.updatedAt) entry.updatedAt = data.updatedAt;

        let showing = entry.theatres.get(theatre.slug);
        if (!showing) {
          showing = { theatre, combos: new Map(), days: new Map() }; // days: date -> sessions
          entry.theatres.set(theatre.slug, showing);
        }
        if (!showing.days.has(day.date)) showing.days.set(day.date, []);
        for (const session of movie.sessions) {
          const formats = [...session.formats].sort();
          const key = formats.join("|");
          if (!showing.combos.has(key)) showing.combos.set(key, { formats, dates: new Set() });
          showing.combos.get(key).dates.add(day.date);
          // Whether the theatre's page can show this session's seats, for movie.js
          // to know which times to offer a seat map on.
          const seats = Boolean(session.seats && data.auditoriums?.[session.layoutKey]);
          showing.days.get(day.date).push({ time: session.time, formats, ticketUrl: session.ticketUrl, seats });
          for (const tag of formats) {
            if (!entry.formatTheatres.has(tag)) entry.formatTheatres.set(tag, new Set());
            entry.formatTheatres.get(tag).add(theatre.slug);
          }
        }
      }
    }
  }
  for (const entry of movies.values()) {
    entry.title = byFrequency(entry.titleCounts)[0];
    entry.sortedDates = [...entry.dates].sort();
    const formatCounts = new Map(
      [...entry.formatTheatres].map(([tag, slugs]) => [tag, slugs.size])
    );
    entry.formats = byFrequency(formatCounts);
    entry.formatCounts = formatCounts;
  }
  return movies;
}

// The contents of movies/<slug>/showtimes.json, which movie.js turns into
// showtimes under each theatre on the movie's page:
//
//   { updatedAt, combos: [["IMAX", "3D"], ...],
//     theatres: { <theatre slug>: { tz, days: { "YYYY-MM-DD": [[time, combo, ticketUrl, 1], ...] } } } }
//
// `combo` indexes `combos` (the formats a session plays in, sorted, the same
// keys as the page's data-formats), and `ticketUrl` is left off when a
// session has none. A trailing 1 says the session has a seat map, which
// movie.js reads from the theatre's data file only if someone hovers the time
// (it can only find the session there by its ticket link, so a session with
// no link is never marked). Sessions are in time order, days in date order.
// Only the fields movie.js lists are kept; the seats themselves would make
// every file several times bigger.
function movieShowtimes(movie) {
  const combos = [];
  const comboIndex = new Map();
  const theatres = {};
  for (const { theatre, days } of movie.theatres.values()) {
    const byDate = {};
    for (const date of [...days.keys()].sort()) {
      byDate[date] = days
        .get(date)
        .sort((a, b) => a.time.localeCompare(b.time))
        .map((session) => {
          const key = session.formats.join("|");
          if (!comboIndex.has(key)) {
            comboIndex.set(key, combos.length);
            combos.push(session.formats);
          }
          // Only web links: movie.js uses these as hrefs.
          const url = /^https:\/\//.test(session.ticketUrl || "") ? session.ticketUrl : null;
          const row = [session.time, comboIndex.get(key)];
          if (url) row.push(url);
          if (url && session.seats) row.push(1);
          return row;
        });
    }
    theatres[theatre.slug] = {
      tz: PROVINCE_TIME_ZONES[theatre.province] || "America/Toronto",
      days: byDate,
    };
  }
  return { updatedAt: movie.updatedAt, combos, theatres };
}

function renderNowPlaying(theatre, movies, today) {
  if (movies.length === 0) return "";
  const items = movies.map((movie) => {
    const formats = [...movie.formats].sort().join(" · ");
    const from =
      movie.firstDate > today
        ? ` <span class="now-playing-date">from ${escapeHtml(formatDate(movie.firstDate))}</span>`
        : "";
    const href = moviePath(movieSlug(movie.title));
    return `        <li><a class="now-playing-title" href="${href}">${escapeHtml(movie.title)}</a> <span class="now-playing-formats">${escapeHtml(formats)}</span>${from}</li>`;
  });
  return [
    `<section class="now-playing">`,
    `      <h2>Now playing at ${escapeHtml(theatre.name)}</h2>`,
    `      <ul>`,
    ...items,
    `      </ul>`,
    `    </section>`,
  ].join("\n");
}

// The labels of app.js's REGIONS, by key, and its MIN_DAYS_FOR_DATE_BAR and
// DEFAULT_THEATRE_ID; keep each pair identical.
const REGION_LABELS = { GTA: "GTA", Montreal: "Montreal", Vancouver: "Vancouver", other: "Everywhere Else" };
const MIN_DAYS_FOR_DATE_BAR = 3;
const DEFAULT_THEATRE_ID = 7402;

// The "Last updated" time app.js shows (movie.js has the same function).
function updatedLabel(updatedAt) {
  return new Date(updatedAt).toLocaleString("en-US", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

// The breadcrumb and folded theatre list app.js shows once a theatre is
// picked (renderBreadcrumb, renderTheatreList), or null when it would show
// area buttons instead.
function theatreNav(theatre, theatres) {
  const regionOf = (t) => t.metro || "other";
  const areaOf = (t) => (regionOf(t) === "other" ? t.province : t.city);
  const region = regionOf(theatre);
  const area = areaOf(theatre);
  if (!area) return null;
  const label = escapeHtml(region === "other" ? provinceName(area) : area);
  const others = theatres.filter((t) => regionOf(t) === region && areaOf(t) === area).length - 1;
  const toggle =
    others > 0
      ? `<button type="button" class="theatre-list-toggle">Other theatres in ${label} (${others}) ▾</button>`
      : "";
  return {
    breadcrumb: `<nav id="breadcrumb" class="breadcrumb"><button type="button" class="breadcrumb-link">All Regions</button> › <button type="button" class="breadcrumb-link">${escapeHtml(REGION_LABELS[region] ?? region)}</button> › <span class="breadcrumb-current">${label}</span></nav>`,
    list: `<div id="theatre-list" class="theatre-list">${toggle}</div>`,
  };
}

// What app.js's filters offer on a theatre's first draw: every format and
// movie in its data file, and the days with showtimes. Past days count, since
// app.js shows whatever the file has.
function theatreFilters(data) {
  const tags = new Set();
  const movies = new Set();
  let days = 0;
  for (const day of data.days ?? []) {
    let shown = false;
    for (const movie of day.movies) {
      movies.add(movieSlug(movie.title));
      for (const session of movie.sessions) {
        shown = true;
        for (const tag of session.formats) tags.add(tag);
      }
    }
    if (shown) days++;
  }
  return { tags: [...tags].sort(), movies: movies.size, days };
}

// app.js draws the theatre nav, the movie and format filters, the date bar and
// the "Last updated" line once the theatre list and showtimes arrive. Added
// then, they pushed the calendar down the screen as it was being read: on a
// phone's connection, a layout shift Clarity scored "poor". So pages arrive
// with them as app.js first draws them (same elements, same sizes), and
// app.js swaps in its own. The date bar is a placeholder of its height. `drill`
// is false for the home page, which keeps its region buttons.
function prerenderTheatreApp(html, theatre, theatres, data, { drill = true } = {}) {
  const nav = drill && theatreNav(theatre, theatres);
  if (nav) {
    html = replaceOnce(
      html,
      /<div id="region-buttons" class="region-buttons">/,
      () => `<div id="region-buttons" class="region-buttons" hidden>`,
      "region buttons"
    );
    html = replaceOnce(html, /<nav id="breadcrumb" class="breadcrumb" hidden><\/nav>/, () => nav.breadcrumb, "breadcrumb");
    html = replaceOnce(html, /<div id="theatre-list" class="theatre-list"><\/div>/, () => nav.list, "theatre list");
  }
  if (!data) return html;

  if (data.updatedAt) {
    html = replaceOnce(
      html,
      /<p id="updated" class="updated"><\/p>/,
      () => `<p id="updated" class="updated">Last updated ${escapeHtml(updatedLabel(data.updatedAt))}</p>`,
      "updated line"
    );
  }
  const { tags, movies, days } = theatreFilters(data);
  if (movies > 1) {
    html = replaceOnce(
      html,
      /<div id="movie-filter-bar" class="movie-select" hidden>/,
      () => `<div id="movie-filter-bar" class="movie-select">`,
      "movie filter bar"
    );
    html = replaceOnce(
      html,
      /<select id="movie-select"><\/select>/,
      () => `<select id="movie-select"><option value="">All movies (${movies})</option></select>`,
      "movie select"
    );
  }
  if (tags.length > 1) {
    const chips = [
      `<button type="button" class="format-clear-btn active" aria-pressed="true">All formats</button>`,
      ...tags.map(
        (tag) =>
          `<button type="button" class="format-chip tag-${tagSlug(tag)}" data-tag="${escapeHtml(tag)}" aria-pressed="false">${escapeHtml(tag)}</button>`
      ),
    ];
    html = replaceOnce(
      html,
      /(<div id="format-filter" class="format-filter"[^>]*>)(<\/div>)/,
      (_, open, close) => open + chips.join("") + close,
      "format filter"
    );
  }
  if (days >= MIN_DAYS_FOR_DATE_BAR) {
    html = replaceOnce(
      html,
      /<nav id="date-bar" class="date-bar" aria-label="Jump to a date" hidden><\/nav>/,
      () => `<nav id="date-bar" class="date-bar" aria-label="Jump to a date"><div class="date-bar-track"></div></nav>`,
      "date bar"
    );
  }
  return html;
}

function groupByProvince(items, provinceOf) {
  const groups = new Map();
  for (const item of items) {
    const key = provinceOf(item) || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()].sort((a, b) => provinceName(a[0]).localeCompare(provinceName(b[0])));
}

function renderDirectory(theatres) {
  const groups = groupByProvince(theatres, (t) => t.province).map(([province, list]) => {
    const links = list
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => {
        const city = t.city ? ` <span class="theatre-directory-city">${escapeHtml(t.city)}</span>` : "";
        return `          <li><a href="${theatrePath(t)}">${escapeHtml(t.name)}</a>${city}</li>`;
      });
    return [
      `      <section>`,
      `        <h2>${escapeHtml(provinceName(province))}</h2>`,
      `        <ul>`,
      ...links,
      `        </ul>`,
      `      </section>`,
    ].join("\n");
  });

  return [
    `<details class="theatre-directory">`,
    `      <summary>All ${theatres.length} Cineplex theatres in Canada</summary>`,
    `      <div class="theatre-directory-groups">`,
    ...groups,
    `      </div>`,
    `    </details>`,
  ].join("\n");
}

// Every theatre by province, for the theatres/ address people try and links
// from the 404 page. The same list as the footer's, laid out to be read.
function theatresIndexPage(template, theatres) {
  const url = SITE_URL + "theatres/";
  const groups = groupByProvince(theatres, (t) => t.province).map(([province, list]) => [
    province,
    list.sort((a, b) => (a.city || "").localeCompare(b.city || "") || a.name.localeCompare(b.name)),
  ]);
  const sections = groups.flatMap(([province, list]) => [
    `    <section>`,
    `      <h2>${escapeHtml(provinceName(province))}</h2>`,
    `      <ul>`,
    ...list.map((t) => {
      const city = t.city ? ` <span class="theatre-index-city">${escapeHtml(t.city)}</span>` : "";
      return `        <li><a href="${theatrePath(t)}">${escapeHtml(t.name)}</a>${city}</li>`;
    }),
    `      </ul>`,
    `    </section>`,
  ]);
  return staticPage(template, {
    title: "All Cineplex Theatres in Canada | CineScan",
    description: `Showtimes at all ${theatres.length} Cineplex theatres in Canada, listed by province and city. Filter by format and preview seat availability.`,
    url,
    baseHref: "../",
    structuredData: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "Cineplex theatres in Canada",
      url,
      itemListElement: groups
        .flatMap(([, list]) => list)
        .map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, url: SITE_URL + theatrePath(t) })),
    },
    heading: "Cineplex theatres in Canada",
    intro: `    <p class="refresh-note">Pick a theatre to see its showtimes, formats and seats, or <a href="movies/">start from a movie</a>.</p>`,
    main: [`<main class="theatre-index">`, ...sections, `  </main>`].join("\n"),
    scripts: [],
  });
}

function theatrePage(template, theatre, theatres, data, today) {
  const url = SITE_URL + theatrePath(theatre);
  const place = [theatre.city, provinceName(theatre.province)].filter(Boolean).join(", ");
  const { movies, formats } = summarizeMovies(data, today);
  const premium = formats.filter((tag) => tag !== "Regular").slice(0, 4);

  const title = `${theatre.name} Showtimes | CineScan`;
  let description = `Showtimes at ${theatre.name} in ${place}`;
  if (movies.length > 0) {
    description += ` — ${movies.length} ${movies.length === 1 ? "movie" : "movies"}`;
    if (premium.length > 0) description += `, including ${listJoin(premium)} screenings`;
  }
  description += ". Filter by format and preview seat availability.";

  let html = setPageMeta(template, { title, description, url });
  html = injectSiteHead(html, "../../", {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: title,
    url,
    description,
    ...(data?.updatedAt ? { dateModified: data.updatedAt } : {}),
    isPartOf: { "@type": "WebSite", name: "CineScan", url: SITE_URL },
    about: {
      "@type": "MovieTheater",
      name: theatre.name,
      address: {
        "@type": "PostalAddress",
        ...(theatre.city ? { addressLocality: theatre.city } : {}),
        ...(theatre.province ? { addressRegion: theatre.province } : {}),
        addressCountry: "CA",
      },
    },
  });
  html = replaceOnce(
    html,
    /<h1 id="theatre-name">[^<]*<\/h1>/,
    () => `<h1 id="theatre-name">Showtimes at ${escapeHtml(theatre.name)}</h1>`,
    "theatre-name heading"
  );
  const nowPlaying = renderNowPlaying(theatre, movies, today);
  if (nowPlaying) {
    html = replaceOnce(
      html,
      /(<main id="calendar" class="calendar">[\s\S]*?)(\n\s*<\/main>)/,
      (_, start, end) => `${start}\n    ${nowPlaying}${end}`,
      "calendar <main>"
    );
  }
  return prerenderTheatreApp(html, theatre, theatres, data);
}

// A filter with this many chips fills several rows of a phone's screen before
// any movie, so there it starts collapsed behind a one-line toggle that shows
// the current selection (movie.js wires it up; wider screens show the chips).
const COLLAPSE_FILTER_MIN_FORMATS = 7;

// Format chips for movie.js, hidden until it wires them up. `counts` maps
// each tag to the number shown on its chip. `search` adds a box under them
// for narrowing the list by name (movie pages with many theatres).
function renderFormatFilter(formats, counts, { search = false } = {}) {
  const chips = formats.map(
    (tag) =>
      `        <button type="button" class="format-chip tag-${tagSlug(tag)}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)} <span class="chip-count">${counts.get(tag)}</span></button>`
  );
  const collapsible = formats.length >= COLLAPSE_FILTER_MIN_FORMATS;
  const toggle = collapsible
    ? [
        `      <button type="button" id="movie-filter-toggle" class="filter-toggle" aria-expanded="false" aria-controls="movie-filter" hidden>`,
        `        <span class="filter-toggle-label">Format</span> <span class="filter-toggle-state">All formats</span> <span class="filter-toggle-caret" aria-hidden="true">▾</span>`,
        `      </button>`,
      ]
    : [];
  return [
    `    <div class="movie-filter-wrap${collapsible ? " collapsible" : ""}">`,
    ...toggle,
    `      <div id="movie-filter" class="format-filter movie-filter" hidden>`,
    `        <button type="button" class="format-clear-btn">All formats</button>`,
    ...chips,
    `      </div>`,
    `    </div>`,
    ...(search
      ? [
          `    <input id="movie-search" class="theatre-search movie-search" type="search" placeholder="Find a theatre or city&hellip;" aria-label="Find a theatre or city" autocomplete="off" hidden />`,
        ]
      : []),
    `    <p id="movie-count" class="updated" aria-live="polite"></p>`,
  ].join("\n");
}

// Provinces showing a movie are collapsed, biggest first (by theatres
// showing it), so a wide release isn't one long scroll; movie.js reopens
// the province a visitor last opened. Small releases start expanded.
const OPEN_ALL_MAX_THEATRES = 6;

// Movie pages for more theatres than this get a box to find one by name.
const SEARCH_MIN_THEATRES = 12;

function moviePage(template, movie) {
  const url = SITE_URL + moviePath(movie.slug);
  const theatreCount = movie.theatres.size;
  const premium = movie.formats.filter((tag) => tag !== "Regular").slice(0, 4);
  const title = `${movie.title} — Cineplex Showtimes in Canada | CineScan`;
  let description = `Where to watch ${movie.title} at Cineplex: ${theatreCount} ${theatreCount === 1 ? "theatre" : "theatres"} across Canada`;
  if (premium.length > 0) description += `, including ${listJoin(premium)}`;
  description += ". Compare formats and dates by theatre.";

  const facts = [
    `Playing at ${theatreCount} ${theatreCount === 1 ? "theatre" : "theatres"}`,
    formatRuntime(movie.runtimeMinutes),
    formatDateRange(movie.sortedDates).replace(/ · \d+ days$/, ""),
  ].filter(Boolean);
  const poster = movie.poster
    ? `    <img class="movie-hero-poster" src="${escapeHtml(movie.poster)}" alt="${escapeHtml(movie.title)} poster" />\n`
    : "";
  const intro = [
    `    <div class="movie-hero">`,
    poster + `      <p class="movie-hero-facts">${facts.map(escapeHtml).join(" · ")}</p>`,
    `    </div>`,
    renderFormatFilter(movie.formats, movie.formatCounts, { search: theatreCount > SEARCH_MIN_THEATRES }),
  ].join("\n");

  const showings = [...movie.theatres.values()];
  const groups = groupByProvince(showings, (s) => s.theatre.province).sort(
    (a, b) => b[1].length - a[1].length
  );
  const open = groups.length === 1 || theatreCount <= OPEN_ALL_MAX_THEATRES ? " open" : "";
  const provinces = groups.map(([province, list]) => {
    const rows = list
      .sort(
        (a, b) =>
          (a.theatre.city || "").localeCompare(b.theatre.city || "") ||
          a.theatre.name.localeCompare(b.theatre.name)
      )
      .map(({ theatre, combos }) => {
        const comboRows = [...combos.values()]
          .map((combo) => ({ ...combo, sortedDates: [...combo.dates].sort() }))
          .sort(
            (a, b) =>
              a.sortedDates[0].localeCompare(b.sortedDates[0]) ||
              a.formats.join().localeCompare(b.formats.join())
          )
          .map(
            (combo) =>
              `            <li data-formats="${escapeHtml(combo.formats.join("|"))}">${renderBadges(combo.formats)} <span class="movie-dates">${escapeHtml(formatDateRange(combo.sortedDates))}</span></li>`
          );
        const city = theatre.city ? ` <span class="movie-theatre-city">${escapeHtml(theatre.city)}</span>` : "";
        return [
          `        <li class="movie-theatre" data-theatre="${escapeHtml(theatre.slug)}">`,
          `          <p class="movie-theatre-name"><a href="${theatrePath(theatre)}" data-theatre-link>${escapeHtml(theatre.name)}</a>${city}</p>`,
          `          <ul class="movie-combos">`,
          ...comboRows,
          `          </ul>`,
          `        </li>`,
        ].join("\n");
      });
    const count = `${list.length} ${list.length === 1 ? "theatre" : "theatres"}`;
    return [
      `    <details class="movie-province" data-province="${escapeHtml(province)}"${open}>`,
      `      <summary><h2>${escapeHtml(provinceName(province))}</h2> <span class="movie-province-count">${count}</span></summary>`,
      `      <ul class="movie-theatres">`,
      ...rows,
      `      </ul>`,
      `    </details>`,
    ].join("\n");
  });

  return staticPage(template, {
    title,
    description,
    url,
    baseHref: "../../",
    structuredData: {
      "@context": "https://schema.org",
      "@type": "Movie",
      name: movie.title,
      url,
      ...(movie.poster ? { image: movie.poster } : {}),
      ...(movie.runtimeMinutes ? { duration: `PT${movie.runtimeMinutes}M` } : {}),
    },
    heading: `${escapeHtml(movie.title)} <span class="heading-sub">at Cineplex theatres in Canada</span>`,
    intro,
    main: [
      // A direct child of <body>, like the theatre page's date bar, so it can
      // stick to the top while the theatres scroll past. movie.js fills it.
      `<nav id="movie-day-bar" class="date-bar movie-day-bar" aria-label="Show a single day" hidden></nav>`,
      ``,
      `  <main class="movie-page" data-movie="${escapeHtml(movie.slug)}" data-showtimes="${showtimesPath(movie.slug)}">`,
      ...provinces,
      `  </main>`,
    ].join("\n"),
    scripts: ["seatmap.js", "movie.js"],
  });
}

// data-formats/data-counts let movie.js filter cards by format and show how
// many theatres play the movie in each selected one.
function renderMovieCard(movie, today) {
  const count = movie.theatres.size;
  const opens = movie.sortedDates[0] > today ? `Opens ${formatDate(movie.sortedDates[0])}` : "";
  const meta = [opens, `${count} ${count === 1 ? "theatre" : "theatres"}`].filter(Boolean);
  // The top four premium formats show; movie.js reveals the rest when
  // they're filtered for, so a card always shows why it matched.
  const badges = movie.formats
    .filter((tag) => tag !== "Regular")
    .map(
      (tag, i) =>
        `<span class="format-badge tag-${tagSlug(tag)}" data-tag="${escapeHtml(tag)}"${i >= 4 ? " data-extra hidden" : ""}>${escapeHtml(tag)}</span>`
    );
  const poster = movie.poster
    ? `<img src="${escapeHtml(movie.poster)}" alt="" loading="lazy" />`
    : `<span class="movie-card-noposter"></span>`;
  const counts = JSON.stringify(Object.fromEntries(movie.formatCounts));
  return [
    `      <li data-formats="${escapeHtml(movie.formats.join("|"))}" data-counts="${escapeHtml(counts)}" data-opens="${escapeHtml(opens)}">` +
      `<a class="movie-card" href="${moviePath(movie.slug)}">`,
    `        ${poster}`,
    `        <span class="movie-card-title">${escapeHtml(movie.title)}</span>`,
    `        <span class="movie-card-meta">${escapeHtml(meta.join(" · "))}</span>`,
    badges.length ? `        <span class="format-badges">${badges.join("")}</span>` : "",
    `      </a></li>`,
  ]
    .filter(Boolean)
    .join("\n");
}

function moviesIndexPage(template, movies, today) {
  const url = SITE_URL + "movies/";
  const all = [...movies.values()];
  const nowPlaying = all
    .filter((m) => m.sortedDates[0] <= today)
    .sort((a, b) => b.theatres.size - a.theatres.size || a.title.localeCompare(b.title));
  const comingSoon = all
    .filter((m) => m.sortedDates[0] > today)
    .sort(
      (a, b) =>
        a.sortedDates[0].localeCompare(b.sortedDates[0]) ||
        b.theatres.size - a.theatres.size ||
        a.title.localeCompare(b.title)
    );

  const movieCounts = new Map(); // tag -> number of movies playing in it
  for (const movie of all) for (const tag of movie.formats) bump(movieCounts, tag);

  const title = "Movies Playing at Cineplex in Canada | CineScan";
  const description =
    `${nowPlaying.length} movies now playing and ${comingSoon.length} coming soon at Cineplex theatres across Canada. ` +
    "See which theatres show each one in IMAX, UltraAVX, ScreenX, 4DX and more.";

  const section = (heading, list) =>
    list.length === 0
      ? ""
      : [
          `    <section class="movie-index-section">`,
          `      <h2>${heading}</h2>`,
          `      <ul class="movie-grid">`,
          ...list.map((m) => renderMovieCard(m, today)),
          `      </ul>`,
          `    </section>`,
        ].join("\n");

  return staticPage(template, {
    title,
    description,
    url,
    baseHref: "../",
    structuredData: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "Movies playing at Cineplex in Canada",
      url,
      itemListElement: [...nowPlaying, ...comingSoon].map((m, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: SITE_URL + moviePath(m.slug),
      })),
    },
    heading: "Movies at Cineplex theatres in Canada",
    intro: [
      `    <p class="refresh-note">Pick a movie to see every theatre showing it, by format and date. Not sure which format? <a href="guides/imax-vs-ultraavx-vs-screenx-vs-4dx/">Compare IMAX, UltraAVX, ScreenX and 4DX</a>.</p>`,
      renderFormatFilter(byFrequency(movieCounts), movieCounts),
    ].join("\n"),
    main: [
      `<main class="movie-index">`,
      section("Now playing", nowPlaying),
      section("Coming soon", comingSoon),
      `  </main>`,
    ]
      .filter(Boolean)
      .join("\n"),
  });
}

// GitHub Pages serves this for any missing path, e.g. a movie whose run
// ended since someone shared or bookmarked its page. It can be served at
// any depth, so its <base> is the site's absolute path. It carries the names
// of the theatres and movies, which notfound.js compares with the address.
function notFoundPage(template, theatres, movies) {
  const pages = JSON.stringify({
    theatres: theatres.map((t) => [t.slug, t.name, t.city || ""]),
    movies: [...movies.values()].map((m) => [m.slug, m.title]),
  }).replace(/</g, "\\u003c");
  return staticPage(template, {
    title: "Page not found | CineScan",
    description: "This page doesn't exist, or the movie has finished its run.",
    url: SITE_URL + "404.html",
    baseHref: new URL(SITE_URL).pathname,
    structuredData: { "@context": "https://schema.org", "@type": "WebPage", name: "Page not found" },
    heading: "Page not found",
    intro: `    <p class="refresh-note">This page doesn't exist, or the movie has finished its run.</p>`,
    main: [
      `<main class="movie-page not-found">`,
      `    <section id="not-found-suggestions" class="not-found-suggestions" hidden>`,
      `      <h2>Were you looking for this?</h2>`,
      `      <ul></ul>`,
      `    </section>`,
      `    <p><a href="movies/">Browse movies now playing</a> or <a href="theatres/">pick a theatre</a>.</p>`,
      `    <script type="application/json" id="not-found-pages">${pages}</script>`,
      `  </main>`,
    ].join("\n"),
    scripts: ["notfound.js"],
  });
}

// The home page shows the default theatre (a returning visitor's own comes in
// its place, as on any theatre page) under its region buttons.
function homePage(template, theatres, dataBySlug) {
  const html = injectSiteHead(template, "./", {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "CineScan",
    url: SITE_URL,
    description: template.match(/<meta\s+name="description"\s+content="([^"]*)"/)?.[1],
  });
  const theatre = theatres.find((t) => t.id === DEFAULT_THEATRE_ID) || theatres[0];
  return theatre
    ? prerenderTheatreApp(html, theatre, theatres, dataBySlug.get(theatre.slug), { drill: false })
    : html;
}

// The URLs only, with no <lastmod>. Search engines use that field only when it
// reliably matches when a page's content changed, and nothing here records
// that. The scrape time it used to carry (a scrape runs about twelve times a
// day) says that data was fetched, not that a page differs, so every page
// claimed to change constantly and the field taught crawlers to ignore it.
// Google's advice is to leave it out rather than send an inaccurate one.
// Bringing it back means keeping each page's last change somewhere between
// deploys.
function sitemap(urls) {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    ...urls.map((url) => `  <url><loc>${escapeHtml(url)}</loc></url>`),
    `</urlset>`,
    ``,
  ].join("\n");
}

function warn(message) {
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${message}` : `Warning: ${message}`);
}

// Copies the IndexNow key file from the repo root into the site. A problem
// with it costs the IndexNow notifications, never the build: the site still
// deploys, and indexnow.mjs finds no key to send with.
async function copyKeyFile(outDir) {
  const names = (await readdir(".")).filter((name) => KEY_FILE.test(name));
  if (names.length === 0) return;
  if (names.length > 1) {
    warn(`Not publishing an IndexNow key: there is more than one key file (${names.join(", ")}).`);
    return;
  }
  const [name] = names;
  const key = name.match(KEY_FILE)[1];
  if ((await readFile(name, "utf8")).trim() !== key) {
    warn(`Not publishing ${name}: an IndexNow key file must contain its own name, ${key}, and nothing else.`);
    return;
  }
  await cp(name, path.join(outDir, name));
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`${file}: ${err.message}`);
  }
}

async function writePage(outDir, pagePath, html) {
  const dir = path.join(outDir, pagePath);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "index.html"), html);
}

async function main() {
  const outDir = path.resolve(process.argv[2] || "_site");
  const rel = path.relative(process.cwd(), outDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to build into ${outDir}: it must be inside the current directory`);
  }

  const template = await readFile("index.html", "utf8");
  const theatres = JSON.parse(await readFile("data/theatres.json", "utf8"));
  const today = todayInToronto();

  for (const t of theatres) {
    if (!/^[a-z0-9-]+$/.test(t.slug)) throw new Error(`Unexpected theatre slug: ${t.slug}`);
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  for (const entry of COPY) {
    await cp(entry, path.join(outDir, entry), { recursive: true });
  }

  const dataBySlug = new Map();
  for (const theatre of theatres) {
    const data = await readJson(theatre.file);
    if (data) dataBySlug.set(theatre.slug, data);
  }
  const movies = collectMovies(theatres, dataBySlug, today);

  let shared = replaceOnce(
    template,
    /<!--THEATRE_DIRECTORY-->/,
    () => renderDirectory(theatres),
    "<!--THEATRE_DIRECTORY--> placeholder"
  );
  shared = replaceOnce(
    shared,
    /<!--SITE_NAV-->/,
    () =>
      `<span class="brand-nav"> &middot; <a href="movies/">Browse movies</a> &middot; <a href="guides/">Guides</a></span>`,
    "<!--SITE_NAV--> placeholder"
  );
  shared = replaceOnce(
    shared,
    /<!--SITE_FOOTER_NAV-->/,
    () =>
      `<p class="footer-links"><a href="theatres/">Theatres</a> &middot; <a href="guides/">Guides</a> &middot; <a href="about/">About</a> &middot; <a href="about/#privacy">Privacy</a> &middot; <a href="about/#report-an-error">Report an error</a></p>`,
    "<!--SITE_FOOTER_NAV--> placeholder"
  );

  const theatreUrls = [];
  for (const theatre of theatres) {
    await writePage(outDir, theatrePath(theatre), theatrePage(shared, theatre, theatres, dataBySlug.get(theatre.slug), today));
    theatreUrls.push(SITE_URL + theatrePath(theatre));
  }
  // Not in the sitemap, which lists only the pages to index.
  const aliases = theatreAliases(theatres);
  for (const { alias, theatre } of aliases) {
    const { slug, name } = theatre;
    await writePage(
      outDir,
      `theatres/${alias}/`,
      redirectPage({ slug, name, path: theatrePath(theatre), title: `${name} Showtimes | CineScan` })
    );
  }
  await writePage(outDir, "theatres/", theatresIndexPage(shared, theatres));

  const movieUrls = [];
  for (const movie of movies.values()) {
    await writePage(outDir, moviePath(movie.slug), moviePage(shared, movie));
    await writeFile(path.join(outDir, showtimesPath(movie.slug)), JSON.stringify(movieShowtimes(movie)));
    movieUrls.push(SITE_URL + moviePath(movie.slug));
  }
  const redirectedMovies = movieAliases(movies);
  for (const { alias, movie } of redirectedMovies) {
    const { slug, title } = movie;
    await writePage(
      outDir,
      moviePath(alias),
      redirectPage({ slug, name: title, path: moviePath(slug), title: `${title} | CineScan` })
    );
  }
  await writePage(outDir, "movies/", moviesIndexPage(shared, movies, today));

  const guidePages = buildGuidePages(
    { SITE_URL, escapeHtml, staticPage, movieSlug, tagSlug, theatrePath },
    { template: shared, content: await loadContent(), theatres, dataBySlug, today }
  );
  for (const page of guidePages) await writePage(outDir, page.path, page.html);
  const guideUrls = guidePages.map((page) => SITE_URL + page.path);

  await writeFile(path.join(outDir, "index.html"), homePage(shared, theatres, dataBySlug));
  await writeFile(path.join(outDir, "404.html"), notFoundPage(shared, theatres, movies));
  await writeFile(path.join(outDir, "sitemap.xml"), sitemap([SITE_URL, SITE_URL + "movies/", SITE_URL + "theatres/", ...guideUrls, ...movieUrls, ...theatreUrls]));

  await writeFile(
    path.join(outDir, "robots.txt"),
    `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}sitemap.xml\n`
  );
  await copyKeyFile(outDir).catch((err) => warn(`Not publishing an IndexNow key: ${err.message}`));

  const missing = theatres.length - dataBySlug.size;
  console.log(
    `Built ${theatres.length} theatre pages and ${movies.size} movie pages into ${rel}` +
      (missing ? ` (${missing} theatres without data files)` : "")
  );
  console.log(`Built ${guidePages.length} guide and About pages`);
  console.log(`Built ${aliases.length} theatre and ${redirectedMovies.length} movie redirects`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
