import { ValidationError } from "./clip-validation.js";

const discordIdPattern = /^\d{17,20}$/;
const discordAvatarHost = "cdn.discordapp.com";
export const MAX_CLIP_CONTRIBUTORS = 10;
export const MAX_DISCORD_USER_BATCH_SIZE = 250;

export function discordMemberProfile(member) {
  if (!member?.user || member.user.bot) return null;
  return {
    id: member.id,
    username: member.user.username,
    displayName: member.displayName || member.user.globalName || member.user.username,
    avatarUrl: member.displayAvatarURL({ size: 128 }),
  };
}

export function normalizeDiscordUserBatch(users) {
  if (!Array.isArray(users) || users.length < 1 || users.length > MAX_DISCORD_USER_BATCH_SIZE) {
    throw new ValidationError(`Przesyłka musi zawierać od 1 do ${MAX_DISCORD_USER_BATCH_SIZE} użytkowników.`);
  }

  const normalized = new Map();
  for (const user of users) {
    if (!user || typeof user !== "object" || Array.isArray(user)
        || typeof user.id !== "string" || !discordIdPattern.test(user.id)
        || typeof user.username !== "string" || !user.username.trim() || user.username.length > 32
        || typeof user.displayName !== "string" || !user.displayName.trim() || user.displayName.length > 100
        || typeof user.avatarUrl !== "string" || user.avatarUrl.length > 512) {
      throw new ValidationError("Nieprawidłowe dane użytkownika Discorda.");
    }

    let avatarUrl;
    try {
      avatarUrl = new URL(user.avatarUrl);
    } catch {
      throw new ValidationError("Nieprawidłowy adres avatara Discorda.");
    }
    if (avatarUrl.protocol !== "https:" || avatarUrl.hostname !== discordAvatarHost) {
      throw new ValidationError("Avatar musi pochodzić z CDN Discorda.");
    }

    normalized.set(user.id, {
      id: user.id,
      username: user.username.trim(),
      displayName: user.displayName.trim(),
      avatarUrl: avatarUrl.toString(),
    });
  }
  return [...normalized.values()];
}

export function normalizeContributorIds(value) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !discordIdPattern.test(id))) {
    throw new ValidationError("Nieprawidłowa lista użytkowników Discorda.");
  }

  const ids = [...new Set(value)];
  if (ids.length > MAX_CLIP_CONTRIBUTORS) {
    throw new ValidationError(`Do jednego klipu można przypisać maksymalnie ${MAX_CLIP_CONTRIBUTORS} osób.`);
  }
  return ids;
}

export function publicDiscordUser(user) {
  return {
    id: user._id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  };
}
