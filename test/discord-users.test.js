import test from "node:test";
import assert from "node:assert/strict";
import {
  discordMemberProfile,
  MAX_CLIP_CONTRIBUTORS,
  normalizeContributorIds,
  normalizeDiscordUserBatch,
  publicDiscordUser,
} from "../src/discord-users.js";

const profile = {
  id: "12345678901234567",
  username: "wróbel",
  displayName: "Złoty Wróbel",
  avatarUrl: "https://cdn.discordapp.com/avatars/12345678901234567/avatar.png",
};

test("uses a guild display name and avatar for human Discord members", () => {
  const member = {
    id: profile.id,
    displayName: profile.displayName,
    user: { username: profile.username, globalName: "Global", bot: false },
    displayAvatarURL: ({ size }) => `${profile.avatarUrl}?size=${size}`,
  };
  assert.deepEqual(discordMemberProfile(member), {
    ...profile,
    avatarUrl: `${profile.avatarUrl}?size=128`,
  });
  assert.equal(discordMemberProfile({ ...member, user: { ...member.user, bot: true } }), null);
});

test("normalizes imported Discord profiles and keeps only safe public fields", () => {
  const [user] = normalizeDiscordUserBatch([profile]);
  assert.deepEqual(publicDiscordUser({ _id: user.id, ...user }), profile);
});

test("rejects malformed or non-Discord avatar URLs", () => {
  assert.throws(() => normalizeDiscordUserBatch([{ ...profile, avatarUrl: "https://example.com/avatar.png" }]), /CDN Discorda/);
  assert.throws(() => normalizeDiscordUserBatch([{ ...profile, id: "not-a-snowflake" }]), /dane użytkownika/);
});

test("validates contributor IDs and enforces the ten-person limit", () => {
  assert.deepEqual(normalizeContributorIds([profile.id, profile.id]), [profile.id]);
  assert.deepEqual(normalizeContributorIds([]), []);
  const tooMany = Array.from({ length: MAX_CLIP_CONTRIBUTORS + 1 }, (_, index) =>
    String(10000000000000000n + BigInt(index)));
  assert.throws(() => normalizeContributorIds(tooMany), /maksymalnie 10/);
});
