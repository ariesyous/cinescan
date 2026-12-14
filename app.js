const calendarEl = document.getElementById("calendar");
const updatedEl = document.getElementById("updated");
const theatreNameEl = document.getElementById("theatre-name");
const theatreSearchEl = document.getElementById("theatre-search");
const theatreSearchClearEl = document.getElementById("theatre-search-clear");
const theatreDropdownEl = document.getElementById("theatre-dropdown");
const formatFilterEl = document.getElementById("format-filter");
const movieFilterEl = document.getElementById("movie-filter-bar");
const movieSelectEl = document.getElementById("movie-select");
const dateBarEl = document.getElementById("date-bar");
const regionButtonsEl = document.getElementById("region-buttons");
const breadcrumbEl = document.getElementById("breadcrumb");
const areaButtonsEl = document.getElementById("area-buttons");
const theatreListEl = document.getElementById("theatre-list");

const DEFAULT_THEATRE_ID = 7402; // Scotiabank Theatre Toronto

// The theatre a visitor last picked, reopened when they next arrive at the
// home page. A per-browser convenience, so storage failures are ignored.
const THEATRE_KEY = "cinescan:theatre";

function readStoredTheatre() {
  try {
    const stored = JSON.parse(localStorage.getItem(THEATRE_KEY));
    return stored && typeof stored.slug === "string" && typeof stored.name === "string"
      ? stored
      : null;
  } catch {
    return null;
  }
}

function storeTheatre(theatre) {
  try {
    localStorage.setItem(THEATRE_KEY, JSON.stringify({ slug: theatre.slug, name: theatre.name }));
  } catch {
    // Private mode or blocked storage: the page still works, just forgets.
  }
}

// Deployed pages (built by scripts/build-site.mjs) have a static page per
// theatre at theatres/<slug>/ and a <base> pointing at the site root, so
// theatre URLs use those paths. index.html served straight from a checkout
// has no such pages and uses ?theatre=<slug> instead.
const PATH_ROUTING =
  document.querySelector('meta[name="cinescan-routing"]')?.content === "path";
const HOME_TITLE = document.title;

const REGIONS = [
  { key: "GTA", label: "GTA" },
  { key: "Montreal", label: "Montreal" },
  { key: "Vancouver", label: "Vancouver" },
  { key: "other", label: "Everywhere Else" },
];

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

// Which day it is at a theatre depends on where the theatre is, not where
// the visitor is. Everything but Saskatchewan observes daylight saving.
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

// "YYYY-MM-DD" for today at the theatre, matching the dates the scraper writes.
function todayAt(theatre) {
  const timeZone = PROVINCE_TIME_ZONES[theatre.province] || "America/Toronto";
  return new Date().toLocaleDateString("en-CA", { timeZone });
}

let auditoriums = {};
let updatedAtLabel = "";
let currentDays = [];
let currentToday = "";
// Formats the visitor picked; empty means every format (same as movie.js).
let selectedTags = new Set();
// The one movie to show, as its movieSlug; null means every movie. Movie pages
// link here with ?movie=, so a visitor lands on that movie's showtimes
// instead of hunting for them among everything else playing.
let selectedMovie = null;

let allTheatres = [];
let currentRegion = null; // "GTA" | "Montreal" | "Vancouver" | "other" | null
let currentArea = null; // city name, or province code when currentRegion === "other"
let currentTheatreId = null;
// Whether the area's list of theatres shows once a theatre is picked. It stays
// open while a visitor is flipping through that list, but a theatre reached
// any other way (a link, the search box, last visit) starts with it folded
// away, since up to 40 stacked buttons would push the showtimes off screen.
let theatreListOpen = true;
let pendingUrlFormats = null; // format tags to seed the next renderFormatFilter() from
let pendingUrlMovie = null; // movie slug to seed the next renderMovieSelect() from

// The seat map previews that open over showtimes are in seatmap.js, which
// the page loads first (movie pages share it).

document.addEventListener("click", (e) => {
  if (!theatreDropdownEl.hidden && !e.target.closest(".theatre-picker")) {
    setDropdownOpen(false);
  }
});

function formatTimeLabel(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  const period = h < 12 ? "AM" : "PM";
  const hour12 = h % 12 || 12;
  return `${hour12}:${String(m).padStart(2, "0")} ${period}`;
}

function formatDayLabel(dateStr) {
  const date = new Date(dateStr + "T00:00:00");
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

// Same as movieSlug in scripts/build-site.mjs, which generates the
// movies/<slug>/ pages these titles link to; keep the two identical.
function movieSlug(title) {
  return (
    title
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "movie"
  );
}

// Turns a raw Cineplex format tag ("Laser Projection", "VIP 18+") into a
// CSS-safe class suffix ("laser-projection", "vip-18").
function tagSlug(tag) {
  return tag
    .toLowerCase()
    .replace(/\+/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function renderFormatBadges(formats) {
  const wrap = document.createElement("span");
  wrap.className = "format-badges";
  for (const tag of formats) {
    const badge = document.createElement("span");
    badge.className = `format-badge tag-${tagSlug(tag)}`;
    badge.textContent = tag;
    wrap.appendChild(badge);
  }
  return wrap;
}

function sessionVisible(session) {
  return selectedTags.size === 0 || session.formats.some((t) => selectedTags.has(t));
}

function movieVisible(movie) {
  return selectedMovie === null || movieSlug(movie.title) === selectedMovie;
}

function renderMovie(movie, visibleSessions) {
  const el = document.createElement("div");
  el.className = "movie";

  // Movie pages only exist in the deployed build (see PATH_ROUTING).
  let movieHref = null;
  if (PATH_ROUTING) {
    movieHref = new URL(`movies/${movieSlug(movie.title)}/`, document.baseURI);
    // The movie page reads the same "formats" param, so the formats picked
    // here narrow it too.
    if (selectedTags.size) movieHref.searchParams.set("formats", [...selectedTags].join(","));
  }

  const img = document.createElement("img");
  img.src = movie.poster || "";
  img.alt = "";
  img.loading = "lazy";
  if (movieHref) {
    // Phone visitors tap the poster expecting the movie (Clarity's top dead
    // tap). The title is the same link, so this one stays out of the tab
    // order and away from screen readers.
    const posterLink = document.createElement("a");
    posterLink.className = "movie-poster-link";
    posterLink.href = movieHref;
    posterLink.tabIndex = -1;
    posterLink.setAttribute("aria-hidden", "true");
    posterLink.appendChild(img);
    el.appendChild(posterLink);
  } else {
    el.appendChild(img);
  }

  const info = document.createElement("div");
  info.className = "movie-info";

  const title = document.createElement("p");
  title.className = "movie-title";
  if (movieHref) {
    const link = document.createElement("a");
    link.href = movieHref;
    link.title = "Every theatre showing this movie";
    link.textContent = movie.title;
    title.appendChild(link);
  } else {
    title.textContent = movie.title;
  }
  info.appendChild(title);

  const sessions = document.createElement("div");
  sessions.className = "sessions";
  for (const session of visibleSessions) {
    const chipWrap = document.createElement("div");
    chipWrap.className = "session-wrap";

    const chip = session.ticketUrl
      ? document.createElement("a")
      : document.createElement("span");
    chip.className = "session";
    chip.textContent = formatTimeLabel(session.time);
    if (session.ticketUrl) {
      chip.href = session.ticketUrl;
      chip.target = "_blank";
      chip.rel = "noopener";
    }
    // A time with a seat map previews it on hover, or on the first tap on a
    // touch screen (see seatmap.js). A page cached from before that script
    // existed just goes without.
    if (session.seats && auditoriums[session.layoutKey] && typeof SeatMap !== "undefined") {
      SeatMap.attach(chip, () => ({
        layout: auditoriums[session.layoutKey],
        seats: session.seats,
        time: session.time,
        runtimeMinutes: movie.runtimeMinutes,
        asOf: updatedAtLabel,
      }));
    }
    chipWrap.appendChild(chip);
    chipWrap.appendChild(renderFormatBadges(session.formats));
    sessions.appendChild(chipWrap);
  }
  info.appendChild(sessions);

  el.appendChild(info);
  return el;
}

function renderDay(day, visibleMovies) {
  const card = document.createElement("section");
  card.className = "day-card";
  card.id = dayId(day.date);
  card.dataset.date = day.date;

  const heading = document.createElement("h2");
  heading.textContent = formatDayLabel(day.date);
  card.appendChild(heading);

  for (const { movie, sessions } of visibleMovies) {
    card.appendChild(renderMovie(movie, sessions));
  }

  return card;
}

function renderCalendar() {
  calendarEl.innerHTML = "";

  if (!currentDays || currentDays.length === 0) {
    calendarEl.innerHTML = '<p class="empty">No showtimes found right now.</p>';
    renderDateBar([]);
    return;
  }

  const renderedDates = [];
  for (const day of currentDays) {
    const visibleMovies = [];
    for (const movie of day.movies) {
      if (!movieVisible(movie)) continue;
      const sessions = movie.sessions.filter(sessionVisible);
      if (sessions.length > 0) visibleMovies.push({ movie, sessions });
    }
    if (visibleMovies.length === 0) continue;
    calendarEl.appendChild(renderDay(day, visibleMovies));
    renderedDates.push(day.date);
  }

  if (renderedDates.length === 0) {
    calendarEl.innerHTML = '<p class="empty">No showtimes match the selected formats.</p>';
  }
  renderDateBar(renderedDates);
}

// The date bar is a sticky strip with a chip for each day on show, so a
// visitor can jump to a day instead of scrolling past every day before it.
// It follows the page as it scrolls: chips for the days on screen are marked
// and the first of them is active. It only lists days that have showtimes
// under the current format filter, which also shows when a format plays.
const MIN_DAYS_FOR_DATE_BAR = 3;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let activeDate = null;
let dateBarLocked = false; // while a chip's own scroll runs, so it isn't overridden midway
let dateBarLockTimer = 0;
let dateBarFrame = 0;

function dayId(date) {
  return `day-${date}`;
}

function renderDateBar(dates) {
  const show = dates.length >= MIN_DAYS_FOR_DATE_BAR;
  dateBarEl.hidden = !show;
  document.documentElement.classList.toggle("has-date-bar", show);
  dateBarEl.innerHTML = "";
  activeDate = null;
  if (!show) return;

  const track = document.createElement("div");
  track.className = "date-bar-track";
  let month = "";
  for (const date of dates) {
    const day = new Date(date + "T00:00:00");
    if (date.slice(0, 7) !== month) {
      month = date.slice(0, 7);
      const label = document.createElement("span");
      label.className = "date-bar-month";
      label.textContent = day.toLocaleDateString(undefined, { month: "short" });
      track.appendChild(label);
    }

    const isToday = date === currentToday;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "date-chip";
    chip.dataset.date = date;
    chip.classList.toggle("is-today", isToday);
    chip.classList.toggle("is-past", date < currentToday);
    chip.setAttribute(
      "aria-label",
      day.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) +
        (isToday ? ", today" : "")
    );

    const weekday = document.createElement("span");
    weekday.className = "date-chip-weekday";
    weekday.textContent = isToday ? "Today" : day.toLocaleDateString(undefined, { weekday: "short" });
    const num = document.createElement("span");
    num.className = "date-chip-day";
    num.textContent = day.getDate();
    chip.append(weekday, num);

    chip.addEventListener("click", () => jumpToDate(date));
    track.appendChild(chip);
  }
  dateBarEl.appendChild(track);
  updateDateBar();
}

function jumpToDate(date) {
  const card = document.getElementById(dayId(date));
  if (!card) return;
  setActiveDate(date);
  dateBarLocked = true;
  clearTimeout(dateBarLockTimer);
  dateBarLockTimer = setTimeout(unlockDateBar, 600);
  card.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });

  // Carry keyboard and screen reader focus along, and flash the card: on a
  // wide screen it's one of several in the row that scrolls into place.
  card.tabIndex = -1;
  card.focus({ preventScroll: true });
  card.classList.remove("flash");
  void card.offsetWidth; // so the animation restarts if it was still running
  card.classList.add("flash");
  card.addEventListener("animationend", () => card.classList.remove("flash"), { once: true });
}

function unlockDateBar() {
  dateBarLocked = false;
  updateDateBar({ keepActive: true });
}

function setActiveDate(date) {
  if (date === activeDate) return;
  activeDate = date;
  for (const chip of dateBarEl.querySelectorAll(".date-chip")) {
    const on = chip.dataset.date === date;
    chip.classList.toggle("active", on);
    if (on) {
      chip.setAttribute("aria-current", "date");
      keepChipInView(chip);
    } else {
      chip.removeAttribute("aria-current");
    }
  }
}

// Scrolls the bar sideways to centre a chip that's near, or past, its edge.
function keepChipInView(chip) {
  const track = chip.parentElement;
  const t = track.getBoundingClientRect();
  const c = chip.getBoundingClientRect();
  const margin = c.width * 1.5;
  if (c.left < t.left + margin || c.right > t.right - margin) {
    track.scrollBy({
      left: c.left - t.left - (t.width - c.width) / 2,
      behavior: reduceMotion.matches ? "auto" : "smooth",
    });
  }
}

// Marks the chips for the days on screen and, unless a chip was just used,
// makes the first of them the active one.
function updateDateBar({ keepActive = false } = {}) {
  const cards = [...calendarEl.querySelectorAll(".day-card")];
  // No cards: the bar is the page's placeholder, or still showing while
  // another theatre loads (see loadTheatre).
  if (dateBarEl.hidden || cards.length === 0) return;
  const barBottom = dateBarEl.getBoundingClientRect().bottom;
  const onScreen = new Set();
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (rect.bottom > barBottom + 4 && rect.top < window.innerHeight) onScreen.add(card.dataset.date);
  }
  // Nothing on screen means the calendar is entirely below the fold or scrolled past.
  const first =
    [...onScreen][0] ??
    (cards[0].getBoundingClientRect().top >= window.innerHeight ? cards[0] : cards.at(-1)).dataset.date;

  for (const chip of dateBarEl.querySelectorAll(".date-chip")) {
    chip.classList.toggle("in-view", onScreen.has(chip.dataset.date));
  }
  if (!keepActive) setActiveDate(first);
}

function onPageScroll() {
  if (dateBarLocked) {
    clearTimeout(dateBarLockTimer);
    dateBarLockTimer = setTimeout(unlockDateBar, 150);
    return;
  }
  if (dateBarFrame) return;
  dateBarFrame = requestAnimationFrame(() => {
    dateBarFrame = 0;
    updateDateBar();
  });
}
window.addEventListener("scroll", onPageScroll, { passive: true });
window.addEventListener("resize", onPageScroll);

// The "formats" and "movie" URL params only exist while that filter is
// narrowed, so the default view keeps a clean URL.
function syncFiltersToUrl() {
  const url = new URL(location.href);
  if (selectedTags.size === 0) {
    url.searchParams.delete("formats");
  } else {
    url.searchParams.set("formats", [...selectedTags].join(","));
  }
  if (selectedMovie === null) {
    url.searchParams.delete("movie");
  } else {
    url.searchParams.set("movie", selectedMovie);
  }
  history.replaceState(history.state, "", url);
}

// The filters a pick in the theatre list or search box carries to the next
// theatre, so a visitor comparing theatres for one movie or format doesn't
// start over at each. That theatre keeps whichever of them it has
// (renderMovieSelect, renderFormatFilter).
function currentFilters() {
  return { formats: selectedTags.size ? [...selectedTags] : null, movie: selectedMovie };
}

// Every movie on show at the theatre, as [slug, title] in title order. Titles
// that slug the same are one movie (and share a movie page).
function theatreMovies() {
  const bySlug = new Map();
  for (const day of currentDays) {
    for (const movie of day.movies) {
      const slug = movieSlug(movie.title);
      if (!bySlug.has(slug)) bySlug.set(slug, movie.title);
    }
  }
  return [...bySlug].sort((a, b) => a[1].localeCompare(b[1]));
}

// Fills the movie picker from the theatre's showtimes and starts it on the
// movie in the URL, if the theatre is showing it. With only one movie on
// there is nothing to pick between, so the picker stays hidden.
function renderMovieSelect() {
  if (!movieSelectEl) {
    // A page whose HTML predates the picker (cached, say): no filter, no crash.
    selectedMovie = null;
    pendingUrlMovie = null;
    return;
  }
  const movies = theatreMovies();
  selectedMovie =
    movies.length > 1 && movies.some(([slug]) => slug === pendingUrlMovie) ? pendingUrlMovie : null;
  pendingUrlMovie = null;

  movieSelectEl.innerHTML = "";
  const all = document.createElement("option");
  all.value = "";
  all.textContent = `All movies (${movies.length})`;
  movieSelectEl.appendChild(all);
  for (const [slug, title] of movies) {
    const option = document.createElement("option");
    option.value = slug;
    option.textContent = title;
    movieSelectEl.appendChild(option);
  }
  movieSelectEl.value = selectedMovie ?? "";
  movieFilterEl.hidden = movies.length < 2;
}

movieSelectEl?.addEventListener("change", () => {
  selectedMovie = movieSelectEl.value || null;
  // The format chips are the ones this movie plays in, so rebuild them, keeping
  // whichever of the chosen formats it still has.
  pendingUrlFormats = [...selectedTags];
  renderFormatFilter();
  syncFiltersToUrl();
  renderCalendar();
});

function renderFormatFilter() {
  const tags = new Set();
  for (const day of currentDays) {
    for (const movie of day.movies) {
      if (!movieVisible(movie)) continue;
      for (const session of movie.sessions) {
        for (const tag of session.formats) tags.add(tag);
      }
    }
  }

  const sortedTags = [...tags].sort();
  // Like the movie pages: picking formats shows just those, and picking none
  // (or all of them) shows everything.
  selectedTags = new Set(
    pendingUrlFormats ? sortedTags.filter((t) => pendingUrlFormats.includes(t)) : []
  );
  if (selectedTags.size === sortedTags.length) selectedTags.clear();
  pendingUrlFormats = null;

  formatFilterEl.innerHTML = "";
  if (sortedTags.length <= 1) return;

  const chips = [];

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "format-clear-btn";
  allBtn.textContent = "All formats";
  formatFilterEl.appendChild(allBtn);

  function updateFilterButtons() {
    allBtn.classList.toggle("active", selectedTags.size === 0);
    allBtn.setAttribute("aria-pressed", String(selectedTags.size === 0));
    for (const chip of chips) {
      const on = selectedTags.has(chip.dataset.tag);
      chip.classList.toggle("active", on);
      chip.setAttribute("aria-pressed", String(on));
    }
  }

  function applyFilter() {
    updateFilterButtons();
    syncFiltersToUrl();
    renderCalendar();
  }

  allBtn.addEventListener("click", () => {
    selectedTags.clear();
    applyFilter();
  });

  for (const tag of sortedTags) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.dataset.tag = tag;
    chip.className = `format-chip tag-${tagSlug(tag)}`;
    chip.textContent = tag;
    chip.addEventListener("click", () => {
      if (selectedTags.has(tag)) selectedTags.delete(tag);
      else selectedTags.add(tag);
      if (selectedTags.size === sortedTags.length) selectedTags.clear();
      applyFilter();
    });
    chips.push(chip);
    formatFilterEl.appendChild(chip);
  }

  updateFilterButtons();
}

// Which region a theatre belongs to, and its "area" label within that
// region (a city for the three named metros, a province for everything
// else).
function regionForTheatre(theatre) {
  return theatre.metro || "other";
}
function areaForTheatre(theatre) {
  return regionForTheatre(theatre) === "other" ? theatre.province : theatre.city;
}
function areaLabel(region, areaKey) {
  return region === "other" ? PROVINCE_NAMES[areaKey] || areaKey : areaKey;
}

// index.html has the region buttons already, so they're on screen before the
// theatre list loads. This builds them for a page served without them.
function renderRegionButtons() {
  regionButtonsEl.innerHTML = "";
  for (const region of REGIONS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "region-button";
    btn.dataset.region = region.key;
    btn.textContent = region.label;
    regionButtonsEl.appendChild(btn);
  }
}

regionButtonsEl.addEventListener("click", (e) => {
  const btn = e.target.closest(".region-button[data-region]");
  // Not before the theatre list loads: there'd be no areas to show.
  if (!btn || allTheatres.length === 0) return;
  currentRegion = btn.dataset.region;
  currentArea = null;
  renderNav();
});

function renderBreadcrumb() {
  breadcrumbEl.innerHTML = "";
  breadcrumbEl.hidden = !currentRegion;
  if (!currentRegion) return;

  const rootLink = document.createElement("button");
  rootLink.type = "button";
  rootLink.className = "breadcrumb-link";
  rootLink.textContent = "All Regions";
  rootLink.addEventListener("click", () => {
    currentRegion = null;
    currentArea = null;
    renderNav();
  });
  breadcrumbEl.appendChild(rootLink);

  breadcrumbEl.appendChild(document.createTextNode(" › "));

  const regionDef = REGIONS.find((r) => r.key === currentRegion);
  if (currentArea) {
    const regionLink = document.createElement("button");
    regionLink.type = "button";
    regionLink.className = "breadcrumb-link";
    regionLink.textContent = regionDef.label;
    regionLink.addEventListener("click", () => {
      currentArea = null;
      renderNav();
    });
    breadcrumbEl.appendChild(regionLink);

    breadcrumbEl.appendChild(document.createTextNode(" › "));

    const areaSpan = document.createElement("span");
    areaSpan.className = "breadcrumb-current";
    areaSpan.textContent = areaLabel(currentRegion, currentArea);
    breadcrumbEl.appendChild(areaSpan);
  } else {
    const regionSpan = document.createElement("span");
    regionSpan.className = "breadcrumb-current";
    regionSpan.textContent = regionDef.label;
    breadcrumbEl.appendChild(regionSpan);
  }
}

function renderAreaButtons() {
  areaButtonsEl.innerHTML = "";
  if (!currentRegion || currentArea) return;

  const areas = new Map(); // areaKey -> theatre[]
  for (const t of allTheatres) {
    if (regionForTheatre(t) !== currentRegion) continue;
    const key = areaForTheatre(t);
    if (!key) continue;
    if (!areas.has(key)) areas.set(key, []);
    areas.get(key).push(t);
  }

  const sortedKeys = [...areas.keys()].sort((a, b) =>
    areaLabel(currentRegion, a).localeCompare(areaLabel(currentRegion, b))
  );

  for (const key of sortedKeys) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "area-button";
    btn.textContent = areaLabel(currentRegion, key);
    btn.addEventListener("click", () => {
      currentArea = key;
      theatreListOpen = true; // they're here to choose a theatre
      renderNav();
    });
    areaButtonsEl.appendChild(btn);
  }
}

function renderTheatreList(theatres) {
  theatreListEl.innerHTML = "";
  if (!currentRegion || !currentArea) return;

  const inArea = allTheatres
    .filter((t) => regionForTheatre(t) === currentRegion && areaForTheatre(t) === currentArea)
    .sort((a, b) => a.name.localeCompare(b.name));

  // A theatre is already showing and the list isn't wanted: one button in its
  // place that brings it back (nothing, if it'd only list that theatre).
  const showing = inArea.some((t) => t.id === currentTheatreId);
  if (showing && !theatreListOpen) {
    if (inArea.length > 1) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "theatre-list-toggle";
      toggle.textContent = `Other theatres in ${areaLabel(currentRegion, currentArea)} (${inArea.length - 1}) ▾`;
      toggle.addEventListener("click", () => {
        theatreListOpen = true;
        renderTheatreList(theatres);
        theatreListEl.querySelector(".theatre-list-item.active")?.focus({ preventScroll: true });
      });
      theatreListEl.appendChild(toggle);
    }
    return;
  }

  for (const theatre of inArea) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "theatre-list-item";
    if (theatre.id === currentTheatreId) btn.classList.add("active");
    btn.textContent = theatre.name;
    btn.addEventListener("click", () =>
      selectTheatre(theatre, theatres, { remember: true, keepList: true, ...currentFilters() })
    );
    theatreListEl.appendChild(btn);
  }
}

function renderNav(theatres = allTheatres) {
  if (currentRegion) {
    regionButtonsEl.hidden = true;
  } else {
    regionButtonsEl.hidden = false;
    if (!regionButtonsEl.childElementCount) renderRegionButtons();
  }
  renderBreadcrumb();
  renderAreaButtons();
  renderTheatreList(theatres);
}

// Loads a theatre's showtimes and keeps the region/breadcrumb/theatre-list
// nav and the URL in sync with the selection (and empties the search box),
// regardless of which of the two pickers (or the initial page load)
// triggered it. `push: false` is used for loads that shouldn't add a new
// history entry (initial load from the URL, and responding to popstate
// itself). `formats` (an array of tag strings) seeds the format filter --
// from a shared link, or carried over from the last theatre by the pickers
// (currentFilters) -- instead of the default "everything selected"; omitting
// it resets the filter to everything. `movie` (a movie slug) does the same
// for the movie picker, which is also what a movie page's theatre links use.
// `keepList: true` (a pick from the area's own theatre list) leaves that list
// open; otherwise it folds up (theatreListOpen).
// `drill: false` loads the theatre's showtimes without auto-drilling the
// nav into its region/area, leaving the top-level region buttons showing --
// used for the no-slug landing page, which also keeps its own URL and title
// so the home page doesn't present itself as the default theatre's page.
// `remember: true` (the pickers' own choices, not loads from a URL) saves the
// theatre to open next time the visitor arrives at the home page.
function selectTheatre(
  theatre,
  theatres,
  { push = true, formats = null, movie = null, drill = true, remember = false, keepList = false } = {}
) {
  if (remember) storeTheatre(theatre);
  currentTheatreId = theatre.id;
  currentRegion = drill ? regionForTheatre(theatre) : null;
  currentArea = drill ? areaForTheatre(theatre) : null;
  theatreListOpen = keepList;
  // The heading names the theatre, so the search box stays empty and ready
  // to type in. With the name in it, a search had to start by clearing it.
  theatreSearchEl.value = "";
  updateSearchClearVisibility();
  renderNav(theatres);
  pendingUrlFormats = formats;
  pendingUrlMovie = movie;
  loadTheatre(theatre, theatres);

  if (!drill) {
    document.title = HOME_TITLE;
    return;
  }
  document.title = `${theatre.name} Showtimes | CineScan`;

  const url = theatreUrl(theatre.slug);
  if (formats) {
    url.searchParams.set("formats", formats.join(","));
  } else {
    url.searchParams.delete("formats");
  }
  if (movie) {
    url.searchParams.set("movie", movie);
  } else {
    url.searchParams.delete("movie");
  }
  if (push) {
    history.pushState({ theatreSlug: theatre.slug }, "", url);
  } else {
    history.replaceState({ theatreSlug: theatre.slug }, "", url);
  }
}

// Strips accents so "Montreal" matches "Montréal", "Quebec" matches
// "Québec", etc.
function normalize(str) {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

// The dropdown works as a combobox: focus stays in the search box while the
// arrow keys move a highlight through the options (aria-activedescendant),
// and Enter picks the highlighted one. Typing highlights the first match, so
// type-and-Enter goes straight to the top result.
let activeOption = -1;

function dropdownOptions() {
  return [...theatreDropdownEl.querySelectorAll(".theatre-option")];
}

function setDropdownOpen(open) {
  theatreDropdownEl.hidden = !open;
  theatreSearchEl.setAttribute("aria-expanded", String(open));
  if (!open) setActiveOption(-1);
}

function setActiveOption(index, { scroll = false } = {}) {
  activeOption = index;
  const options = dropdownOptions();
  options.forEach((option, i) => {
    option.classList.toggle("active", i === index);
    option.setAttribute("aria-selected", String(i === index));
  });
  const option = options[index];
  if (!option) {
    theatreSearchEl.removeAttribute("aria-activedescendant");
    return;
  }
  theatreSearchEl.setAttribute("aria-activedescendant", option.id);
  if (scroll) {
    // Scroll the list rather than the page, keeping the province heading
    // in view above the first option of each group.
    const heading = option.previousElementSibling?.matches(".theatre-group-heading")
      ? option.previousElementSibling
      : option;
    const bottom = option.offsetTop + option.offsetHeight;
    if (heading.offsetTop < theatreDropdownEl.scrollTop) {
      theatreDropdownEl.scrollTop = heading.offsetTop;
    } else if (bottom > theatreDropdownEl.scrollTop + theatreDropdownEl.clientHeight) {
      theatreDropdownEl.scrollTop = bottom - theatreDropdownEl.clientHeight;
    }
  }
}

function renderTheatreDropdown(theatres, query) {
  theatreDropdownEl.innerHTML = "";
  const q = normalize(query.trim());
  const matches = q
    ? theatres.filter(
        (t) => normalize(t.name).includes(q) || normalize(t.city || "").includes(q)
      )
    : theatres;

  if (matches.length === 0) {
    const empty = document.createElement("p");
    empty.className = "theatre-dropdown-empty";
    empty.setAttribute("role", "option"); // a listbox may only hold options and groups
    empty.setAttribute("aria-disabled", "true");
    empty.textContent = "No theatres match.";
    theatreDropdownEl.appendChild(empty);
    setActiveOption(-1);
    return;
  }

  const byProvince = new Map();
  for (const t of matches) {
    const key = t.province || "Other";
    if (!byProvince.has(key)) byProvince.set(key, []);
    byProvince.get(key).push(t);
  }

  // The province of the theatre on show comes first, since someone switching
  // theatres is most likely after one nearby; the rest follow by name.
  const homeProvince = theatres.find((t) => t.id === currentTheatreId)?.province;
  const provinces = [...byProvince.keys()].sort((a, b) => {
    if ((a === homeProvince) !== (b === homeProvince)) return a === homeProvince ? -1 : 1;
    const nameA = PROVINCE_NAMES[a] || a;
    const nameB = PROVINCE_NAMES[b] || b;
    return nameA.localeCompare(nameB);
  });

  let optionCount = 0;
  for (const province of provinces) {
    const group = document.createElement("div");
    group.className = "theatre-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", `theatre-group-${province}`);

    const heading = document.createElement("p");
    heading.className = "theatre-group-heading";
    heading.id = `theatre-group-${province}`;
    heading.textContent = PROVINCE_NAMES[province] || province;
    group.appendChild(heading);

    for (const theatre of byProvince.get(province).sort((a, b) => a.name.localeCompare(b.name))) {
      const index = optionCount++;
      const item = document.createElement("button");
      item.type = "button";
      item.id = `theatre-option-${theatre.id}`;
      item.className = "theatre-option";
      item.setAttribute("role", "option");
      item.tabIndex = -1;
      item.textContent = theatre.city ? `${theatre.name} — ${theatre.city}` : theatre.name;
      item.addEventListener("mouseenter", () => setActiveOption(index));
      item.addEventListener("click", () => {
        setDropdownOpen(false);
        selectTheatre(theatre, theatres, { remember: true, ...currentFilters() });
      });
      group.appendChild(item);
    }
    theatreDropdownEl.appendChild(group);
  }
  setActiveOption(q ? 0 : -1);
}

function updateSearchClearVisibility() {
  theatreSearchClearEl.hidden = theatreSearchEl.value.length === 0;
}

function setupTheatrePicker(theatres) {
  theatreSearchEl.addEventListener("focus", () => {
    renderTheatreDropdown(theatres, theatreSearchEl.value);
    setDropdownOpen(true);
  });
  theatreSearchEl.addEventListener("input", () => {
    renderTheatreDropdown(theatres, theatreSearchEl.value);
    setDropdownOpen(true);
    updateSearchClearVisibility();
  });
  // relatedTarget is the element about to receive focus, so a click on a
  // dropdown item (a <button>) is correctly recognized as "still inside"
  // and doesn't hide the dropdown out from under the click.
  theatreSearchEl.addEventListener("focusout", (e) => {
    if (!theatreDropdownEl.contains(e.relatedTarget)) {
      setDropdownOpen(false);
    }
  });
  theatreSearchEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setDropdownOpen(false);
      theatreSearchEl.blur();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const wasClosed = theatreDropdownEl.hidden;
      if (wasClosed) {
        renderTheatreDropdown(theatres, theatreSearchEl.value);
        setDropdownOpen(true);
      }
      const count = dropdownOptions().length;
      if (count === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      const from = wasClosed ? -1 : activeOption;
      // No highlight yet: Down starts at the first option, Up at the last.
      const next = from === -1 ? (step === 1 ? 0 : count - 1) : (from + step + count) % count;
      setActiveOption(next, { scroll: true });
    } else if (e.key === "Enter" && !e.isComposing && !theatreDropdownEl.hidden) {
      const option = dropdownOptions()[activeOption];
      if (option) {
        e.preventDefault();
        option.click();
        theatreSearchEl.blur(); // closes the on-screen keyboard
      }
    }
  });

  theatreSearchClearEl.addEventListener("click", () => {
    theatreSearchEl.value = "";
    updateSearchClearVisibility();
    renderTheatreDropdown(theatres, "");
    setDropdownOpen(true);
    theatreSearchEl.focus();
  });
}

// Counts loads, so showtimes that arrive after another theatre was picked are
// dropped instead of replacing that theatre's.
let loadCount = 0;

// What sits between the header and the calendar. While a theatre loads it
// keeps its place, dimmed and unusable, and the new theatre's replaces it.
// Emptied instead, everything under it would jump down the screen when the
// showtimes arrived (a layout shift).
const loadingEls = [movieFilterEl, formatFilterEl, dateBarEl, updatedEl].filter(Boolean);

function setLoading(on) {
  for (const el of loadingEls) {
    el.classList.toggle("is-loading", on);
    el.inert = on;
  }
}

// Empties what loadingEls would show for a theatre whose showtimes are unknown.
function clearTheatreControls() {
  currentDays = [];
  formatFilterEl.innerHTML = "";
  if (movieFilterEl) movieFilterEl.hidden = true;
  renderDateBar([]);
  updatedEl.textContent = "";
}

async function loadTheatre(theatre, theatres) {
  const load = ++loadCount;
  theatreNameEl.textContent = `Showtimes at ${theatre.name}`;
  setLoading(true);
  // The first load keeps the page as served: build-site.mjs pre-renders the
  // filters and a now-playing list. A later one holds the calendar's height
  // until the showtimes come, so the footer doesn't rise and fall back.
  if (load > 1) {
    calendarEl.style.minHeight = `${calendarEl.offsetHeight}px`;
    calendarEl.innerHTML = '<p class="loading">Loading showtimes&hellip;</p>';
  }

  try {
    const res = await fetch(theatre.file, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (load !== loadCount) return;

    auditoriums = data.auditoriums || {};
    currentDays = data.days || [];
    currentToday = todayAt(theatre);

    updatedEl.textContent = "";
    if (data.updatedAt) {
      const formatted = new Date(data.updatedAt).toLocaleString("en-US", {
        timeZone: "America/Toronto",
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
      updatedEl.textContent = `Last updated ${formatted}`;
      updatedAtLabel = formatted;
    }

    renderMovieSelect();
    renderFormatFilter();
    // The URL got the filters asked for; this theatre may lack some of them.
    syncFiltersToUrl();
    renderCalendar();
  } catch (err) {
    if (load !== loadCount) return;
    // The filters and date bar still belong to the theatre shown before.
    clearTheatreControls();
    calendarEl.innerHTML = `<p class="error">Couldn't load showtimes: ${err.message}</p>`;
  }
  setLoading(false);
  calendarEl.style.minHeight = "";
}

function parseFormatsParam(params) {
  const raw = params.get("formats");
  return raw ? raw.split(",") : null;
}

function theatreUrl(slug) {
  const url = new URL(location.href);
  if (PATH_ROUTING) {
    url.pathname = new URL(`theatres/${slug}/`, document.baseURI).pathname;
    url.searchParams.delete("theatre");
  } else {
    url.searchParams.set("theatre", slug);
  }
  return url;
}

function slugFromPath() {
  if (!PATH_ROUTING) return null;
  const rootPath = new URL(document.baseURI).pathname;
  const match =
    location.pathname.startsWith(rootPath) &&
    location.pathname.slice(rootPath.length).match(/^theatres\/([^/]+)\/(?:index\.html)?$/);
  return match ? match[1] : null;
}

// Whether this document was served as a theatre's own page, and so carries
// that theatre's title/description/canonical rather than the home page's.
const STARTED_ON_THEATRE_PAGE = Boolean(slugFromPath());

function showTheatreFromLocation() {
  // The ?theatre= fallback also keeps links shared before path routing
  // working; selectTheatre then rewrites them to the theatre's path.
  const slug = slugFromPath() || new URLSearchParams(location.search).get("theatre");
  const urlTheatre = slug && allTheatres.find((t) => t.slug === slug);
  if (!urlTheatre && STARTED_ON_THEATRE_PAGE) {
    location.reload(); // e.g. Back to the home URL: load the real home page
    return;
  }
  // Without a theatre in the URL, a returning visitor gets the one they last
  // picked, shown like any theatre page (nav drilled in, URL and title to
  // match). Everyone else, crawlers included, gets the default under the
  // home URL.
  const stored = !urlTheatre && readStoredTheatre();
  const remembered = stored && allTheatres.find((t) => t.slug === stored.slug);
  const theatre =
    urlTheatre ||
    remembered ||
    allTheatres.find((t) => t.id === DEFAULT_THEATRE_ID) ||
    allTheatres[0];
  const params = new URLSearchParams(location.search);
  selectTheatre(theatre, allTheatres, {
    push: false,
    formats: parseFormatsParam(params),
    movie: params.get("movie"),
    drill: Boolean(urlTheatre || remembered),
  });
}

async function main() {
  // The heading still says the default theatre until the list below loads,
  // which would flash the wrong name at a returning visitor.
  const stored = readStoredTheatre();
  if (stored && !slugFromPath() && !new URLSearchParams(location.search).get("theatre")) {
    theatreNameEl.textContent = `Showtimes at ${stored.name}`;
  }

  try {
    const res = await fetch("data/theatres.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const theatres = await res.json();
    allTheatres = theatres;

    setupTheatrePicker(theatres);

    window.addEventListener("popstate", showTheatreFromLocation);
    showTheatreFromLocation();
  } catch (err) {
    clearTheatreControls(); // the page's pre-rendered ones, never wired up
    calendarEl.innerHTML = `<p class="error">Couldn't load theatres: ${err.message}</p>`;
  }
}

main();
