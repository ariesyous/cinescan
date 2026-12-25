# AGENTS.md

Guidance for AI coding agents working in this repo.

## What this project is

A static GitHub Pages site showing showtimes at every Cineplex theatre in
Canada (~152 theatres), every movie, every format (Regular, IMAX, UltraAVX,
ScreenX, 4DX, VIP, and modifiers like 3D/D-BOX/Laser Projection/Dolby
Atmos), filterable by format. No backend, no build step. See `README.md`
for a user-facing overview.

## Architecture

Four pieces, connected only through the JSON files in `data/`:

1. **`scripts/fetch-theatres.mjs`** (run manually, not scheduled) builds
   `data/theatres.json` — the manifest every other piece reads.
2. **`scripts/scrape.mjs`** (run on a schedule by GitHub Actions) reads
   `data/theatres.json`, hits Cineplex's API, and writes one
   `data/<slug>.json` per theatre. Per-theatre files live only on the
   replaceable `data` branch; the manifest remains on `master`.
3. **`index.html`/`app.js`/`style.css`** (servable as-is) reads
   `data/theatres.json` and the selected theatre's data file client-side.
4. **`scripts/build-site.mjs`** (run only by `.github/workflows/pages.yml`)
   copies the frontend and data into `_site/` and adds SEO pages on top:
   a static page per theatre at `theatres/<slug>/` (own title, description,
   canonical, JSON-LD, now-playing list), a static page per movie at
   `movies/<slug>/` (every theatre showing it, with each format
   combination's dates, in collapsible province sections ordered by how
   many theatres show it; releases at ≤6 theatres or in one province start
   expanded) plus a `movies/<slug>/showtimes.json` beside it (every
   session's time, format combination and ticket link, plus a mark on
   sessions that have a seat map, which `movie.js` turns into showtimes
   under each theatre; the page itself stays dates-only so it's small and
   crawlable), a `movies/` index (now playing / coming soon), both with a
   `movie.js` format filter, an About page, a `guides/` index and two sourced
   guides (see "Guides and sources"), a `theatres/`
   index and a footer directory of every theatre, redirects for addresses
   written from a name (see "Broken addresses"), `404.html`, `sitemap.xml` (URLs only, no `lastmod`) and
   `robots.txt`, and copies the IndexNow key file from the repo root (both
   under "Sitemap and IndexNow"). Only dates from today
   (Toronto) onward count. It rewrites `index.html` via the
   `<!--SITE_HEAD-->`/`<!--SITE_NAV-->`/`<!--SITE_FOOTER_NAV-->`/
   `<!--THEATRE_DIRECTORY-->` placeholders and a few regexes (title,
   meta tags, canonical,
   `#theatre-name`, `<main>`, brand line, footer, `<body>` for movie
   pages), and fails the deploy if any no longer match. Generated pages carry
   `<meta name="cinescan-routing" content="path">` and a `<base>` pointing
   at the site root; `app.js` then uses `theatres/<slug>/` URLs and links
   calendar movie titles to `movies/<slug>/`, while the raw checkout keeps
   using `?theatre=<slug>` with unlinked titles. `movieSlug`, `tagSlug` and
   `PROVINCE_TIME_ZONES` are duplicated in `app.js` and `build-site.mjs`;
   keep each pair identical. (`movie.js` likewise repeats `app.js`'s
   `formatTimeLabel`, `normalize` and "Last updated" time format, and
   `seatmap.js` repeats `formatTimeLabel`; `formatRuntime` is in `seatmap.js`
   and `build-site.mjs`.) Titles that slug the same share a movie page.
   Theatre pages and the home page also arrive with what `app.js` draws
   above the calendar (`prerenderTheatreApp`: breadcrumb, folded theatre
   list, "Last updated", movie picker, format chips, a date-bar
   placeholder), as `app.js` first draws it, so nothing jumps down the
   screen when the showtimes load (a layout shift Clarity scored "poor").
   `app.js` swaps in its own; keep the markup in step, along with
   `REGION_LABELS`/`REGIONS`, `MIN_DAYS_FOR_DATE_BAR` and
   `DEFAULT_THEATRE_ID`. While another theatre loads, those controls stay
   in place, dimmed (`setLoading`), rather than being emptied.

There's no shared code between the scraper and the frontend — the JSON file
shape *is* the contract between them. If you change what the scraper writes,
check `app.js` for what it expects to read, and vice versa.

## Custom domain

The site is served at `https://cinescan.app/`. Two settings that live outside
the repo make that work:

- **GitHub**: Settings → Pages → Custom domain is `cinescan.app`, with Enforce
  HTTPS on. A repository `CNAME` file does nothing, because the site is
  published through GitHub Actions.
- **Cloudflare DNS**: `CNAME` records for `@` and `www`, both pointing at
  `ariesyous.github.io` (no `/cinescan/` path), both **DNS only** (not
  proxied). Cloudflare flattens the apex record.

GitHub redirects `www.cinescan.app` and the old GitHub Pages URL to
`cinescan.app`, preserving paths.

## Snapshot storage

`data/theatres.json` is the only file under `data/` tracked on `master`.
Per-theatre JSON files are ignored there (`.gitignore`) and workflows never
commit showtime data to `master`; the copies committed before the
migration were untracked once the `data` branch was serving the site. Don't
re-add them. The `data` branch
holds one parentless commit, replaced by each changed scrape snapshot.
Never merge that branch or base source work on it.

- `scripts/data-snapshot.mjs restore` fetches and validates the snapshot,
  then restores per-theatre files without changing the manifest or index.
  Fetch/validation failures stop scraping and deployment. The optional
  immutable bootstrap SHA is used only if remote ref lookup returns exit
  code 2 (branch absent), never on network/authentication failure.
- `scripts/data-snapshot.mjs publish <previous-sha>` validates current
  manifest theatre files and publishes from a separate index using an
  explicit force-with-lease. No source, manifest, obsolete theatre or parent
  commit is included. Missing files for newly added theatres do not block
  other successful theatres; publishing zero theatre files is refused.
- Both workflows pass pre-migration source SHA
  `2a24e4c840198a78cc4ee7c741ce947c7a775c8c` to restore. The first scrape
  seeds the branch automatically from that known-good snapshot; Pages can
  use it before that scrape completes. Restore returns an empty lease only
  when the remote branch is absent. Publication refuses to overwrite a
  concurrently created branch. Once initialized, the bootstrap is ignored.
- Local restore without a bootstrap SHA requires the data branch to exist.
  A manual initialization with known-good local files can use
  `node scripts/data-snapshot.mjs publish ""`. Never replace an existing
  branch with an empty lease.
- Restore before a local scrape or preview. Quick-mode carry-forward and
  failed-theatre preservation both require the prior files on disk.
- Replacement stops growing reachable scrape history; it does not remove
  historical source snapshots. GitHub controls physical garbage collection
  of superseded snapshots. History cleanup, including research branches,
  is a separate task.

## Data model

**`data/theatres.json`** — array of `{ id, slug, name, city, province,
metro, file }`. `id` is Cineplex's internal `theatreId` (used in every API
call); `slug`/`file` are derived from the name; `metro` is
`GTA`/`Montreal`/`Vancouver`/`null`, hand-assigned by a `METRO_CITIES` list
in `fetch-theatres.mjs` and used by the frontend's region picker. Generated,
never hand-edited.

**`data/<slug>.json`** (one per theatre) — the scraper's output and the
frontend's per-theatre data source:

```jsonc
{
  "updatedAt": "2026-08-31T17:03:12.000Z",
  "theatre": { "id": 7402, "name": "Scotiabank Theatre Toronto" },
  "auditoriums": {
    // keyed by vistaSessionId (see "Seat data" below), NOT by room/areaCode
    "123456": { "totalRows": 12, "totalColumns": 20, "rowLabels": [...], "seatTypes": [...] }
  },
  "days": [
    {
      "date": "2026-08-31",
      "movies": [
        {
          "title": "...", "poster": "...", "runtimeMinutes": 128,
          "sessions": [
            { "time": "19:30", "formats": ["IMAX", "3D"], "ticketUrl": "...",
              "layoutKey": "123456", "seats": ["....AAOO....", ...] }
          ]
        }
      ]
    }
  ]
}
```

A theatre's file is only rewritten if at least one date request for it
succeeded that run (see "Fail-soft" below) — a bad run leaves the previous
good file untouched rather than emptying it.

## Operating the scraper

### Three windows, three costs

Cineplex only publishes a contiguous ~10-14 day window of showtimes per
theatre under normal circumstances. Beyond that, advance ticket sales open
on scattered dates further out: ordinary Regular/Laser Projection advance
sales (observed up to ~1 month ahead) as well as **IMAX**/**UltraAVX**
tentpole advance sales (observed up to ~6 months ahead). Probing far ahead
for all 152 theatres × all formats would be huge, so the scraper splits
into three phases (see the reasoning comment at the top of
`scripts/scrape.mjs`):

- **Near window** (`NEAR_DAYS_AHEAD = 14`): every theatre, every format.
  Matches Cineplex's normal published window.
- **Extended window** (`EXTENDED_DAYS_AHEAD = 30`): every theatre (not just
  premium-capable ones — ordinary advance sales aren't restricted to
  theatres with a premium screen), but only Regular/Laser Projection/IMAX/
  UltraAVX sessions are kept
  (`EXTENDED_KEEP_FORMATS = new Set(["IMAX", "UltraAVX", "Regular", "Laser Projection"])`).
  Catches ordinary advance sales a month or so out.
- **Deep window** (`DEEP_DAYS_AHEAD = 180`): only theatres that turned out
  to have an IMAX or UltraAVX screen in that run's near/extended window
  results, and only IMAX/UltraAVX sessions are kept from it
  (`PREMIUM_EXPERIENCE_TYPES = new Set(["IMAX", "UltraAVX"])`). This is what
  catches advance IMAX/UltraAVX tentpole sales beyond a month out, without a
  full deep scan of every theatre.

### Quick vs. deep mode

`SCRAPE_MODE` env var controls whether the extended/deep phases run at all:

- `SCRAPE_MODE=quick` — near window only. Before writing each theatre's
  file, `loadStaleDeepWindowData` reads that theatre's *existing*
  `data/<slug>.json` and carries forward any `days` entries dated past the
  near window (plus their `auditoriums` entries) so a quick run can't
  silently wipe out the last extended/deep run's far-future advance-sale
  dates. Those dates roll into the near window and refresh normally as they
  get close.
- `SCRAPE_MODE=deep` (or unset — this is the default for a bare local run)
  — runs all three phases, i.e. the original full behavior.

### Schedule (`.github/workflows/scrape.yml`)

Thirteen fixed-UTC cron entries (chosen to land near hourly ET times listed
below; they drift ~1hr across the EST/EDT boundary — that drift is
accepted, not corrected for, per a deliberate tradeoff against the
complexity of DST-aware scheduling): the near window runs 12 times a day,
and the deep window rides along with one of those (Thursday 1pm) instead of
running separately.

| Cron | Approx ET | Mode |
|---|---|---|
| `0 12 * * *` | 8am, every day | quick |
| `0 17 * * 1,2,3,5,6,0` | 1pm, every day except Thursday | quick |
| `0 17 * * 4` | 1pm Thursday | deep |
| `0 18 * * *` | 2pm, every day | quick |
| `0 19 * * *` | 3pm, every day | quick |
| `0 20 * * *` | 4pm, every day | quick |
| `0 21 * * *` | 5pm, every day | quick |
| `0 22 * * *` | 6pm, every day | quick |
| `0 23 * * *` | 7pm, every day | quick |
| `0 0 * * *` | 8pm, every day | quick |
| `0 1 * * *` | 9pm, every day | quick |
| `0 2 * * *` | 10pm, every day | quick |
| `0 5 * * *` | 1am, every day | quick |

A "Determine scrape mode" step maps `github.event.schedule` to
`SCRAPE_MODE` for cron-triggered runs (the Thursday-1pm string → `deep`,
either other cron string → `quick`); for manual `workflow_dispatch` runs it
uses the `mode` input instead (defaults to `quick`).

Before scraping, the workflow restores the previous `data` snapshot. After
a successful scrape, it replaces that branch with one parentless
`github-actions[bot]` commit, unless the tree is unchanged. Manual scrape
runs on source branches other than `master` are skipped. `concurrency:
group: scrape` with
`cancel-in-progress: false` prevents two runs (e.g. a manual dispatch
overlapping a scheduled one) from racing on that commit/push — a second
trigger queues instead of running concurrently.

### Running it yourself

Requires `CINEPLEX_SUBSCRIPTION_KEY` in the environment (copy
`.env.example` to `.env` and fill in a real value, then load it with
`node --env-file=.env`, or export it in your shell). The scraper throws
immediately if it's unset.

```sh
node --env-file=.env scripts/scrape.mjs                    # full near+deep scrape (slow, several minutes)
SCRAPE_MODE=quick node --env-file=.env scripts/scrape.mjs   # near window only (fast)
```

Or from GitHub: Actions tab → "Scrape Cineplex showtimes" → "Run workflow",
choosing `quick`/`deep`; or `gh workflow run scrape.yml -f mode=deep`. Use
`gh run watch` / `gh run view --log` to follow a run, and
`gh run list --workflow=scrape.yml` to see recent runs.

`scripts/fetch-theatres.mjs` (regenerates `data/theatres.json`) is *not* on
any schedule — re-run it by hand only when a theatre opens or closes.

## Seat data

For sessions that are individually reservable online (`seatDataEligible`:
reserved seating, bookable online, not sold out, has both
`vistaSessionId` and `areaCode`), the scraper fetches and compacts a seat
map:

- **Cache key is `vistaSessionId`, not `areaCode`.** Cineplex's `areaCode`
  is not a stable per-auditorium id — it's routinely reused across
  unrelated showtimes/rooms at the same theatre. Only `vistaSessionId`
  correctly identifies a specific showtime's seat layout, so
  `auditoriums` in the output is keyed by it (as a string, called
  `layoutKey` on each session).
- **D-BOX seats** live in a separate `dboxSeats` section of the raw layout
  response, not in `standardSeats`, and aren't distinguishable via the
  seat's own `type` field. `buildMergedRows` in `scrape.mjs` merges them
  into the standard seat grid using `dboxSeats.top`/`left`/`areaWidth` —
  see the comment above that function for the coordinate-math reasoning
  (verified empirically against real layouts, not from any Cineplex docs).
- Output is compacted to strings for size: `seatTypes` is one character
  per column per row (`S`/`W`/`C`/`D` for standard/wheelchair/companion/
  D-BOX, `.` for no seat), and each session's `seats` is the same grid with
  `A`/`O`/`?` for available/occupied/unknown.
- Seat-layout fetches are deduped per `vistaSessionId` within a run
  (`getLayout`'s promise cache) since layout is static per showtime while
  availability isn't.
- Movie pages preview seat maps too, but the seats aren't in their
  `showtimes.json` (several times its size, for a few visitors' benefit).
  The build only marks the sessions that have one (`seats` plus an
  `auditoriums` entry, the theatre page's own test), and the first hover at a
  theatre has `movie.js` fetch its `data/<slug>.json` and find each
  session's seats by ticket link. Not by `layoutKey`: one showing can appear
  twice, as separate regular and D-BOX areas, with the same `layoutKey` and
  seats but different links (about one session in ten). The data path comes
  from the slug, which a test checks against `data/theatres.json`.

## Sitemap and IndexNow

- **`sitemap.xml` lists URLs only, with no `<lastmod>`.** Google uses that
  field only when it's consistently and verifiably accurate, and is fine
  with it left out. It used to carry the scrape's `updatedAt`, which says a
  scrape ran (about twelve times a day), not that a page differs: a scrape
  that moves no showtime changes no page's HTML, except `dateModified` in
  each theatre page's structured data, which is the scrape time too. So
  every page claimed to change constantly, and crawlers learn to ignore a
  field like that. Don't derive it from `updatedAt` again. A true `lastmod`
  needs each page's last change kept between deploys (say, by comparing each
  build's pages with the live site's), which isn't worth that machinery yet;
  note that movie pages do differ from day to day, since past days drop out
  of their date ranges.
- **IndexNow** tells Bing (and so the assistants and DuckDuckGo that search
  through it), Yandex, Naver, Seznam and Yep about new and removed pages
  right after a deploy, instead of waiting for their next crawl. Google
  doesn't take part: it has the sitemap, and Search Console's manual
  "Request indexing" for single pages. `pages.yml` saves the live
  `sitemap.xml` just before deploying ("Save the live sitemap"), then runs
  `scripts/indexnow.mjs` once the deploy has succeeded ("Notify IndexNow").
  - It sends the URLs in the new sitemap that weren't in the live one, and
    those that were but aren't any more (they now 404, which IndexNow also
    wants to hear about). IndexNow is for changes, not the whole site: its
    FAQ asks senders not to resubmit unchanged URLs, and there are about
    twelve deploys a day, so the default isn't every page. With no readable
    live sitemap, nothing is sent. A manual run of the Pages workflow has an
    `indexnow_all` input (`--all`) that sends every page, for after a
    redesign.
  - **A failed notification must never fail a deploy.** The script reports
    problems as warning annotations and exits 0; it waits for the key file
    to be served before sending, since a deploy can lag, and every request
    has a timeout; the step is `continue-on-error` with its own
    `timeout-minutes`, because a stuck step would hold up the next deploy
    through the `pages` concurrency group. Keep all of that if you change
    it.
  - The **key** is a `<32 lower-case hex digits>.txt` file at the repo root
    holding just the key. It's public by design (the site serves it so
    engines can check that we own the site), so it's committed.
    `build-site.mjs` copies it to the site root, and warns and skips it
    when it's malformed or there are several, rather than failing the
    build; `indexnow.mjs` makes the same checks. To rotate the key, add the
    new file and delete the old one in the same change. `KEY_FILE` is
    duplicated in both scripts; keep the pair identical. `build-site.mjs`
    doesn't import `indexnow.mjs`, so nothing in IndexNow can break the
    build.
  - After a local build, `node scripts/indexnow.mjs --dry-run --previous
    <an older sitemap.xml> _site` prints what would be sent. Without
    `--dry-run` it really notifies the search engines, which only works
    once the key is live on the site. The tests use a fake `fetch` and
    never touch the network.

## Broken addresses

Many visitors, mostly sent by AI assistants, arrive at an address guessed
from a theatre's name. Three things catch them:

- **Redirects made by the build**, each an instant meta refresh plus a
  canonical link, since Pages can't send a 301. `nameSlug` gives the slug a
  theatre's name spells where Cineplex's differs
  (`theatres/cineplex-cinemas-yonge-dundas-and-vip/` →
  `…-yongedundas-and-vip/`), and `nearMissSlugs` the ways names get
  half-remembered: without "and VIP", the age limit or a trailing "Cinemas",
  or with "Cineplex Odeon" as "Cineplex Cinemas" or "Cineplex". An alias two
  theatres could claim gets no page, nor does "Cineplex <city>" in a city
  with other theatres. `movieAliases` does the same for subtitled films'
  `w-e-s-t` written `west`. Only ever add to these rules, since changing them
  breaks saved links. Redirects aren't in the sitemap.
- **`notfound.js`** on `404.html` first tidies an address that's only
  written wrongly (`/theatre/<slug>`, capitals, a repeated folder) and goes
  there, then suggests up to four theatres or movies whose names share enough
  of the address's less common words. The page carries the names as JSON.
  It suggests nothing rather than something unlikely: a theatre Cineplex
  doesn't have, or a movie that's finished, still gets a plain 404.
- **`theatres/`**, the list of every theatre, is itself a common guess.

To see what still fails, look at the paths under "Page not found" in Google
Analytics, and add a rule only when a pattern repeats.

## Guides and sources

`scripts/build-guides.mjs` (imported by `build-site.mjs`, so deploy-time
only) builds the About page and the guides from `content/*.json`:

- `about/` — who maintains CineScan (the GitHub handle only, never a name
  or email), where the data comes from, the refresh schedule, limits, how the
  guides are written, what the site records and which third parties see a
  visit (`#privacy`, linked from every page's footer), how to report an
  error. Its schedule sentences repeat
  `scrape.yml`; a test parses the workflow's crons and fails if they drift.
- `guides/` — the index.
- `guides/imax-vs-ultraavx-vs-screenx-vs-4dx/` — what each label promises,
  its limits, what isn't published, and what a showtime's tag can't tell you.
- `guides/toronto-premium-screens/` — which of the city's Cineplex theatres
  have each format. Toronto was the pilot because it led Clarity's Canadian
  theatre-page views; pick the next city from search demand the same way
  rather than from a list, and generalise `torontoGuide()` and the
  `city`/`province` keys of its content file instead of copying it.

They're static pages (no scripts) that link into theatre, movie and
`?formats=` pages for current showtimes. Keep them useful beyond the
showtime data, and don't mint a page per theatre/format combination: an
earlier city/format landing-page pilot was reverted (PRs #12, #13).

**Evidence rules.** Every statement is one of four kinds, and the page
labels which:

- *Confirmed*: stated by a page listed in `content/sources.json`, cited by
  number. `facts`/`confirmed`/`limits`/`checklist` items each carry source
  ids.
- *In CineScan's showtimes*: counted from the data snapshot at build time
  (sessions dated today or later), under a heading that says so and with
  when the snapshot was updated. It changes whenever the listings do.
- *Not published*: we looked and the sources are silent. Write this instead
  of guessing; "unknown" is never "no".
- *Our take*: opinion, labelled as opinion. A summary of what the cited
  facts above it say isn't opinion, so it goes with the facts.

A session's format tag is never proof of a screen, projector, sound system
or aspect ratio. Equipment claims come only from a cited page, and IMAX's own
theatre listing is the only source for "IMAX with Laser". A theatre's
Cineplex badge list (`content/toronto.json`) is read from its own Cineplex
theatre page, and the matrix flags a format that shows up in showtimes but
not on that page, so the guide reports its own staleness.

**Content files.** `sources.json` maps an id to `publisher`, `title`,
`url` (https) and `accessed` (the day it was read), plus `published` where
the page has a date. `formats.json` and `toronto.json` each have
`published` and `reviewed` dates and cite source ids.
`validateContent` fails the build on a missing or unknown source, an
`accessed` date after the file's `reviewed`, a non-https URL, a missing
date, or a Toronto theatre that lists IMAX without an IMAX listing (or the
reverse). A section that isn't shown (no theatre has the format) must not
leave its sources in the list, and source numbers rise in the order a page
first cites them; tests check both.

**Reviewing.** To refresh a guide, reopen every page it cites (imax.com
blocks plain `curl`; use a browser), fix what changed, set each source's
`accessed`, bump the file's `reviewed` (the guide and its structured data
show it; the sitemap lists no dates), and run the site tests. Do this about
every three months, whenever a cited format or theatre changes, and
whenever someone reports an error. A Toronto theatre opening, closing or
renaming fails `the content files are consistent…` until
`content/toronto.json` follows `data/theatres.json`.

**Privacy section.** The About page's `#privacy` section is the site's only
privacy notice. There is no consent banner: Google Analytics and Clarity run
when a page loads, and the section says so and lists opt-outs. It names
Google Analytics, Clarity, the Cineplex poster host, the footer's visitor
counter, GitHub Pages and the two `localStorage` keys, and says only what
Google's and Microsoft's own pages state (the evidence rules above apply). A
test fails when `index.html` loads a host the section doesn't name, when the
Google tag's cookie name changes, when a script saves a new `cinescan:` key,
or when the template or `pages.yml` stops loading a tool the section
describes. When you add or remove a tool or a third-party request, edit the
section and bump `PRIVACY_CHANGED` in `build-guides.mjs`.

**Pitfall.** Every generated page has a `<base>` at the site root, so a bare
`href="#id"` goes to the home page. In-page links are written as
`guides/<slug>/#id`; a test rejects any bare fragment and checks that every
internal link and fragment on these pages resolves.

## Constraints to respect

- **The Cineplex API is unofficial and reverse-engineered** (no public
  docs; the subscription key lives in Cineplex's own public JS bundle, so
  Cineplex — not Aries — controls whether it can ever be rotated). It's
  supplied at runtime via the `CINEPLEX_SUBSCRIPTION_KEY` env var (a GitHub
  Actions repo secret in CI; see `.env.example` for local runs) rather than
  hardcoded, to keep it out of the current source tree even though it isn't
  a credential Aries can rotate. Don't assume its shape is stable. Fail-soft
  behavior to preserve in any changes:
  - A single date request failing is caught and logged, not fatal
    (`processDate`'s try/catch).
  - A theatre where *every* date request failed writes nothing, leaving
    its last known-good file untouched (`writeTheatreFile`'s
    `successCount === 0` check), without aborting other theatres.
  - The process only exits non-zero if literally every theatre failed
    entirely (`main`'s `anySucceeded` check).
- **Request volume is a real constraint at 152 theatres.** Don't casually
  widen `NEAR_DAYS_AHEAD`/`EXTENDED_DAYS_AHEAD`/`DEEP_DAYS_AHEAD`, or add
  more formats to `PREMIUM_EXPERIENCE_TYPES` (currently IMAX and UltraAVX)
  — see the reasoning comment at the top of `scripts/scrape.mjs`. Including
  UltraAVX/VIP in the deep probe was tried and reverted once already
  because they're common enough at regular theatres to blow the deep-probe
  job count back up to full scale; UltraAVX was later deliberately
  re-added anyway to catch UltraAVX tentpole advance sales, accepting that
  higher request volume — VIP remains excluded. The extended window keeps
  its own cost down by staying at every-theatre scale but only running out
  to `EXTENDED_DAYS_AHEAD` (1 month) instead of `DEEP_DAYS_AHEAD` (6
  months) — widening it to match the deep window would put every theatre,
  not just premium-capable ones, on the full 6-month probe. The
  extended/deep probes are also only run once a week (Thursday), not every
  scrape — see "Quick vs. deep mode" above — for the same cost reason.
- Format tags are Cineplex's raw `experienceTypes` strings, used as-is
  rather than mapped to a smaller taxonomy — new tags Cineplex adds show up
  automatically as filterable/badge-able without code changes (falling back
  to a neutral badge color until a `.tag-*` rule is added for them in
  `style.css`). Only the premium screens and seats people filter for (IMAX,
  UltraAVX, ScreenX, 4DX, VIP, D-BOX) and 3D get a colour of their own
  (`--tag-*`); every other tag joins the shared `--tag-neutral` group, so a
  session's colour points at what it costs extra, and a chosen neutral filter
  chip fills with `--tag-chosen` so it still reads as chosen. Text on a tag
  colour is white, or `--tag-ink-dark` on the light ones (set per tag with
  `--tag-ink`); keep each pairing at least 4.5:1, since the badges are small.
- No build step. Don't add bundlers, TypeScript compilation, or frameworks
  unless explicitly asked — the site is meant to stay simple enough to
  deploy by just pushing to `master`. `build-site.mjs` only adds generated
  pages at deploy time; the checkout must keep working when served as-is.
- The landing page (no theatre in the URL) shows the default theatre but
  keeps the home URL and title, so search engines index it as the home
  page. The one exception is a returning visitor: picking a theatre in the
  pickers saves it (`localStorage` key `cinescan:theatre`, a `{slug, name}`
  JSON value; loads from a URL never overwrite it), and the next bare visit
  opens it like that theatre's own page, URL and title included. Crawlers
  and first-time visitors have no saved theatre, so they still get the
  default. Theatre titles are `<name> Showtimes | CineScan` in both `app.js`
  and `build-site.mjs`; keep them identical.
- `body` must not be `overflow-x: hidden` (it's `clip`; only `html` is
  hidden): that makes `body` a scroll container and the date bar's
  `position: sticky` then never sticks to the viewport.
- GitHub Pages deploys `_site/` (built from the `master` checkout plus
  the restored `data` snapshot) using `.github/workflows/pages.yml`. Only
  `app.js`, `movie.js`, `seatmap.js`, `notfound.js`, `style.css`, `assets/`, `data/` and the
  generated HTML, per-movie `showtimes.json`, sitemap, robots.txt and the
  IndexNow key file are
  published at https://cinescan.app/. Anything in
  them is publicly served as-is — this is a public repo, so don't add
  anything (real API keys beyond the already-public Cineplex one, personal
  data, etc.) that shouldn't be world-readable.

## Layout reference

- `movie.js` — format filter for the generated movie pages and `movies/`
  index (not loaded by `index.html`). Narrows the theatre list or movie
  cards and adds `?formats=` to the URL and to theatre/movie links, which
  `app.js`'s and its own filters read. Selecting nothing shows everything,
  and the theatre page's filter works the same way. A filter with
  `COLLAPSE_FILTER_MIN_FORMATS` or more chips gets a toggle from
  `build-site.mjs` that `movie.js` wires up; on phones the chips stay hidden
  until it's opened, and it shows the current selection. On movie pages it also remembers
  the province a visitor last opened (`localStorage` key
  `cinescan:province`, set only from summary clicks so auto-opened
  sections never overwrite it) and reopens it on other movie pages.
  Movie pages also fetch their `showtimes.json` (`data-showtimes` on
  `<main>`) and replace each theatre's date ranges with its showtimes by
  day and format, as ticket links (`theatreDays`; sessions already started
  at the theatre are dimmed, using the theatre's own clock via `clockAt`).
  A wide release has thousands of times, so only open provinces' are built:
  `update()` works out what each theatre should list (`wanted`), and
  `drawSchedules` builds the first few theatres in view at once and the rest
  in short turns, skipping any already drawn for the same formats, day and
  minute (`drawnFor`). Building them all on every tap is what made these
  pages slow to respond; anything new that depends on every time being in
  the page should read `showtimes` instead.
  A time marked as having a seat map previews it on hover or first tap, like
  the theatre page, with the seats read from that theatre's own
  `data/<slug>.json` the first time one of its times is asked for
  (`seatMapFor`, `indexSeatFile`); started sessions get no preview.
  "All days" lists each theatre's next `DAYS_SHOWN` days with a "more days"
  button; the sticky day strip under the filter (`#movie-day-bar`, a direct
  child of `<body>` so it can stick, with the day in `?date=`) narrows every
  theatre to one day, and only offers days that have showtimes in the
  chosen formats. Pages for more than `SEARCH_MIN_THEATRES` theatres also get
  a box that narrows the list by theatre or city name. Few theatres left
  after filtering (`OPEN_ALL_MAX_THEATRES`), or any search, opens every
  province. If the JSON can't be loaded the page's own date ranges stay,
  still filterable by format. Theatre links get `?movie=<slug>` so the
  theatre's page opens on that movie (see `app.js`).
- `index.html`, `style.css`, `app.js` — the frontend. Plain HTML/CSS/vanilla
  JS on purpose. `app.js` builds a three-level drill-down picker from
  `data/theatres.json`: region buttons (GTA/Montreal/Vancouver/Everywhere
  Else, from `metro`) → area buttons (city, or province under Everywhere
  Else) → a theatre list for that area, with a breadcrumb to jump
  back up (`currentRegion`/`currentArea` state, `renderNav`/`selectTheatre`).
  The list stays open while a visitor flips through it, but a theatre
  reached any other way (a link, the search box, a saved theatre) folds it
  behind an "Other theatres in …" button (`theatreListOpen`), since up to 40
  stacked buttons push the showtimes off a phone's screen.
  A search box (`renderTheatreDropdown`/`setupTheatrePicker`) is an
  alternate way to jump straight to a theatre. `selectTheatre` leaves it
  empty, since the heading names the theatre and a name in the box had to be
  cleared before every search, and its list starts with the province of the
  theatre on show. Scotiabank Theatre Toronto is the default shown on load,
  matched by `theatreId` 7402 (not by slug, since slugs are auto-generated).
  The search box is an ARIA combobox: arrow keys move a highlight
  (`setActiveOption`, `aria-activedescendant`), typing highlights the first
  match and Enter picks the highlighted option.
  Also builds the format filter bar and renders the calendar from the
  selected theatre's data file; session chips carry `session.formats` as
  color-coded badges, narrowed by the filter bar (`selectedTags`: empty
  means every format). A "Movie" picker above it (`renderMovieSelect`,
  `selectedMovie`, the `?movie=<movieSlug>` param that movie pages link
  with) narrows the calendar to one movie, and the format chips to the ones
  that movie plays in; like `formats`, the param seeds the filter on a URL
  load. Picking another theatre in the list or search box carries both
  filters over (`currentFilters`), since visitors compare theatres for one
  movie; that theatre keeps whichever it has, and the URL is corrected once
  its showtimes load (a `loadCount` check drops showtimes that arrive after
  another theatre was picked). `renderDateBar` builds the
  sticky date strip from the days that survive the filter (so it also shows
  which days a format plays); chips scroll to `#day-<date>` cards, and a
  scroll listener keeps the active chip in step (`updateDateBar`) without
  touching the URL.
  "Today" is the date in the theatre's own time zone
  (`PROVINCE_TIME_ZONES`), not the visitor's. Sessions with a seat map
  preview it on hover, or on the first tap on touch screens (see
  `seatmap.js`).
- `seatmap.js` — the seat map preview, shared by the theatre page and movie
  pages (not the `movies/` index) and loaded before `app.js`/`movie.js`.
  `SeatMap.attach(chip, load)` opens one floating map for the whole page on
  hover or keyboard focus, or on the first tap on a touch screen, where the
  map has a "Get tickets" button and its seats are a ticket link too (people
  tapped both when they did nothing); a second tap on the time also works. `load` returns the map,
  a promise of it (the popover says "Loading" only if that takes a moment)
  or null for none. It also gives roughly when the film ends, from the
  showtime plus `runtimeMinutes` (previews not included), and sits above the
  time when it wouldn't fit below. It touches no DOM until a map is first
  shown, so tests can load it in `node:vm`. `app.js` and `movie.js` check
  that `SeatMap` exists, so a page cached from before this file was added
  just has no previews.
- `notfound.js` — the 404 page's suggestions; see "Broken addresses".
- `scripts/scrape.mjs` — see "Operating the scraper" and "Seat data" above.
- `scripts/build-site.mjs` — see "Architecture" above.
- `scripts/build-guides.mjs`, `content/*.json` — the About page and guides;
  see "Guides and sources".
- `scripts/indexnow.mjs` and the `<key>.txt` file at the repo root — see
  "Sitemap and IndexNow" above.
- `scripts/fetch-theatres.mjs` — regenerates `data/theatres.json` from
  Cineplex's theatre-list endpoint. Also assigns each theatre's `metro`
  field from a hand-maintained `METRO_CITIES` list — add a city there if a
  metro area's frontend coverage needs to expand.
- `data/theatres.json`, `data/*.json` — see "Data model" above. Generated;
  don't hand-edit.
- `.github/workflows/scrape.yml` — see "Schedule" above.
- `.github/dependabot.yml` — opens one grouped PR a month when any pinned
  GitHub Action has a new version, so actions GitHub eventually retires get
  bumped before they break the scrape or deploy.

## Testing changes

- Restore live data with `node scripts/data-snapshot.mjs restore` before
  local scraping or serving.
- Run `node --test tests/data-snapshot.test.mjs` to check snapshot
  replacement, restoration, race refusal and invalid-data refusal against
  temporary local Git remotes. The Storage checks workflow runs these in CI.
- Run `node --test tests/build-site.test.mjs` after changing `index.html`,
  `movie.js`, `seatmap.js`, `notfound.js`, `build-site.mjs`, `build-guides.mjs` or anything
  in `content/`; it builds against the real template and content, checks
  the guides (every link and #fragment resolves, citations are numbered in
  order and every confirmed statement has one, the About page's schedule
  matches `scrape.yml`, its privacy section names every third party the
  template loads, the Toronto content covers exactly the manifest's
  Toronto theatres), and runs the pure functions of `movie.js` (showtimes,
  seat-file lookup) and `seatmap.js` in a `node:vm` context (they only define
  functions when the page has no filter element, or until a map is shown, so
  there's no DOM to fake). The Site checks workflow runs it in CI. To
  preview the deployed shape, run `node scripts/build-site.mjs _site` and
  serve `_site/` at the server root (matching https://cinescan.app/). Hover
  and tap behavior isn't covered: hover a showtime on a movie page and on a
  theatre page, and with the browser's Mobile viewport check that a first
  tap previews the seats and the map's button opens tickets. The guides' tables
  and matrix are laid out for a phone too: check them at the Mobile
  viewport, where nothing should scroll sideways at 375px.
- Run `node --test tests/indexnow.test.mjs` after changing
  `scripts/indexnow.mjs`: it covers which URLs are sent, the key check, every
  way a request can fail without failing the run, and the command line. It
  also checks that the repo's own key file is there and holds its key, so a
  renamed, emptied or deleted key fails a PR instead of quietly ending the
  notifications. The Site checks workflow runs it and `build-site.test.mjs`
  together, including when a root `.txt` file (the key) changes.
- Run `node scripts/scrape.mjs` (or `SCRAPE_MODE=quick node scripts/scrape.mjs`
  for a much faster near-window-only pass) locally to regenerate `data/*.json`
  and sanity-check the output.
- Serve the repo root with any static file server (e.g. `npx serve` or
  `python -m http.server`) and open it in a browser to check the UI.
- Storage has focused regression tests; the scraper/UI have no automated
  suite. When changing scrape/write logic,
  spot-check a real theatre's `data/<slug>.json` diff (especially around
  `SCRAPE_MODE=quick`'s carry-forward behavior — deep-window days shouldn't
  disappear or duplicate across a quick run) rather than trusting it blind.
