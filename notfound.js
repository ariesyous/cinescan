// The 404 page (built by scripts/build-site.mjs, served by GitHub Pages for
// any missing address). Many of the addresses people arrive with are guesses
// at a real one, often an assistant's, so this first tidies an address that's
// only written wrongly (/theatre/<slug>, capitals, a repeated folder) and
// otherwise suggests the theatres or movies whose names are closest.
//
// The page carries what there is to suggest, in #not-found-pages:
//
//   { "theatres": [[slug, name, city], …], "movies": [[slug, title], …] }

// Words in so many theatre names, or so many guesses at them, that sharing
// one says nothing about which theatre was meant.
const COMMON_WORDS = new Set(
  (
    "cineplex cinema cinemas theatre theatres theater theaters odeon vip imax and et at the of a an in la le les de du " +
    "town centre center mall city entertainment xscape age restricted movie movies film showtimes"
  ).split(" ")
);

// How much of an address's meaning a page has to share to be suggested, and
// how close to the best match the others have to be.
const MIN_SCORE = 0.4;
const NEAR_BEST = 0.75;
const MAX_SUGGESTIONS = 4;

// Same as nameSlug in build-site.mjs.
function slugify(text) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// The section and slug an address was after, or null if it names neither:
// "/theatre/Some-Place" and "/movies/theatres/some-place/" are both
// { section: "theatres", slug: "some-place" }.
function readAddress(pathname) {
  let parts;
  try {
    parts = decodeURIComponent(pathname).split("/").filter(Boolean);
  } catch {
    parts = pathname.split("/").filter(Boolean); // a stray "%"
  }
  const at = parts.findLastIndex((part) => /^(theatre|theater|movie)s?$/i.test(part));
  if (at === -1) return null;
  return {
    section: /^movie/i.test(parts[at]) ? "movies" : "theatres",
    slug: slugify(parts[at + 1] ?? ""),
  };
}

// Where an address should have pointed ("theatres/some-place/"), if that's
// anywhere but where it does. Reading the result again gives the same result,
// so a page that isn't there either ends up here once more and no further.
function tidiedPath(pathname) {
  const address = readAddress(pathname);
  if (!address) return null;
  const path = address.slug ? `${address.section}/${address.slug}/` : `${address.section}/`;
  return `/${path}` === `${pathname.replace(/\/+$/, "")}/` ? null : path;
}

function meaningfulWords(text) {
  return slugify(text)
    .split("-")
    .filter((word) => word.length > 1 && !COMMON_WORDS.has(word));
}

// The entries ([slug, name, city]) that a slug could have meant, best first.
// A word counts for more the fewer entries have it, so "vaughan" outweighs
// "silvercity", and a word that none has counts against them all.
function closest(slug, entries) {
  const wanted = [...new Set(meaningfulWords(slug))];
  if (wanted.length === 0) return [];

  // The slug's words too: it runs together some that the name hyphenates.
  const known = entries.map(([entrySlug, name, city = ""]) => ({
    named: new Set([...meaningfulWords(name), ...meaningfulWords(entrySlug)]),
    city: new Set(meaningfulWords(city)),
  }));
  const weights = new Map(
    wanted.map((word) => {
      const count = known.filter((k) => k.named.has(word) || k.city.has(word)).length;
      return [word, Math.log((entries.length + 1) / Math.max(count, 1))];
    })
  );
  const total = [...weights.values()].reduce((a, b) => a + b, 0);

  // Of theatres that match equally well, the one sharing more common words
  // too ("Eglinton Town Centre" before "Yonge-Eglinton").
  const written = new Set(slug.split("-"));
  const inCommon = ([entrySlug]) => entrySlug.split("-").filter((word) => written.has(word)).length;

  const scored = entries
    .map((entry, i) => {
      let score = 0;
      for (const [word, weight] of weights) {
        if (known[i].named.has(word)) score += weight;
        else if (known[i].city.has(word)) score += weight * 0.9; // the name says it better
      }
      return { entry, score: score / total };
    })
    .filter(({ score }) => score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || inCommon(b.entry) - inCommon(a.entry) || a.entry[1].localeCompare(b.entry[1]));
  return scored
    .filter(({ score }) => score >= scored[0].score * NEAR_BEST)
    .slice(0, MAX_SUGGESTIONS)
    .map(({ entry }) => entry);
}

function setupNotFound() {
  const dataEl = document.getElementById("not-found-pages");
  const boxEl = document.getElementById("not-found-suggestions");
  if (!dataEl || !boxEl) return;

  const tidied = tidiedPath(location.pathname);
  if (tidied) {
    location.replace(new URL(tidied, document.baseURI).pathname + location.search + location.hash);
    return;
  }

  const pages = JSON.parse(dataEl.textContent);
  const address = readAddress(location.pathname);
  // An address in neither section ("/cineplex-cinemas-vaughan") could be either.
  const sections = address ? [address.section] : ["theatres", "movies"];
  const slug = address ? address.slug : location.pathname;
  const links = sections.flatMap((section) =>
    closest(slug, pages[section]).map(([entrySlug, name, city]) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = `${section}/${entrySlug}/${location.search}`;
      link.textContent = name;
      item.appendChild(link);
      if (city) {
        const place = document.createElement("span");
        place.className = "not-found-city";
        place.textContent = city;
        item.append(" ", place);
      }
      return item;
    })
  );
  if (links.length === 0) return;
  boxEl.querySelector("ul").replaceChildren(...links.slice(0, MAX_SUGGESTIONS));
  boxEl.hidden = false;
}

if (typeof document !== "undefined") setupNotFound();
