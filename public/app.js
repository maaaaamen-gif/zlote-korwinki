const $ = (s) => document.querySelector(s);
const PAGE_SIZE = 20;
const MAX_CLIP_CONTRIBUTORS = 10;
const TABS = { zglos: "submit", galeria: "gallery", admin: "admin" };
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
  tab: "submit",
  discordUsers: [],
  discordUsersError: null,
  contributorClip: null,
  selectedContributorIds: new Set(),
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
  document.body.classList.toggle("tab-submit", tab === "submit");
  for (const name of ["submit", "gallery", "admin"]) {
    $(`#section-${name}`).classList.toggle("hidden", name !== tab);
    const button = $(`#btn-tab-${name}`);
    if (name === tab) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
  }
  const slug = Object.keys(TABS).find((key) => TABS[key] === tab);
  if (push && location.hash !== `#${slug}`) history.pushState(null, "", `#${slug}`);
  window.scrollTo({ top: 0 });
  if (tab === "gallery") refreshSettings().then(() => loadClips(true));
  else if (tab === "admin") loadAdminSession();
  else refreshSettings();
}
for (const [slug, tab] of Object.entries(TABS)) {
  $(`#btn-tab-${tab}`).addEventListener("click", () => showTab(tab));
}
window.addEventListener("popstate", () => showTab(TABS[location.hash.slice(1)] ?? "submit", false));
$("#btn-go-gallery").addEventListener("click", () => showTab("gallery"));
$("#btn-empty-submit").addEventListener("click", () => showTab("submit"));

/* ---------- Ustawienia i etap konkursu ---------- */
async function refreshSettings() {
  try { state.settings = await api("/api/site-settings"); } catch { state.settings = null; }
  applySettings();
}

function applySettings() {
  const s = state.settings;
  const uploads = s?.uploadsEnabled === true;
  const voting = s?.votingCategories?.length ?? 0;
  $("#clip-form-fields").disabled = !uploads;
  $('#phase [data-step="submit"]').classList.toggle("on", uploads);
  $('#phase [data-step="vote"]').classList.toggle("on", !uploads && voting > 0);
  $("#btn-tab-gallery").textContent = voting ? "Głosowanie i galeria" : "Galeria";
  $("#gallery-subtitle").textContent = voting
    ? `Głosowanie trwa w ${voting} z ${state.categories.length} kategorii. Wybierz kategorię i wskaż najlepszy klip.`
    : "Zobacz zgłoszone klipy. Głosowanie jeszcze się nie zaczęło.";
  const status = $("#submission-status");
  status.textContent = !s
    ? "Nie udało się pobrać ustawień konkursu. Odśwież stronę."
    : "Zgłoszenia są zamknięte. Obejrzyj klipy w galerii.";
  status.classList.toggle("hidden", uploads);
}

/* ---------- Formularz zgłoszenia ---------- */
const form = $("#clip-form");
const fileInput = $("#media");

function setSource(source) {
  const file = source === "file";
  $("#pane-file").classList.toggle("hidden", !file);
  $("#pane-link").classList.toggle("hidden", file);
  for (const [id, on] of [["#src-file", file], ["#src-link", !file]]) {
    $(id).classList.toggle("on", on);
    $(id).setAttribute("aria-pressed", String(on));
  }
  if (file) $("#video_url").value = ""; else clearFile();
}
$("#src-file").addEventListener("click", () => setSource("file"));
$("#src-link").addEventListener("click", () => setSource("link"));

function clearFile() {
  fileInput.value = "";
  $("#drop-preview").replaceChildren();
  $("#drop-preview").classList.add("hidden");
  $("#drop-text").classList.remove("hidden");
}

function previewFile() {
  const file = fileInput.files[0];
  if (!file) return clearFile();
  const preview = $("#drop-preview");
  const url = URL.createObjectURL(file);
  const media = document.createElement(file.type.startsWith("video/") ? "video" : "img");
  media.src = url;
  if (media instanceof HTMLVideoElement) media.muted = true;
  media.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
  const info = document.createElement("span");
  info.textContent = `${file.name} · ${(file.size / 1048576).toFixed(1)} MB`;
  preview.replaceChildren(media, info);
  preview.classList.remove("hidden");
  $("#drop-text").classList.add("hidden");
}
fileInput.addEventListener("change", previewFile);
for (const type of ["dragenter", "dragover"]) $("#drop").addEventListener(type, () => $("#drop").classList.add("over"));
for (const type of ["dragleave", "drop"]) $("#drop").addEventListener(type, () => $("#drop").classList.remove("over"));

$("#caption").addEventListener("input", (event) => { $("#caption-count").textContent = `${event.target.value.length}/120`; });

function showFormError(message) {
  $("#form-error").textContent = message;
  $("#form-error").classList.remove("hidden");
}

function upload(body) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/clips");
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      $("#progress-bar").style.width = `${percent}%`;
      $("#progress").setAttribute("aria-valuenow", String(percent));
    };
    xhr.onload = () => (xhr.status < 300
      ? resolve(xhr.response)
      : reject(Object.assign(new Error(xhr.response?.error || "Nie udało się wysłać klipu."), { status: xhr.status })));
    xhr.onerror = () => reject(new Error("Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie."));
    xhr.send(body);
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#form-error").classList.add("hidden");
  const hasFile = Boolean(fileInput.files[0]);
  const hasLink = Boolean($("#video_url").value.trim());
  if (!$("#caption").value.trim()) return showFormError("Wpisz tytuł klipu.");
  if (!$("#gallery_category").value) return showFormError("Wybierz kategorię.");
  if (hasFile === hasLink) return showFormError("Dodaj plik albo wklej link do klipu.");

  const button = $("#btn-submit-clip");
  button.disabled = true;
  $("#progress-bar").style.width = "0";
  $("#progress").classList.toggle("hidden", !hasFile);
  try {
    await upload(new FormData(form));
    $("#submit-form-area").classList.add("hidden");
    $("#submit-success-area").classList.remove("hidden");
    toast("Klip został wysłany.", "ok");
  } catch (error) {
    showFormError(error.message);
    if (error.status === 403) await refreshSettings();
  } finally {
    $("#progress").classList.add("hidden");
    button.disabled = false;
  }
});

$("#btn-submit-another").addEventListener("click", () => {
  form.reset();
  clearFile();
  setSource("file");
  $("#caption-count").textContent = "0/120";
  $("#submit-success-area").classList.add("hidden");
  $("#submit-form-area").classList.remove("hidden");
});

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
    vote.textContent = clip.hasVoted ? "Twój głos" : clip.hasVotedCategory ? "Głos oddany" : "Głosuj";
    vote.disabled = clip.hasVotedCategory;
    vote.addEventListener("click", async () => {
      vote.disabled = true;
      try {
        const result = await api(`/api/clips/${encodeURIComponent(clip.id)}/vote`, { method: "POST" });
        count.textContent = `${result.votes} ${result.votes === 1 ? "głos" : "głosów"}`;
        markCategoryVoted(clip.category, clip.id);
        toast("Twój głos został zapisany.", "ok");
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

function markCategoryVoted(category, selectedClipId) {
  for (const card of document.querySelectorAll(".clip-card")) {
    if (card.dataset.category !== category) continue;
    const vote = card.querySelector(".vote-button");
    vote.disabled = true;
    vote.classList.toggle("voted", vote.dataset.clipId === selectedClipId);
    vote.textContent = vote.dataset.clipId === selectedClipId ? "Twój głos" : "Głos oddany";
  }
}

function renderChips() {
  const chips = $("#chips");
  chips.replaceChildren(...["", ...state.categories].map((category) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = state.filter === category ? "on" : "";
    chip.textContent = category || "Wszystkie";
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
    await Promise.all([loadAdminClips(true), loadDiscordUsers()]);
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

function updateAdminControls() {
  const uploads = state.settings?.uploadsEnabled === true;
  const enabled = state.settings?.votingCategories ?? [];
  $("#admin-uploads-status").textContent = uploads ? "Włączone" : "Wyłączone";
  $("#admin-voting-status").textContent = uploads
    ? "Aby uruchomić głosowanie, najpierw wyłącz przesyłanie klipów."
    : `Włączone w ${enabled.length} z ${state.categories.length} kategorii.`;
  $("#btn-toggle-uploads").textContent = uploads ? "Wyłącz przesyłanie" : "Włącz przesyłanie";
  $("#btn-toggle-uploads").disabled = state.saving;
  $("#btn-delete-all-clips").disabled = state.saving || state.deletingAll || uploads;
  $("#btn-enable-all-voting").disabled = state.saving || uploads;
  $("#btn-disable-all-voting").disabled = state.saving || uploads || enabled.length === 0;
  $("#admin-voting-categories").replaceChildren(...state.categories.map((category) => {
    const row = document.createElement("div");
    row.className = "admin-voting-category";
    const label = Object.assign(document.createElement("span"), { textContent: category });
    const on = enabled.includes(category);
    const button = Object.assign(document.createElement("button"), { type: "button", className: "btn-secondary", textContent: on ? "Wyłącz" : "Włącz" });
    button.disabled = state.saving || uploads;
    button.addEventListener("click", () => saveSetting("votingCategory", !on, category));
    row.append(label, button);
    return row;
  }));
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
$("#btn-toggle-uploads").addEventListener("click", () => saveSetting("uploadsEnabled", !state.settings?.uploadsEnabled));
$("#btn-enable-all-voting").addEventListener("click", () => saveSetting("votingAll", true));
$("#btn-disable-all-voting").addEventListener("click", () => saveSetting("votingAll", false));
$("#btn-delete-all-clips").addEventListener("click", deleteAllClips);
$("#btn-clean-duplicate-medal-links").addEventListener("click", cleanupDuplicateMedalLinks);
$("#btn-admin-previous").addEventListener("click", () => { if (state.adminPage > 0) { state.adminPage -= 1; loadAdminClips(); } });
$("#btn-admin-next").addEventListener("click", () => { if (state.adminMore) { state.adminPage += 1; loadAdminClips(); } });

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

function initParallax() {
  if (!finePointer || reduceMotion) return;
  const cup = $("#cup-wrap");
  const panel = document.querySelector("#section-submit .panel");
  window.addEventListener("pointermove", (event) => {
    const x = event.clientX / window.innerWidth - 0.5;
    const y = event.clientY / window.innerHeight - 0.5;
    if (cup) cup.style.transform = `rotateY(${x * 22}deg) rotateX(${-y * 18}deg)`;
    if (panel && state.tab === "submit") panel.style.transform = `rotateY(${x * 3}deg) rotateX(${-y * 3}deg)`;
  });
}

/* ---------- Start ---------- */
(async function init() {
  try { state.categories = (await api("/api/categories")).categories; } catch { toast("Nie udało się pobrać kategorii. Odśwież stronę.", "err"); }
  for (const category of state.categories) {
    $("#gallery_category").append(new Option(category, category));
  }
  renderChips();
  spawnSparks();
  initParallax();
  showTab(TABS[location.hash.slice(1)] ?? "submit", false);
  setTimeout(() => document.documentElement.removeAttribute("data-enter"), 1400);
})();
