import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RAIGBAITER_NOMINEES,
  normalizeRaigbaiterPollInput,
} from "../src/raigbaiter-poll.js";

const nominees = Array.from({ length: MAX_RAIGBAITER_NOMINEES }, (_, index) => String(10000000000000000n + BigInt(index)));

test("validates the public poll title and imported nominee IDs", () => {
  assert.deepEqual(normalizeRaigbaiterPollInput({
    title: " Raigbaiter roku ",
    enabled: true,
    nomineeIds: nominees,
  }), { title: "Raigbaiter roku", enabled: true, nomineeIds: nominees });
  assert.throws(() => normalizeRaigbaiterPollInput({
    title: "Raigbaiter roku",
    enabled: true,
    nomineeIds: nominees.slice(0, -1),
  }), /dokładnie 10 kandydatów/);
  assert.throws(() => normalizeRaigbaiterPollInput({
    title: "Raigbaiter roku",
    enabled: false,
    nomineeIds: ["not-a-discord-id"],
  }), /lista kandydatów/);
});
