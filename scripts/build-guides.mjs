// The About page and the guides, built by build-site.mjs at deploy time:
//
//   about/                                      who runs CineScan, where the data comes from, what it records
//   guides/                                     index of the guides
//   guides/imax-vs-ultraavx-vs-screenx-vs-4dx/  how the four formats differ
//   guides/toronto-premium-screens/             which Toronto theatres have them
//
// Facts live in content/*.json, each with the ids of the sources that back it
// (content/sources.json, each with the date it was checked). Nothing here
// states a screen, projector or sound specification on its own authority:
// a claim is either cited, read from CineScan's own showtimes (and labelled
// as such), listed as unknown, or labelled as opinion. A showtime's format tag
// is never treated as proof of what equipment is in the room.
//
// The pages are static (no scripts). Links to current showtimes use the same
// ?formats= parameter the theatre and movie pages already read. In-page links
// carry the page's path, never a bare #fragment, because every generated page
// has a <base> that would send a bare fragment to the home page.

import { readFile } from "node:fs/promises";

export const GUIDE_FORMATS = ["IMAX", "UltraAVX", "ScreenX", "4DX"];

export const GUIDE_PATHS = {
  index: "guides/",
  formats: "guides/imax-vs-ultraavx-vs-screenx-vs-4dx/",
  toronto: "guides/toronto-premium-screens/",
  about: "about/",
};

const REPO_URL = "https://github.com/ariesyous/cinescan";
const AUTHOR = { "@type": "Person", name: "ariesyous", url: "https://github.com/ariesyous" };

// When the About page's privacy section last changed. Bump it with any edit to
// that section's text.
const PRIVACY_CHANGED = "2026-12-12";

// ---------------------------------------------------------------------------
// Content: loading and checking
// ---------------------------------------------------------------------------

const isIsoDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export async function loadContent(dir = "content") {
  const read = async (name) => {
    try {
      return JSON.parse(await readFile(`${dir}/${name}`, "utf8"));
    } catch (err) {
      throw new Error(`${dir}/${name}: ${err.message}`);
    }
  };
  const [sources, formats, toronto] = await Promise.all([
    read("sources.json"),
    read("formats.json"),
    read("toronto.json"),
  ]);
  const content = { sources: sources.sources, formats, toronto };
  validateContent(content);
  return content;
}

// Fails the build if a fact has no source, a source id is unknown, or a date
// is missing, so a guide can't ship a claim nobody can trace.
export function validateContent({ sources, formats, toronto }) {
  const fail = (message) => {
    throw new Error(`content: ${message}`);
  };
  const text = (value, where) => {
    if (typeof value !== "string" || !value.trim()) fail(`${where} needs text`);
  };
  const cited = (file, where, ids) => {
    if (!Array.isArray(ids) || ids.length === 0) fail(`${where} needs at least one source`);
    for (const id of ids) {
      const source = sources[id];
      if (!source) fail(`${where} cites unknown source "${id}"`);
      if (source.accessed > file.reviewed) {
        fail(`${where}: source "${id}" was checked ${source.accessed}, after ${file.reviewed}; bump \`reviewed\``);
      }
    }
  };
  const fact = (file, where, item) => {
    if (!item || typeof item !== "object") fail(`${where} must be an object`);
    text(item.text, where);
    cited(file, where, item.sources);
  };

  if (!sources || typeof sources !== "object") fail("sources.json needs a `sources` object");
  for (const [id, source] of Object.entries(sources)) {
    for (const key of ["publisher", "title", "url"]) text(source[key], `source "${id}" ${key}`);
    if (!/^https:\/\//.test(source.url)) fail(`source "${id}" url must be https`);
    if (!isIsoDate(source.accessed)) fail(`source "${id}" needs an \`accessed\` date (YYYY-MM-DD)`);
    if (source.published !== undefined && !isIsoDate(source.published)) fail(`source "${id}" has a bad \`published\` date`);
  }

  for (const [name, file] of [["formats.json", formats], ["toronto.json", toronto]]) {
    if (!isIsoDate(file.published) || !isIsoDate(file.reviewed)) fail(`${name} needs \`published\` and \`reviewed\` dates`);
    if (file.reviewed < file.published) fail(`${name}: reviewed is before published`);
  }

  for (const tag of GUIDE_FORMATS) {
    const entry = formats.formats?.[tag];
    if (!entry) fail(`formats.json has no entry for ${tag}`);
    text(entry.get, `${tag} "get"`);
    text(entry.watch, `${tag} "watch"`);
    for (const list of ["confirmed", "limits"]) {
      if (!Array.isArray(entry[list]) || entry[list].length === 0) fail(`${tag} needs ${list}`);
      entry[list].forEach((item, i) => fact(formats, `${tag} ${list}[${i}]`, item));
    }
    if (!Array.isArray(entry.unknown) || entry.unknown.length === 0) fail(`${tag} needs an \`unknown\` list`);
    entry.unknown.forEach((item, i) => text(item, `${tag} unknown[${i}]`));
  }
  if (!Array.isArray(formats.take)) fail("formats.json needs `take`");
  for (const item of formats.take) {
    if (!GUIDE_FORMATS.includes(item.tag)) fail(`take has unknown format "${item.tag}"`);
    text(item.text, `take ${item.tag}`);
  }
  if (!Array.isArray(formats.tagRules) || formats.tagRules.length === 0) fail("formats.json needs `tagRules`");
  formats.tagRules.forEach((item, i) => text(item, `tagRules[${i}]`));
  if (!Array.isArray(formats.checklist) || formats.checklist.length === 0) fail("formats.json needs `checklist`");
  formats.checklist.forEach((item, i) => fact(formats, `checklist[${i}]`, item));
  for (const [i, example] of (formats.imaxExamples || []).entries()) {
    text(example.theatre, `imaxExamples[${i}] theatre`);
    if (typeof example.withLaser !== "boolean") fail(`imaxExamples[${i}].withLaser must be true or false`);
    cited(formats, `imaxExamples[${i}]`, [example.source]);
  }

  if (!toronto.theatres || typeof toronto.theatres !== "object") fail("toronto.json needs `theatres`");
  for (const [slug, theatre] of Object.entries(toronto.theatres)) {
    const where = `toronto theatre "${slug}"`;
    text(theatre.short, `${where} short`);
    text(theatre.address, `${where} address`);
    if (!Array.isArray(theatre.cineplex)) fail(`${where} needs a \`cineplex\` badge list`);
    cited(toronto, where, [`cineplex-theatre-${slug}`]);
    if (theatre.imax) {
      cited(toronto, `${where} imax`, [theatre.imax.source]);
      if (typeof theatre.imax.withLaser !== "boolean") fail(`${where} imax.withLaser must be true or false`);
    }
    if (theatre.cineplex.includes("IMAX") !== Boolean(theatre.imax)) {
      fail(`${where}: Cineplex lists IMAX if and only if it has an \`imax\` listing from IMAX`);
    }
  }
  for (const [key, item] of Object.entries(toronto.facts || {})) fact(toronto, `toronto fact "${key}"`, item);
  if (!Array.isArray(toronto.unknown) || toronto.unknown.length === 0) fail("toronto.json needs an `unknown` list");
  toronto.unknown.forEach((item, i) => text(item, `toronto unknown[${i}]`));
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ["a", "b", "c"] -> "a, b and c"
const listJoin = (items, word = "and") =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`;

const longDate = (iso) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-CA", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

const updatedLabel = (iso) =>
  `${new Date(iso).toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" })} ET`;

const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);

// Numbers sources in the order a page first cites them, so the list at the end
// of the page matches the [1], [2] markers in its text.
function makeCiter(sources, pagePath, escapeHtml) {
  const order = [];
  const number = (id) => {
    let index = order.indexOf(id);
    if (index < 0) index = order.push(id) - 1;
    return index + 1;
  };
  return {
    cite(ids) {
      const links = ids.map(
        (id) => `<a href="${pagePath}#src-${escapeHtml(id)}" aria-label="Source ${number(id)}">${number(id)}</a>`
      );
      return `<sup class="cite">[${links.join(", ")}]</sup>`;
    },
    cited: () => order.map((id) => ({ id, ...sources[id] })),
    list() {
      const items = order.map((id) => {
        const s = sources[id];
        const published = s.published ? `published ${longDate(s.published)}, ` : "";
        return (
          `      <li id="src-${escapeHtml(id)}">${escapeHtml(s.publisher)}: ` +
          `<a href="${escapeHtml(s.url)}" rel="noopener">${escapeHtml(s.title)}</a> ` +
          `<span class="source-date">(${published}checked ${longDate(s.accessed)})</span></li>`
        );
      });
      return `<ol class="sources">\n${items.join("\n")}\n    </ol>`;
    },
  };
}

// Sessions today or later at one theatre, by format tag: how many, which
// movies, and how many also carry each other tag. Read only from the
// showtimes; says nothing about equipment.
function tagStats(data, today, movieSlug) {
  const tags = new Map();
  for (const day of data?.days ?? []) {
    if (day.date < today) continue;
    for (const movie of day.movies) {
      const slug = movieSlug(movie.title);
      for (const session of movie.sessions) {
        for (const tag of session.formats) {
          let entry = tags.get(tag);
          if (!entry) {
            entry = { sessions: 0, movies: new Map(), also: new Map() };
            tags.set(tag, entry);
          }
          entry.sessions++;
          entry.movies.set(slug, movie.title);
          for (const other of session.formats) if (other !== tag) bump(entry.also, other);
        }
      }
    }
  }
  return tags;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

// Returns [{ path, html }] for build-site.mjs to write and list in the
// sitemap. `kit` is the helper set that file already has.
export function buildGuidePages(kit, { template, content, theatres, dataBySlug, today }) {
  const { SITE_URL, escapeHtml: h, staticPage, movieSlug, tagSlug, theatrePath } = kit;
  const bySlug = new Map(theatres.map((t) => [t.slug, t]));
  const stats = new Map(theatres.map((t) => [t.slug, tagStats(dataBySlug.get(t.slug), today, movieSlug)]));

  const badge = (tag) => `<span class="format-badge tag-${tagSlug(tag)}">${h(tag)}</span>`;
  const formatsParam = (tag) => `?formats=${encodeURIComponent(tag)}`;
  // The Toronto guide has a section for a format only where one of its theatres lists it.
  const torontoHas = (tag) =>
    Object.entries(content.toronto.theatres).some(([slug, info]) => bySlug.has(slug) && info.cineplex.includes(tag));
  const latest = (slugs) =>
    slugs.map((slug) => dataBySlug.get(slug)?.updatedAt).filter(Boolean).sort().at(-1) || "";

  const liveNote = (updated) =>
    updated
      ? `<p class="live-updated">Updated <time datetime="${h(updated)}">${h(updatedLabel(updated))}</time></p>`
      : "";

  const evidence = (kind, label, note = "") =>
    `<h3 class="evidence evidence-${kind}">${label}${note ? ` <span class="evidence-note">${note}</span>` : ""}</h3>`;

  const takeBlock = (text) =>
    `<div class="take"><p class="evidence evidence-take">Our take <span class="evidence-note">opinion, not a sourced fact</span></p><p>${h(text)}</p></div>`;

  // The last entry is the page itself, shown as text rather than a link.
  const crumbs = (trail) =>
    [
      `<nav class="crumbs" aria-label="Breadcrumb">`,
      `      <a href="./">CineScan</a>`,
      ...trail.flatMap(([name, href], i) => [
        `      <span class="crumb-sep" aria-hidden="true">›</span>`,
        i === trail.length - 1
          ? `      <span aria-current="page">${h(name)}</span>`
          : `      <a href="${href}">${h(name)}</a>`,
      ]),
      `    </nav>`,
    ].join("\n");

  const breadcrumbLd = (trail) => ({
    "@type": "BreadcrumbList",
    itemListElement: [["CineScan", ""], ...trail].map(([name, href], i) => ({
      "@type": "ListItem",
      position: i + 1,
      name,
      item: SITE_URL + href,
    })),
  });

  const articleLd = ({ title, description, url, file, citer, trail }) => ({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        headline: title,
        description,
        url,
        mainEntityOfPage: url,
        inLanguage: "en-CA",
        datePublished: file.published,
        dateModified: file.reviewed,
        author: AUTHOR,
        isPartOf: { "@type": "WebSite", name: "CineScan", url: SITE_URL },
        citation: citer.cited().map((s) => ({
          "@type": "CreativeWork",
          name: s.title,
          url: s.url,
          ...(s.published ? { datePublished: s.published } : {}),
          publisher: { "@type": "Organization", name: s.publisher },
        })),
      },
      breadcrumbLd(trail),
    ],
  });

  const metaLine = (file, citer) =>
    `<p class="guide-meta">Last reviewed <time datetime="${h(file.reviewed)}">${h(longDate(file.reviewed))}</time> · ${plural(citer.cited().length, "source")} · <a href="${GUIDE_PATHS.about}#how-the-guides-are-written">How to read the labels</a> · <a href="${GUIDE_PATHS.about}#report-an-error">Report an error</a></p>`;

  // Showtimes across Canada, per format.
  const national = new Map();
  for (const tag of GUIDE_FORMATS) {
    const entry = { theatres: [], provinces: new Set(), movies: new Map() };
    for (const theatre of theatres) {
      const tagged = stats.get(theatre.slug)?.get(tag);
      if (!tagged) continue;
      entry.theatres.push(theatre);
      if (theatre.province) entry.provinces.add(theatre.province);
      for (const [slug, title] of tagged.movies) entry.movies.set(slug, title);
    }
    national.set(tag, entry);
  }

  // -------------------------------------------------------------------------
  // Guide: IMAX vs UltraAVX vs ScreenX vs 4DX
  // -------------------------------------------------------------------------

  function formatsGuide() {
    const f = content.formats;
    const pagePath = GUIDE_PATHS.formats;
    const url = SITE_URL + pagePath;
    const citer = makeCiter(content.sources, pagePath, h);
    const { cite } = citer;
    const anchor = (id) => `${pagePath}#${id}`;
    const title = "IMAX vs UltraAVX vs ScreenX vs 4DX at Cineplex | CineScan";
    const description =
      "How Cineplex’s IMAX, UltraAVX, ScreenX and 4DX differ, what each does and doesn’t promise, and what a showtime’s format tag can’t tell you. Sourced and dated.";
    const heading = "IMAX vs UltraAVX vs ScreenX vs 4DX at Cineplex";
    const trail = [["Guides", GUIDE_PATHS.index], [heading, pagePath]];

    const factList = (items) =>
      `<ul class="facts">\n${items.map((item) => `        <li>${h(item.text)}${cite(item.sources)}</li>`).join("\n")}\n      </ul>`;
    const plainList = (items) =>
      `<ul class="facts">\n${items.map((item) => `        <li>${h(item)}</li>`).join("\n")}\n      </ul>`;

    const glanceRows = GUIDE_FORMATS.map((tag) => {
      const entry = f.formats[tag];
      return [
        `          <tr>`,
        `            <th scope="row"><a href="${anchor(tagSlug(tag))}">${badge(tag)}</a></th>`,
        `            <td data-label="What you get">${h(entry.get)}</td>`,
        `            <td data-label="Watch out for">${h(entry.watch)}</td>`,
        `          </tr>`,
      ].join("\n");
    });

    // One section per format, built in reading order so source numbers rise
    // down the page.
    const formatSections = GUIDE_FORMATS.map((tag) => {
      const entry = f.formats[tag];
      const nat = national.get(tag);
      const take = f.take.find((item) => item.tag === tag);
      const liveText =
        nat.theatres.length === 0
          ? `No ${h(tag)} showtimes are listed right now.`
          : `${h(tag)} showtimes are listed at <strong>${plural(nat.theatres.length, "theatre")}</strong> in <strong>${plural(nat.provinces.size, "province")}</strong>, for <strong>${plural(nat.movies.size, "film")}</strong>.`;
      return [
        `    <section id="${tagSlug(tag)}">`,
        `      <h2 class="format-heading tag-${tagSlug(tag)}">${h(tag)}</h2>`,
        `      ${evidence("confirmed", "Confirmed", "numbered sources below")}`,
        `      ${factList(entry.confirmed)}`,
        `      ${evidence("limits", "Limits to know")}`,
        `      ${factList(entry.limits)}`,
        `      ${evidence("unknown", "Not published", "we looked and found nothing")}`,
        `      ${plainList(entry.unknown)}`,
        take ? `      ${takeBlock(take.text)}` : "",
        `      <div class="live">`,
        `        ${evidence("observed", "In CineScan’s showtimes now")}`,
        `        <p>${liveText} <a href="movies/${formatsParam(tag)}">Movies playing in ${h(tag)}</a>${torontoHas(tag) ? ` · <a href="${GUIDE_PATHS.toronto}#${tagSlug(tag)}">${h(tag)} in Toronto</a>` : ""}</p>`,
        `        ${liveNote(latest(nat.theatres.map((theatre) => theatre.slug)))}`,
        `      </div>`,
        `    </section>`,
      ]
        .filter(Boolean)
        .join("\n");
    });

    // Does IMAX's own listing line up with Cineplex's tags? The paragraph that
    // introduces the labels is cited before the table so numbers stay in order.
    const definitionsCite = cite(["cineplex-tag-definitions"]);
    const examples = (f.imaxExamples || [])
      .map((example) => ({ ...example, theatre: bySlug.get(example.theatre) }))
      .filter((example) => example.theatre)
      .map((example) => {
        const imax = stats.get(example.theatre.slug)?.get("IMAX");
        return { ...example, total: imax?.sessions || 0, laser: imax?.also.get("Laser Projection") || 0 };
      });
    const exampleRows = examples.map(
      (example) =>
        [
          `          <tr>`,
          `            <th scope="row"><a href="${theatrePath(example.theatre)}${formatsParam("IMAX")}">${h(example.theatre.name)}</a></th>`,
          `            <td data-label="IMAX’s own listing">${example.withLaser ? "IMAX with Laser" : "Doesn’t say which system"}${cite([example.source])}</td>`,
          `            <td data-label="IMAX showtimes now">${example.total}</td>`,
          `            <td data-label="Tagged Laser Projection">${example.laser}</td>`,
          `          </tr>`,
        ].join("\n")
    );
    // Only claimed when the live numbers show it.
    const partlyTagged = examples.filter((e) => e.withLaser && e.total > 0 && e.laser < e.total);
    const untagged = partlyTagged.filter((e) => e.laser === 0);
    const tagVerdict = partlyTagged.length
      ? `Not every IMAX showtime at a theatre IMAX lists with laser carries the tag${untagged.length ? ` (at ${listJoin(untagged.map((e) => e.theatre.name))}, none do)` : ""}. So the tag can’t tell you which IMAX showings use IMAX with Laser, and a missing tag doesn’t show that a room lacks it.`
      : "";
    const tagsSection = [
      `    <section id="reading-tags">`,
      `      <h2>What a format tag does and doesn’t tell you</h2>`,
      `      <p>CineScan shows Cineplex’s own format labels exactly as Cineplex publishes them. A showtime tagged “IMAX” is one Cineplex sells as IMAX, and nothing more can be read from the tag.</p>`,
      `      <p>Cineplex’s descriptions of its labels are short marketing summaries: “IMAX”, “IMAX HFR” and “IMAX 3D HFR” share one description on its own pages.${definitionsCite}</p>`,
      ...(exampleRows.length
        ? [
            `      <p>The clearest case is laser projection. IMAX’s own listings name “IMAX with Laser” for some Cineplex theatres. Here is how many of each theatre’s IMAX showtimes carry Cineplex’s “Laser Projection” tag:</p>`,
            `      <div class="table-wrap">`,
            `        <table class="data-table stack">`,
            `          <caption class="sr-only">IMAX’s own listing compared with Cineplex’s showtime tags, by theatre</caption>`,
            `          <thead><tr><th scope="col">Theatre</th><th scope="col">IMAX’s own listing</th><th scope="col">IMAX showtimes now</th><th scope="col">Tagged Laser Projection</th></tr></thead>`,
            `          <tbody>`,
            ...exampleRows,
            `          </tbody>`,
            `        </table>`,
            `      </div>`,
            `      ${liveNote(latest(examples.map((e) => e.theatre.slug)))}`,
            ...(tagVerdict ? [`      <p>${h(tagVerdict)}</p>`] : []),
          ]
        : []),
      `      <h3>So CineScan follows three rules</h3>`,
      `      <ol class="facts">`,
      ...f.tagRules.map((rule) => `        <li>${h(rule)}</li>`),
      `      </ol>`,
      `    </section>`,
    ].join("\n");

    const checkSection = [
      `    <section id="before-you-go">`,
      `      <h2>Before you book</h2>`,
      `      <ol class="facts">`,
      ...f.checklist.map((item) => `        <li>${h(item.text)}${cite(item.sources)}</li>`),
      `        <li>Use CineScan’s format filter to find the showtimes, then hover or tap a time to preview its seat map.</li>`,
      `      </ol>`,
      `      <p>In Toronto? <a href="${GUIDE_PATHS.toronto}">See which theatres have each format</a>.</p>`,
      `    </section>`,
    ].join("\n");

    const main = [
      `<main class="guide">`,
      `    ${crumbs(trail)}`,
      `    @@META@@`,
      `    <nav class="toc" aria-label="On this page">`,
      `      <a href="${anchor("at-a-glance")}">At a glance</a>`,
      ...GUIDE_FORMATS.map((tag) => `      <a href="${anchor(tagSlug(tag))}">${h(tag)}</a>`),
      `      <a href="${anchor("reading-tags")}">Format tags</a>`,
      `      <a href="${anchor("before-you-go")}">Before you book</a>`,
      `      <a href="${anchor("sources")}">Sources</a>`,
      `    </nav>`,
      `    <section id="at-a-glance">`,
      `      <h2>At a glance</h2>`,
      `      <div class="table-wrap">`,
      `        <table class="data-table stack compare">`,
      `          <caption class="sr-only">IMAX, UltraAVX, ScreenX and 4DX compared</caption>`,
      `          <thead><tr><th scope="col">Format</th><th scope="col">What you get</th><th scope="col">Watch out for</th></tr></thead>`,
      `          <tbody>`,
      ...glanceRows,
      `          </tbody>`,
      `        </table>`,
      `      </div>`,
      `      <p class="legend">Each format is covered below, with four kinds of statement kept apart: <span class="evidence-inline evidence-confirmed">Confirmed</span> from a source we link, <span class="evidence-inline evidence-observed">In CineScan’s showtimes</span> read from Cineplex’s listings, <span class="evidence-inline evidence-unknown">Not published</span> where we found nothing, and <span class="evidence-inline evidence-take">Our take</span>, which is opinion.</p>`,
      `    </section>`,
      ...formatSections,
      tagsSection,
      checkSection,
      `    <section id="sources">`,
      `      <h2>Sources</h2>`,
      `      <p>Everything marked confirmed comes from these pages. Dates show when we last checked each one.</p>`,
      `      @@SOURCES@@`,
      `    </section>`,
      `  </main>`,
    ].join("\n");

    return {
      path: pagePath,
      heading,
      reviewed: f.reviewed,
      html: staticPage(template, {
        title,
        description,
        url,
        baseHref: "../../",
        structuredData: articleLd({ title, description, url, file: f, citer, trail }),
        heading,
        intro: `    <p class="guide-lede">What each label promises, where it falls short, and what a showtime’s format tag can’t tell you. Every fact names its source and the date we checked it.</p>`,
        main: main.replace("@@SOURCES@@", () => citer.list()).replace("@@META@@", () => metaLine(f, citer)),
        scripts: [],
      }),
      sourceCount: citer.cited().length,
    };
  }

  // -------------------------------------------------------------------------
  // Guide: premium screens in Toronto
  // -------------------------------------------------------------------------

  function torontoGuide() {
    const t = content.toronto;
    const pagePath = GUIDE_PATHS.toronto;
    const url = SITE_URL + pagePath;
    const citer = makeCiter(content.sources, pagePath, h);
    const { cite } = citer;

    // The content's theatres that are in this build's manifest. A missing one
    // is skipped here; the tests check the real manifest against the content.
    const rows = Object.entries(t.theatres)
      .map(([slug, info]) => ({ slug, info, theatre: bySlug.get(slug) }))
      .filter((row) => row.theatre)
      .map((row) => ({
        ...row,
        listed: GUIDE_FORMATS.filter((tag) => row.info.cineplex.includes(tag)),
        tags: stats.get(row.slug),
      }))
      .sort((a, b) => b.listed.length - a.listed.length || a.info.short.localeCompare(b.info.short));
    const having = (tag) => rows.filter((row) => row.listed.includes(tag));
    const pageCite = (row) => cite([`cineplex-theatre-${row.slug}`]);

    const heading = "Premium screens at Cineplex theatres in Toronto";
    const title = "Premium Screens at Toronto Cineplex Theatres | CineScan";
    const description = rows.length
      ? `Which of Toronto’s ${rows.length} Cineplex theatres have ${listJoin(
          GUIDE_FORMATS.map((tag) => `${tag} (${having(tag).length})`),
          "or"
        )}, checked against Cineplex’s and IMAX’s own pages.`
      : "Which Toronto Cineplex theatres have IMAX, UltraAVX, ScreenX or 4DX, checked against Cineplex’s and IMAX’s own pages.";
    const trail = [["Guides", GUIDE_PATHS.index], ["Premium screens in Toronto", pagePath]];

    // What CineScan sees in showtimes for one theatre and format.
    const seen = (row, tag) => row.tags?.get(tag);
    const theatreHref = (row, tag) => `${theatrePath(row.theatre)}${tag ? formatsParam(tag) : ""}`;

    // --- At a glance: the matrix ---
    const cell = (row, tag) => {
      const listed = row.listed.includes(tag);
      const entry = seen(row, tag);
      const where = `${tag} at ${row.theatre.name}`;
      if (listed && entry) {
        const films = plural(entry.movies.size, "film");
        return `<td class="yes"><a href="${theatreHref(row, tag)}" aria-label="${h(where)}: listed by Cineplex, ${films}"><span class="mark" aria-hidden="true">✓</span><span class="cell-note">${films}</span></a></td>`;
      }
      if (listed) {
        return `<td class="yes"><span class="mark" aria-hidden="true">✓</span><span class="sr-only">Listed by Cineplex. </span><span class="cell-note">none now</span></td>`;
      }
      if (entry) {
        return `<td class="odd"><a href="${theatreHref(row, tag)}" aria-label="${h(where)}: not on Cineplex’s page, but in showtimes"><span class="mark" aria-hidden="true">?</span><span class="cell-note">showtimes only</span></a></td>`;
      }
      return `<td class="no"><span class="mark" aria-hidden="true">–</span><span class="sr-only">Not listed</span></td>`;
    };
    const matrixRows = rows.map(
      (row) =>
        `          <tr><th scope="row"><a href="${theatrePath(row.theatre)}">${h(row.info.short)}</a>${pageCite(row)}<span class="row-address">${h(row.info.address)}</span></th>${GUIDE_FORMATS.map((tag) => cell(row, tag)).join("")}</tr>`
    );

    // --- Per-format sections ---
    // Confirmed facts and showtime counts are kept apart: the list under
    // "Confirmed" says only what the pages cited there say, and the numbers
    // from CineScan's showtimes sit in the panel below it.
    const confirmedList = (items) =>
      [`      <ul class="facts">`, ...items.map(([row, text, ids]) => `        <li>${h(row.theatre.name)}: ${text}${cite(ids)}</li>`), `      </ul>`].join("\n");

    const titlesList = (entries, tag) => {
      const movies = new Map();
      for (const entry of entries) for (const [slug, movieTitle] of entry.movies) movies.set(slug, movieTitle);
      const sorted = [...movies].sort((a, b) => a[1].localeCompare(b[1]));
      const shown = sorted.slice(0, 12);
      const links = shown.map(
        ([slug, movieTitle]) => `<a href="movies/${slug}/${formatsParam(tag)}">${h(movieTitle)}</a>`
      );
      return links.length
        ? `${links.join(", ")}${sorted.length > shown.length ? ` and ${sorted.length - shown.length} more` : ""}`
        : "";
    };

    // extras: [[column label, tag counted among this format's showtimes]]
    const liveBlock = (list, tag, extras = []) => {
      const entries = list.map((row) => seen(row, tag)).filter(Boolean);
      const titles = titlesList(entries, tag);
      const head = ["Theatre", "Films", "Showtimes", ...extras.map(([label]) => label)];
      const body = list.map((row) => {
        const entry = seen(row, tag);
        const cells = [
          entry ? entry.movies.size : 0,
          entry ? entry.sessions : 0,
          ...extras.map(([, other]) => entry?.also.get(other) || 0),
        ];
        return `            <tr><th scope="row"><a href="${theatreHref(row, tag)}">${h(row.info.short)}</a></th>${cells.map((n) => `<td>${n}</td>`).join("")}</tr>`;
      });
      return [
        `      <div class="live">`,
        `        ${evidence("observed", "In CineScan’s showtimes now")}`,
        `        <div class="table-wrap">`,
        `          <table class="data-table numbers">`,
        `            <caption class="sr-only">${h(tag)} showtimes from today at Toronto theatres</caption>`,
        `            <thead><tr>${head.map((label) => `<th scope="col">${h(label)}</th>`).join("")}</tr></thead>`,
        `            <tbody>`,
        ...body,
        `            </tbody>`,
        `          </table>`,
        `        </div>`,
        titles
          ? `        <p>Playing in ${h(tag)} at these theatres from today: ${titles}.</p>`
          : `        <p>No ${h(tag)} showtimes are listed at these theatres right now.</p>`,
        `        ${liveNote(latest(list.map((row) => row.slug)))}`,
        `      </div>`,
      ].join("\n");
    };

    const sectionHead = (tag, note) => [
      `      <h2 class="format-heading tag-${tagSlug(tag)}">${h(tag)} in Toronto</h2>`,
      `      ${evidence("confirmed", "Confirmed", note)}`,
    ];

    // IMAX, with the 70mm note.
    const imaxRows = having("IMAX");
    const laserRows = imaxRows.filter((row) => row.info.imax.withLaser);
    const otherImax = imaxRows.length - laserRows.length;
    const imaxSummary = laserRows.length
      ? `Of these ${imaxRows.length}, IMAX lists only ${listJoin(laserRows.map((row) => row.info.short))} as “IMAX with Laser”.${otherImax ? ` For the other ${otherImax} its listing doesn’t say which system, which isn’t the same as saying there is no laser system.` : ""}`
      : `IMAX’s listings for these ${imaxRows.length} don’t say which system they use.`;
    const imaxTake = laserRows.length
      ? `If IMAX with Laser is what you’re after, start with ${listJoin(laserRows.map((row) => row.info.short), "or")}. For the others, check IMAX’s listing for the theatre before you book.`
      : "";
    const seventyMm = () => {
      const places = theatres
        .filter((theatre) => theatre.metro === "GTA")
        .map((theatre) => ({ theatre, tags: stats.get(theatre.slug) }))
        .filter(({ tags }) => tags?.has("70mm"));
      if (!places.length) {
        return `<p class="obs-line">CineScan lists no 70mm showtimes in the GTA right now.</p>`;
      }
      const items = places.map(({ theatre, tags }) => {
        const mm = tags.get("70mm");
        const withImax = mm.also.get("IMAX") || 0;
        const label =
          withImax === 0 ? "70mm tag only" : withImax === mm.sessions ? "IMAX and 70mm tags" : "70mm tag, some also tagged IMAX";
        const films = [...mm.movies]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([slug, movieTitle]) => `<a href="movies/${slug}/${formatsParam("70mm")}">${h(movieTitle)}</a>`);
        return `<li><a href="${theatrePath(theatre)}${formatsParam("70mm")}">${h(theatre.name)}</a> <span class="obs">${label}:</span> ${films.join(", ")}</li>`;
      });
      return `<p class="obs-line">CineScan lists 70mm showtimes from today at these GTA theatres:</p>\n        <ul class="facts">\n          ${items.join("\n          ")}\n        </ul>`;
    };
    const imaxSection = imaxRows.length
      ? [
          `    <section id="imax">`,
          ...sectionHead("IMAX", "Cineplex’s page and IMAX’s own listing for each theatre"),
          confirmedList(
            imaxRows.map((row) => [
              row,
              row.info.imax.withLaser ? "IMAX with Laser" : "IMAX; IMAX’s listing doesn’t say which system",
              [`cineplex-theatre-${row.slug}`, row.info.imax.source],
            ])
          ),
          `      <p>${h(imaxSummary)}</p>`,
          imaxTake ? `      ${takeBlock(imaxTake)}` : "",
          liveBlock(imaxRows, "IMAX", [["Tagged Laser Projection", "Laser Projection"]]),
          `      <h3>70mm film</h3>`,
          `      <p>${h(t.facts.dune70mm.text)}${cite(t.facts.dune70mm.sources)}</p>`,
          `      <div class="live">`,
          `        ${evidence("observed", "In CineScan’s showtimes now")}`,
          `        ${seventyMm()}`,
          `      </div>`,
          `    </section>`,
        ]
          .filter(Boolean)
          .join("\n")
      : "";

    // UltraAVX, with how many showtimes carry the Atmos and laser tags.
    const ultra = having("UltraAVX");
    const atmos = ultra.filter((row) => row.info.cineplex.includes("Dolby Atmos"));
    const laserBadged = rows.filter((row) => row.info.cineplex.includes("Laser Projection"));
    const ultraSection = ultra.length
      ? [
          `    <section id="ultraavx">`,
          ...sectionHead("UltraAVX", "Cineplex’s page for each theatre"),
          confirmedList(
            ultra.map((row) => [
              row,
              row.info.cineplex.includes("Dolby Atmos")
                ? "UltraAVX; Dolby Atmos listed"
                : "UltraAVX; Dolby Atmos not listed",
              [`cineplex-theatre-${row.slug}`],
            ])
          ),
          `      <p>Cineplex’s pages list Dolby Atmos at ${atmos.length} of these ${ultra.length} theatres. ${laserBadged.length ? `They list laser projection at ${laserBadged.length} of the ${rows.length} Toronto theatres.` : `None of the ${rows.length} Toronto theatre pages lists laser projection.`}</p>`,
          liveBlock(ultra, "UltraAVX", [
            ["Tagged Dolby Atmos", "Dolby Atmos"],
            ["Tagged Laser Projection", "Laser Projection"],
          ]),
          `      <p class="legend">The two “tagged” columns count UltraAVX showtimes that also carry that tag. Where a tag is on only some of a theatre’s showtimes, look at the showtime’s own tags rather than assuming.</p>`,
          `    </section>`,
        ].join("\n")
      : "";

    // ScreenX and 4DX.
    const simpleSection = (tag, afterList) => {
      const list = having(tag);
      if (!list.length) return "";
      return [
        `    <section id="${tagSlug(tag)}">`,
        ...sectionHead(tag, "Cineplex’s page for each theatre"),
        confirmedList(list.map((row) => [row, tag, [`cineplex-theatre-${row.slug}`]])),
        afterList(),
        liveBlock(list, tag),
        `    </section>`,
      ]
        .filter(Boolean)
        .join("\n");
    };
    const screenxSection = simpleSection(
      "ScreenX",
      () => `      <p>What ScreenX does and where it falls short is in <a href="${GUIDE_PATHS.formats}#screenx">the format guide</a>.</p>`
    );
    const fourDxSection = simpleSection(
      "4DX",
      () => `      <p>${h(t.facts.firstFourDx.text)}${cite(t.facts.firstFourDx.sources)} Read <a href="${GUIDE_PATHS.formats}#4dx">Cineplex’s cautions for 4DX</a> before you book.</p>`
    );

    const withNone = rows.filter((row) => row.listed.length === 0);
    const noneNote = withNone.length
      ? `      <p>${h(listJoin(withNone.map((row) => row.info.short)))} ${withNone.length === 1 ? "lists" : "list"} none of the four on Cineplex’s pages.</p>`
      : "";
    const unknownSection = [
      `    <section id="not-published">`,
      `      <h2>What we can’t tell you</h2>`,
      `      ${evidence("unknown", "Not published", "we looked and found nothing")}`,
      `      <ul class="facts">`,
      ...t.unknown.map((item) => `        <li>${h(item)}</li>`),
      `      </ul>`,
      `      <p>The <a href="${GUIDE_PATHS.formats}#reading-tags">format guide</a> explains why a showtime’s tag can’t fill these gaps.</p>`,
      `    </section>`,
    ].join("\n");

    const scopeNote = `This guide covers the ${rows.length} Cineplex theatres whose city is Toronto in CineScan’s list. The rest of the GTA (Mississauga, Vaughan, Markham and others) isn’t included; use the region picker on the <a href="./">home page</a> for those.`;
    const glance = rows.length
      ? [
          `      <div class="table-wrap">`,
          `        <table class="data-table matrix">`,
          `          <caption class="sr-only">Premium formats at Toronto Cineplex theatres</caption>`,
          `          <thead><tr><th scope="col">Theatre</th>${GUIDE_FORMATS.map((tag) => `<th scope="col">${badge(tag)}</th>`).join("")}</tr></thead>`,
          `          <tbody>`,
          ...matrixRows,
          `          </tbody>`,
          `        </table>`,
          `      </div>`,
          `      <p class="legend"><span class="mark">✓</span> Cineplex’s own page for that theatre lists the format. The small text is what CineScan sees in showtimes from today: how many films, or “none now” if the format is listed but nothing is scheduled. <span class="mark">?</span> means showtimes include a format the theatre’s page doesn’t list, so this guide needs another look.</p>`,
          noneNote,
        ]
          .filter(Boolean)
          .join("\n")
      : `      <p>None of this guide’s theatres are in this build.</p>`;

    const main = [
      `<main class="guide">`,
      `    ${crumbs(trail)}`,
      `    @@META@@`,
      `    <section id="at-a-glance">`,
      `      <h2>At a glance</h2>`,
      glance,
      `      <p>${scopeNote}</p>`,
      `      <p class="legend">Facts cite their source by number. Panels headed <span class="evidence-inline evidence-observed">In CineScan’s showtimes</span> are read from Cineplex’s listings and change as they do.</p>`,
      `    </section>`,
      imaxSection,
      ultraSection,
      screenxSection,
      fourDxSection,
      unknownSection,
      `    <section id="sources">`,
      `      <h2>Sources</h2>`,
      `      <p>Everything marked confirmed comes from these pages. Dates show when we last checked each one.</p>`,
      `      @@SOURCES@@`,
      `    </section>`,
      `  </main>`,
    ]
      .filter(Boolean)
      .join("\n");

    const intro = rows.length
      ? `    <p class="guide-lede">Cineplex’s own pages list IMAX at ${having("IMAX").length} of Toronto’s ${rows.length} theatres, UltraAVX at ${having("UltraAVX").length}, ScreenX at ${having("ScreenX").length} and 4DX at ${having("4DX").length}. Here is which ones, what IMAX says about its own screens, and what’s playing in each format now.</p>`
      : `    <p class="guide-lede">Which Toronto Cineplex theatres have IMAX, UltraAVX, ScreenX or 4DX.</p>`;

    return {
      path: pagePath,
      heading,
      reviewed: t.reviewed,
      html: staticPage(template, {
        title,
        description,
        url,
        baseHref: "../../",
        structuredData: articleLd({ title, description, url, file: t, citer, trail }),
        heading,
        intro,
        main: main.replace("@@SOURCES@@", () => citer.list()).replace("@@META@@", () => metaLine(t, citer)),
        scripts: [],
      }),
      sourceCount: citer.cited().length,
    };
  }

  // -------------------------------------------------------------------------
  // Guides index
  // -------------------------------------------------------------------------

  function guidesIndex(guides) {
    const url = SITE_URL + GUIDE_PATHS.index;
    const title = "Cineplex Format Guides: IMAX, UltraAVX, ScreenX, 4DX | CineScan";
    const description =
      "Sourced guides to Cineplex’s premium formats: how IMAX, UltraAVX, ScreenX and 4DX differ, and which Toronto theatres have them.";
    const trail = [["Guides", GUIDE_PATHS.index]];
    const cards = guides.map(
      (guide) =>
        `      <li class="guide-card"><h2><a href="${guide.path}">${h(guide.heading)}</a></h2><p>${h(guide.summary)}</p><p class="guide-card-meta">Last reviewed ${h(longDate(guide.reviewed))} · ${plural(guide.sourceCount, "source")}</p></li>`
    );
    const main = [
      `<main class="guide">`,
      `    ${crumbs(trail)}`,
      `    <p>These guides help you choose a screening, not just find one. Each fact names the page it came from and the date we checked it, and CineScan’s own opinion is labelled as opinion. <a href="${GUIDE_PATHS.about}#how-the-guides-are-written">How to read the labels</a>.</p>`,
      `    <ul class="guide-cards">`,
      ...cards,
      `    </ul>`,
      `    <p>Looking for showtimes instead? <a href="movies/">Browse movies by format</a>, or <a href="${GUIDE_PATHS.about}">read how CineScan gets its data</a>.</p>`,
      `  </main>`,
    ].join("\n");
    return {
      path: GUIDE_PATHS.index,
      html: staticPage(template, {
        title,
        description,
        url,
        baseHref: "../",
        structuredData: {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "CollectionPage",
              name: title,
              url,
              description,
              isPartOf: { "@type": "WebSite", name: "CineScan", url: SITE_URL },
              hasPart: guides.map((guide) => ({ "@type": "Article", name: guide.heading, url: SITE_URL + guide.path })),
            },
            breadcrumbLd(trail),
          ],
        },
        heading: "CineScan guides",
        intro: `    <p class="guide-lede">Practical, sourced guides to Cineplex’s premium formats.</p>`,
        main,
        scripts: [],
      }),
    };
  }

  // -------------------------------------------------------------------------
  // About
  // -------------------------------------------------------------------------

  function aboutPage() {
    const url = SITE_URL + GUIDE_PATHS.about;
    const title = "About CineScan: Who Runs It and Where the Data Comes From";
    const description =
      "An independent, fan-made Cineplex showtimes site. Who runs CineScan, where its data comes from, how often it updates, its limits, and how to report an error.";
    const trail = [["About", GUIDE_PATHS.about]];
    const main = [
      `<main class="guide about">`,
      `    ${crumbs(trail)}`,
      `    <section id="what-it-is">`,
      `      <h2>What CineScan is</h2>`,
      `      <p>CineScan lists showtimes at every Cineplex theatre in Canada and lets you filter them by format: IMAX, UltraAVX, ScreenX, 4DX, VIP, D-BOX and more. For sessions that can be reserved online it also previews the seat map. <a href="./">Pick a theatre</a> or <a href="movies/">browse movies</a> to start.</p>`,
      `    </section>`,
      `    <section id="who">`,
      `      <h2>Who maintains it</h2>`,
      `      <p>CineScan is maintained by <a href="${h(AUTHOR.url)}" rel="noopener">${h(AUTHOR.name)}</a> on GitHub. The code and its history are public at <a href="${REPO_URL}" rel="noopener">github.com/ariesyous/cinescan</a>.</p>`,
      `      <p>It is an independent, fan-made project. It isn’t affiliated with, endorsed by or sponsored by Cineplex, IMAX, CJ 4DPLEX or Dolby. Those names belong to their owners and appear here only to say how a showtime is labelled.</p>`,
      `    </section>`,
      `    <section id="data-source">`,
      `      <h2>Where the data comes from</h2>`,
      `      <p>Showtimes, format labels, ticket links and seat availability all come from Cineplex’s own website. Cineplex doesn’t publish a documented, public feed for them, so CineScan reads the same data Cineplex’s showtime pages load. That makes CineScan unofficial: it isn’t a Cineplex product, and it can be wrong, late or broken if Cineplex changes something.</p>`,
      `      <p>Ticket links go to Cineplex. CineScan doesn’t sell tickets or show prices.</p>`,
      `      <p>The <a href="${GUIDE_PATHS.index}">guides</a> also use Cineplex’s, IMAX’s and CJ 4DPLEX’s own published pages. Each fact in them names its source and the date we checked it.</p>`,
      `    </section>`,
      `    <section id="refresh">`,
      `      <h2>How often it updates</h2>`,
      `      <p>The next two weeks of showtimes are refreshed 12 times a day: at about 8 am, every hour from 1 pm to 10 pm, and at about 1 am, Eastern Time. The schedule is fixed in UTC, so those times move by an hour when daylight saving starts or ends, and GitHub, which runs it, can start a run late.</p>`,
      `      <p>Once a week, on Thursday afternoons, a longer scan looks further ahead: about a month for regular and laser-projection showtimes, and about six months for IMAX and UltraAVX at theatres that have them. That is how advance sales for big releases show up early.</p>`,
      `      <p>Every theatre page shows when its showtimes were last updated. If a theatre’s refresh fails entirely, its previous showtimes stay up and that time doesn’t change, so check it if something looks off.</p>`,
      `    </section>`,
      `    <section id="limits">`,
      `      <h2>What to keep in mind</h2>`,
      `      <ul class="facts">`,
      `        <li>Showtimes and seat availability can change after CineScan’s last refresh. Seat maps are a snapshot, so treat them as a guide and confirm on Cineplex when you buy.</li>`,
      `        <li>Format labels are Cineplex’s own, shown as published. They say how Cineplex sells a showtime, not what equipment is in the room. The <a href="${GUIDE_PATHS.formats}#reading-tags">format guide</a> explains the difference.</li>`,
      `        <li>Times are in each theatre’s own time zone.</li>`,
      `        <li>A showtime Cineplex hasn’t published yet, or has taken down, won’t appear. If Cineplex’s site errors during a refresh, a theatre can be out of date until the next one.</li>`,
      `      </ul>`,
      `    </section>`,
      `    <section id="how-the-guides-are-written">`,
      `      <h2>How the guides are written</h2>`,
      `      <p>A guide keeps four kinds of statement apart and labels each one:</p>`,
      `      <ul class="facts">`,
      `        <li><span class="evidence-inline evidence-confirmed">Confirmed</span> a source we link says so, and we checked it on the date shown.</li>`,
      `        <li><span class="evidence-inline evidence-observed">In CineScan’s showtimes</span> what Cineplex’s current listings show. It changes whenever the listings do.</li>`,
      `        <li><span class="evidence-inline evidence-unknown">Not published</span> we looked and the sources don’t say. We don’t guess.</li>`,
      `        <li><span class="evidence-inline evidence-take">Our take</span> CineScan’s own opinion, labelled as such.</li>`,
      `      </ul>`,
      `      <p>A format tag on a showtime is never treated as proof of a screen size, projector or sound system. Each guide shows when it was last reviewed; treat a date more than a few months old as due for another look.</p>`,
      `    </section>`,
      `    <section id="privacy">`,
      `      <h2>Privacy and analytics</h2>`,
      `      <p>CineScan has no accounts, sign-in or ads, and it doesn’t ask for your name, email or any other details. It does use two analytics tools to see how the site is used, and a few other services see your visit because pages load something from them. All of them run when a page loads. CineScan doesn’t ask first, so the opt-outs below are how to say no. Last changed <time datetime="${PRIVACY_CHANGED}">${h(longDate(PRIVACY_CHANGED))}</time>.</p>`,
      `      <h3>What runs when a page loads</h3>`,
      `      <ul class="facts">`,
      `        <li><strong>Google Analytics</strong> (googletagmanager.com, google-analytics.com) counts visits and shows which pages are used and roughly where visitors are. It sets the cookies <code>_ga</code> and <code>_ga_0282G63PNY</code> on this site, which Google says last two years by default. Google explains <a href="https://policies.google.com/technologies/partner-sites" rel="noopener">how it uses information from sites that use its services</a>.</li>`,
      `        <li><strong>Microsoft Clarity</strong> (clarity.ms) records how people use the pages, such as where they click or tap, how far they scroll and how the pointer moves, as session recordings and heatmaps. Microsoft says it always masks what you type into input boxes, such as the theatre search box. It keeps recordings for 30 days, except ones CineScan’s maintainer favourites and a random sample, which it keeps for up to nine months. Clarity sets the cookies <code>_clck</code> and <code>_clsk</code> on this site, and Microsoft may set its own cookies too; <a href="https://learn.microsoft.com/en-us/clarity/setup-and-installation/cookie-list" rel="noopener">Microsoft lists them</a>.</li>`,
      `        <li><strong>Cineplex</strong> (mediafiles.cineplex.com) supplies the movie posters, so your browser loads them straight from Cineplex’s servers, which see your IP address and browser details. Ticket links also leave CineScan for Cineplex’s own site, which has its own privacy policy.</li>`,
      `        <li><strong>A visitor counter</strong> in the page footer is an image loaded from visitor-badge.laobi.icu. Loading it sends your IP address and browser details to that service, which CineScan doesn’t control.</li>`,
      `        <li><strong>GitHub Pages</strong> hosts the site, so GitHub receives every request for a page, as any host would.</li>`,
      `      </ul>`,
      `      <h3>What stays on your device</h3>`,
      `      <p>When you pick a theatre, CineScan remembers it in your browser’s local storage (<code>cinescan:theatre</code>), and on movie pages it remembers the province you opened last (<code>cinescan:province</code>). Both stay in your browser. CineScan doesn’t send them anywhere, and clearing the site’s data removes them.</p>`,
      `      <h3>Opting out</h3>`,
      `      <ul class="facts">`,
      `        <li>Turn on <a href="https://globalprivacycontrol.org/" rel="noopener">Global Privacy Control</a> in your browser or with an extension. Microsoft says Clarity honours it.</li>`,
      `        <li>Install Google’s <a href="https://tools.google.com/dlpage/gaoptout" rel="noopener">Analytics opt-out browser add-on</a>.</li>`,
      `        <li>Microsoft’s <a href="https://learn.microsoft.com/en-us/clarity/faq" rel="noopener">Clarity FAQ</a> also points to the Digital Advertising Alliance’s <a href="https://optout.aboutads.info/" rel="noopener">opt-out page</a>, where you choose Microsoft.</li>`,
      `        <li>Block cookies and trackers in your browser’s settings or with a tracker-blocking extension.</li>`,
      `      </ul>`,
      `      <p>Questions about this section? <a href="${REPO_URL}/issues/new" rel="noopener">Open an issue on GitHub</a>. Issues are public, so leave out personal details.</p>`,
      `    </section>`,
      `    <section id="report-an-error">`,
      `      <h2>Report an error</h2>`,
      `      <p>Wrong showtime, a format that looks mislabelled, or a mistake in a guide? <a href="${REPO_URL}/issues/new" rel="noopener">Open an issue on GitHub</a> (a free GitHub account is needed). Please include the page’s address, what is wrong, and a link or screenshot of what Cineplex’s own page shows. For a guide, name the claim and the source that contradicts it. A corrected guide gets a new review date.</p>`,
      `    </section>`,
      `  </main>`,
    ].join("\n");
    return {
      path: GUIDE_PATHS.about,
      html: staticPage(template, {
        title,
        description,
        url,
        baseHref: "../",
        structuredData: {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "AboutPage",
              name: title,
              url,
              description,
              inLanguage: "en-CA",
              isPartOf: { "@type": "WebSite", name: "CineScan", url: SITE_URL },
              about: { "@type": "WebSite", name: "CineScan", url: SITE_URL },
            },
            breadcrumbLd(trail),
          ],
        },
        heading: "About CineScan",
        intro: `    <p class="guide-lede">An independent, fan-made guide to Cineplex showtimes by format.</p>`,
        main,
        scripts: [],
      }),
    };
  }

  const formats = formatsGuide();
  const toronto = torontoGuide();
  const summaries = [
    {
      ...formats,
      summary:
        "What each label promises, where it falls short, the 4DX safety cautions, and why a showtime’s format tag can’t tell you what equipment is in the room.",
    },
    {
      ...toronto,
      summary:
        "Which of the city’s Cineplex theatres have IMAX, UltraAVX, ScreenX or 4DX, checked against Cineplex’s and IMAX’s own pages, with what’s playing in each now.",
    },
  ];
  return [aboutPage(), guidesIndex(summaries), formats, toronto].map(({ path, html }) => ({ path, html }));
}
