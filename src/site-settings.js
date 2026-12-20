import { CATEGORIES } from "./clip-validation.js";
import { VOTING_CATEGORY_ORDER } from "./voting-flow.js";

export function normalizeVotingCategories(value, legacyVotingEnabled, uploadsEnabled) {
  if (uploadsEnabled) return [];
  if (Array.isArray(value)) {
    const selected = new Set(value.filter((category) => VOTING_CATEGORY_ORDER.includes(category)));
    return VOTING_CATEGORY_ORDER.filter((category) => selected.has(category));
  }
  return legacyVotingEnabled ? [...CATEGORIES] : [];
}

export function isCategoryVotingEnabled(siteSettings, category) {
  return !siteSettings.uploadsEnabled && siteSettings.votingCategories.includes(category);
}
