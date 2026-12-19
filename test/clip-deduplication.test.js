import test from "node:test";
import assert from "node:assert/strict";
import { findDuplicateMedalLinkIds } from "../src/clip-deduplication.js";

test("finds Medal links with a media copy of the same title and category", () => {
  const mediaClips = [
    { _id: "file-1", caption: "Dobra akcja", category: "FPS", mediaId: "media-1" },
  ];
  const links = [
    { _id: "duplicate", caption: "Dobra akcja", category: "FPS", videoUrl: "https://medal.tv/games/abc" },
    { _id: "different-title", caption: "Inny klip", category: "FPS", videoUrl: "https://medal.tv/games/abc" },
    { _id: "different-category", caption: "Dobra akcja", category: "MMO", videoUrl: "https://medal.tv/games/abc" },
    { _id: "other-site", caption: "Dobra akcja", category: "FPS", videoUrl: "https://example.com/abc" },
    { _id: "not-a-link", caption: "Dobra akcja", category: "FPS", mediaId: "media-2" },
  ];

  assert.deepEqual(findDuplicateMedalLinkIds(links, mediaClips), ["duplicate"]);
});

test("does not match clips with missing titles or categories", () => {
  const mediaClips = [{ _id: "file-1", category: "FPS", mediaId: "media-1" }];
  const links = [{ _id: "link-1", category: "FPS", videoUrl: "https://medal.tv/games/abc" }];

  assert.deepEqual(findDuplicateMedalLinkIds(links, mediaClips), []);
});
