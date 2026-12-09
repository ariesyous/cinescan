// Tells IndexNow search engines (Bing, which also feeds ChatGPT and
// DuckDuckGo, plus Yandex, Naver, Seznam and Yep) which pages of the deployed
// site are new or gone, so they needn't wait for their next crawl. Google
// doesn't take part in IndexNow.
//
// Run by .github/workflows/pages.yml right after a successful deploy. The
// site must already be live, because the engines fetch the key file from it.
//
//   node scripts/indexnow.mjs [--all] [--dry-run] [--previous <sitemap>] [site-dir]
//
// site-dir (default _site) holds the sitemap.xml and the key file that
// build-site.mjs just built. The key proves the site is ours: IndexNow looks
// for <key>.txt at the site root, containing the key. It's public by design,
// so the file is checked in at the repo root as <32 hex digits>.txt and
// build-site.mjs copies it into the site.
//
// IndexNow is for changes, not for the whole site: its FAQ asks senders not
// to resubmit unchanged URLs, and says to submit pages that were removed.
// With nothing recording which pages' content changed (see sitemap() in
// build-site.mjs), what can be told reliably is which pages appeared or went:
//
// - By default it sends the URLs that are in the new sitemap but not in the
//   one given as --previous (the sitemap the live site had before this
//   deploy), and the URLs that were only in --previous, which now 404. With no
//   usable previous sitemap it sends nothing.
// - --all sends every URL in the new sitemap, for after a redesign (which the
//   FAQ allows). pages.yml offers it as an input on manual runs.
// - --dry-run prints what would be sent and sends nothing.
//
// Best effort: whatever goes wrong is reported as a warning and the exit
// status stays 0, so a failed notification can never fail the deploy.

import { realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ENDPOINT = "https://api.indexnow.org/indexnow";
const MAX_URLS_PER_REQUEST = 10_000; // IndexNow's limit for one POST
const REQUEST_TIMEOUT_MS = 15_000;
// The key file can lag a moment behind a deploy, and an engine that can't find
// it refuses the submission, so look for it first.
const KEY_CHECKS = 6;
const KEY_CHECK_WAIT_MS = 8_000;
const LISTED_URLS = 20; // how many URLs the log names

// A <key>.txt file holding just the key. IndexNow allows 8 to 128 letters,
// digits and dashes; this is the one form we use (32 hex digits, like the ones
// its own generator makes), which also tells it from other .txt files. Same
// pattern as KEY_FILE in build-site.mjs, which copies the file into the site;
// keep them identical.
const KEY_FILE = /^([0-9a-f]{32})\.txt$/;

// What IndexNow's status codes mean for us, for the warning when one isn't a
// success (200 and 202 are).
const PROBLEMS = {
  400: "it rejected the request as badly formed",
  403: "it couldn't verify the key file",
  422: "it found the URLs or the key not to match",
  429: "it is rate limiting this site",
};

// The key file in `dir`, as { name, key }, or null when there's none. Throws if
// there are several or the file doesn't hold the key it's named after.
export async function findKeyFile(dir) {
  const names = (await readdir(dir)).filter((name) => KEY_FILE.test(name));
  if (names.length === 0) return null;
  if (names.length > 1) throw new Error(`more than one IndexNow key file in ${dir}: ${names.join(", ")}`);
  const [name] = names;
  const key = name.match(KEY_FILE)[1];
  if ((await readFile(path.join(dir, name), "utf8")).trim() !== key) {
    throw new Error(`${name} must contain its own name, ${key}, and nothing else`);
  }
  return { name, key };
}

const XML_ENTITIES = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&amp;": "&" };

// Every <loc> in a sitemap, in order.
export function sitemapUrls(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(([, url]) =>
    url.replace(/&(?:lt|gt|quot|apos|amp|#39);/g, (entity) => XML_ENTITIES[entity])
  );
}

// The pages that are in `current` only, and those in `previous` only.
export function changedUrls(current, previous) {
  const now = new Set(current);
  const before = new Set(previous);
  return {
    added: current.filter((url) => !before.has(url)),
    removed: previous.filter((url) => !now.has(url)),
  };
}

// A warning that GitHub Actions shows as an annotation on the run; the
// escaping is the one its workflow commands ask for.
function annotate(message) {
  const text = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  console.log(process.env.GITHUB_ACTIONS ? `::warning title=IndexNow::${text}` : `Warning: ${message}`);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function keyIsLive(keyUrl, key, fetchImpl, sleep) {
  for (let attempt = 1; attempt <= KEY_CHECKS; attempt++) {
    try {
      // A fresh query string skips any CDN copy of an earlier 404.
      const res = await fetchImpl(`${keyUrl}?check=${Date.now()}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const text = await res.text();
      if (res.ok && text.trim() === key) return true;
    } catch {
      // Not reachable yet; try again below.
    }
    if (attempt < KEY_CHECKS) await sleep(KEY_CHECK_WAIT_MS);
  }
  return false;
}

function describe(urls, limit = LISTED_URLS) {
  const lines = urls.slice(0, limit).map((url) => `  ${url}`);
  if (urls.length > limit) lines.push(`  and ${urls.length - limit} more`);
  return lines.join("\n");
}

// Sends the URLs in `siteDir`'s sitemap that IndexNow should hear about (see
// the top of this file), and says what happened: { outcome, urls }, where
// outcome is "sent", "dry-run", "skipped" (nothing to do) or "failed". Never
// throws.
export async function notify({
  siteDir,
  previousFile,
  all = false,
  dryRun = false,
  endpoint = ENDPOINT,
  fetchImpl = fetch,
  sleep = pause,
  log = console.log,
  warn = annotate,
}) {
  const skipped = (reason) => {
    log(`IndexNow: nothing sent, ${reason}.`);
    return { outcome: "skipped", urls: [] };
  };
  try {
    const keyFile = await findKeyFile(siteDir);
    if (!keyFile) return skipped(`there is no key file in ${siteDir}`);

    const current = sitemapUrls(await readFile(path.join(siteDir, "sitemap.xml"), "utf8"));
    if (current.length === 0) return skipped("the sitemap lists no URLs");
    const { host, origin } = new URL(current[0]);
    const onSite = (url) => {
      try {
        return new URL(url).host === host;
      } catch {
        return false;
      }
    };

    const pages = (n) => `${n} ${n === 1 ? "page" : "pages"}`;
    let urls;
    if (all) {
      urls = [...new Set(current)].filter(onSite);
      log(`IndexNow: all ${pages(urls.length)} on ${host}:`);
    } else {
      // A download cut short would make most pages look new, so only a
      // sitemap that ends properly counts.
      const text = previousFile ? await readFile(previousFile, "utf8").catch(() => "") : "";
      const previous = text.includes("</urlset>") ? sitemapUrls(text) : [];
      if (previous.length === 0) return skipped("there is no complete previous sitemap to compare with (--all sends every page)");
      const changes = changedUrls(current, previous);
      const added = [...new Set(changes.added)].filter(onSite);
      const removed = [...new Set(changes.removed)].filter(onSite);
      urls = [...added, ...removed];
      if (urls.length === 0) return skipped("no pages were added or removed");
      log(`IndexNow: ${pages(urls.length)} on ${host} (${added.length} added, ${removed.length} removed):`);
    }
    log(describe(urls));

    if (dryRun) {
      log("IndexNow: dry run, nothing sent.");
      return { outcome: "dry-run", urls };
    }

    const keyLocation = `${origin}/${keyFile.name}`;
    if (!(await keyIsLive(keyLocation, keyFile.key, fetchImpl, sleep))) {
      warn(`${keyLocation} isn't serving the key (is the site live yet?); nothing sent.`);
      return { outcome: "failed", urls: [] };
    }

    for (let start = 0; start < urls.length; start += MAX_URLS_PER_REQUEST) {
      const batch = urls.slice(start, start + MAX_URLS_PER_REQUEST);
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ host, key: keyFile.key, keyLocation, urlList: batch }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const reply = (await res.text().catch(() => "")).trim().slice(0, 200);
      // 200 means received, 202 received with the key still to be checked.
      if (res.status !== 200 && res.status !== 202) {
        const problem = PROBLEMS[res.status] ? `: ${PROBLEMS[res.status]}` : "";
        const said = reply ? ` (${reply})` : "";
        warn(`${endpoint} answered HTTP ${res.status}${problem}${said}; ${start} of ${urls.length} URLs sent.`);
        return { outcome: "failed", urls: urls.slice(0, start) };
      }
      log(`IndexNow: accepted ${batch.length} URLs (HTTP ${res.status}).`);
    }
    return { outcome: "sent", urls };
  } catch (error) {
    warn(`couldn't notify IndexNow: ${error.message}`);
    return { outcome: "failed", urls: [] };
  }
}

function parseArgs(argv) {
  const options = { all: false, dryRun: false, previousFile: undefined, siteDir: "_site" };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--all") options.all = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--previous") {
      options.previousFile = argv[++i];
      if (!options.previousFile) throw new Error("--previous needs a sitemap file");
    } else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}`);
    else positional.push(arg);
  }
  if (positional.length > 1) throw new Error("Only one site directory can be given");
  if (positional.length === 1) options.siteDir = positional[0];
  return options;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error("Usage: node scripts/indexnow.mjs [--all] [--dry-run] [--previous <sitemap>] [site-dir]");
    process.exitCode = 2;
    return;
  }
  await notify(options);
}

// Only when run directly, so tests can import the functions above.
if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  await main();
}
