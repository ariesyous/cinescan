import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import vm from "node:vm";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(repo, "scripts/build-site.mjs");
const SITE = "https://cinescan.app/";
// The build prints a warning as a `::warning::` annotation under GitHub Actions and as
// `Warning: ` anywhere else. Tests run it outside Actions unless they say otherwise, so
// they give the same result on a laptop and in CI.
const localEnv = { ...process.env };
delete localEnv.GITHUB_ACTIONS;
const run = (cwd, ...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env: localEnv });
const runInActions = (cwd, ...args) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env: { ...localEnv, GITHUB_ACTIONS: "true" } });
const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const read = (root, file) => readFileSync(path.join(root, "out", file), "utf8");

// Builds against the real index.html/app.js/style.css and content/ so template drift fails here first.
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "cinescan-site-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const entry of ["index.html", "app.js", "movie.js", "seatmap.js", "notfound.js", "style.css", "assets", "content"]) {
    cpSync(path.join(repo, entry), path.join(root, entry), { recursive: true });
  }
  mkdirSync(path.join(root, "data"));
  writeFileSync(path.join(root, "data/theatres.json"), JSON.stringify([
    { id: 1, slug: "big-screen", name: "Big Screen & VIP", city: "Toronto", province: "ON", metro: "GTA", file: "data/big-screen.json" },
    { id: 2, slug: "no-data", name: "No Data Cinema", city: "Regina", province: "SK", metro: null, file: "data/no-data.json" },
    { id: 3, slug: "petit-ecran", name: "Petit Écran", city: "Montréal", province: "QC", metro: "Montreal", file: "data/petit-ecran.json" },
  ]));
  const movie = (title, ...formatLists) => ({
    title,
    poster: "https://example.test/poster.jpg",
    runtimeMinutes: 125,
    sessions: formatLists.map((formats) => ({ time: "19:00", formats })),
  });
  writeFileSync(path.join(root, "data/big-screen.json"), JSON.stringify({
    updatedAt: "2026-10-07T00:00:00.000Z",
    days: [
      { date: "2000-01-01", movies: [movie("Gone Already", ["Regular"])] },
      { date: today, movies: [movie("Now Showing", ["IMAX", "Regular"])] },
      { date: "2099-12-18", movies: [movie("Advance <Sale>", ["UltraAVX"])] },
    ],
  }));
  writeFileSync(path.join(root, "data/petit-ecran.json"), JSON.stringify({
    updatedAt: "2026-10-08T00:00:00.000Z",
    days: [
      { date: today, movies: [movie("Now Shówing", ["Regular"], ["3D", "Regular"])] },
      { date: "2099-01-02", movies: [movie("Now Showing", ["Regular"])] },
    ],
  }));
  return root;
}

test("builds theatre pages, home page and sitemap", (t) => {
  const root = fixture(t);
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Built 3 theatre pages and 2 movie pages into out \(1 theatres without data files\)/);

  const page = read(root, "theatres/big-screen/index.html");
  assert.match(page, /<title>Big Screen &amp; VIP Showtimes \| CineScan<\/title>/);
  assert.match(page, new RegExp(`<link rel="canonical" href="${SITE}theatres/big-screen/" />`));
  assert.match(page, /<base href="\.\.\/\.\.\/" \/>/);
  assert.match(page, /<meta name="cinescan-routing" content="path" \/>/);
  assert.match(page, /2 movies, including IMAX and UltraAVX screenings/);
  assert.match(page, /<h1 id="theatre-name">Showtimes at Big Screen &amp; VIP<\/h1>/);
  assert.match(page, /<a class="now-playing-title" href="movies\/now-showing\/">Now Showing<\/a> <span class="now-playing-formats">IMAX · Regular<\/span><\/li>/);
  assert.match(page, /href="movies\/advance-sale\/">Advance &lt;Sale&gt;<\/a>.*from /);
  assert.doesNotMatch(page, /Gone Already/);
  assert.match(page, /"addressRegion": "ON"/);
  assert.match(page, /<a href="theatres\/no-data\/">No Data Cinema<\/a>/);
  assert.match(page, /<span class="brand-nav"> &middot; <a href="movies\/">Browse movies<\/a> &middot; <a href="guides\/">Guides<\/a><\/span>/);

  const bare = read(root, "theatres/no-data/index.html");
  assert.doesNotMatch(bare, /now-playing/);
  assert.match(bare, /<p class="loading">/);

  const home = read(root, "index.html");
  assert.match(home, /<base href="\.\/" \/>/);
  assert.match(home, new RegExp(`<link rel="canonical" href="${SITE}" />`));
  assert.match(home, /"@type": "WebSite"/);
  assert.match(home, /All 3 Cineplex theatres in Canada/);

  // URLs only. A <lastmod> is worth sending only if it says when a page's
  // content changed, which nothing records; the scrape time (the two data files
  // above have different ones) only says that a scrape ran.
  const sitemap = read(root, "sitemap.xml");
  assert.equal(sitemap.match(/<url>/g).length, 8 + 4); // + the About page, guides index and two guides
  assert.doesNotMatch(sitemap, /lastmod|2026-10-0/);
  for (const url of ["", "movies/", "theatres/", "movies/now-showing/", "movies/advance-sale/", "theatres/big-screen/", "theatres/no-data/", "theatres/petit-ecran/"]) {
    assert.ok(sitemap.includes(`  <url><loc>${SITE}${url}</loc></url>\n`), url);
  }
  assert.doesNotMatch(sitemap, /gone-already/);
  assert.equal(read(root, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);

  for (const html of [home, page, bare, read(root, "movies/index.html"), read(root, "movies/now-showing/index.html")]) {
    assert.ok(html.includes(`content="${SITE}assets/cinescan-social-preview.jpg"`));
    assert.ok(!html.includes("ariesyous.github.io"));
  }

  // app.js builds the date bar and search combobox inside elements the template provides.
  for (const html of [home, page, bare]) {
    assert.match(html, /<nav id="date-bar" class="date-bar" aria-label="Jump to a date"( hidden)?>/);
    assert.match(html, /<input\s+id="theatre-search"[^>]*role="combobox"/);
  }

  // What app.js draws above the calendar is there before the showtimes load,
  // as app.js first draws it, so nothing jumps down the page when they arrive.
  // Past days count, as in app.js ("Gone Already" makes three days and movies).
  assert.match(page, /<div id="region-buttons" class="region-buttons" hidden>/);
  assert.match(page, /<nav id="breadcrumb" class="breadcrumb"><button type="button" class="breadcrumb-link">All Regions<\/button> › <button type="button" class="breadcrumb-link">GTA<\/button> › <span class="breadcrumb-current">Toronto<\/span><\/nav>/);
  assert.match(page, /<div id="theatre-list" class="theatre-list"><\/div>/); // no other theatre in Toronto
  assert.match(page, /<p id="updated" class="updated">Last updated Oct 6, 2026, 8:00 PM EDT<\/p>/);
  assert.match(page, /<div id="movie-filter-bar" class="movie-select">\s*<label for="movie-select">Movie<\/label>\s*<select id="movie-select"><option value="">All movies \(3\)<\/option><\/select>/);
  const chips = [...page.matchAll(/<button type="button" class="format-chip tag-([a-z0-9-]+)" data-tag="([^"]+)" aria-pressed="false">([^<]+)<\/button>/g)];
  assert.deepEqual(chips.map((m) => m[3]), ["IMAX", "Regular", "UltraAVX"]);
  assert.match(page, /aria-label="Filter by format"><button type="button" class="format-clear-btn active" aria-pressed="true">All formats<\/button>/);
  assert.match(page, /<nav id="date-bar" class="date-bar" aria-label="Jump to a date"><div class="date-bar-track"><\/div><\/nav>/);
  // The home page keeps its region buttons and shows the default theatre's filters.
  assert.match(home, /<div id="region-buttons" class="region-buttons"><button type="button" class="region-button" data-region="GTA">GTA<\/button>/);
  assert.match(home, /<nav id="breadcrumb" class="breadcrumb" hidden><\/nav>/);
  assert.match(home, /All movies \(3\)/);
  // Two days, two titles that slug the same and one format: nothing to filter.
  const petit = read(root, "theatres/petit-ecran/index.html");
  assert.match(petit, /<span class="breadcrumb-current">Montréal<\/span>/);
  assert.match(petit, /<div id="movie-filter-bar" class="movie-select" hidden>/);
  assert.match(petit, /<nav id="date-bar" class="date-bar" aria-label="Jump to a date" hidden><\/nav>/);
  assert.match(petit, /aria-label="Filter by format"><button type="button" class="format-clear-btn active"/); // Regular and 3D
  const regina = bare.match(/<nav id="breadcrumb"[^>]*>.*?<\/nav>/)[0];
  assert.match(regina, /Everywhere Else<\/button> › <span class="breadcrumb-current">Saskatchewan<\/span>/);
  assert.match(bare, /<p id="updated" class="updated"><\/p>/);
  assert.match(bare, /<div id="format-filter" class="format-filter" role="group" aria-label="Filter by format"><\/div>/);

  for (const copied of ["app.js", "movie.js", "seatmap.js", "notfound.js", "style.css", "assets/favicon.svg", "data/big-screen.json"]) {
    assert.ok(existsSync(path.join(root, "out", copied)), copied);
  }
});

test("redirects the URL a theatre's name gives to its page, and leaves it out of the sitemap", (t) => {
  const root = fixture(t);
  const theatre = (id, slug, name) => ({ id, slug, name, city: "Toronto", province: "ON", metro: "GTA", file: `data/${slug}.json` });
  writeFileSync(path.join(root, "data/theatres.json"), JSON.stringify([
    theatre(1, "cineplex-cinemas-yongedundas-and-vip", "Cineplex Cinemas Yonge-Dundas and VIP"),
    theatre(2, "scotiabank-theatre-st-johns", "Scotiabank Theatre St. John's"),
    theatre(3, "plain-name", "Plain Name"), // its name gives its slug
    theatre(4, "taken", "Plain Name"), // another theatre's slug
    theatre(5, "twin-a", "Twin-Name"), // two theatres' names give the same URL
    theatre(6, "twin-b", "Twin Name"),
  ]));
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Built 7 theatre and 0 movie redirects/);

  const page = read(root, "theatres/cineplex-cinemas-yonge-dundas-and-vip/index.html");
  assert.match(page, new RegExp(`<link rel="canonical" href="${SITE}theatres/cineplex-cinemas-yongedundas-and-vip/" />`));
  assert.match(page, /<meta http-equiv="refresh" content="0; url=\.\.\/cineplex-cinemas-yongedundas-and-vip\/" \/>/);
  assert.match(page, /location\.replace\("\.\.\/cineplex-cinemas-yongedundas-and-vip\/" \+ location\.search \+ location\.hash\)/);
  assert.match(page, /<title>Cineplex Cinemas Yonge-Dundas and VIP Showtimes \| CineScan<\/title>/);
  assert.doesNotMatch(page, /googletagmanager|clarity/);
  assert.match(read(root, "theatres/scotiabank-theatre-st-john-s/index.html"), /<a href="\.\.\/scotiabank-theatre-st-johns\/">Scotiabank Theatre St\. John&#39;s<\/a>/);
  // The real page is still the theatre's, not overwritten by a redirect.
  assert.match(read(root, "theatres/plain-name/index.html"), /<h1 id="theatre-name">/);
  assert.ok(!existsSync(path.join(root, "out/theatres/twin-name")));
  assert.doesNotMatch(read(root, "sitemap.xml"), /yonge-dundas|st-john-s/);
});

test("redirects half-remembered theatre names, but only where they can mean one theatre", (t) => {
  const root = fixture(t);
  const theatre = (id, slug, name, city) => ({ id, slug, name, city, province: "ON", metro: null, file: `data/${slug}.json` });
  writeFileSync(path.join(root, "data/theatres.json"), JSON.stringify([
    theatre(1, "cineplex-odeon-eglinton-town-centre-cinemas", "Cineplex Odeon Eglinton Town Centre Cinemas", "Toronto"),
    theatre(2, "cineplex-vip-cinemas-don-mills-age-restricted-19", "Cineplex VIP Cinemas Don Mills (age restricted 19+)", "Toronto"),
    theatre(3, "silvercity-burlington-cinemas", "SilverCity Burlington Cinemas", "Burlington"),
    theatre(4, "cineplex-odeon-victoria-cinemas", "Cineplex Odeon Victoria Cinemas", "Victoria"),
    theatre(5, "silvercity-victoria-cinemas", "SilverCity Victoria Cinemas", "Victoria"),
    theatre(6, "cineplex-cinemas-winston-churchill-vip", "Cineplex Cinemas Winston Churchill & VIP", "Oakville"),
    // A near miss for one theatre that's exactly another's name.
    theatre(7, "park-and-vip", "Cineplex Cinemas Park and VIP", "Hull"),
    theatre(8, "other-park", "Cineplex Park", "Hull"),
  ]));
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  const target = (alias) => {
    const file = path.join(root, "out/theatres", alias, "index.html");
    return existsSync(file) ? readFileSync(file, "utf8").match(/content="0; url=\.\.\/([^"]+)\/"/)?.[1] : undefined;
  };
  assert.equal(target("cineplex-cinemas-eglinton-town-centre"), "cineplex-odeon-eglinton-town-centre-cinemas");
  assert.equal(target("cineplex-vip-cinemas-don-mills"), "cineplex-vip-cinemas-don-mills-age-restricted-19");
  assert.equal(target("cineplex-cinemas-don-mills-and-vip"), "cineplex-vip-cinemas-don-mills-age-restricted-19");
  assert.equal(target("silvercity-burlington"), "silvercity-burlington-cinemas");
  assert.equal(target("cineplex-cinemas-winston-churchill"), "cineplex-cinemas-winston-churchill-vip");
  assert.equal(target("cineplex-cinemas-winston-churchill-and-vip"), "cineplex-cinemas-winston-churchill-vip");
  assert.equal(target("cineplex-park"), "other-park");
  // Its own brand is plain enough, but "Cineplex Victoria" could be either of the city's.
  assert.equal(target("cineplex-odeon-victoria"), "cineplex-odeon-victoria-cinemas");
  assert.equal(target("cineplex-cinemas-victoria"), undefined);
  assert.equal(target("cineplex-victoria"), undefined);
  // No VIP form for a theatre that has none.
  assert.equal(target("cineplex-cinemas-eglinton-town-centre-and-vip"), undefined);
});

test("redirects a subtitled movie's address written with \"west\"", (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, "data/big-screen.json"), JSON.stringify({
    updatedAt: "2026-10-07T00:00:00.000Z",
    days: [{ date: today, movies: [{ title: "KING (Hindi w/e.s.t.)", sessions: [{ time: "19:00", formats: ["Regular"] }] }] }],
  }));
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Built \d+ theatre and 1 movie redirects/);
  const page = read(root, "movies/king-hindi-west/index.html");
  assert.match(page, /<meta http-equiv="refresh" content="0; url=\.\.\/king-hindi-w-e-s-t\/" \/>/);
  assert.match(page, new RegExp(`<link rel="canonical" href="${SITE}movies/king-hindi-w-e-s-t/" />`));
  assert.doesNotMatch(read(root, "sitemap.xml"), /hindi-west/);
});

test("builds a page of every theatre, and a 404 page that carries their names", (t) => {
  const root = fixture(t);
  assert.equal(run(root, "out").status, 0);

  const index = read(root, "theatres/index.html");
  assert.match(index, /<base href="\.\.\/" \/>/);
  assert.match(index, new RegExp(`<link rel="canonical" href="${SITE}theatres/" />`));
  const main = index.match(/<main class="theatre-index">[\s\S]*?<\/main>/)[0];
  assert.deepEqual([...main.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]), ["Ontario", "Quebec", "Saskatchewan"]);
  assert.match(main, /<a href="theatres\/big-screen\/">Big Screen &amp; VIP<\/a> <span class="theatre-index-city">Toronto<\/span>/);
  checkLinks(root, index, "theatres/");

  const notFound = read(root, "404.html");
  assert.match(notFound, /<section id="not-found-suggestions" class="not-found-suggestions" hidden>/);
  const pages = notFound.match(/<script type="application\/json" id="not-found-pages">([\s\S]*?)<\/script>/)[1];
  assert.doesNotMatch(pages, /</); // a title can't close the element early
  assert.deepEqual(JSON.parse(pages), {
    theatres: [["big-screen", "Big Screen & VIP", "Toronto"], ["no-data", "No Data Cinema", "Regina"], ["petit-ecran", "Petit Écran", "Montréal"]],
    movies: [["now-showing", "Now Showing"], ["advance-sale", "Advance <Sale>"]],
  });
});

// notfound.js is a browser script that does nothing without a document.
function loadNotFoundScript() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(readFileSync(path.join(repo, "notfound.js"), "utf8"), context);
  return context;
}

test("notfound.js tidies an address that's only written wrongly, and never loops", () => {
  const { tidiedPath } = loadNotFoundScript();
  const cases = {
    "/theatre/cineplex-cinemas-vaughan": "theatres/cineplex-cinemas-vaughan/",
    "/theatres/Cin%C3%A9ma-Laval/": "theatres/cinema-laval/",
    "/movies/theatres/some-place/": "theatres/some-place/",
    "/theatres/theatres/some-place/": "theatres/some-place/",
    "/movie/dune/": "movies/dune/",
    "/theatre/": "theatres/",
    "/theatres/100%/": "theatres/100/",
  };
  for (const [from, to] of Object.entries(cases)) {
    assert.equal(tidiedPath(from), to, from);
    assert.equal(tidiedPath(`/${to}`), null, `${to} again`);
  }
  // Already as tidy as they get, or nothing to do with either section.
  for (const path of ["/theatres/gone/", "/theatres/gone", "/movies/gone/", "/llms.txt", "/"]) {
    assert.equal(tidiedPath(path), null, path);
  }
});

test("notfound.js suggests the theatres an address could have meant, and none when it's no one's", () => {
  const { closest } = loadNotFoundScript();
  const theatres = JSON.parse(readFileSync(path.join(repo, "data/theatres.json"), "utf8")).map((t) => [t.slug, t.name, t.city]);
  // Copied out: the result is another realm's array, which deepEqual won't compare.
  const suggest = (slug) => [...closest(slug, theatres)].map(([found]) => found);

  // Addresses visitors have arrived with.
  assert.deepEqual(suggest("colossus-vaughan-cinemas"), ["cineplex-cinemas-vaughan"]);
  assert.deepEqual(suggest("cineplex-square-one"), ["cineplex-cinemas-mississauga-square-one"]);
  assert.deepEqual(suggest("silvercity-yonge-eglinton"), ["cineplex-cinemas-yongeeglinton-and-vip"]);
  assert.deepEqual(suggest("cineplex-scotiabank-theatre-toronto"), ["scotiabank-theatre-toronto"]);
  assert.equal(suggest("cineplex-cinemas-eglinton-town-centre-and-vip")[0], "cineplex-odeon-eglinton-town-centre-cinemas");
  // The one named after the city first, then the city's others.
  const mississauga = suggest("cineplex-cinemas-mississauga");
  assert.equal(mississauga[0], "cineplex-cinemas-mississauga-square-one");
  assert.ok(mississauga.includes("cineplex-cinemas-courtney-park"));
  // Not a Cineplex theatre's name, or too common a one to go by.
  for (const slug of ["cineplex-odeon-whitby-cinemas", "garden-city-cinemas", "cineplex-cinemas", ""]) {
    assert.deepEqual(suggest(slug), [], slug);
  }
});

// What IndexNow checks: <key>.txt at the site root, holding the key. The key is
// public by design, so it's committed at the repo root and copied into the site.
const KEY = "0123456789abcdef0123456789abcdef";
const OTHER_KEY = "fedcba9876543210fedcba9876543210";
// Not a key file's form (lower-case hex only), and not OTHER_KEY in capitals:
// file names that differ only in case are one file on Windows and macOS.
const UPPER_CASE_KEY = "ABCDEF0123456789ABCDEF0123456789";

test("publishes the IndexNow key file at the site root, and nothing else like it", (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, `${KEY}.txt`), KEY);
  writeFileSync(path.join(root, "notes.txt"), "not a key, and not published");
  writeFileSync(path.join(root, `${UPPER_CASE_KEY}.txt`), UPPER_CASE_KEY);
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Warning|::warning/);

  assert.equal(read(root, `${KEY}.txt`), KEY);
  assert.ok(!existsSync(path.join(root, "out/notes.txt")));
  assert.ok(!existsSync(path.join(root, `out/${UPPER_CASE_KEY}.txt`)));
  assert.doesNotMatch(read(root, "sitemap.xml"), new RegExp(KEY));
  assert.doesNotMatch(read(root, "robots.txt"), new RegExp(KEY));

  // Without one the site builds as before: the only .txt in it is robots.txt.
  const bare = fixture(t);
  assert.equal(run(bare, "out").status, 0);
  assert.ok(!existsSync(path.join(bare, `out/${KEY}.txt`)));
});

test("builds without a key file that can't be right, and says so", (t) => {
  const cases = {
    "a key file that holds another key": (root) => writeFileSync(path.join(root, `${KEY}.txt`), OTHER_KEY),
    "a key file that holds more than its key": (root) => writeFileSync(path.join(root, `${KEY}.txt`), `${KEY}\nextra`),
    "two key files": (root) => {
      writeFileSync(path.join(root, `${KEY}.txt`), KEY);
      writeFileSync(path.join(root, `${OTHER_KEY}.txt`), OTHER_KEY);
    },
    "a key file that can't be read": (root) => mkdirSync(path.join(root, `${KEY}.txt`)),
  };
  for (const [name, setup] of Object.entries(cases)) {
    const root = fixture(t);
    setup(root);
    const result = run(root, "out");
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.match(result.stdout, /Warning: Not publishing/, name);
    assert.ok(!existsSync(path.join(root, `out/${KEY}.txt`)), name);
    assert.ok(!existsSync(path.join(root, `out/${OTHER_KEY}.txt`)), name);
    assert.ok(existsSync(path.join(root, "out/sitemap.xml")), name);
  }

  // A trailing newline from an editor is fine: engines trim it too.
  const root = fixture(t);
  writeFileSync(path.join(root, `${KEY}.txt`), `${KEY}\n`);
  assert.equal(run(root, "out").status, 0);
  assert.equal(read(root, `${KEY}.txt`).trim(), KEY);
});

test("under GitHub Actions a key file that can't be right becomes a warning annotation", (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, `${KEY}.txt`), OTHER_KEY);
  const result = runInActions(root, "out");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^::warning::Not publishing /m);
  assert.doesNotMatch(result.stdout, /Warning: /);
  assert.ok(!existsSync(path.join(root, `out/${KEY}.txt`)));
  assert.ok(existsSync(path.join(root, "out/sitemap.xml")));
});

test("builds a page per movie across theatres, and a movies index", (t) => {
  const root = fixture(t);
  assert.equal(run(root, "out").status, 0);
  assert.ok(!existsSync(path.join(root, "out/movies/gone-already")));

  // "Now Shówing" and "Now Showing" share a slug, so they share a page.
  const page = read(root, "movies/now-showing/index.html");
  assert.match(page, /<title>Now Showing — Cineplex Showtimes in Canada \| CineScan<\/title>/);
  assert.match(page, new RegExp(`<link rel="canonical" href="${SITE}movies/now-showing/" />`));
  assert.match(page, /<base href="\.\.\/\.\.\/" \/>/);
  assert.match(page, /"@type": "Movie"/);
  assert.match(page, /"duration": "PT125M"/);
  assert.match(page, /2 theatres across Canada, including 3D and IMAX/);
  assert.match(page, /Playing at 2 theatres · 2h 5m · /);
  assert.match(page, /data-tag="Regular">Regular <span class="chip-count">2<\/span>/);
  assert.match(page, /data-tag="IMAX">IMAX <span class="chip-count">1<\/span>/);
  assert.match(page, /<script src="movie.js"><\/script>/);
  assert.doesNotMatch(page, /<script src="app.js">/);
  assert.match(page, /All 3 Cineplex theatres in Canada/); // shared footer

  // Grouped by province (ties by name), with each format combination's own
  // dates; a small release starts expanded.
  assert.ok(page.indexOf("<h2>Ontario</h2>") < page.indexOf("<h2>Quebec</h2>"));
  assert.match(page, /<details class="movie-province" data-province="QC" open>\n      <summary><h2>Quebec<\/h2> <span class="movie-province-count">1 theatre<\/span><\/summary>/);
  assert.match(page, /<a href="theatres\/petit-ecran\/" data-theatre-link>Petit Écran<\/a> <span class="movie-theatre-city">Montréal<\/span>/);
  assert.match(page, /<li data-formats="Regular">.*Jan 2 · 2 days<\/span><\/li>/);
  assert.match(page, /<li data-formats="3D\|Regular">.*only<\/span><\/li>/);
  assert.match(page, /<li data-formats="IMAX\|Regular">/);
  assert.doesNotMatch(page, /<a href="theatres\/no-data\/" data-theatre-link>/);

  const advance = read(root, "movies/advance-sale/index.html");
  assert.match(advance, /<h1>Advance &lt;Sale&gt; <span class="heading-sub">/);
  assert.match(advance, /Fri, Dec 18 only/);

  const index = read(root, "movies/index.html");
  assert.match(index, /<base href="\.\.\/" \/>/);
  assert.match(index, /1 movies now playing and 1 coming soon/);
  assert.match(index, /"@type": "ItemList"/);
  assert.match(index, new RegExp(`"url": "${SITE}movies/advance-sale/"`));
  assert.ok(index.indexOf("<h2>Now playing</h2>") < index.indexOf('href="movies/now-showing/"'));
  assert.ok(index.indexOf("<h2>Coming soon</h2>") < index.indexOf('href="movies/advance-sale/"'));
  assert.match(index, /Opens Fri, Dec 18 · 1 theatre/);

  // Format filter chips count movies; cards carry what movie.js filters on.
  assert.match(index, /<div id="movie-filter" class="format-filter movie-filter" hidden>/);
  assert.match(index, /data-tag="Regular">Regular <span class="chip-count">1<\/span>/);
  assert.match(index, /data-tag="UltraAVX">UltraAVX <span class="chip-count">1<\/span>/);
  assert.match(index, /<li data-formats="Regular\|3D\|IMAX" data-counts="\{&quot;IMAX&quot;:1,&quot;Regular&quot;:2,&quot;3D&quot;:1\}" data-opens="">/);
  assert.match(index, /data-opens="Opens Fri, Dec 18">/);

  const notFound = read(root, "404.html");
  assert.match(notFound, /<base href="\/" \/>/);
  assert.match(notFound, /<a href="movies\/">Browse movies now playing<\/a>/);
});

test("collapses wide releases, biggest province first, and hides extra badges", (t) => {
  const root = fixture(t);
  const theatres = [];
  const formats = ["Regular", "IMAX", "UltraAVX", "ScreenX", "4DX", "70mm"];
  for (const [i, province] of ["ON", "ON", "QC", "QC", "QC", "SK", "AB"].entries()) {
    const slug = `theatre-${i}`;
    theatres.push({ id: 100 + i, slug, name: `Theatre ${i}`, city: `City ${i}`, province, metro: null, file: `data/${slug}.json` });
    writeFileSync(path.join(root, `data/${slug}.json`), JSON.stringify({
      updatedAt: "2026-10-07T00:00:00.000Z",
      days: [{ date: today, movies: [{ title: "Wide Release", sessions: formats.map((f) => ({ time: "19:00", formats: [f] })) }] }],
    }));
  }
  writeFileSync(path.join(root, "data/theatres.json"), JSON.stringify(theatres));
  assert.equal(run(root, "out").status, 0);

  const page = read(root, "movies/wide-release/index.html");
  const order = [...page.matchAll(/data-province="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ["QC", "ON", "AB", "SK"]);
  assert.doesNotMatch(page, /<details[^>]* open>/);
  assert.match(page, /<h2>Quebec<\/h2> <span class="movie-province-count">3 theatres<\/span>/);

  // Top four premium formats show, the rest wait for movie.js to reveal them.
  const index = read(root, "movies/index.html");
  const badges = [...index.matchAll(/<span class="format-badge [^"]*" data-tag="([^"]+)"( data-extra hidden)?>/g)];
  assert.deepEqual(badges.map((m) => [m[1], Boolean(m[2])]), [
    ["4DX", false], ["70mm", false], ["IMAX", false], ["ScreenX", false], ["UltraAVX", true],
  ]);
});

test("fails when index.html no longer has a placeholder", (t) => {
  for (const placeholder of ["<!--SITE_HEAD-->", "<!--SITE_NAV-->", "<!--SITE_FOOTER_NAV-->", "<!--THEATRE_DIRECTORY-->"]) {
    const root = fixture(t);
    const index = path.join(root, "index.html");
    writeFileSync(index, readFileSync(index, "utf8").replace(placeholder, ""));
    const result = run(root, "out");
    assert.notEqual(result.status, 0, placeholder);
    assert.match(result.stderr, new RegExp(placeholder.slice(4, -3)));
  }
});

test("refuses to build over the source tree", (t) => {
  const root = fixture(t);
  for (const out of [".", ".."]) {
    const result = run(root, out);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to build/);
  }
  assert.ok(existsSync(path.join(root, "index.html")));
});

test("collapses a long format filter behind a toggle, and leaves a short one alone", (t) => {
  const short = fixture(t);
  assert.equal(run(short, "out").status, 0);
  for (const file of ["movies/index.html", "movies/now-showing/index.html"]) {
    const page = read(short, file);
    assert.match(page, /<div class="movie-filter-wrap">/, file);
    assert.doesNotMatch(page, /filter-toggle/, file);
  }

  const long = fixture(t);
  const formats = ["Regular", "IMAX", "UltraAVX", "ScreenX", "4DX", "70mm", "3D"];
  writeFileSync(path.join(long, "data/theatres.json"), JSON.stringify([
    { id: 100, slug: "wide", name: "Wide", city: "City", province: "ON", metro: null, file: "data/wide.json" },
  ]));
  writeFileSync(path.join(long, "data/wide.json"), JSON.stringify({
    updatedAt: "2026-10-07T00:00:00.000Z",
    days: [{ date: today, movies: [{ title: "Wide Release", sessions: formats.map((f) => ({ time: "19:00", formats: [f] })) }] }],
  }));
  assert.equal(run(long, "out").status, 0);
  for (const file of ["movies/index.html", "movies/wide-release/index.html"]) {
    const page = read(long, file);
    assert.match(page, /<div class="movie-filter-wrap collapsible">/, file);
    assert.match(page, /<button type="button" id="movie-filter-toggle" class="filter-toggle" aria-expanded="false" aria-controls="movie-filter" hidden>/, file);
    assert.match(page, /<span class="filter-toggle-state">All formats<\/span>/, file);
    // movie.js still finds the same filter element and chips inside the wrapper.
    assert.match(page, /<div id="movie-filter" class="format-filter movie-filter" hidden>/, file);
    assert.equal(page.match(/class="format-chip /g).length, formats.length, file);
  }
});

test("writes each movie's showtimes beside its page, and marks the page for movie.js", (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, "data/petit-ecran.json"), JSON.stringify({
    updatedAt: "2026-10-08T00:00:00.000Z",
    auditoriums: { 77: { totalRows: 1, totalColumns: 2, rowLabels: ["A"], seatTypes: ["SS"] } },
    days: [
      { date: "2000-01-01", movies: [{ title: "Now Showing", sessions: [{ time: "10:00", formats: ["Regular"] }] }] },
      {
        date: today,
        movies: [{
          title: "Now Shówing",
          sessions: [
            { time: "21:15", formats: ["Regular"], ticketUrl: "https://tickets.test/b" },
            { time: "19:00", formats: ["IMAX", "3D"], ticketUrl: "https://tickets.test/a", layoutKey: "77", seats: ["AO"] },
            { time: "20:00", formats: ["Regular"], ticketUrl: "javascript:alert(1)", layoutKey: "77", seats: ["AO"] },
            { time: "22:30", formats: ["Regular"], ticketUrl: "https://tickets.test/c", layoutKey: "404", seats: ["AO"] },
          ],
        }],
      },
      { date: "2099-01-02", movies: [{ title: "Now Showing", sessions: [{ time: "09:30", formats: ["Regular"] }] }] },
    ],
  }));
  assert.equal(run(root, "out").status, 0);

  // One entry per theatre showing it: sessions in time order, formats as
  // indexes into `combos`, no past days, and no link that isn't a web link.
  // A trailing 1 marks a session whose seat map the theatre's file has, which
  // needs both a web link (movie.js finds the seats by it) and a layout for
  // its seats: the 20:00 session has no usable link and 22:30 no layout.
  const showtimes = JSON.parse(read(root, "movies/now-showing/showtimes.json"));
  assert.equal(showtimes.updatedAt, "2026-10-08T00:00:00.000Z");
  assert.deepEqual(showtimes.combos, [["IMAX", "Regular"], ["3D", "IMAX"], ["Regular"]]);
  assert.deepEqual(Object.keys(showtimes.theatres), ["big-screen", "petit-ecran"]);
  assert.deepEqual(showtimes.theatres["big-screen"], {
    tz: "America/Toronto",
    days: { [today]: [["19:00", 0]] },
  });
  assert.deepEqual(showtimes.theatres["petit-ecran"], {
    tz: "America/Toronto",
    days: {
      [today]: [
        ["19:00", 1, "https://tickets.test/a", 1],
        ["20:00", 2],
        ["21:15", 2, "https://tickets.test/b"],
        ["22:30", 2, "https://tickets.test/c"],
      ],
      "2099-01-02": [["09:30", 2]],
    },
  });
  assert.ok(existsSync(path.join(root, "out/movies/advance-sale/showtimes.json")));
  assert.ok(!existsSync(path.join(root, "out/movies/gone-already")));
  assert.doesNotMatch(read(root, "sitemap.xml"), /showtimes\.json/);

  // The hooks movie.js finds its way around by. The day strip must sit
  // outside <header> to stick to the top as the page scrolls.
  const page = read(root, "movies/now-showing/index.html");
  assert.match(page, /<nav id="movie-day-bar" class="date-bar movie-day-bar" aria-label="Show a single day" hidden><\/nav>/);
  assert.match(page, /<main class="movie-page" data-movie="now-showing" data-showtimes="movies\/now-showing\/showtimes.json">/);
  assert.match(page, /<li class="movie-theatre" data-theatre="petit-ecran">/);
  assert.ok(page.indexOf("</header>") < page.indexOf('id="movie-day-bar"'));
  assert.ok(page.indexOf('id="movie-day-bar"') < page.indexOf('<main class="movie-page"'));
  assert.doesNotMatch(read(root, "movies/index.html"), /movie-day-bar/);
});

// movie.js is a browser script, but with no page to set up it only defines
// functions, so its showtime logic can be exercised here.
function loadMovieScript() {
  const context = { document: { getElementById: () => null, querySelector: () => null }, location: { search: "" } };
  vm.createContext(context);
  vm.runInContext(readFileSync(path.join(repo, "movie.js"), "utf8"), context);
  // Results come from another realm, which deepStrictEqual won't compare.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  return { ...context, plain };
}

test("movie.js lists a theatre's showtimes by day and format", () => {
  const { theatreDays, plain } = loadMovieScript();
  const combos = [["Regular"], ["3D", "IMAX"], ["Stars & Strollers"]];
  const entry = {
    tz: "America/Toronto",
    days: {
      "2026-11-03": [["19:00", 0]],
      "2026-11-04": [["13:00", 0, "https://tickets.test/1", 1], ["16:00", 0], ["19:30", 1, "https://tickets.test/2", 1]],
      "2026-11-06": [["20:00", 1], ["11:00", 2]],
    },
  };
  const now = { date: "2026-11-04", time: "17:00" };

  // Days before today at the theatre are dropped, and today's finished
  // sessions are marked; rows are one format combination each, earliest first.
  // Sessions marked in the file as having a seat map say so.
  assert.deepEqual(plain(theatreDays(entry, combos, new Set(), now)), [
    {
      date: "2026-11-04",
      today: true,
      rows: [
        { formats: ["Regular"], sessions: [
          { time: "13:00", url: "https://tickets.test/1", seats: true, past: true },
          { time: "16:00", seats: false, past: true },
        ] },
        { formats: ["3D", "IMAX"], sessions: [{ time: "19:30", url: "https://tickets.test/2", seats: true, past: false }] },
      ],
    },
    {
      date: "2026-11-06",
      today: false,
      rows: [
        { formats: ["Stars & Strollers"], sessions: [{ time: "11:00", seats: false, past: false }] },
        { formats: ["3D", "IMAX"], sessions: [{ time: "20:00", seats: false, past: false }] },
      ],
    },
  ]);

  // Chosen formats keep any session in at least one of them, and a day left
  // with nothing drops out.
  const imax = plain(theatreDays(entry, combos, new Set(["IMAX"]), now));
  assert.deepEqual(imax.map((day) => [day.date, day.rows.map((row) => row.formats.join("+"))]), [
    ["2026-11-04", ["3D+IMAX"]],
    ["2026-11-06", ["3D+IMAX"]],
  ]);
  const strollers = plain(theatreDays(entry, combos, new Set(["Stars & Strollers"]), now));
  assert.deepEqual(strollers.map((day) => day.date), ["2026-11-06"]);
  assert.deepEqual(plain(theatreDays(entry, combos, new Set(["4DX"]), now)), []);

  // Once today is over at the theatre it's no longer listed.
  const tomorrow = plain(theatreDays(entry, combos, new Set(), { date: "2026-11-05", time: "00:10" }));
  assert.deepEqual(tomorrow.map((day) => day.date), ["2026-11-06"]);
});

test("movie.js reads the clock where the theatre is", () => {
  const { clockAt, formatTimeLabel, formatDayLabel, plain } = loadMovieScript();

  // 02:30 UTC on Nov 5 is still the evening of Nov 4 in Saskatchewan, which
  // keeps UTC-6 all year (zones that observe daylight saving would make this
  // test depend on the time zone database), but already the 5th in Tokyo.
  const instant = new Date("2026-11-05T02:30:00Z");
  assert.deepEqual(plain(clockAt("America/Regina", instant)), { date: "2026-11-04", time: "20:30" });
  assert.deepEqual(plain(clockAt("Asia/Tokyo", instant)), { date: "2026-11-05", time: "11:30" });
  // Midnight is 00:00, never 24:00, so it compares correctly with showtimes.
  assert.deepEqual(plain(clockAt("UTC", new Date("2026-11-05T00:00:00Z"))), { date: "2026-11-05", time: "00:00" });

  assert.equal(formatTimeLabel("14:10"), "2:10 PM");
  assert.equal(formatTimeLabel("00:05"), "12:05 AM");
  assert.equal(formatTimeLabel("12:00"), "12:00 PM");
  assert.equal(formatDayLabel("2026-11-05"), "Thu, Nov 5");
});

test("movie pages and the theatre page load seatmap.js before the script that uses it", (t) => {
  const root = fixture(t);
  assert.equal(run(root, "out").status, 0);
  assert.ok(existsSync(path.join(root, "out/seatmap.js")));

  // Each page's own scripts in the order they load (the analytics tag isn't one).
  const scripts = (html) => [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(scripts(read(root, "index.html")), ["seatmap.js", "app.js"]);
  assert.deepEqual(scripts(read(root, "theatres/big-screen/index.html")), ["seatmap.js", "app.js"]);
  assert.deepEqual(scripts(read(root, "movies/now-showing/index.html")), ["seatmap.js", "movie.js"]);
  // No times to hover on these.
  assert.deepEqual(scripts(read(root, "movies/index.html")), ["movie.js"]);
  assert.deepEqual(scripts(read(root, "404.html")), ["notfound.js"]);
  assert.deepEqual(scripts(read(root, "theatres/index.html")), []);
});

// seatmap.js is a browser script too, but it touches nothing on the page until
// a map is shown, so its helpers can be exercised here.
function loadSeatMap() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(readFileSync(path.join(repo, "seatmap.js"), "utf8"), context);
  return vm.runInContext("SeatMap", context);
}

test("seatmap.js works out when a film ends and how each seat looks", () => {
  const { endTimeLabel, formatRuntime, seatClass } = loadSeatMap();

  assert.equal(endTimeLabel("19:30", 125), "9:35 PM");
  assert.equal(endTimeLabel("23:30", 125), "1:35 AM"); // after midnight
  assert.equal(endTimeLabel("12:00", 60), "1:00 PM");
  assert.equal(endTimeLabel("19:30", 0), ""); // runtime unknown
  assert.equal(formatRuntime(125), "2h 5m");
  assert.equal(formatRuntime(120), "2h");
  assert.equal(formatRuntime(45), "45m");

  // Only an available seat shows what kind it is; "?" and "." both draw nothing.
  assert.equal(seatClass("A", "S"), "seat seat-available");
  assert.equal(seatClass("A", "W"), "seat seat-available-accessible");
  assert.equal(seatClass("A", "C"), "seat seat-available-accessible");
  assert.equal(seatClass("A", "D"), "seat seat-available-dbox");
  assert.equal(seatClass("O", "D"), "seat seat-occupied");
  assert.equal(seatClass("?", "S"), "seat seat-none");
  assert.equal(seatClass(".", "."), "seat seat-none");
});

// Just enough of a page for a map to be shown in.
function fakePage({ hover }) {
  const element = (tag) => {
    const listeners = {};
    const attributes = {};
    return {
      tag, children: [], style: {}, hidden: false, isConnected: true,
      classList: { add() {} },
      setAttribute: (name, value) => (attributes[name] = value),
      getAttribute: (name) => attributes[name],
      appendChild(child) { this.children.push(child); return child; },
      replaceChildren(...children) { this.children = children; },
      contains: () => false,
      getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, width: 0, height: 0 }),
      addEventListener: (type, fn) => (listeners[type] = fn),
      fire: (type, event = {}) => listeners[type]?.(event),
    };
  };
  const document = { ...element("document"), createElement: element, body: element("body"), documentElement: { clientWidth: 375 } };
  const window = { matchMedia: () => ({ matches: hover }), scrollX: 0, scrollY: 0, innerHeight: 800 };
  const context = { document, window, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(readFileSync(path.join(repo, "seatmap.js"), "utf8"), context);
  const chip = Object.assign(element("a"), { href: "https://tickets.test/a", target: "_blank", rel: "noopener", textContent: "7:30 PM" });
  return { chip, SeatMap: vm.runInContext("SeatMap", context), popover: () => document.body.children[0] };
}

test("on a touch screen the seat map opens the tickets, from its button or its seats", () => {
  const map = { layout: { totalColumns: 2, seatTypes: ["SS"] }, seats: ["AO"], time: "19:30", runtimeMinutes: 90, asOf: "" };
  const { chip, SeatMap, popover } = fakePage({ hover: false });
  SeatMap.attach(chip, () => map);
  let prevented = 0;
  chip.fire("click", { preventDefault: () => prevented++ });
  assert.equal(prevented, 1); // the first tap is the map's

  const button = popover().children.find((el) => el.className === "seat-tickets");
  assert.equal(button.textContent, "Get tickets for 7:30 PM ↗");
  const grid = popover().children.find((el) => el.className === "seat-grid");
  for (const link of [button, grid]) {
    assert.deepEqual([link.tag, link.href, link.target, link.rel], ["a", "https://tickets.test/a", "_blank", "noopener"]);
  }
  // One of the two is enough for a screen reader or the Tab key.
  assert.deepEqual([grid.getAttribute("aria-hidden"), grid.tabIndex], ["true", -1]);
  chip.fire("click", { preventDefault: () => prevented++ });
  assert.equal(prevented, 1); // a second tap on the time still opens them too

  // No map is no reason to lose the way to the tickets.
  const none = fakePage({ hover: false });
  none.SeatMap.attach(none.chip, () => null);
  none.chip.fire("click", { preventDefault() {} });
  assert.deepEqual(none.popover().children.map((el) => el.className), ["seat-message", "seat-tickets"]);

  // A hovering pointer can't reach the map, so there's nothing in it to press.
  const mouse = fakePage({ hover: true });
  mouse.SeatMap.attach(mouse.chip, () => map);
  mouse.chip.fire("mouseenter");
  assert.equal(mouse.popover().children.some((el) => el.className === "seat-tickets"), false);
  assert.equal(mouse.popover().children.find((el) => el.className === "seat-grid").tag, "div");
});

test("movie.js finds a session's seat map by its ticket link", () => {
  const { indexSeatFile, plain } = loadMovieScript();
  const layout = { totalRows: 1, totalColumns: 3, rowLabels: ["A"], seatTypes: ["SDS"] };
  const file = indexSeatFile({
    updatedAt: "2026-11-04T22:03:00.000Z",
    auditoriums: { 160721: layout },
    days: [{
      date: "2026-11-04",
      movies: [{
        title: "Gueule d'Argile",
        runtimeMinutes: 105,
        sessions: [
          // One showing sold as two areas, regular and D-BOX: the same seats under different links.
          { time: "19:15", formats: ["D-BOX", "Recliner"], ticketUrl: "https://tickets.test/dbox", layoutKey: "160721", seats: ["AOA"] },
          { time: "19:15", formats: ["Recliner"], ticketUrl: "https://tickets.test/regular", layoutKey: "160721", seats: ["AOA"] },
          // No seat map: sold out, or one whose layout didn't come through.
          { time: "21:00", formats: ["Recliner"], ticketUrl: "https://tickets.test/sold-out" },
          { time: "22:00", formats: ["Recliner"], ticketUrl: "https://tickets.test/no-layout", layoutKey: "999", seats: ["AOA"] },
        ],
      }],
    }],
  });

  assert.deepEqual([...file.bySession.keys()], ["https://tickets.test/dbox", "https://tickets.test/regular"]);
  assert.deepEqual(plain(file.bySession.get("https://tickets.test/regular")), { layout, seats: ["AOA"], runtimeMinutes: 105 });
  // When the seats were last scraped, in Toronto time like the theatre page says it.
  assert.match(file.asOf, /^Nov 4, 2026, 5:03\sPM EST$/);

  const empty = indexSeatFile({});
  assert.equal(empty.bySession.size, 0);
  assert.equal(empty.asOf, "");
});

test("every theatre's data file is data/<slug>.json, where movie.js looks for its seat maps", () => {
  const theatres = JSON.parse(readFileSync(path.join(repo, "data/theatres.json"), "utf8"));
  assert.ok(theatres.length > 0);
  for (const theatre of theatres) assert.equal(theatre.file, `data/${theatre.slug}.json`, theatre.slug);
});

test("movie pages for many theatres get a box to find one by name", (t) => {
  const withTheatres = (count) => {
    const root = fixture(t);
    const theatres = [];
    for (let i = 0; i < count; i++) {
      const slug = `theatre-${i}`;
      theatres.push({ id: 100 + i, slug, name: `Theatre ${i}`, city: `City ${i}`, province: "ON", metro: null, file: `data/${slug}.json` });
      writeFileSync(path.join(root, `data/${slug}.json`), JSON.stringify({
        updatedAt: "2026-10-07T00:00:00.000Z",
        days: [{ date: today, movies: [{ title: "Wide Release", sessions: [{ time: "19:00", formats: ["Regular"] }] }] }],
      }));
    }
    writeFileSync(path.join(root, "data/theatres.json"), JSON.stringify(theatres));
    assert.equal(run(root, "out").status, 0);
    return read(root, "movies/wide-release/index.html");
  };

  // The box sits between the format chips and the count it updates, and
  // starts hidden like the chips, for movie.js to show.
  const many = withTheatres(13);
  assert.match(many, /<input id="movie-search" class="theatre-search movie-search" type="search" [^>]*aria-label="Find a theatre or city"[^>]* hidden \/>\n    <p id="movie-count" class="updated" aria-live="polite"><\/p>/);
  assert.ok(many.indexOf('id="movie-filter"') < many.indexOf('id="movie-search"'));
  assert.doesNotMatch(withTheatres(12), /movie-search/);
});

// ---------------------------------------------------------------------------
// The About page and the guides (scripts/build-guides.mjs, content/*.json)
// ---------------------------------------------------------------------------

const PAGES = {
  about: "about/",
  index: "guides/",
  formats: "guides/imax-vs-ultraavx-vs-screenx-vs-4dx/",
  toronto: "guides/toronto-premium-screens/",
};
const readJson = (file) => JSON.parse(readFileSync(path.join(repo, file), "utf8"));
const plainText = (html) =>
  html
    .replace(/<sup class="cite">[\s\S]*?<\/sup>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const rowOf = (html, needle) => [...html.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map((m) => m[0]).find((r) => r.includes(needle));
const cellsOf = (row) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => plainText(m[1]));

// Toronto's real theatres, so the guide's matrix has rows. Only three have
// showtimes: Scotiabank (IMAX tagged with laser on one session in three),
// Yonge-Dundas, and Varsity, whose 4DX the official badges don't list.
function torontoFixture(t, { imax = [["IMAX", "Laser Projection"], ["IMAX"], ["IMAX", "3D"]] } = {}) {
  const root = fixture(t);
  cpSync(path.join(repo, "data/theatres.json"), path.join(root, "data/theatres.json"));
  const film = (title, lists) => ({
    title,
    runtimeMinutes: 120,
    sessions: lists.map((formats) => ({ time: "19:00", formats })),
  });
  const write = (slug, days) =>
    writeFileSync(path.join(root, `data/${slug}.json`), JSON.stringify({ updatedAt: "2026-12-08T04:07:00.000Z", days }));
  write("scotiabank-theatre-toronto", [
    { date: "2000-01-01", movies: [film("Epic Film", [["IMAX", "Laser Projection"]])] }, // past: not counted
    { date: today, movies: [film("Epic Film", [...imax, ["UltraAVX", "Dolby Atmos"], ["ScreenX"]])] },
  ]);
  write("cineplex-cinemas-yongedundas-and-vip", [{ date: today, movies: [film("Epic Film", [["IMAX"]])] }]);
  write("cineplex-cinemas-varsity-and-vip", [{ date: today, movies: [film("Epic Film", [["4DX"], ["70mm"]])] }]);
  return root;
}

// Every internal link on a generated page must reach a page that exists, and
// a #fragment one that has that id. Pages have a <base>, so a bare #fragment
// would go to the home page: none may appear.
function checkLinks(root, html, where) {
  assert.doesNotMatch(html, /href="#/, `${where}: bare fragment link`);
  for (const [, href] of html.matchAll(/<a [^>]*?href="([^"]*)"/g)) {
    if (/^(https?:|mailto:)/.test(href)) continue;
    const [beforeHash, fragment] = href.split("#");
    const target = beforeHash.split("?")[0];
    if (!target) continue;
    const file = path.join(root, "out", target === "./" ? "" : target, target.endsWith("/") || target === "./" ? "index.html" : "");
    assert.ok(existsSync(file), `${where}: ${href} goes nowhere`);
    if (fragment) {
      assert.ok(readFileSync(file, "utf8").includes(`id="${fragment}"`), `${where}: ${href} has no such id`);
    }
  }
}

// A page's [n] markers rise in the order they first appear, each one links to
// its entry in the list at the foot, and that list has no extras.
function checkCitations(html, where) {
  const marks = [...html.matchAll(/<a href="[^"#]*#src-([^"]+)" aria-label="Source (\d+)">/g)].map((m) => [m[1], Number(m[2])]);
  const idOf = new Map();
  let highest = 0;
  for (const [id, n] of marks) {
    assert.ok(n <= highest + 1, `${where}: source ${n} cited before ${highest + 1}`);
    highest = Math.max(highest, n);
    assert.equal(idOf.get(n) ?? id, id, `${where}: number ${n} stands for two sources`);
    idOf.set(n, id);
  }
  const listed = [...html.matchAll(/<li id="src-([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(listed, [...idOf.entries()].sort((a, b) => a[0] - b[0]).map(([, id]) => id), `${where}: sources list`);
  return listed;
}

// Under "Confirmed" and "Limits", every statement carries a citation.
function checkConfirmedAreCited(html, where) {
  let blocks = 0;
  for (const [, kind, list] of html.matchAll(/<h3 class="evidence evidence-(confirmed|limits)">[\s\S]*?<\/h3>\s*<ul class="facts">([\s\S]*?)<\/ul>/g)) {
    for (const [item] of list.matchAll(/<li>[\s\S]*?<\/li>/g)) {
      assert.match(item, /class="cite"/, `${where}: ${kind} statement without a source: ${plainText(item)}`);
      blocks++;
    }
  }
  assert.ok(blocks > 0, `${where}: no confirmed statements found`);
}

test("builds the About page, the guides index and both guides, with working links", (t) => {
  const root = fixture(t);
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Built 4 guide and About pages/);

  const expected = {
    [PAGES.about]: { title: "About CineScan: Who Runs It and Where the Data Comes From", base: "../", h1: "About CineScan" },
    [PAGES.index]: { title: "Cineplex Format Guides: IMAX, UltraAVX, ScreenX, 4DX | CineScan", base: "../", h1: "CineScan guides" },
    [PAGES.formats]: { title: "IMAX vs UltraAVX vs ScreenX vs 4DX at Cineplex | CineScan", base: "../../", h1: "IMAX vs UltraAVX vs ScreenX vs 4DX at Cineplex" },
    [PAGES.toronto]: { title: "Premium Screens at Toronto Cineplex Theatres | CineScan", base: "../../", h1: "Premium screens at Cineplex theatres in Toronto" },
  };
  for (const [page, want] of Object.entries(expected)) {
    const html = read(root, `${page}index.html`);
    assert.ok(html.includes(`<title>${want.title}</title>`), page);
    assert.ok(want.title.length <= 70, `${page}: title is ${want.title.length} characters`);
    const description = html.match(/<meta\s+name="description"\s+content="([^"]*)"/)[1];
    assert.ok(description.length >= 70 && description.length <= 160, `${page}: description is ${description.length} characters`);
    assert.match(html, new RegExp(`<link rel="canonical" href="${SITE}${page}" />`), page);
    assert.match(html, new RegExp(`<base href="${want.base.replace(/\./g, "\\.")}" />`), page);
    assert.match(html, /<meta name="cinescan-routing" content="path" \/>/, page);
    assert.equal(html.match(/<h1[ >]/g).length, 1, `${page}: one h1`);
    assert.ok(html.includes(`<h1>${want.h1}</h1>`), page);
    assert.doesNotMatch(html, /<script src="(app|movie|seatmap)\.js">/, `${page}: guides need no scripts`);
    assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/, `${page}: a value didn't render`);
    assert.match(html, /<a href="guides\/">Guides<\/a><\/span>/, `${page}: header link`);
    assert.match(html, /<p class="footer-links">/, `${page}: footer links`);
    checkLinks(root, html, page);
    assert.ok(html.includes(`<nav class="crumbs" aria-label="Breadcrumb">`), page);
  }

  // Listed in the sitemap like every other page: by URL, with no lastmod.
  const sitemap = read(root, "sitemap.xml");
  for (const page of Object.keys(expected)) {
    assert.ok(sitemap.includes(`  <url><loc>${SITE}${page}</loc></url>\n`), `${page} is in the sitemap`);
  }

  // The guides link to each other and to showtimes in each format.
  const index = read(root, "guides/index.html");
  assert.ok(index.includes(`href="${PAGES.formats}"`) && index.includes(`href="${PAGES.toronto}"`));
  const formats = read(root, `${PAGES.formats}index.html`);
  for (const tag of ["IMAX", "UltraAVX", "ScreenX", "4DX"]) {
    assert.ok(formats.includes(`href="movies/?formats=${encodeURIComponent(tag)}"`), `${tag} showtimes link`);
  }

  // Structured data: dates and sources for the guides, and a trail that ends on the page itself.
  const graph = (page) => JSON.parse(read(root, `${page}index.html`).match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])["@graph"];
  for (const page of [PAGES.formats, PAGES.toronto]) {
    const [article, trail] = graph(page);
    assert.equal(article["@type"], "Article");
    assert.match(article.datePublished, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(article.dateModified >= article.datePublished);
    assert.equal(article.author.name, "ariesyous");
    assert.equal(article.citation.length, checkCitations(read(root, `${page}index.html`), page).length);
    assert.equal(trail["@type"], "BreadcrumbList");
    assert.equal(trail.itemListElement.at(-1).item, `${SITE}${page}`);
    assert.equal(trail.itemListElement[0].item, SITE);
  }
  assert.equal(graph(PAGES.about)[0]["@type"], "AboutPage");
  assert.equal(graph(PAGES.index)[0].hasPart.length, 2);

  // Everywhere else links to them, and the movies index points at the format guide.
  const home = read(root, "index.html");
  const theatre = read(root, "theatres/big-screen/index.html");
  const missing = read(root, "404.html");
  for (const html of [home, theatre, missing, read(root, "movies/index.html"), read(root, "movies/now-showing/index.html")]) {
    assert.match(html, /<span class="brand-nav"> &middot; <a href="movies\/">Browse movies<\/a> &middot; <a href="guides\/">Guides<\/a><\/span>/);
    assert.match(html, /<p class="footer-links"><a href="theatres\/">Theatres<\/a> &middot; <a href="guides\/">Guides<\/a> &middot; <a href="about\/">About<\/a> &middot; <a href="about\/#privacy">Privacy<\/a> &middot; <a href="about\/#report-an-error">Report an error<\/a><\/p>/);
  }
  assert.match(read(root, "movies/index.html"), /Not sure which format\? <a href="guides\/imax-vs-ultraavx-vs-screenx-vs-4dx\/">Compare IMAX, UltraAVX, ScreenX and 4DX<\/a>/);
});

test("the guides name a source for every confirmed statement, numbered in order", (t) => {
  const root = torontoFixture(t);
  assert.equal(run(root, "out").status, 0);

  for (const page of [PAGES.formats, PAGES.toronto]) {
    const html = read(root, `${page}index.html`);
    checkCitations(html, page);
    checkConfirmedAreCited(html, page);
    assert.match(html, /Last reviewed <time datetime="\d{4}-\d{2}-\d{2}">/, page);
    // Every source is dated.
    for (const [item] of html.matchAll(/<li id="src-[^"]+">[\s\S]*?<\/li>/g)) assert.match(item, /checked [A-Z][a-z]+ \d+, \d{4}/, item);
  }

  // Each format has its confirmed facts, limits and what isn't published, apart.
  const formats = read(root, `${PAGES.formats}index.html`);
  for (const tag of ["imax", "ultraavx", "screenx", "4dx"]) {
    const section = formats.match(new RegExp(`<section id="${tag}">[\\s\\S]*?</section>`))[0];
    for (const kind of ["confirmed", "limits", "unknown", "observed"]) assert.match(section, new RegExp(`evidence-${kind}`), `${tag} ${kind}`);
  }
  // 4DX's safety notice is cited to Cineplex's own page.
  assert.match(formats, /4DX Safety Warnings/);

  // The rules for reading a tag are stated on the page.
  assert.match(formats, /Tags never give a screen size, projector model, sound system or aspect ratio/);
});

test("the Toronto guide builds with no Toronto theatres in the manifest", (t) => {
  const root = fixture(t); // its "Toronto" theatre isn't one the guide knows
  assert.equal(run(root, "out").status, 0);
  const html = read(root, `${PAGES.toronto}index.html`);
  assert.match(html, /None of this guide’s theatres are in this build/);
  assert.match(html, /<section id="not-published">/);
  assert.doesNotMatch(html, /<section id="imax">/);
  // No sections means no sources for them, and no links to them from the format guide.
  assert.doesNotMatch(html, /cj-screenx-release|4DX Safety/);
  checkCitations(html, PAGES.toronto);
  assert.doesNotMatch(read(root, `${PAGES.formats}index.html`), /in Toronto<\/a>/);
});

test("the Toronto guide keeps Cineplex's badges apart from what showtimes show", (t) => {
  const root = torontoFixture(t);
  const result = run(root, "out");
  assert.equal(result.status, 0, result.stderr);
  const html = read(root, `${PAGES.toronto}index.html`);
  checkLinks(root, html, "Toronto guide");
  // The format guide links to each format's section here.
  const formatGuide = read(root, `${PAGES.formats}index.html`);
  checkLinks(root, formatGuide, "format guide");
  for (const tag of ["IMAX", "UltraAVX", "ScreenX", "4DX"]) {
    assert.ok(formatGuide.includes(`href="${PAGES.toronto}#${tag.toLowerCase()}"`), `${tag} Toronto link`);
  }

  // Rows run from the theatres with the most listed formats down.
  const content = readJson("content/toronto.json").theatres;
  const names = [...html.matchAll(/<tr><th scope="row"><a href="theatres\/[^"]+\/">([^<]+)<\/a>/g)].map((m) => m[1]);
  assert.equal(names.length, 12);
  const counts = names.map((short) => {
    const info = Object.values(content).find((entry) => entry.short === short);
    return ["IMAX", "UltraAVX", "ScreenX", "4DX"].filter((tag) => info.cineplex.includes(tag)).length;
  });
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));

  // ✓ listed and showing (a link, with the format and theatre in its name),
  // ✓ listed but nothing scheduled (no link), ? showing but not listed, – neither.
  const cells = (name) => rowOf(html, `>${name}</a>`).split(/<td /).slice(1).map((cell) => `<td ${cell}`);
  const scotiabank = cells("Scotiabank Theatre Toronto");
  assert.match(scotiabank[0], /^<td class="yes"><a href="theatres\/scotiabank-theatre-toronto\/\?formats=IMAX" aria-label="IMAX at Scotiabank Theatre Toronto: listed by Cineplex, 1 film">/);
  assert.match(scotiabank[1], /^<td class="yes"><a href="[^"]*\?formats=UltraAVX"/);
  assert.match(scotiabank[2], /^<td class="yes"><a href="[^"]*\?formats=ScreenX"/);
  assert.match(scotiabank[3], /^<td class="no">/);
  const dundas = cells("Yonge-Dundas");
  assert.match(dundas[0], /^<td class="yes"><a /);
  assert.match(dundas[3], /^<td class="yes"><span class="mark" aria-hidden="true">✓<\/span><span class="sr-only">Listed by Cineplex\. <\/span><span class="cell-note">none now<\/span><\/td>/);
  const varsity = cells("Varsity");
  assert.match(varsity[3], /^<td class="odd"><a href="theatres\/cineplex-cinemas-varsity-and-vip\/\?formats=4DX" aria-label="4DX at Cineplex Cinemas Varsity and VIP: not on Cineplex’s page, but in showtimes">/);
  assert.match(varsity[3], /showtimes only/);
  assert.match(varsity[0], /^<td class="no">/);

  // Only showtimes from today count; the numbers are what the files hold.
  const live = (tag) => html.match(new RegExp(`<caption class="sr-only">${tag} showtimes from today at Toronto theatres</caption>[\\s\\S]*?</table>`))[0];
  assert.deepEqual(cellsOf(rowOf(live("IMAX"), "Scotiabank")), ["1", "3", "1"]); // films, showtimes, tagged Laser Projection
  assert.deepEqual(cellsOf(rowOf(live("IMAX"), "Yonge-Dundas")), ["1", "1", "0"]);
  assert.deepEqual(cellsOf(rowOf(live("UltraAVX"), "Scotiabank")), ["1", "1", "1", "0"]); // ... tagged Dolby Atmos, Laser Projection
  assert.deepEqual(cellsOf(rowOf(live("UltraAVX"), "Fairview")), ["0", "0", "0", "0"]); // listed, no data file

  // IMAX's own listing is the only source for "with Laser", and the guide
  // doesn't extend it to the theatres whose listing says nothing.
  const imax = html.match(/<section id="imax">[\s\S]*?<\/section>/)[0];
  assert.match(imax, /Scotiabank Theatre Toronto: IMAX with Laser<sup/);
  assert.match(imax, /Cineplex Cinemas Yonge-Dundas and VIP: IMAX; IMAX’s listing doesn’t say which system<sup/);
  assert.match(imax, /IMAX lists only Scotiabank Theatre Toronto as “IMAX with Laser”\. For the other 4 its listing doesn’t say which system/);
  assert.equal(imax.match(/IMAX with Laser<sup/g).length, 1);

  // 70mm showtimes at a GTA theatre appear as showtimes, with the tags they carry and no claim about its screen.
  assert.match(imax, /Cineplex Cinemas Varsity and VIP<\/a> <span class="obs">70mm tag only:<\/span> <a href="movies\/epic-film\/\?formats=70mm">Epic Film<\/a><\/li>/);

  // The unlisted 4DX is flagged as needing a look, in the matrix legend.
  assert.match(html, /<span class="mark">\?<\/span> means showtimes include a format the theatre’s page doesn’t list/);
});

test("the format guide compares IMAX's own listings with Cineplex's laser tag, only as far as the showtimes show", (t) => {
  const partly = torontoFixture(t);
  assert.equal(run(partly, "out").status, 0);
  const html = read(partly, `${PAGES.formats}index.html`);
  const table = html.match(/<caption class="sr-only">IMAX’s own listing compared with Cineplex’s showtime tags, by theatre<\/caption>[\s\S]*?<\/table>/)[0];
  assert.deepEqual(cellsOf(rowOf(table, "Scotiabank Theatre Toronto")), ["IMAX with Laser", "3", "1"]);
  assert.deepEqual(cellsOf(rowOf(table, "Yonge-Dundas")), ["Doesn’t say which system", "1", "0"]);
  assert.match(html, /Not every IMAX showtime at a theatre IMAX lists with laser carries the tag\./);

  // With every showtime tagged, the sentence that says otherwise goes away.
  const all = torontoFixture(t, { imax: [["IMAX", "Laser Projection"], ["IMAX", "Laser Projection"]] });
  assert.equal(run(all, "out").status, 0);
  assert.doesNotMatch(read(all, `${PAGES.formats}index.html`), /Not every IMAX showtime/);

  // Without a Toronto manifest, the table and its sentence are left out.
  const plain = fixture(t);
  assert.equal(run(plain, "out").status, 0);
  const bare = read(plain, `${PAGES.formats}index.html`);
  assert.doesNotMatch(bare, /compared with Cineplex’s showtime tags/);
  assert.doesNotMatch(bare, /Not every IMAX showtime/);
});

test("the About page says who maintains CineScan, where its data comes from, and how to report an error", (t) => {
  const root = fixture(t);
  assert.equal(run(root, "out").status, 0);
  const html = read(root, "about/index.html");
  for (const id of ["what-it-is", "who", "data-source", "refresh", "limits", "how-the-guides-are-written", "privacy", "report-an-error"]) {
    assert.ok(html.includes(`<section id="${id}">`), id);
  }
  const text = plainText(html);
  assert.match(html, /maintained by <a href="https:\/\/github\.com\/ariesyous" rel="noopener">ariesyous<\/a> on GitHub/);
  assert.match(html, /href="https:\/\/github\.com\/ariesyous\/cinescan\/issues\/new"/);
  assert.match(text, /independent, fan-made project\. It isn’t affiliated with, endorsed by or sponsored by Cineplex/);
  assert.match(text, /come from Cineplex’s own website/);
  assert.match(text, /Seat maps are a snapshot/);
  assert.match(text, /A format tag on a showtime is never treated as proof of a screen size, projector or sound system/);
  // Only the GitHub handle: no email address or mail link.
  assert.doesNotMatch(html, /mailto:|[\w.+-]+@[\w-]+\.[\w.]+/);
});

test("the About page's privacy section matches what the pages load and save", (t) => {
  const template = readFileSync(path.join(repo, "index.html"), "utf8");
  const workflow = readFileSync(path.join(repo, ".github/workflows/pages.yml"), "utf8");
  const root = fixture(t);
  assert.equal(run(root, "out").status, 0);
  const section = read(root, "about/index.html").match(/<section id="privacy">[\s\S]*?<\/section>/)?.[0];
  assert.ok(section, "the About page has no privacy section");
  const text = plainText(section);
  assert.match(section, /Last changed <time datetime="\d{4}-\d{2}-\d{2}">[A-Z][a-z]+ \d+, \d{4}<\/time>/);

  // Every host the template loads a script or image from must be named, and the
  // tools the section describes must still be loaded. pages.yml adds the Clarity
  // snippet at deploy time, so that one is read from the workflow.
  const hosts = new Set(
    [...template.matchAll(/\b(?:src|href)="https:\/\/([^/"]+)/g)].map((match) => match[1]).filter((host) => host !== "cinescan.app")
  );
  assert.match(workflow, /clarity\.ms\/tag\//, "pages.yml no longer adds Clarity: update the privacy section");
  hosts.add("clarity.ms");
  for (const host of ["www.googletagmanager.com", "visitor-badge.laobi.icu"]) {
    assert.ok(hosts.has(host), `index.html no longer loads ${host}: update the privacy section`);
  }
  for (const host of hosts) {
    assert.ok(text.includes(host.replace(/^www\./, "")), `a page loads ${host}, but the privacy section doesn't name it`);
  }

  // The cookie it lists for the Google tag is the one that tag sets.
  const gaId = template.match(/gtag\/js\?id=G-([A-Z0-9]+)/)?.[1];
  assert.ok(gaId, "index.html has no Google tag");
  assert.ok(text.includes(`_ga_${gaId}`), `the privacy section should list the cookie _ga_${gaId}`);

  // Every key the scripts save in the browser.
  const keys = new Set(
    ["app.js", "movie.js", "seatmap.js", "notfound.js"].flatMap((file) => readFileSync(path.join(repo, file), "utf8").match(/cinescan:[a-z]+/g) ?? [])
  );
  assert.ok(keys.size >= 2, "expected the theatre and province keys");
  for (const key of keys) assert.ok(text.includes(key), `${key} is saved in the browser, but the privacy section doesn't mention it`);

  // Posters come from Cineplex's data rather than the template, so name that host outright.
  assert.match(text, /mediafiles\.cineplex\.com/);
});

test("the About page's refresh schedule matches the scrape workflow", (t) => {
  const workflow = readFileSync(path.join(repo, ".github/workflows/scrape.yml"), "utf8");
  const crons = [...workflow.matchAll(/-\s*cron:\s*["']([^"']+)["']/g)].map((m) => m[1].trim().split(/\s+/));
  assert.ok(crons.length > 0);
  const runsPerDay = new Set(crons.map(([minute, hour]) => `${hour}:${minute}`)).size;
  const deepDays = crons.filter((fields) => /^[0-6]$/.test(fields[4])).map((fields) => fields[4]);

  const root = fixture(t);
  assert.equal(run(root, "out").status, 0);
  const text = plainText(read(root, "about/index.html"));
  assert.match(text, new RegExp(`refreshed ${runsPerDay} times a day`));
  assert.equal(runsPerDay, 12, "update the About page's times if the schedule changes");
  assert.deepEqual(deepDays, ["4"], "the About page says the deeper scan runs on Thursdays");
  assert.match(text, /on Thursday afternoons/);
});

test("the content files are consistent, and the Toronto guide covers exactly the manifest's Toronto theatres", async () => {
  const { loadContent } = await import(pathToFileURL(path.join(repo, "scripts/build-guides.mjs")).href);
  const content = await loadContent(path.join(repo, "content"));
  const manifest = readJson("data/theatres.json");
  const inManifest = manifest
    .filter((theatre) => theatre.city === content.toronto.city && theatre.province === content.toronto.province)
    .map((theatre) => theatre.slug)
    .sort();
  assert.deepEqual(Object.keys(content.toronto.theatres).sort(), inManifest, "a Toronto theatre opened, closed or was renamed: update content/toronto.json");
  for (const example of content.formats.imaxExamples) {
    assert.ok(manifest.some((theatre) => theatre.slug === example.theatre), `${example.theatre} is not in the manifest`);
  }
});

test("content that can't be traced to a dated source fails the build", async (t) => {
  const { loadContent, validateContent } = await import(pathToFileURL(path.join(repo, "scripts/build-guides.mjs")).href);
  const real = await loadContent(path.join(repo, "content"));
  const broken = (change) => {
    const copy = structuredClone(real);
    change(copy);
    return () => validateContent(copy);
  };
  const imaxFact = (c) => c.formats.formats.IMAX.confirmed[0];

  assert.doesNotThrow(() => validateContent(structuredClone(real)));
  assert.throws(broken((c) => { imaxFact(c).sources = ["no-such-source"]; }), /unknown source "no-such-source"/);
  assert.throws(broken((c) => { imaxFact(c).sources = []; }), /at least one source/);
  assert.throws(broken((c) => { imaxFact(c).text = " "; }), /needs text/);
  assert.throws(broken((c) => { c.sources[imaxFact(c).sources[0]].accessed = "2099-01-01"; }), /checked 2099-01-01, after/);
  assert.throws(broken((c) => { delete c.sources[imaxFact(c).sources[0]].accessed; }), /needs an `accessed` date/);
  assert.throws(broken((c) => { c.sources[imaxFact(c).sources[0]].url = "http://example.test/"; }), /must be https/);
  assert.throws(broken((c) => { c.formats.reviewed = "soon"; }), /needs `published` and `reviewed` dates/);
  assert.throws(broken((c) => { c.formats.formats["4DX"].unknown = []; }), /needs an `unknown` list/);
  assert.throws(broken((c) => { delete c.toronto.theatres["scotiabank-theatre-toronto"].imax; }), /IMAX if and only if/);
  assert.throws(broken((c) => { c.toronto.theatres["cineplex-cinemas-varsity-and-vip"].imax = { source: "imax-scotiabank-toronto", withLaser: false }; }), /IMAX if and only if/);
  assert.throws(broken((c) => { c.toronto.theatres["scotiabank-theatre-toronto"].imax.withLaser = "yes"; }), /withLaser must be true or false/);

  // And the build stops, rather than publishing, when a file is broken.
  const root = fixture(t);
  const file = path.join(root, "content/formats.json");
  const formats = JSON.parse(readFileSync(file, "utf8"));
  formats.formats.IMAX.confirmed[0].sources = ["no-such-source"];
  writeFileSync(file, JSON.stringify(formats));
  const result = run(root, "out");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unknown source "no-such-source"/);
});
