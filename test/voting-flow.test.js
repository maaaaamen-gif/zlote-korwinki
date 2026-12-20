import test from "node:test";
import assert from "node:assert/strict";
import { CATEGORIES } from "../src/clip-validation.js";
import {
  BEST_CLIP_CATEGORY,
  getFinalistIds,
  getNextVotingCategory,
  groupFinalistsBySourceCategory,
  selectCategoryWinners,
} from "../src/voting-flow.js";

test("unlocks the next active category only after the current category is voted", () => {
  const active = [CATEGORIES[0], CATEGORIES[2], BEST_CLIP_CATEGORY];
  assert.equal(getNextVotingCategory(active, []), CATEGORIES[0]);
  assert.equal(getNextVotingCategory(active, [CATEGORIES[0]]), CATEGORIES[2]);
  assert.equal(getNextVotingCategory(active, active), null);
});

test("selects all tied category winners and excludes empty categories", () => {
  const clips = [
    { _id: "first", category: CATEGORIES[0] },
    { _id: "second", category: CATEGORIES[0] },
    { _id: "other", category: CATEGORIES[1] },
  ];
  const winners = selectCategoryWinners(
    [CATEGORIES[0], CATEGORIES[1]],
    [
      { clipId: "first", category: CATEGORIES[0], votes: 4 },
      { clipId: "second", category: CATEGORIES[0], votes: 4 },
      { clipId: "other", category: CATEGORIES[1], votes: 0 },
    ],
    clips,
  );
  assert.deepEqual(winners, [
    { category: CATEGORIES[0], clips: [{ id: "first", votes: 4 }, { id: "second", votes: 4 }] },
    { category: CATEGORIES[1], clips: [] },
  ]);
});

test("finalists exclude the artist image categories and include tied winners", () => {
  assert.deepEqual(getFinalistIds([
    { category: CATEGORIES[0], clips: [{ id: "a" }, { id: "b" }] },
    { category: "Artysta roku", clips: [{ id: "image-a" }] },
    { category: "Antyartysta roku", clips: [{ id: "image-b" }] },
  ]), ["a", "b"]);
});

test("groups finalists by their original category for a vote reset", () => {
  assert.deepEqual(groupFinalistsBySourceCategory([
    { category: CATEGORIES[0], clips: [{ id: "a" }, { id: "b" }] },
    { category: CATEGORIES[1], clips: [{ id: "c" }] },
    { category: "Artysta roku", clips: [{ id: "image" }] },
  ], ["a", "c", "image"]), [
    { category: CATEGORIES[0], ids: ["a"] },
    { category: CATEGORIES[1], ids: ["c"] },
  ]);
});
