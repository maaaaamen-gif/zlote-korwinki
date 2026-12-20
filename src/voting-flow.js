import { CATEGORIES } from "./clip-validation.js";

export const BEST_CLIP_CATEGORY = "Najlepszy klip roku";
export const IMAGE_AWARD_CATEGORIES = Object.freeze(["Antyartysta roku", "Artysta roku"]);
export const VOTING_CATEGORY_ORDER = Object.freeze([...CATEGORIES, BEST_CLIP_CATEGORY]);

export function getNextVotingCategory(activeCategories, votedCategories) {
  const voted = new Set(votedCategories);
  return activeCategories.find((category) => !voted.has(category)) ?? null;
}

export function selectCategoryWinners(categories, voteRows, clips) {
  const clipById = new Map(clips.map((clip) => [clip._id.toString(), clip]));
  const rowsByCategory = new Map(categories.map((category) => [category, []]));

  for (const row of voteRows) {
    const clip = clipById.get(row.clipId.toString());
    if (!clip || clip.category !== row.category || !rowsByCategory.has(row.category)) continue;
    rowsByCategory.get(row.category).push({ id: clip._id.toString(), votes: row.votes });
  }

  return categories.map((category) => {
    const rows = rowsByCategory.get(category);
    const highestVoteCount = rows.reduce((highest, row) => Math.max(highest, row.votes), 0);
    return {
      category,
      clips: highestVoteCount === 0
        ? []
        : rows.filter((row) => row.votes === highestVoteCount),
    };
  });
}

export function getFinalistIds(categoryWinners) {
  return [...new Set(categoryWinners
    .filter(({ category }) => !IMAGE_AWARD_CATEGORIES.includes(category))
    .flatMap(({ clips }) => clips.map(({ id }) => id)))];
}

export function groupFinalistsBySourceCategory(categoryWinners, finalistIds) {
  const finalistIdSet = new Set(finalistIds.map((id) => id.toString()));
  const idsByCategory = new Map();
  for (const { category, clips } of categoryWinners) {
    if (!CATEGORIES.includes(category) || IMAGE_AWARD_CATEGORIES.includes(category)) continue;
    for (const { id } of clips) {
      const finalistId = id.toString();
      if (!finalistIdSet.has(finalistId)) continue;
      const ids = idsByCategory.get(category) ?? [];
      ids.push(finalistId);
      idsByCategory.set(category, ids);
    }
  }
  return [...idsByCategory].map(([category, ids]) => ({ category, ids }));
}
