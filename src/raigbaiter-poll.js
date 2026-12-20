import { ValidationError } from "./clip-validation.js";

const discordIdPattern = /^\d{17,20}$/;
export const MAX_RAIGBAITER_NOMINEES = 10;
export const RAIGBAITER_AWARDS = Object.freeze([
  { id: "ragebaiter-roku", title: "Ragebaiter roku", selectionCount: 1 },
  { id: "babiarz-roku", title: "Babiarz roku", selectionCount: 1 },
  { id: "para-roku", title: "Para roku", selectionCount: 2 },
  { id: "duet-roku", title: "Duet roku", selectionCount: 2 },
  { id: "mvp-ekipy", title: "MVP ekipy", selectionCount: 1 },
  { id: "mistrz-improwizacji", title: "Mistrz improwizacji", selectionCount: 1 },
  { id: "najwiekszy-nocny-marek", title: "Największy nocny marek", selectionCount: 1 },
  { id: "najlepszy-kompan", title: "Najlepszy kompan", selectionCount: 1 },
  { id: "szczesciarz-roku", title: "Szczęściarz roku", selectionCount: 1 },
  { id: "pechowiec-roku", title: "Pechowiec roku", selectionCount: 1 },
  { id: "comeback-roku", title: "Comeback roku", selectionCount: 1 },
  { id: "tryhard-roku", title: "Tryhard roku", selectionCount: 1 },
  { id: "glos-rozsadku", title: "Głos rozsądku", selectionCount: 1 },
  { id: "gawedziarz-roku", title: "Gawędziarz roku", selectionCount: 1 },
  { id: "odkrywca-roku", title: "Odkrywca roku", selectionCount: 1 },
  { id: "feminista-feministka-roku", title: "Feminista/feministka roku", selectionCount: 1 },
  { id: "dusza-imprezy", title: "Dusza imprezy", selectionCount: 1 },
]);

const awardById = new Map(RAIGBAITER_AWARDS.map((award) => [award.id, award]));

export function normalizeRaigbaiterPollInput(value) {
  const { enabled, nomineeIds } = value ?? {};
  if (typeof enabled !== "boolean") {
    throw new ValidationError("Nieprawidłowy status głosowania.");
  }
  if (!Array.isArray(nomineeIds)
      || nomineeIds.some((id) => typeof id !== "string" || !discordIdPattern.test(id))) {
    throw new ValidationError("Nieprawidłowa lista kandydatów.");
  }
  const normalizedIds = [...new Set(nomineeIds)];
  if (normalizedIds.length > MAX_RAIGBAITER_NOMINEES) {
    throw new ValidationError(`Można wybrać maksymalnie ${MAX_RAIGBAITER_NOMINEES} kandydatów.`);
  }
  if (enabled && normalizedIds.length !== MAX_RAIGBAITER_NOMINEES) {
    throw new ValidationError(`Aby otworzyć głosowanie, wybierz dokładnie ${MAX_RAIGBAITER_NOMINEES} kandydatów.`);
  }

  return { enabled, nomineeIds: normalizedIds };
}

export function normalizeRaigbaiterVoteInput(value, eligibleNomineeIds) {
  const award = awardById.get(value?.awardId);
  if (!award) throw new ValidationError("Wybierz prawidłową kategorię.");
  if (!Array.isArray(value.nomineeIds)
      || value.nomineeIds.some((id) => typeof id !== "string" || !discordIdPattern.test(id))) {
    throw new ValidationError("Wybierz prawidłowych użytkowników Discorda.");
  }
  const nomineeIds = [...new Set(value.nomineeIds)].sort();
  if (nomineeIds.length !== award.selectionCount) {
    throw new ValidationError(
      award.selectionCount === 1
        ? "Wybierz jedną osobę."
        : `Wybierz dokładnie ${award.selectionCount} różne osoby.`,
    );
  }
  const eligible = new Set(eligibleNomineeIds);
  if (nomineeIds.some((id) => !eligible.has(id))) {
    throw new ValidationError("Wybrano osobę spoza listy kandydatów.");
  }
  return { awardId: award.id, nomineeIds };
}

export function selectRaigbaiterAwardWinners(resultsByAward) {
  return new Map(RAIGBAITER_AWARDS.map(({ id }) => {
    const results = resultsByAward.get(id) ?? [];
    const highestVoteCount = results.reduce((highest, result) => Math.max(highest, result.votes), 0);
    return [id, highestVoteCount === 0
      ? []
      : results.filter((result) => result.votes === highestVoteCount)];
  }));
}
