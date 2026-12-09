import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { changedUrls, findKeyFile, notify, sitemapUrls } from "../scripts/indexnow.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(repo, "scripts/indexnow.mjs");
const SITE = "https://cinescan.app/";
const ENDPOINT = "https://indexnow.test/indexnow";
const KEY = "0123456789abcdef0123456789abcdef";
const OTHER_KEY = "fedcba9876543210fedcba9876543210";
// Not a key file's form (lower-case hex only), and not OTHER_KEY in capitals:
// file names that differ only in case are one file on Windows and macOS.
const UPPER_CASE_KEY = "ABCDEF0123456789ABCDEF0123456789";

const sitemapXml = (urls) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map((url) => `  <url><loc>${url}</loc></url>\n`).join("") +
  `</urlset>\n`;

// A built site (sitemap and key file) and, beside it, the sitemap that was live
// before it. `previous: null` writes none, `key: null` leaves out the key file.
function site(t, { urls, previous, key = KEY }) {
  const root = mkdtempSync(path.join(tmpdir(), "cinescan-indexnow-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const siteDir = path.join(root, "_site");
  const previousFile = path.join(root, "previous-sitemap.xml");
  mkdirSync(siteDir);
  writeFileSync(path.join(siteDir, "sitemap.xml"), sitemapXml(urls));
  writeFileSync(path.join(siteDir, "robots.txt"), "User-agent: *\n");
  if (key) writeFileSync(path.join(siteDir, `${key}.txt`), key);
  if (previous) writeFileSync(previousFile, sitemapXml(previous));
  return { root, siteDir, previousFile };
}

// A stand-in for fetch: the key file is served at SITE, anything else (the
// IndexNow endpoint) answers with `status`. Every request is recorded.
function fakeFetch({ keyStatus = 200, keyBody = KEY, status = 200, replyBody = "", reject = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (reject) throw reject;
    if (String(url).startsWith(`${SITE}${KEY}.txt`)) return new Response(keyBody, { status: keyStatus });
    return new Response(replyBody, { status });
  };
  return { fetchImpl, calls, posts: () => calls.filter((call) => call.init.method === "POST") };
}

function reporter() {
  const logs = [];
  const warnings = [];
  return { logs, warnings, log: (message) => logs.push(message), warn: (message) => warnings.push(message) };
}

const options = (f, extra = {}) => ({
  siteDir: f.siteDir,
  previousFile: f.previousFile,
  endpoint: ENDPOINT,
  sleep: async () => {},
  ...extra,
});

test("reads a sitemap's URLs, and which ones are new or gone", () => {
  const xml = `<urlset><url><loc>${SITE}a/</loc><lastmod>2026-01-01</lastmod></url>\n  <url><loc> ${SITE}b?x=1&amp;y=2 </loc></url></urlset>`;
  assert.deepEqual(sitemapUrls(xml), [`${SITE}a/`, `${SITE}b?x=1&y=2`]);
  assert.deepEqual(sitemapUrls("<urlset></urlset>"), []);

  assert.deepEqual(changedUrls(["a", "b", "c"], ["b", "c", "d", "e"]), { added: ["a"], removed: ["d", "e"] });
  assert.deepEqual(changedUrls(["a"], ["a"]), { added: [], removed: [] });
});

test("finds the key file, which has to hold the key it is named after", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "cinescan-indexnow-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(await findKeyFile(dir), null);

  // Other files, including other .txt ones and keys in another form, aren't ours.
  writeFileSync(path.join(dir, "robots.txt"), "User-agent: *");
  writeFileSync(path.join(dir, `${UPPER_CASE_KEY}.txt`), UPPER_CASE_KEY);
  writeFileSync(path.join(dir, "0123.txt"), "0123");
  assert.equal(await findKeyFile(dir), null);

  writeFileSync(path.join(dir, `${KEY}.txt`), `${KEY}\n`);
  assert.deepEqual(await findKeyFile(dir), { name: `${KEY}.txt`, key: KEY });

  writeFileSync(path.join(dir, `${KEY}.txt`), OTHER_KEY);
  await assert.rejects(findKeyFile(dir), /must contain its own name/);

  writeFileSync(path.join(dir, `${KEY}.txt`), KEY);
  writeFileSync(path.join(dir, `${OTHER_KEY}.txt`), OTHER_KEY);
  await assert.rejects(findKeyFile(dir), /more than one/);
});

// Not a fixture: the key file committed at the repo root. build-site.mjs
// publishes it and indexnow.mjs sends with it, and both skip quietly (with a
// warning) when it's missing or wrong, so without this a renamed, emptied or
// deleted key would just end the notifications.
test("the repo has exactly one IndexNow key file, and it holds its own key", async () => {
  const found = await findKeyFile(repo); // throws if there are several or it's wrong
  assert.ok(found, "expected a <32 hex digits>.txt key file at the repo root");
  assert.equal(found.name, `${found.key}.txt`);
});

test("sends the pages that are new or gone since the live sitemap", async (t) => {
  const f = site(t, {
    urls: [SITE, `${SITE}movies/`, `${SITE}movies/new-release/`, `${SITE}movies/staying/`],
    previous: [SITE, `${SITE}movies/`, `${SITE}movies/staying/`, `${SITE}movies/finished/`],
  });
  const { fetchImpl, calls, posts } = fakeFetch();
  const say = reporter();
  const result = await notify(options(f, { fetchImpl, ...say }));

  assert.deepEqual(result, { outcome: "sent", urls: [`${SITE}movies/new-release/`, `${SITE}movies/finished/`] });
  assert.deepEqual(say.warnings, []);

  // The key is looked up first, with a fresh query string each time.
  assert.match(calls[0].url, new RegExp(`^${SITE}${KEY}\\.txt\\?check=\\d+$`));
  assert.equal(posts().length, 1);
  const [post] = posts();
  assert.equal(post.url, ENDPOINT);
  assert.equal(post.init.headers["Content-Type"], "application/json; charset=utf-8");
  assert.deepEqual(JSON.parse(post.init.body), {
    host: "cinescan.app",
    key: KEY,
    keyLocation: `${SITE}${KEY}.txt`,
    urlList: [`${SITE}movies/new-release/`, `${SITE}movies/finished/`],
  });
  assert.ok(say.logs.some((line) => line.includes("2 pages on cinescan.app (1 added, 1 removed)")));
});

test("sends every page with --all, needing no previous sitemap, and counts 202 as accepted", async (t) => {
  const urls = [SITE, `${SITE}movies/`, `${SITE}theatres/one/`];
  const f = site(t, { urls, previous: null });
  const { fetchImpl, posts } = fakeFetch({ status: 202 });
  const say = reporter();
  const result = await notify(options(f, { all: true, fetchImpl, ...say }));
  assert.equal(result.outcome, "sent");
  assert.deepEqual(JSON.parse(posts()[0].init.body).urlList, urls);
  assert.deepEqual(say.warnings, []);
});

test("splits more than 10,000 pages into several requests", async (t) => {
  const urls = Array.from({ length: 10_001 }, (_, i) => `${SITE}movies/m${i}/`);
  const f = site(t, { urls, previous: null });
  const { fetchImpl, posts } = fakeFetch();
  const result = await notify(options(f, { all: true, fetchImpl, ...reporter() }));
  assert.equal(result.outcome, "sent");
  assert.deepEqual(posts().map((post) => JSON.parse(post.init.body).urlList.length), [10_000, 1]);
});

test("sends nothing when there is nothing to say, without touching the network", async (t) => {
  const urls = [SITE, `${SITE}movies/`];
  const cases = {
    "no key file": { urls, previous: urls, key: null },
    "no previous sitemap": { urls, previous: null },
    "an empty previous sitemap": { urls, previous: [] },
    "no page added or removed": { urls, previous: [...urls].reverse() },
  };
  for (const [name, setup] of Object.entries(cases)) {
    const f = site(t, setup);
    const { fetchImpl, calls } = fakeFetch();
    const say = reporter();
    const result = await notify(options(f, { fetchImpl, ...say }));
    assert.deepEqual(result, { outcome: "skipped", urls: [] }, name);
    assert.equal(calls.length, 0, name);
    assert.deepEqual(say.warnings, [], name);
    assert.match(say.logs.join("\n"), /nothing sent/, name);
  }

  // A previous sitemap that can't be read, or was cut short (it would make most
  // pages look new), is the same as none.
  const f = site(t, { urls, previous: null });
  const truncated = path.join(f.root, "truncated.xml");
  writeFileSync(truncated, sitemapXml([SITE]).replace("</urlset>\n", ""));
  for (const previousFile of [path.join(f.root, "missing.xml"), truncated]) {
    const { fetchImpl, calls } = fakeFetch();
    const result = await notify(options(f, { previousFile, fetchImpl, ...reporter() }));
    assert.equal(result.outcome, "skipped", previousFile);
    assert.equal(calls.length, 0, previousFile);
  }
});

test("a dry run lists what would be sent and sends nothing", async (t) => {
  const f = site(t, { urls: [SITE, `${SITE}movies/new/`], previous: [SITE] });
  const { fetchImpl, calls } = fakeFetch();
  const say = reporter();
  const result = await notify(options(f, { dryRun: true, fetchImpl, ...say }));
  assert.deepEqual(result, { outcome: "dry-run", urls: [`${SITE}movies/new/`] });
  assert.equal(calls.length, 0);
  assert.ok(say.logs.some((line) => line.includes(`${SITE}movies/new/`)));
});

test("only sends pages on the sitemap's own host", async (t) => {
  const f = site(t, {
    urls: [SITE, `${SITE}movies/new/`],
    previous: [SITE, "https://old-host.test/movies/gone/", "not a url"],
  });
  const { fetchImpl, posts } = fakeFetch();
  const result = await notify(options(f, { fetchImpl, ...reporter() }));
  assert.deepEqual(result.urls, [`${SITE}movies/new/`]);
  assert.deepEqual(JSON.parse(posts()[0].init.body).urlList, [`${SITE}movies/new/`]);
});

test("waits for the key file to be served, and sends nothing if it never is", async (t) => {
  const f = site(t, { urls: [SITE, `${SITE}movies/new/`], previous: [SITE] });

  // Not there for the first two looks, then there.
  let looks = 0;
  const sleeps = [];
  const eventually = async (url) => {
    if (!String(url).startsWith(`${SITE}${KEY}.txt`)) return new Response("", { status: 200 });
    looks++;
    return looks > 2 ? new Response(`${KEY}\n`) : new Response("", { status: 404 });
  };
  const result = await notify(options(f, { fetchImpl: eventually, sleep: async (ms) => sleeps.push(ms), ...reporter() }));
  assert.equal(result.outcome, "sent");
  assert.equal(looks, 3);
  assert.equal(sleeps.length, 2);

  for (const keyServed of [{ keyStatus: 404 }, { keyBody: OTHER_KEY }, { reject: new Error("offline") }]) {
    const stub = fakeFetch(keyServed);
    const say = reporter();
    const never = await notify(options(f, { fetchImpl: stub.fetchImpl, ...say }));
    assert.deepEqual(never, { outcome: "failed", urls: [] }, JSON.stringify(keyServed));
    assert.equal(stub.posts().length, 0, JSON.stringify(keyServed));
    assert.equal(say.warnings.length, 1, JSON.stringify(keyServed));
    assert.match(say.warnings[0], /isn't serving the key/, JSON.stringify(keyServed));
  }
});

test("a failed notification warns and never throws", async (t) => {
  const f = site(t, { urls: [SITE, `${SITE}movies/new/`], previous: [SITE] });

  const rejections = [
    [400, /badly formed/],
    [403, /verify the key/],
    [422, /not to match/],
    [429, /rate limiting/],
    [500, /HTTP 500/],
  ];
  for (const [status, problem] of rejections) {
    const say = reporter();
    const result = await notify(options(f, { fetchImpl: fakeFetch({ status }).fetchImpl, ...say }));
    assert.equal(result.outcome, "failed", String(status));
    assert.equal(say.warnings.length, 1, String(status));
    assert.match(say.warnings[0], problem, String(status));
    assert.match(say.warnings[0], new RegExp(`HTTP ${status}`), String(status));
  }

  // What the engine said, if anything, is in the warning.
  const said = reporter();
  await notify(options(f, { fetchImpl: fakeFetch({ status: 403, replyBody: "key file not found\n" }).fetchImpl, ...said }));
  assert.match(said.warnings[0], /HTTP 403: it couldn't verify the key file \(key file not found\); 0 of 1 URLs sent\./);

  // The request itself failing, or timing out.
  const errors = [new Error("getaddrinfo ENOTFOUND"), new DOMException("The operation timed out", "TimeoutError")];
  for (const error of errors) {
    const stub = fakeFetch();
    const fetchImpl = async (url, init) => {
      if (init?.method === "POST") throw error;
      return stub.fetchImpl(url, init);
    };
    const say = reporter();
    const result = await notify(options(f, { fetchImpl, ...say }));
    assert.equal(result.outcome, "failed", error.message);
    assert.equal(say.warnings.length, 1, error.message);
    assert.match(say.warnings[0], /couldn't notify IndexNow/, error.message);
  }

  // So do a site without a sitemap and a key file that isn't right.
  const broken = site(t, { urls: [SITE], previous: [SITE] });
  rmSync(path.join(broken.siteDir, "sitemap.xml"));
  const brokenSay = reporter();
  assert.equal((await notify(options(broken, { fetchImpl: fakeFetch().fetchImpl, ...brokenSay }))).outcome, "failed");
  assert.equal(brokenSay.warnings.length, 1);

  const wrongKey = site(t, { urls: [SITE], previous: [SITE] });
  writeFileSync(path.join(wrongKey.siteDir, `${KEY}.txt`), OTHER_KEY);
  const wrongSay = reporter();
  assert.equal((await notify(options(wrongKey, { fetchImpl: fakeFetch().fetchImpl, ...wrongSay }))).outcome, "failed");
  assert.match(wrongSay.warnings[0], /must contain its own name/);
});

test("command line: exits 0 whatever there is to send, 2 only for bad arguments", (t) => {
  const f = site(t, { urls: [SITE, `${SITE}movies/new/`], previous: [SITE] });
  // Both ways the workflow and a person might run it: from the repo root by a
  // relative path, and by absolute path from elsewhere.
  for (const { cwd, file } of [{ cwd: repo, file: "scripts/indexnow.mjs" }, { cwd: f.root, file: script }]) {
    const run = (...args) => spawnSync(process.execPath, [file, ...args], { cwd, encoding: "utf8" });

    const dry = run("--dry-run", "--previous", f.previousFile, f.siteDir);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /1 page on cinescan\.app \(1 added, 0 removed\)/);
    assert.match(dry.stdout, new RegExp(`${SITE}movies/new/`));
    assert.match(dry.stdout, /dry run, nothing sent/);

    const all = run("--dry-run", "--all", f.siteDir);
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stdout, /all 2 pages on cinescan\.app/);

    // Nothing to compare with, or no key: a note, not a failure.
    const lonely = run("--dry-run", f.siteDir);
    assert.equal(lonely.status, 0, lonely.stderr);
    assert.match(lonely.stdout, /no complete previous sitemap to compare with/);
    const keyless = run("--dry-run", "--all", f.root); // f.root has no key file of its own
    assert.equal(keyless.status, 0, keyless.stderr);
    assert.match(keyless.stdout, /there is no key file/);

    const unknown = run("--nope");
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /Unknown option --nope/);
    assert.match(unknown.stderr, /Usage: node scripts\/indexnow\.mjs/);
    assert.equal(run("--previous").status, 2);
    assert.equal(run("one", "two").status, 2);
  }
});
