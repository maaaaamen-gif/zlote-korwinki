import { ValidationError } from "./clip-validation.js";

const discordIdPattern = /^\d{17,20}$/;
export const MAX_RAIGBAITER_NOMINEES = 10;

export function normalizeRaigbaiterPollInput(value) {
  const { title, enabled, nomineeIds } = value ?? {};
  if (typeof title !== "string" || !title.trim() || title.trim().length > 80) {
    throw new ValidationError("Tytuł ankiety musi mieć od 1 do 80 znaków.");
  }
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
    throw new ValidationError(`Aby otworzyć ankietę, wybierz dokładnie ${MAX_RAIGBAITER_NOMINEES} kandydatów.`);
  }

  return { title: title.trim(), enabled, nomineeIds: normalizedIds };
}
