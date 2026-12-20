const $ = (s) => document.querySelector(s);
const PAGE_SIZE = 20;
const MAX_CLIP_CONTRIBUTORS = 10;
const MAX_RAIGBAITER_NOMINEES = 10;
const BEST_CLIP_CATEGORY = "Najlepszy klip roku";
const TABS = { galeria: "gallery", zwyciezcy: "winners", raigbaiter: "raigbaiter", admin: "admin" };
const state = {
  categories: [],
  settings: null,
  filter: "",
  page: 0,
  hasMore: true,
  busy: false,
  adminPage: 0,
  adminMore: false,
  saving: false,
  deletingAll: false,
  tab: "gallery",
  discordUsers: [],
  discordUsersError: null,
  contributorClip: null,
  selectedContributorIds: new Set(),
  poll: null,
  selectedNomineeId: null,
  selectedRaigbaiterIds: new Set(),
};

function toast(message, type = "") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4000);
}

async function api(url, options) {
  const response = await fetch(url, options);
  let body = {};
  try { body = await response.json(); } catch { /* brak treści */ }
  if (!response.ok) {
    const error = new Error(body.error || "Wystąpił błąd. Spróbuj ponownie.");
    error.status = response.status;
    throw error;
  }
  return body;
}

function youtubeId(url) {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1, 12);
    if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (u.pathname === "/watch") return u.searchParams.get("v");
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/);
      return m ? m[1] : null;
    }
  } catch { /* zły adres */ }
  return null;
}

/* ---------- Nawigacja ---------- */
function showTab(tab, push = true) {
  state.tab = tab;
  for (const name of ["gallery", "winners", "raigbaiter", "admin"]) {
    $(`#section-${name}`).classList.toggle("hidden", name !== tab);
    const button = $(`#btn-tab-${name}`);
    if (name === tab) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
  }
  const slug = Object.keys(TABS).find((key) => TABS[key] === tab);
  if (push && location.hash !== `#${slug}`) history.pushState(null, "", `#${slug}`);
  window.scrollTo({ top: 0 });
  if (tab === "gallery") refreshSettings().then(() => loadClips(true));
  else if (tab === "winners") loadWinners();
  else if (tab === "raigbaiter") loadRaigbaiterPoll();
  else if (tab === "admin") loadAdminSession();
}
for (const [slug, tab] of Object.entries(TABS)) {
  $(`#btn-tab-${tab}`).addEventListener("click", () => showTab(tab));
}
window.addEventListener("popstate", () => showTab(TABS[location.hash.slice(1)] ?? "gallery", false));

/* ---------- Ustawienia i etap konkursu ---------- */
async function refreshSettings() {
  try {
    const [settings, categories] = await Promise.all([
      api("/api/site-settings"),
      api("/api/categories"),
    ]);
    state.settings = settings;
    state.categories = categories.categories;
    if (state.settings.nextVotingCategory && state.categories.includes(state.settings.nextVotingCategory)) {
      state.filter = state.settings.nextVotingCategory;
    } else if (state.settings.categoryVotingFinalized && state.settings.finalistCount > 0) {
      state.filter = BEST_CLIP_CATEGORY;
    } else if (!state.categories.includes(state.filter)) {
      state.filter = state.categories[0] ?? "";
    }
  } catch (error) {
    state.settings = null;
    toast(`Nie udało się pobrać ustawień: ${error.message}`, "err");
  }
  renderChips();
  applySettings();
}

function applySettings() {
  const s = state.settings;
  const voting = s?.votingCategories?.length ?? 0;
  $("#btn-tab-gallery").textContent = voting ? "Głosowanie i galeria" : "Galeria";
  $("#gallery-subtitle").textContent = voting
    ? `Głosowanie trwa w ${voting} z ${state.categories.length} kategorii. Głosuj po kolei — teraz: ${s.nextVotingCategory ?? "brak kolejnej kategorii do głosowania"}.`
    : s?.categoryVotingFinalized
      ? "Głosowanie kategorii zakończone. Finał na najlepszy klip roku uruchomi administrator."
      : "Zobacz klipy w wybranej kategorii. Głosowanie jeszcze się nie zaczęło.";
  $("#voting-progress").textContent = voting
    ? s.nextVotingCategory
      ? `Następna do głosowania: ${s.nextVotingCategory}. Po oddaniu głosu odblokuje się kolejna.`
      : "Dziękujemy — oddano już głosy we wszystkich aktywnych kategoriach."
    : "Każdy może oddać po jednym anonimowym głosie w każdej kategorii.";
}

/* ---------- Galeria ---------- */
function openLightbox(clip) {
  const body = $("#lightbox-body");
  const id = clip.videoUrl ? youtubeId(clip.videoUrl) : null;
  let node;
  if (clip.mediaUrl && clip.mediaType?.startsWith("video/")) {
    node = Object.assign(document.createElement("video"), { src: clip.mediaUrl, controls: true, autoplay: true, playsInline: true });
  } else if (clip.mediaUrl) {
    node = Object.assign(document.createElement("img"), { src: clip.mediaUrl, alt: clip.caption });
  } else if (id) {
    node = Object.assign(document.createElement("iframe"), {
      src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1`,
      title: clip.caption, allowFullscreen: true,
    });
    node.allow = "autoplay; encrypted-media; picture-in-picture";
  } else {
    node = document.createElement("div");
    node.className = "ext";
    const link = Object.assign(document.createElement("a"), { href: clip.videoUrl, target: "_blank", rel: "noopener noreferrer", textContent: "Otwórz klip w nowej karcie" });
    node.append(link);
  }
  body.replaceChildren(node);
  $("#lightbox").showModal();
}
$("#lightbox-close").addEventListener("click", () => $("#lightbox").close());
$("#lightbox").addEventListener("click", (event) => { if (event.target.id === "lightbox") event.target.close(); });
$("#lightbox").addEventListener("close", () => $("#lightbox-body").replaceChildren());

function createThumb(clip) {
  const id = clip.videoUrl ? youtubeId(clip.videoUrl) : null;
  const thumb = document.createElement("button");
  thumb.type = "button";
  thumb.className = "clip-thumb";
  thumb.setAttribute("aria-label", `Odtwórz: ${clip.caption}`);
  if (clip.mediaUrl && clip.mediaType?.startsWith("video/")) {
    const video = Object.assign(document.createElement("video"), { src: `${clip.mediaUrl}#t=0.1`, preload: "metadata", muted: true, playsInline: true });
    thumb.append(video);
  } else if (clip.mediaUrl) {
    thumb.append(Object.assign(document.createElement("img"), { src: clip.mediaUrl, alt: "", loading: "lazy" }));
  } else if (id) {
    thumb.append(Object.assign(document.createElement("img"), { src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, alt: "", loading: "lazy" }));
  } else {
    thumb.classList.add("plain");
    thumb.textContent = "Link zewnętrzny";
  }
  if (!thumb.classList.contains("plain")) {
    const glare = document.createElement("span");
    glare.className = "glare";
    glare.setAttribute("aria-hidden", "true");
    const play = document.createElement("span");
    play.className = "play";
    play.setAttribute("aria-hidden", "true");
    play.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5v13l11-6.5z" fill="currentColor"/></svg>';
    thumb.append(glare, play);
  }
  thumb.addEventListener("click", () => openLightbox(clip));
  return thumb;
}

function createContributorList(contributors) {
  if (!contributors?.length) return null;
  const list = document.createElement("div");
  list.className = "clip-contributors";
  list.setAttribute("aria-label", "Użytkownicy przypisani do klipu");
  for (const user of contributors) {
    const item = document.createElement("span");
    item.className = "clip-contributor";
    const avatar = Object.assign(document.createElement("img"), {
      src: user.avatarUrl,
      alt: "",
      loading: "lazy",
      title: user.displayName,
    });
    const name = Object.assign(document.createElement("span"), { textContent: user.displayName });
    item.append(avatar, name);
    list.append(item);
  }
  return list;
}

function createClipCard(clip, rank) {
  const card = document.createElement("article");
  card.className = `clip-card${rank === 1 ? " rank-1" : ""}`;
  card.dataset.category = clip.category;
  if (rank) {
    const badge = document.createElement("span");
    badge.className = "rank";
    badge.textContent = `#${rank}`;
    card.append(badge);
  }
  card.append(createThumb(clip));

  const content = document.createElement("div");
  content.className = "clip-content";
  const title = document.createElement("h3");
  title.textContent = clip.caption;
  const category = document.createElement("p");
  category.className = "clip-category";
  category.textContent = clip.category;
  content.append(title, category);
  const contributors = createContributorList(clip.contributors);
  if (contributors) content.append(contributors);

  if (state.settings?.votingCategories?.includes(clip.category)) {
    const actions = document.createElement("div");
    actions.className = "clip-actions";
    const count = document.createElement("span");
    count.className = "votes";
    count.textContent = `${clip.votes} ${clip.votes === 1 ? "głos" : "głosów"}`;
    const vote = document.createElement("button");
    vote.type = "button";
    vote.className = `btn-secondary vote-button${clip.hasVoted ? " voted" : ""}`;
    vote.dataset.clipId = clip.id;
    const canVote = state.settings.nextVotingCategory === clip.category;
    vote.textContent = clip.hasVotedCategory
      ? clip.hasVoted ? "Twój głos" : "Głos oddany"
      : canVote ? "Głosuj" : state.settings.nextVotingCategory
        ? `Najpierw: ${state.settings.nextVotingCategory}`
        : "Głosowanie zakończone";
    vote.disabled = clip.hasVotedCategory || !canVote;
    vote.addEventListener("click", async () => {
      vote.disabled = true;
      try {
        const result = await api(`/api/clips/${encodeURIComponent(clip.id)}/vote`, { method: "POST" });
        count.textContent = `${result.votes} ${result.votes === 1 ? "głos" : "głosów"}`;
        state.settings.nextVotingCategory = result.nextVotingCategory;
        if (result.nextVotingCategory) state.filter = result.nextVotingCategory;
        renderChips();
        applySettings();
        toast("Twój głos został zapisany.", "ok");
        await loadClips(true);
      } catch (error) {
        toast(error.message, "err");
        if (error.status === 409) {
          loadClips(true);
        } else {
          vote.disabled = false;
          if (error.status === 403) { await refreshSettings(); loadClips(true); }
        }
      }
    });
    actions.append(count, vote);
    content.append(actions);
  }
  card.append(content);
  return card;
}

function renderChips() {
  const chips = $("#chips");
  chips.replaceChildren(...state.categories.map((category) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = state.filter === category ? "on" : "";
    chip.textContent = category;
    chip.setAttribute("aria-pressed", String(state.filter === category));
    chip.addEventListener("click", () => {
      state.filter = category;
      renderChips();
      loadClips(true);
    });
    return chip;
  }));
  chips.querySelector(".on")?.scrollIntoView({ inline: "center", block: "nearest" });
}

async function loadClips(reset = false) {
  if (state.busy || (!state.hasMore && !reset)) return;
  state.busy = true;
  const grid = $("#gallery-grid");
  $("#gallery-error").classList.add("hidden");
  $("#gallery-empty").classList.add("hidden");
  if (reset) {
    state.page = 0;
    state.hasMore = true;
    grid.replaceChildren(...Array.from({ length: 6 }, () => Object.assign(document.createElement("div"), { className: "skeleton" })));
  }
  const params = new URLSearchParams({ page: String(state.page), limit: String(PAGE_SIZE) });
  if (state.filter) params.set("category", state.filter);
  try {
    const result = await api(`/api/clips?${params}`);
    if (state.settings) {
      state.settings.nextVotingCategory = result.nextVotingCategory;
      applySettings();
    }
    if (reset) grid.replaceChildren();
    const ranked = Boolean(state.filter) && state.settings?.votingCategories?.includes(state.filter);
    result.clips.forEach((clip, index) => {
      const rank = ranked && state.page === 0 && index < 3 && clip.votes > 0 ? index + 1 : 0;
      const card = createClipCard(clip, rank);
      grid.append(card);
      revealObserver.observe(card);
      tiltObserver(card.querySelector(".clip-thumb"));
    });
    state.hasMore = result.hasMore;
    state.page += 1;
    $("#gallery-empty").classList.toggle("hidden", grid.childElementCount !== 0);
    $("#btn-load-more").classList.toggle("hidden", !state.hasMore);
  } catch (error) {
    if (reset) grid.replaceChildren();
    $("#gallery-error").textContent = error.message;
    $("#gallery-error").classList.remove("hidden");
  } finally {
    state.busy = false;
  }
}
$("#btn-load-more").addEventListener("click", () => loadClips());
new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && state.tab === "gallery" && state.page > 0) loadClips();
}, { rootMargin: "400px" }).observe($("#gallery-sentinel"));

function createWinnerCard(category, clips) {
  const card = document.createElement("article");
  card.className = "winner-card";
  const heading = Object.assign(document.createElement("h3"), { textContent: category });
  card.append(heading);
  if (clips.length === 0) {
    card.classList.add("winner-empty");
    card.append(Object.assign(document.createElement("p"), { textContent: "Brak głosów w tej kategorii." }));
    return card;
  }
  if (clips.length > 1) {
    card.append(Object.assign(document.createElement("p"), {
      className: "winner-votes",
      textContent: `Remis — ${clips.length} zwycięzców`,
    }));
  }
  for (const clip of clips) {
    const entry = document.createElement("div");
    entry.className = "winner-entry";
    entry.append(createThumb(clip));
    entry.append(Object.assign(document.createElement("h4"), { textContent: clip.caption }));
    entry.append(Object.assign(document.createElement("p"), {
      className: "winner-votes",
      textContent: `${clip.votes} ${clip.votes === 1 ? "głos" : "głosów"}`,
    }));
    card.append(entry);
  }
  return card;
}

async function loadWinners() {
  const grid = $("#winners-grid");
  $("#winners-error").classList.add("hidden");
  $("#winners-empty").classList.add("hidden");
  grid.replaceChildren();
  try {
    const result = await api("/api/winners");
    const hasWinners = result.winners.some(({ clips }) => clips.length > 0);
    grid.replaceChildren(...result.winners.map(({ category, clips }) => createWinnerCard(category, clips)));
    $("#winners-empty").classList.toggle("hidden", hasWinners);
  } catch (error) {
    $("#winners-error").textContent = error.message;
    $("#winners-error").classList.remove("hidden");
  }
}

function renderRaigbaiterPoll() {
  const options = $("#raigbaiter-options");
  options.replaceChildren();
  const poll = state.poll;
  if (!poll) return;
  $("#raigbaiter-title").textContent = poll.title;
  $("#raigbaiter-description").textContent = poll.enabled
    ? "Wybierz jedną osobę. Głosowanie jest anonimowe."
    : "Głosowanie jest obecnie zamknięte.";
  $("#raigbaiter-status").textContent = poll.enabled
    ? poll.hasVoted ? "Twój anonimowy głos został już zapisany." : "Możesz oddać jeden głos z tej przeglądarki."
    : "Administrator nie uruchomił jeszcze głosowania.";
  $("#raigbaiter-status").classList.remove("hidden");
  for (const nominee of poll.nominees) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "raigbaiter-option";
    option.setAttribute("aria-pressed", String(state.selectedNomineeId === nominee.id));
    option.disabled = !poll.enabled || poll.hasVoted;
    const avatar = Object.assign(document.createElement("img"), {
      src: nominee.avatarUrl,
      alt: "",
      loading: "lazy",
    });
    const details = document.createElement("span");
    details.className = "raigbaiter-option-details";
    details.append(
      Object.assign(document.createElement("strong"), { textContent: nominee.displayName }),
      Object.assign(document.createElement("small"), { textContent: `${nominee.votes} ${nominee.votes === 1 ? "głos" : "głosów"}` }),
    );
    const check = Object.assign(document.createElement("span"), {
      className: "raigbaiter-check",
      textContent: state.selectedNomineeId === nominee.id || poll.votedFor === nominee.id ? "✓" : "",
    });
    check.setAttribute("aria-hidden", "true");
    option.append(avatar, details, check);
    option.addEventListener("click", () => {
      state.selectedNomineeId = nominee.id;
      renderRaigbaiterPoll();
    });
    options.append(option);
  }
  const voteButton = $("#btn-raigbaiter-vote");
  voteButton.classList.toggle("hidden", !poll.enabled || poll.hasVoted || poll.nominees.length === 0);
  voteButton.disabled = !state.selectedNomineeId;
}

async function loadRaigbaiterPoll() {
  $("#raigbaiter-error").classList.add("hidden");
  try {
    state.poll = await api("/api/raigbaiter");
    state.selectedNomineeId = state.poll.votedFor ?? null;
    renderRaigbaiterPoll();
  } catch (error) {
    state.poll = null;
    $("#raigbaiter-options").replaceChildren();
    $("#btn-raigbaiter-vote").classList.add("hidden");
    $("#raigbaiter-error").textContent = error.message;
    $("#raigbaiter-error").classList.remove("hidden");
  }
}

$("#btn-raigbaiter-vote").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (!state.selectedNomineeId) return;
  button.disabled = true;
  try {
    await api("/api/raigbaiter/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nomineeId: state.selectedNomineeId }),
    });
    toast("Twój anonimowy głos został zapisany.", "ok");
    await loadRaigbaiterPoll();
  } catch (error) {
    toast(error.message, "err");
    if (error.status === 409) await loadRaigbaiterPoll();
    else button.disabled = false;
  }
});

/* ---------- Panel administratora ---------- */
const showAdmin = (loggedIn) => {
  $("#admin-login-form").classList.toggle("hidden", loggedIn);
  $("#admin-dashboard").classList.toggle("hidden", !loggedIn);
};

async function loadAdminSession() {
  try {
    const session = await api("/api/admin/session");
    state.settings = session.settings;
    applySettings();
    updateAdminControls();
    showAdmin(true);
    await Promise.all([loadAdminClips(true), loadRaigbaiterAdmin()]);
  } catch {
    showAdmin(false);
  }
}

async function loadDiscordUsers() {
  try {
    const result = await api("/api/admin/discord-users");
    state.discordUsers = result.users;
    state.discordUsersError = null;
    if ($("#contributors-dialog").open) renderContributorOptions();
  } catch (error) {
    state.discordUsers = [];
    state.discordUsersError = error.message;
    $("#contributors-picker-status").textContent = `Nie udało się pobrać użytkowników Discorda: ${error.message}`;
  }
}

async function loadRaigbaiterAdmin() {
  try {
    const poll = await api("/api/admin/raigbaiter");
    state.discordUsers = poll.users;
    state.discordUsersError = null;
    state.selectedRaigbaiterIds = new Set(poll.nomineeIds);
    $("#raigbaiter-admin-title").value = poll.title;
    $("#raigbaiter-enabled").checked = poll.enabled;
    renderRaigbaiterAdminUsers(poll.votes);
  } catch (error) {
    state.discordUsersError = error.message;
    $("#raigbaiter-admin-error").textContent = error.message;
    $("#raigbaiter-admin-error").classList.remove("hidden");
  }
}

function renderRaigbaiterAdminUsers(votes = []) {
  const query = $("#raigbaiter-search").value.trim().toLocaleLowerCase();
  const users = state.discordUsers.filter((user) =>
    `${user.displayName} ${user.username}`.toLocaleLowerCase().includes(query)
  );
  const list = $("#raigbaiter-admin-users");
  const selectedCount = state.selectedRaigbaiterIds.size;
  const note = state.discordUsers.length === 0
    ? state.discordUsersError
      ? `Nie udało się pobrać użytkowników: ${state.discordUsersError}`
      : "Brak zaimportowanych użytkowników. Uruchom importera Discorda."
    : `Wybrano ${selectedCount} z ${MAX_RAIGBAITER_NOMINEES} kandydatów.`
      + (votes.length ? ` Aktualne głosy: ${votes.map(({ count }) => count).reduce((sum, count) => sum + count, 0)}.` : "");
  $("#raigbaiter-admin-status").textContent = note;
  list.replaceChildren(...users.map((user) => {
    const selected = state.selectedRaigbaiterIds.has(user.id);
    const option = Object.assign(document.createElement("button"), {
      type: "button",
      className: "raigbaiter-admin-option",
    });
    option.setAttribute("aria-pressed", String(selected));
    const avatar = Object.assign(document.createElement("img"), {
      src: user.avatarUrl,
      alt: "",
      loading: "lazy",
    });
    const name = Object.assign(document.createElement("span"), { textContent: user.displayName });
    option.append(avatar, name);
    option.addEventListener("click", () => {
      if (selected) {
        state.selectedRaigbaiterIds.delete(user.id);
      } else if (state.selectedRaigbaiterIds.size >= MAX_RAIGBAITER_NOMINEES) {
        toast(`Możesz wybrać maksymalnie ${MAX_RAIGBAITER_NOMINEES} kandydatów.`, "err");
        return;
      } else {
        state.selectedRaigbaiterIds.add(user.id);
      }
      renderRaigbaiterAdminUsers(votes);
    });
    return option;
  }));
}

async function saveRaigbaiterAdmin() {
  const saveButton = $("#btn-save-raigbaiter");
  saveButton.disabled = true;
  $("#raigbaiter-admin-error").classList.add("hidden");
  try {
    await api("/api/admin/raigbaiter", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: $("#raigbaiter-admin-title").value,
        enabled: $("#raigbaiter-enabled").checked,
        nomineeIds: [...state.selectedRaigbaiterIds],
      }),
    });
    toast("Ankieta została zapisana.", "ok");
    await loadRaigbaiterAdmin();
    if (state.tab === "raigbaiter") await loadRaigbaiterPoll();
  } catch (error) {
    $("#raigbaiter-admin-error").textContent = error.message;
    $("#raigbaiter-admin-error").classList.remove("hidden");
  } finally {
    saveButton.disabled = false;
  }
}

function updateAdminControls() {
  const uploads = state.settings?.uploadsEnabled === true;
  const enabled = state.settings?.votingCategories ?? [];
  const finalized = state.settings?.categoryVotingFinalized === true;
  $("#admin-voting-status").textContent = uploads
    ? "Głosowanie na klipy jest zablokowane, gdy przesyłanie jest włączone."
    : finalized
      ? `Głosowanie kategorii zamknięte. Przygotowano ${state.settings.finalistCount} finalistów.`
      : `Włączone w ${enabled.length} z ${state.categories.length} kategorii. Głosy są odblokowywane po kolei.`;
  $("#admin-finalists-status").textContent = finalized
    ? state.settings.finalistCount > 0
      ? "Finał „Najlepszy klip roku” jest gotowy. Włącz go osobno w ustawieniach kategorii, kiedy będzie na żywo."
      : "Głosowanie zamknięte, ale nie było zwycięskich klipów z głosami do finału."
    : "Zamknięcie zapisze zwycięzców kategorii, uwzględni remisy i przeniesie finalistów do osobnej kategorii. Zdjęcia z Artysty i Antyartysty roku nie trafią do finału.";
  $("#btn-delete-all-clips").disabled = state.saving || state.deletingAll || uploads;
  $("#btn-enable-all-voting").disabled = state.saving || uploads || finalized;
  $("#btn-finalize-voting").disabled = state.saving || uploads || finalized
    || !enabled.some((category) => category !== BEST_CLIP_CATEGORY);
  $("#admin-voting-categories").replaceChildren(...state.categories.map((category) => {
    const row = document.createElement("div");
    row.className = "admin-voting-category";
    const label = Object.assign(document.createElement("span"), { textContent: category });
    const on = enabled.includes(category);
    const button = Object.assign(document.createElement("button"), { type: "button", className: "btn-secondary", textContent: on ? "Wyłącz" : "Włącz" });
    button.disabled = state.saving || uploads || (finalized && category !== BEST_CLIP_CATEGORY);
    button.addEventListener("click", () => saveSetting("votingCategory", !on, category));
    row.append(label, button);
    return row;
  }));
}

async function finalizeVoting() {
  if (!window.confirm(
    "Zamknąć głosowanie we wszystkich kategoriach i przenieść zwycięskie klipy do finału „Najlepszy klip roku”? Remisy przechodzą dalej, zdjęcia z Artysty i Antyartysty roku są wykluczone."
  )) return;

  state.saving = true;
  updateAdminControls();
  $("#admin-settings-error").classList.add("hidden");
  try {
    const result = await api("/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setting: "finalizeVoting" }),
    });
    state.settings = result.settings;
    state.categories = (await api("/api/categories")).categories;
    if (result.finalistCount > 0) state.filter = BEST_CLIP_CATEGORY;
    renderChips();
    applySettings();
    await loadAdminClips(true);
    toast(`Głosowanie zamknięte. Do finału przechodzi ${result.finalistCount} klipów.`, "ok");
  } catch (error) {
    $("#admin-settings-error").textContent = error.message;
    $("#admin-settings-error").classList.remove("hidden");
  } finally {
    state.saving = false;
    updateAdminControls();
  }
}

async function saveSetting(setting, enabled, category) {
  state.saving = true;
  updateAdminControls();
  $("#admin-settings-error").classList.add("hidden");
  try {
    const result = await api("/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setting, enabled, ...(category ? { category } : {}) }),
    });
    state.settings = result.settings;
    applySettings();
    toast("Ustawienia zapisane.", "ok");
  } catch (error) {
    $("#admin-settings-error").textContent = error.message;
    $("#admin-settings-error").classList.remove("hidden");
  } finally {
    state.saving = false;
    updateAdminControls();
  }
}

function createAdminRow(clip) {
  const row = document.createElement("article");
  row.className = "admin-clip";
  const preview = createThumb(clip);
  preview.classList.add("admin-clip-preview");
  const info = document.createElement("div");
  info.className = "admin-clip-info";
  const title = Object.assign(document.createElement("strong"), { textContent: clip.caption });
  const meta = Object.assign(document.createElement("p"), { textContent: `${clip.category} · ${clip.votes} głosów` });
  info.append(title, meta);
  const actions = Object.assign(document.createElement("div"), { className: "admin-clip-actions" });
  const assign = Object.assign(document.createElement("button"), {
    type: "button",
    className: "admin-contributors",
  });
  assign.setAttribute("aria-label", `Przypisz osoby do klipu ${clip.caption}`);
  const avatars = Object.assign(document.createElement("span"), { className: "admin-contributors-avatars" });
  for (const user of (clip.contributors ?? []).slice(0, 4)) {
    avatars.append(Object.assign(document.createElement("img"), {
      src: user.avatarUrl,
      alt: "",
      title: user.displayName,
    }));
  }
  const assignLabel = Object.assign(document.createElement("span"), {
    textContent: clip.contributors?.length ? `Osoby (${clip.contributors.length})` : "Przypisz osoby",
  });
  assign.append(avatars, assignLabel);
  assign.addEventListener("click", () => openContributorPicker(clip));
  const reset = Object.assign(document.createElement("button"), { type: "button", className: "btn-secondary", textContent: "Wyzeruj głosy", disabled: clip.votes === 0 });
  reset.addEventListener("click", () => window.confirm(`Usunąć wszystkie głosy na klip „${clip.caption}”?`)
    && manageClip(`/api/admin/clips/${encodeURIComponent(clip.id)}/votes`, "Głosy usunięte."));
  const remove = Object.assign(document.createElement("button"), { type: "button", className: "btn-secondary danger", textContent: "Usuń klip" });
  remove.addEventListener("click", () => window.confirm(`Usunąć klip „${clip.caption}” razem z głosami i plikiem?`)
    && manageClip(`/api/admin/clips/${encodeURIComponent(clip.id)}`, "Klip usunięty."));
  actions.append(assign, reset, remove);
  row.append(preview, info, actions);
  return row;
}

function renderContributorOptions() {
  const list = $("#contributors-user-list");
  const query = $("#contributors-search").value.trim().toLocaleLowerCase();
  const users = state.discordUsers.filter((user) =>
    `${user.displayName} ${user.username}`.toLocaleLowerCase().includes(query)
  );
  const selectedCount = state.selectedContributorIds.size;
  const status = state.discordUsersError
    ? `Nie udało się pobrać użytkowników Discorda: ${state.discordUsersError}`
    : state.discordUsers.length === 0
      ? "Lista jest pusta. Uruchom importera ponownie po włączeniu Server Members Intent w Discord Developer Portal."
      : users.length === 0
        ? "Nie znaleziono pasujących użytkowników."
        : `Wybrano ${selectedCount} z ${MAX_CLIP_CONTRIBUTORS} osób. Kliknij profil, aby go dodać lub usunąć.`;
  $("#contributors-picker-status").textContent = status;
  list.replaceChildren(...users.map((user) => {
    const selected = state.selectedContributorIds.has(user.id);
    const option = Object.assign(document.createElement("button"), {
      type: "button",
      className: "contributor-option",
    });
    option.setAttribute("aria-pressed", String(selected));
    option.setAttribute("aria-label", `${selected ? "Usuń" : "Dodaj"} ${user.displayName}`);
    option.dataset.userId = user.id;
    const avatar = Object.assign(document.createElement("img"), { src: user.avatarUrl, alt: "", loading: "lazy" });
    const name = Object.assign(document.createElement("span"), { textContent: user.displayName });
    option.append(avatar, name);
    option.addEventListener("click", () => {
      if (state.selectedContributorIds.has(user.id)) {
        state.selectedContributorIds.delete(user.id);
      } else if (state.selectedContributorIds.size >= MAX_CLIP_CONTRIBUTORS) {
        toast(`Możesz przypisać maksymalnie ${MAX_CLIP_CONTRIBUTORS} osób.`, "err");
        return;
      } else {
        state.selectedContributorIds.add(user.id);
      }
      renderContributorOptions();
      list.querySelector(`[data-user-id="${user.id}"]`)?.focus();
    });
    return option;
  }));
}

function openContributorPicker(clip) {
  state.contributorClip = clip;
  state.selectedContributorIds = new Set((clip.contributors ?? []).map((user) => user.id));
  $("#contributors-dialog-caption").textContent = clip.caption;
  $("#contributors-search").value = "";
  $("#contributors-picker-error").classList.add("hidden");
  renderContributorOptions();
  $("#contributors-dialog").showModal();
  void loadDiscordUsers();
}

async function saveClipContributors() {
  if (!state.contributorClip) return;
  const saveButton = $("#contributors-save");
  saveButton.disabled = true;
  $("#contributors-picker-error").classList.add("hidden");
  try {
    await api(`/api/admin/clips/${encodeURIComponent(state.contributorClip.id)}/contributors`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contributorIds: [...state.selectedContributorIds] }),
    });
    $("#contributors-dialog").close();
    toast("Przypisanie użytkowników zapisane.", "ok");
    await loadAdminClips();
  } catch (error) {
    $("#contributors-picker-error").textContent = error.message;
    $("#contributors-picker-error").classList.remove("hidden");
  } finally {
    saveButton.disabled = false;
  }
}

async function manageClip(url, successMessage) {
  try {
    await api(url, { method: "DELETE" });
    const [categoryResult, settings] = await Promise.all([
      api("/api/categories"),
      api("/api/site-settings"),
    ]);
    state.categories = categoryResult.categories;
    state.settings = settings;
    if (settings.nextVotingCategory && state.categories.includes(settings.nextVotingCategory)) {
      state.filter = settings.nextVotingCategory;
    } else if (!state.categories.includes(state.filter)) {
      state.filter = state.categories[0] ?? "";
    }
    renderChips();
    applySettings();
    updateAdminControls();
    toast(successMessage, "ok");
    await loadAdminClips(true);
  } catch (error) {
    toast(error.message, "err");
  }
}

async function deleteAllClips() {
  if (!window.confirm("Usunąć wszystkie klipy, wszystkie głosy i wszystkie pliki z galerii? Tej operacji nie można cofnąć.")) return;
  if (window.prompt('Aby potwierdzić, wpisz "USUŃ WSZYSTKIE KLIPY".') !== "USUŃ WSZYSTKIE KLIPY") return;

  state.deletingAll = true;
  updateAdminControls();
  try {
    const result = await api("/api/admin/clips", { method: "DELETE" });
    state.adminPage = 0;
    const [categoryResult, settings] = await Promise.all([
      api("/api/categories"),
      api("/api/site-settings"),
    ]);
    state.categories = categoryResult.categories;
    state.settings = settings;
    state.filter = state.categories[0] ?? "";
    renderChips();
    applySettings();
    toast(`Usunięto ${result.deletedClips} klipów i ${result.deletedMedia} plików.`, "ok");
  } catch (error) {
    toast(error.message, "err");
  } finally {
    state.deletingAll = false;
    updateAdminControls();
    await loadAdminClips(true);
  }
}

async function cleanupDuplicateMedalLinks() {
  const confirmed = window.confirm(
    "Usunąć linki Medal bez pliku, jeśli istnieje klip z plikiem o identycznym tytule i kategorii? Głosy oddane na usuwane linki również zostaną usunięte. Zatrzymaj importer na czas tej operacji."
  );
  if (!confirmed) return;

  const button = $("#btn-clean-duplicate-medal-links");
  button.disabled = true;
  try {
    const result = await api("/api/admin/cleanup-duplicate-medal-links", { method: "POST" });
    toast(`Usunięto ${result.deletedClips} linków Medal i ${result.deletedVotes} głosów.`, "ok");
    await loadAdminClips(true);
  } catch (error) {
    toast(error.message, "err");
  } finally {
    button.disabled = false;
  }
}

async function loadAdminClips(reset = false) {
  if (reset) state.adminPage = 0;
  try {
    const result = await api(`/api/admin/clips?page=${state.adminPage}&limit=30`);
    $("#admin-clips").replaceChildren(...result.clips.map(createAdminRow));
    state.adminMore = result.hasMore;
    $("#admin-clips-empty").classList.toggle("hidden", result.clips.length !== 0);
    $("#btn-admin-previous").disabled = state.adminPage === 0;
    $("#btn-admin-next").disabled = !state.adminMore;
    $("#admin-page-label").textContent = `Strona ${state.adminPage + 1}`;
    $("#admin-clips-error").classList.add("hidden");
  } catch (error) {
    $("#admin-clips-error").textContent = error.message;
    $("#admin-clips-error").classList.remove("hidden");
  }
}

$("#contributors-search").addEventListener("input", renderContributorOptions);
$("#contributors-save").addEventListener("click", saveClipContributors);
$("#contributors-close").addEventListener("click", () => $("#contributors-dialog").close());
$("#contributors-cancel").addEventListener("click", () => $("#contributors-dialog").close());
$("#contributors-dialog").addEventListener("click", (event) => {
  if (event.target.id === "contributors-dialog") $("#contributors-dialog").close();
});

$("#admin-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  $("#admin-login-error").classList.add("hidden");
  try {
    await api("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: data.get("username"), password: data.get("password") }),
    });
    event.target.reset();
    await loadAdminSession();
  } catch (error) {
    $("#admin-login-error").textContent = error.message;
    $("#admin-login-error").classList.remove("hidden");
  }
});
$("#btn-admin-logout").addEventListener("click", async () => {
  try { await api("/api/admin/logout", { method: "POST" }); showAdmin(false); } catch (error) { toast(error.message, "err"); }
});
$("#btn-enable-all-voting").addEventListener("click", () => saveSetting("votingAll", true));
$("#btn-finalize-voting").addEventListener("click", finalizeVoting);
$("#btn-delete-all-clips").addEventListener("click", deleteAllClips);
$("#btn-clean-duplicate-medal-links").addEventListener("click", cleanupDuplicateMedalLinks);
$("#btn-admin-previous").addEventListener("click", () => { if (state.adminPage > 0) { state.adminPage -= 1; loadAdminClips(); } });
$("#btn-admin-next").addEventListener("click", () => { if (state.adminMore) { state.adminPage += 1; loadAdminClips(); } });
$("#raigbaiter-search").addEventListener("input", () => renderRaigbaiterAdminUsers());
$("#btn-save-raigbaiter").addEventListener("click", saveRaigbaiterAdmin);

/* ---------- Żywe detale: iskry, paralaksa, przechył 3D ---------- */
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

const revealObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting) {
      entry.target.classList.add("in");
      revealObserver.unobserve(entry.target);
    }
  }
}, { threshold: .15, rootMargin: "60px" });

function tiltObserver(thumb) {
  if (!thumb || !finePointer || reduceMotion) return;
  thumb.addEventListener("pointermove", (event) => {
    const rect = thumb.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    thumb.style.transform = `perspective(700px) rotateX(${(0.5 - y) * 14}deg) rotateY(${(x - 0.5) * 16}deg)`;
    thumb.style.setProperty("--mx", `${x * 100}%`);
    thumb.style.setProperty("--my", `${y * 100}%`);
  });
  thumb.addEventListener("pointerleave", () => { thumb.style.transform = ""; });
}

function spawnSparks() {
  const host = $("#sparks");
  if (!host || reduceMotion) return;
  for (let i = 0; i < 16; i += 1) {
    const spark = document.createElement("span");
    spark.className = "spark";
    spark.style.setProperty("--x", `${Math.random() * 100}%`);
    spark.style.setProperty("--s", `${2 + Math.random() * 4}px`);
    spark.style.setProperty("--dur", `${7 + Math.random() * 8}s`);
    spark.style.setProperty("--del", `${Math.random() * 10}s`);
    host.append(spark);
  }
}

/* ---------- Start ---------- */
(async function init() {
  try {
    state.categories = (await api("/api/categories")).categories;
    state.filter = state.categories[0] ?? "";
  } catch (error) {
    toast(`Nie udało się pobrać kategorii: ${error.message}`, "err");
  }
  renderChips();
  spawnSparks();
  showTab(TABS[location.hash.slice(1)] ?? "gallery", false);
  setTimeout(() => document.documentElement.removeAttribute("data-enter"), 1400);
})();
