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
  selectedRaigbaiterIds: new Set(),
  selectedAwardNominees: new Map(),
  openTeamAwards: new Set(),
  raigbaiterAdminTotalVotes: 0,
  raigbaiterFinalized: false,
  teamAwardIndex: 0,
  revealedTeamAwards: new Set(),
  winners: [],
  winnerIndex: 0,
  revealedWinnerCategories: new Set(),
  winnerPresentationRequestId: 0,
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

  const canVoteInCategory = state.settings?.votingCategories?.includes(clip.category) === true;
  const showVoteCount = state.settings?.winnersRevealed === true;
  if (canVoteInCategory || showVoteCount) {
    const actions = document.createElement("div");
    actions.className = "clip-actions";
    if (showVoteCount) {
      const count = document.createElement("span");
      count.className = "votes";
      count.textContent = `${clip.votes} ${clip.votes === 1 ? "głos" : "głosów"}`;
      actions.append(count);
    }
    if (canVoteInCategory) {
      const vote = document.createElement("button");
      vote.type = "button";
      vote.className = `btn-secondary vote-button${clip.hasVoted ? " voted" : ""}`;
      vote.dataset.clipId = clip.id;
      const canVote = state.settings.nextVotingCategory === clip.category;
      vote.textContent = clip.hasVotedCategory
        ? clip.hasVoted ? "Twój głos" : "Zmień głos"
        : canVote ? "Głosuj" : state.settings.nextVotingCategory
          ? `Najpierw: ${state.settings.nextVotingCategory}`
          : "Głosowanie zakończone";
      vote.disabled = clip.hasVoted || (!clip.hasVotedCategory && !canVote);
      vote.addEventListener("click", async () => {
        vote.disabled = true;
        try {
          const result = await api(`/api/clips/${encodeURIComponent(clip.id)}/vote`, { method: "POST" });
          state.settings.nextVotingCategory = result.nextVotingCategory;
          if (!clip.hasVotedCategory && result.nextVotingCategory) state.filter = result.nextVotingCategory;
          renderChips();
          applySettings();
          toast(result.changed ? "Twój głos został zapisany." : "Twój głos pozostał bez zmian.", "ok");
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
      actions.append(vote);
    }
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
    const ranked = Boolean(state.filter) && state.settings?.winnersRevealed === true;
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

function createWinnerReviewClip(clip) {
  const card = document.createElement("article");
  card.className = "winner-review-clip";
  card.append(createThumb(clip));
  const title = Object.assign(document.createElement("h3"), { textContent: clip.caption });
  card.append(title);
  const contributors = createContributorList(clip.contributors);
  if (contributors) card.append(contributors);
  return card;
}

async function renderWinnerPresentationCategory() {
  const requestId = ++state.winnerPresentationRequestId;
  const category = state.winners[state.winnerIndex];
  if (!category) return;
  const presentation = $("#winners-presentation");
  const reviewClips = $("#winners-review-clips");
  const revealedContent = $("#winners-revealed-content");
  const revealButton = $("#btn-winners-reveal");
  const isRevealed = state.revealedWinnerCategories.has(category.category);
  $("#winners-progress").textContent = `Kategoria ${state.winnerIndex + 1} z ${state.winners.length}: ${category.category}`;
  $("#btn-winners-previous").disabled = state.winnerIndex === 0;
  $("#btn-winners-next").disabled = state.winnerIndex >= state.winners.length - 1 || !isRevealed;
  revealButton.classList.toggle("hidden", isRevealed);
  revealButton.disabled = true;
  reviewClips.replaceChildren(...Array.from({ length: 4 }, () =>
    Object.assign(document.createElement("div"), { className: "skeleton" })));
  revealedContent.replaceChildren();
  revealedContent.classList.add("hidden");
  presentation.classList.remove("hidden");

  try {
    const result = await api(`/api/winners/category?${new URLSearchParams({ category: category.category })}`);
    if (requestId !== state.winnerPresentationRequestId) return;
    reviewClips.replaceChildren(...result.clips.map(createWinnerReviewClip));
    revealButton.disabled = isRevealed;
    if (isRevealed) {
      revealedContent.append(createWinnerCard(category.category, category.clips));
      revealedContent.classList.remove("hidden");
    }
  } catch (error) {
    if (requestId !== state.winnerPresentationRequestId) return;
    reviewClips.replaceChildren();
    revealButton.disabled = true;
    $("#winners-error").textContent = error.message;
    $("#winners-error").classList.remove("hidden");
  }
}

async function loadWinners() {
  $("#winners-error").classList.add("hidden");
  $("#winners-empty").classList.add("hidden");
  $("#winners-presentation").classList.add("hidden");
  try {
    const result = await api("/api/winners");
    if (!result.revealed) {
      $("#winners-empty").textContent = result.finalized
        ? "Wyniki są ukryte do czasu ich odkrycia przez administratora."
        : "Głosowanie nie zostało jeszcze zamknięte.";
      $("#winners-empty").classList.remove("hidden");
      return;
    }
    state.winners = result.winners;
    state.winnerIndex = Math.min(state.winnerIndex, Math.max(state.winners.length - 1, 0));
    if (state.winners.length === 0) {
      $("#winners-empty").textContent = "Nie ma kategorii do zaprezentowania.";
      $("#winners-empty").classList.remove("hidden");
      return;
    }
    await renderWinnerPresentationCategory();
  } catch (error) {
    $("#winners-error").textContent = error.message;
    $("#winners-error").classList.remove("hidden");
  }
}

$("#btn-winners-previous").addEventListener("click", () => {
  if (state.winnerIndex === 0) return;
  state.winnerIndex -= 1;
  renderWinnerPresentationCategory();
});
$("#btn-winners-next").addEventListener("click", () => {
  const category = state.winners[state.winnerIndex];
  if (!category || !state.revealedWinnerCategories.has(category.category)
      || state.winnerIndex >= state.winners.length - 1) return;
  state.winnerIndex += 1;
  renderWinnerPresentationCategory();
});
$("#btn-winners-reveal").addEventListener("click", () => {
  const category = state.winners[state.winnerIndex];
  if (!category || !window.confirm(`Czy obejrzeliście już wszystkie klipy z kategorii „${category.category}”?`)) return;
  state.revealedWinnerCategories.add(category.category);
  renderWinnerPresentationCategory();
});

function renderRaigbaiterPoll() {
  const container = $("#raigbaiter-awards");
  for (const card of container.querySelectorAll("details[data-award-id]")) {
    if (card.open) state.openTeamAwards.add(card.dataset.awardId);
    else state.openTeamAwards.delete(card.dataset.awardId);
  }
  container.replaceChildren();
  const poll = state.poll;
  if (!poll) return;
  $("#raigbaiter-title").textContent = poll.title;
  $("#raigbaiter-description").textContent = poll.finalized
    ? "Głosowanie zakończone. Zwycięzcy i remisy pozostają w tej zakładce."
    : poll.enabled
      ? "17 kategorii jest dostępnych równocześnie. Oddaj po jednym anonimowym głosie w każdej; w „Parze roku” i „Duecie roku” wybierz dwie osoby."
      : "Głosowanie jest obecnie zamknięte.";
  $("#raigbaiter-status").textContent = poll.finalized
    ? poll.winnersRevealed
      ? "Końcowe wyniki Ekipy są prezentowane po jednej kategorii naraz."
      : "Głosowanie zakończone. Wyniki pozostają ukryte do czasu odkrycia przez administratora."
    : poll.enabled
      ? "Głos jest anonimowy. Możesz go zmienić w każdej kategorii aż do zamknięcia głosowania."
      : "Administrator nie uruchomił jeszcze głosowania.";
  $("#raigbaiter-status").classList.remove("hidden");
  if (poll.finalized) {
    if (!poll.winnersRevealed) return;
    renderFinalizedTeamCarousel(poll);
    return;
  }
  const nomineesById = new Map(poll.nominees.map((nominee) => [nominee.id, nominee]));
  for (const award of poll.awards) {
    const card = document.createElement("details");
    card.className = "team-award";
    card.dataset.awardId = award.id;
    card.open = poll.finalized || state.openTeamAwards.has(award.id);
    card.addEventListener("toggle", () => {
      if (card.open) state.openTeamAwards.add(award.id);
      else state.openTeamAwards.delete(award.id);
    });

    const summary = document.createElement("summary");
    const summaryTitle = Object.assign(document.createElement("strong"), { textContent: award.title });
    const totalVotes = award.results.reduce((sum, result) => sum + result.votes, 0);
    const summaryStatus = Object.assign(document.createElement("small"), {
      textContent: poll.finalized
        ? award.winners.length > 1
          ? "Remis"
          : award.winners.length === 1 ? "Zwycięzca" : "Brak głosów"
        : award.hasVoted
          ? `Głos oddany · ${totalVotes} ${totalVotes === 1 ? "głos" : "głosów"}`
          : `${award.selectionCount === 2 ? "Wybierz 2 osoby" : "Wybierz 1 osobę"} · ${totalVotes} ${totalVotes === 1 ? "głos" : "głosów"}`,
    });
    summary.append(summaryTitle, summaryStatus);
    card.append(summary);

    const selectedIds = new Set();
    if (!poll.finalized) {
      const options = document.createElement("div");
      options.className = "team-award-options";
      const storedSelection = state.selectedAwardNominees.get(award.id);
      const selectedIds = new Set(storedSelection ?? (award.hasVoted ? award.votedNomineeIds : []));
      if (!storedSelection && award.hasVoted) {
        state.selectedAwardNominees.set(award.id, new Set(selectedIds));
      }
      for (const nominee of poll.nominees) {
        const selected = selectedIds.has(nominee.id);
        const option = document.createElement("button");
        option.type = "button";
        option.className = "raigbaiter-option";
        option.setAttribute("aria-pressed", String(selected));
        option.disabled = !poll.enabled;
        const avatar = Object.assign(document.createElement("img"), {
          src: nominee.avatarUrl,
          alt: "",
          loading: "lazy",
        });
        const details = document.createElement("span");
        details.className = "raigbaiter-option-details";
        const nomineeVotes = award.results.find((result) => result.nomineeIds[0] === nominee.id)?.votes ?? 0;
        details.append(
          Object.assign(document.createElement("strong"), { textContent: nominee.displayName }),
          Object.assign(document.createElement("small"), {
            textContent: award.selectionCount === 2
              ? "Wybierz dwie osoby"
              : `${nomineeVotes} ${nomineeVotes === 1 ? "głos" : "głosów"}`,
          }),
        );
        const check = Object.assign(document.createElement("span"), {
          className: "raigbaiter-check",
          textContent: selected ? "✓" : "",
        });
        check.setAttribute("aria-hidden", "true");
        option.append(avatar, details, check);
        option.addEventListener("click", () => {
          const currentSelection = new Set(state.selectedAwardNominees.get(award.id) ?? []);
          if (award.selectionCount === 1) {
            state.selectedAwardNominees.set(award.id, new Set([nominee.id]));
          } else if (currentSelection.has(nominee.id)) {
            currentSelection.delete(nominee.id);
            state.selectedAwardNominees.set(award.id, currentSelection);
          } else if (currentSelection.size < award.selectionCount) {
            currentSelection.add(nominee.id);
            state.selectedAwardNominees.set(award.id, currentSelection);
          } else {
            toast("Wybierz dokładnie dwie osoby.", "err");
            return;
          }
          state.openTeamAwards.add(award.id);
          renderRaigbaiterPoll();
        });
        options.append(option);
      }
      card.append(options);
    }

    const results = document.createElement("ul");
    results.className = "team-award-results";
    const visibleResults = poll.finalized ? award.winners : award.results;
    if (visibleResults.length === 0) {
      results.append(Object.assign(document.createElement("li"), {
        textContent: poll.finalized ? "Nie oddano głosów — brak zwycięzcy." : "Nie oddano jeszcze głosów.",
      }));
    } else {
      for (const result of visibleResults) {
        const names = result.nomineeIds
          .map((id) => nomineesById.get(id)?.displayName ?? "Usunięty kandydat")
          .join(" + ");
        results.append(Object.assign(document.createElement("li"), {
          textContent: poll.finalized
            ? `${names} — ${result.votes} ${result.votes === 1 ? "głos" : "głosów"}${award.winners.length > 1 ? " · współzwycięzca" : " · zwycięzca"}`
            : `${names} — ${result.votes} ${result.votes === 1 ? "głos" : "głosów"}`,
        }));
      }
    }
    card.append(results);

    if (award.hasVoted && !poll.finalized) {
      const ownVote = award.votedNomineeIds
        .map((id) => nomineesById.get(id)?.displayName ?? "Usunięty kandydat")
        .join(" + ");
      card.append(Object.assign(document.createElement("p"), {
        className: "notice",
        textContent: `Twój anonimowy głos: ${ownVote}. Możesz go zmienić przed zamknięciem głosowania.`,
      }));
    }
    if (poll.enabled && !poll.finalized) {
      const currentVoteUnchanged = award.hasVoted
        && selectedIds.size === award.votedNomineeIds.length
        && award.votedNomineeIds.every((id) => selectedIds.has(id));
      const voteButton = Object.assign(document.createElement("button"), {
        type: "button",
        className: "btn-primary",
        textContent: award.hasVoted ? "Zmień głos" : "Oddaj głos",
        disabled: selectedIds.size !== award.selectionCount || currentVoteUnchanged,
      });
      voteButton.addEventListener("click", async () => {
        voteButton.disabled = true;
        try {
          await api("/api/raigbaiter/vote", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ awardId: award.id, nomineeIds: [...selectedIds] }),
          });
          state.selectedAwardNominees.delete(award.id);
          state.openTeamAwards.add(award.id);
          toast(award.hasVoted ? "Twój głos został zmieniony." : "Twój anonimowy głos został zapisany.", "ok");
          await loadRaigbaiterPoll();
        } catch (error) {
          toast(error.message, "err");
          if (error.status === 409) await loadRaigbaiterPoll();
          else voteButton.disabled = selectedIds.size !== award.selectionCount;
        }
      });
      card.append(voteButton);
    }
    container.append(card);
  }
}

function renderFinalizedTeamCarousel(poll) {
  const award = poll.awards[state.teamAwardIndex];
  if (!award) return;
  const nomineesById = new Map(poll.nominees.map((nominee) => [nominee.id, nominee]));
  const hasRevealed = state.revealedTeamAwards.has(award.id);
  const card = document.createElement("article");
  card.className = "team-award team-award-presentation";
  card.append(Object.assign(document.createElement("p"), {
    className: "winner-votes",
    textContent: `Kategoria ${state.teamAwardIndex + 1} z ${poll.awards.length}`,
  }));
  card.append(Object.assign(document.createElement("h3"), { textContent: award.title }));
  if (hasRevealed) {
    if (award.winners.length === 0) {
      card.append(Object.assign(document.createElement("p"), { textContent: "Nie oddano głosów — brak zwycięzcy." }));
    } else {
      const winners = document.createElement("ul");
      winners.className = "team-award-results";
      for (const winner of award.winners) {
        const names = winner.nomineeIds
          .map((id) => nomineesById.get(id)?.displayName ?? "Usunięty kandydat")
          .join(" + ");
        winners.append(Object.assign(document.createElement("li"), {
          textContent: `${names} — ${winner.votes} ${winner.votes === 1 ? "głos" : "głosów"}${award.winners.length > 1 ? " · współzwycięzca" : " · zwycięzca"}`,
        }));
      }
      card.append(winners);
    }
  } else {
    card.append(Object.assign(document.createElement("p"), { textContent: "Wynik tej kategorii jest ukryty." }));
  }

  const controls = document.createElement("div");
  controls.className = "row";
  const previous = Object.assign(document.createElement("button"), {
    type: "button",
    className: "btn-secondary",
    textContent: "Poprzednia kategoria",
    disabled: state.teamAwardIndex === 0,
  });
  previous.addEventListener("click", () => {
    state.teamAwardIndex -= 1;
    renderRaigbaiterPoll();
  });
  const reveal = Object.assign(document.createElement("button"), {
    type: "button",
    className: "btn-primary",
    textContent: "Odkryj zwycięzcę",
    hidden: hasRevealed,
  });
  reveal.addEventListener("click", () => {
    state.revealedTeamAwards.add(award.id);
    renderRaigbaiterPoll();
  });
  const next = Object.assign(document.createElement("button"), {
    type: "button",
    className: "btn-secondary",
    textContent: "Następna kategoria",
    disabled: !hasRevealed || state.teamAwardIndex >= poll.awards.length - 1,
  });
  next.addEventListener("click", () => {
    state.teamAwardIndex += 1;
    renderRaigbaiterPoll();
  });
  controls.append(previous, reveal, next);
  card.append(controls);
  $("#raigbaiter-awards").append(card);
}

async function loadRaigbaiterPoll() {
  $("#raigbaiter-error").classList.add("hidden");
  try {
    state.poll = await api("/api/raigbaiter");
    renderRaigbaiterPoll();
  } catch (error) {
    state.poll = null;
    $("#raigbaiter-awards").replaceChildren();
    $("#raigbaiter-error").textContent = error.message;
    $("#raigbaiter-error").classList.remove("hidden");
  }
}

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
    state.raigbaiterAdminTotalVotes = poll.totalVotes;
    state.raigbaiterFinalized = poll.finalized;
    $("#raigbaiter-enabled").checked = poll.enabled;
    $("#raigbaiter-enabled").disabled = poll.finalized;
    $("#btn-save-raigbaiter").disabled = poll.finalized;
    renderRaigbaiterAdminUsers();
  } catch (error) {
    state.discordUsersError = error.message;
    $("#raigbaiter-admin-error").textContent = error.message;
    $("#raigbaiter-admin-error").classList.remove("hidden");
  }
}

function renderRaigbaiterAdminUsers() {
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
      + ` Łącznie oddano ${state.raigbaiterAdminTotalVotes} głosów w kategoriach.`
      + (state.raigbaiterFinalized ? " Wyniki są zamknięte i widoczne w zakładce Ekipa." : "");
  $("#raigbaiter-admin-status").textContent = note;
  list.replaceChildren(...users.map((user) => {
    const selected = state.selectedRaigbaiterIds.has(user.id);
    const option = Object.assign(document.createElement("button"), {
      type: "button",
      className: "raigbaiter-admin-option",
      disabled: state.raigbaiterFinalized,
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
      renderRaigbaiterAdminUsers();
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
        enabled: $("#raigbaiter-enabled").checked,
        nomineeIds: [...state.selectedRaigbaiterIds],
      }),
    });
    toast("Głosowanie Ekipy zostało zapisane.", "ok");
    await loadRaigbaiterAdmin();
    if (state.tab === "raigbaiter") await loadRaigbaiterPoll();
  } catch (error) {
    $("#raigbaiter-admin-error").textContent = error.message;
    $("#raigbaiter-admin-error").classList.remove("hidden");
  } finally {
    saveButton.disabled = state.raigbaiterFinalized;
  }
}

function updateAdminControls() {
  const uploads = state.settings?.uploadsEnabled === true;
  const enabled = state.settings?.votingCategories ?? [];
  const finalized = state.settings?.categoryVotingFinalized === true;
  const winnersRevealed = state.settings?.winnersRevealed === true;
  $("#admin-uploads-status").textContent = uploads
    ? "Przesyłanie klipów jest włączone."
    : "Przesyłanie klipów jest wyłączone; istniejące klipy pozostają dostępne.";
  $("#btn-toggle-uploads").textContent = uploads ? "Wyłącz zgłoszenia" : "Włącz zgłoszenia";
  $("#btn-toggle-uploads").disabled = state.saving || state.deletingAll || (finalized && !uploads);
  $("#admin-voting-status").textContent = uploads
    ? "Głosowanie na klipy jest zablokowane, gdy przesyłanie jest włączone."
    : finalized
      ? `Głosowanie kategorii zamknięte. Przygotowano ${state.settings.finalistCount} finalistów.`
      : `Włączone w ${enabled.length} z ${state.categories.length} kategorii. Głosy są odblokowywane po kolei.`;
  $("#admin-finalists-status").textContent = finalized
    ? state.settings.finalistCount > 0
      ? "Finał „Najlepszy klip roku” jest gotowy. Włącz go osobno w ustawieniach kategorii, kiedy będzie na żywo. Głosowanie Ekipy jest zamknięte; jej zwycięzcy i remisy pozostają w tej zakładce."
      : "Głosowanie zamknięte, ale nie było zwycięskich klipów z głosami do finału. Wyniki Ekipy pozostają w jej zakładce."
    : "Zamknięcie zapisze zwycięzców kategorii, uwzględni remisy i przeniesie finalistów klipów do osobnej kategorii. Zdjęcia z Artysty i Antyartysty roku ani wyniki Ekipy nie będą przenoszone.";
  $("#btn-delete-all-clips").disabled = state.saving || state.deletingAll || uploads;
  $("#btn-enable-all-voting").disabled = state.saving || uploads || finalized;
  $("#btn-finalize-voting").disabled = state.saving || uploads || finalized
    || !enabled.some((category) => category !== BEST_CLIP_CATEGORY);
  $("#admin-results-status").textContent = !finalized
    ? "Najpierw zamknij głosowanie kategoriami. Potem możesz uruchomić prezentację, która pokazuje jedną kategorię naraz."
    : winnersRevealed
      ? "Prezentacja wyników jest dostępna publicznie; zwycięzcy są odkrywani kategoriami."
      : "Zwycięzcy klipów i Ekipy są ukryci.";
  $("#btn-reveal-winners").textContent = winnersRevealed ? "Zwycięzcy odkryci" : "Odkryj wszystkich zwycięzców";
  $("#btn-reveal-winners").disabled = state.saving || !finalized || winnersRevealed;
  $("#btn-reset-votes").disabled = state.saving || state.deletingAll;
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
    "Zamknąć głosowanie we wszystkich kategoriach? Zwycięskie klipy (z remisami) przejdą do finału „Najlepszy klip roku”, a głosowanie Ekipy zostanie zamknięte i pokaże zwycięzców oraz remisy w swojej zakładce. Wyniki Ekipy nie będą przenoszone."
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
    await Promise.all([loadAdminClips(true), loadRaigbaiterAdmin()]);
    toast(`Głosowanie zamknięte. Do finału przechodzi ${result.finalistCount} klipów; wyniki Ekipy są w jej zakładce.`, "ok");
  } catch (error) {
    $("#admin-settings-error").textContent = error.message;
    $("#admin-settings-error").classList.remove("hidden");
  } finally {
    state.saving = false;
    updateAdminControls();
  }
}

async function resetAllVotes() {
  if (!window.confirm(
    "Usunąć wszystkie głosy z kategorii klipów i Ekipy oraz ukryć zwycięzców? "
    + "Finaliści zostaną przywróceni do swoich pierwotnych kategorii. Tej operacji nie można cofnąć."
  )) return;
  if (window.prompt('Aby potwierdzić, wpisz "RESETUJ WSZYSTKIE GŁOSY".') !== "RESETUJ WSZYSTKIE GŁOSY") return;

  state.saving = true;
  updateAdminControls();
  $("#admin-settings-error").classList.add("hidden");
  try {
    const result = await api("/api/admin/reset-votes", { method: "POST" });
    const [categories, settings] = await Promise.all([
      api("/api/categories"),
      api("/api/site-settings"),
    ]);
    state.settings = settings;
    state.categories = categories.categories;
    state.filter = state.categories[0] ?? "";
    state.winners = [];
    state.winnerIndex = 0;
    state.revealedWinnerCategories.clear();
    state.teamAwardIndex = 0;
    state.revealedTeamAwards.clear();
    state.selectedAwardNominees.clear();
    renderChips();
    applySettings();
    await Promise.all([loadAdminClips(true), loadRaigbaiterAdmin()]);
    if (state.tab === "winners") await loadWinners();
    if (state.tab === "raigbaiter") await loadRaigbaiterPoll();
    toast(
      `Zresetowano ${result.deletedClipVotes} głosów klipów i ${result.deletedTeamVotes} głosów Ekipy; przywrócono ${result.restoredClips} finalistów.`,
      "ok",
    );
  } catch (error) {
    $("#admin-settings-error").textContent = error.message;
    $("#admin-settings-error").classList.remove("hidden");
  } finally {
    state.saving = false;
    updateAdminControls();
  }
}

function revealAllWinners() {
  if (!window.confirm(
    "Udostępnić publicznie prezentację wszystkich zwycięzców? Będzie można odkrywać wyniki kategoriami, po obejrzeniu klipów."
  )) return;
  state.winnerIndex = 0;
  state.revealedWinnerCategories.clear();
  state.teamAwardIndex = 0;
  state.revealedTeamAwards.clear();
  saveSetting("revealWinners", true);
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

async function toggleUploads() {
  const enableUploads = state.settings?.uploadsEnabled !== true;
  if (enableUploads && !window.confirm(
    "Włączyć przesyłanie klipów? Głosowanie na klipy zostanie wyłączone."
  )) return;
  await saveSetting("uploadsEnabled", enableUploads);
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
$("#btn-toggle-uploads").addEventListener("click", toggleUploads);
$("#btn-enable-all-voting").addEventListener("click", () => saveSetting("votingAll", true));
$("#btn-finalize-voting").addEventListener("click", finalizeVoting);
$("#btn-reveal-winners").addEventListener("click", revealAllWinners);
$("#btn-reset-votes").addEventListener("click", resetAllVotes);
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
