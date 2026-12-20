import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RAIGBAITER_NOMINEES,
  RAIGBAITER_AWARDS,
  normalizeRaigbaiterPollInput,
  normalizeRaigbaiterVoteInput,
  selectRaigbaiterAwardWinners,
} from "../src/raigbaiter-poll.js";

const nominees = Array.from({ length: MAX_RAIGBAITER_NOMINEES }, (_, index) => String(10000000000000000n + BigInt(index)));

test("validates the public poll and imported nominee IDs", () => {
  assert.deepEqual(normalizeRaigbaiterPollInput({
    enabled: true,
    nomineeIds: nominees,
  }), { enabled: true, nomineeIds: nominees });
  assert.throws(() => normalizeRaigbaiterPollInput({
    enabled: true,
    nomineeIds: nominees.slice(0, -1),
  }), /dokładnie 10 kandydatów/);
  assert.throws(() => normalizeRaigbaiterPollInput({
    enabled: false,
    nomineeIds: ["not-a-discord-id"],
  }), /lista kandydatów/);
});

test("defines all team awards and requires two nominees for pair categories", () => {
  assert.equal(RAIGBAITER_AWARDS.length, 17);
  assert.deepEqual(
    RAIGBAITER_AWARDS.filter(({ selectionCount }) => selectionCount === 2).map(({ id }) => id),
    ["para-roku", "duet-roku"],
  );
});

test("validates single votes and normalizes pairs regardless of selection order", () => {
  const [first, second] = nominees;
  assert.deepEqual(normalizeRaigbaiterVoteInput({
    awardId: "ragebaiter-roku",
    nomineeIds: [first],
  }, nominees), { awardId: "ragebaiter-roku", nomineeIds: [first] });
  assert.deepEqual(normalizeRaigbaiterVoteInput({
    awardId: "para-roku",
    nomineeIds: [second, first],
  }, nominees), { awardId: "para-roku", nomineeIds: [first, second] });
  assert.throws(() => normalizeRaigbaiterVoteInput({
    awardId: "para-roku",
    nomineeIds: [first],
  }, nominees), /dokładnie 2 różne osoby/);
  assert.throws(() => normalizeRaigbaiterVoteInput({
    awardId: "duet-roku",
    nomineeIds: [first, first],
  }, nominees), /dokładnie 2 różne osoby/);
  assert.throws(() => normalizeRaigbaiterVoteInput({
    awardId: "ragebaiter-roku",
    nomineeIds: [nominees[0]],
  }, nominees.slice(1)), /spoza listy kandydatów/);
});

test("selects every tied Ekipa winner and excludes categories without votes", () => {
  const first = nominees[0];
  const second = nominees[1];
  const third = nominees[2];
  const results = new Map([
    ["ragebaiter-roku", [
      { nomineeIds: [first], votes: 4 },
      { nomineeIds: [second], votes: 4 },
      { nomineeIds: [third], votes: 2 },
    ]],
    ["para-roku", [
      { nomineeIds: [first, second], votes: 3 },
      { nomineeIds: [first, third], votes: 3 },
    ]],
  ]);
  const winners = selectRaigbaiterAwardWinners(results);
  assert.deepEqual(winners.get("ragebaiter-roku"), [
    { nomineeIds: [first], votes: 4 },
    { nomineeIds: [second], votes: 4 },
  ]);
  assert.deepEqual(winners.get("para-roku"), [
    { nomineeIds: [first, second], votes: 3 },
    { nomineeIds: [first, third], votes: 3 },
  ]);
  assert.deepEqual(winners.get("duet-roku"), []);
});
