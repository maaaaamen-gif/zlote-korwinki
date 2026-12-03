import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATEGORIES } from "../src/clip-validation.js";
import {
  captionFromMessage,
  createImportKey,
  getMedalUrls,
  supportedVideoType,
} from "../src/discord-import.js";

test("Discord channel mappings cover every site category exactly once", () => {
  const mappings = JSON.parse(readFileSync(new URL("../scripts/discord-channels.json", import.meta.url), "utf8"));
  assert.equal(Object.keys(mappings).length, CATEGORIES.length);
  assert.deepEqual(Object.values(mappings).sort(), [...CATEGORIES].sort());
});

test("supports only the video formats accepted by the site", () => {
  assert.equal(supportedVideoType("video/mp4", "clip.bin"), "video/mp4");
  assert.equal(supportedVideoType("application/octet-stream", "clip.MOV"), "video/quicktime");
  assert.equal(supportedVideoType("image/jpeg", "clip.mp4"), null);
  assert.equal(supportedVideoType(null, "clip.avi"), null);
});

test("extracts unique HTTPS Medal links from message text and embeds", () => {
  const links = getMedalUrls({
    content: "Zobacz https://medal.tv/games/roblox/clips/abc.",
    embeds: [{ url: "https://medal.tv/games/roblox/clips/abc" }, { url: "https://example.com/clip" }],
  });
  assert.deepEqual(links, ["https://medal.tv/games/roblox/clips/abc"]);
});

test("uses message text for captions and a fallback when it only contains a link", () => {
  assert.equal(captionFromMessage({ content: "Niezły klip https://medal.tv/a", }, "fallback"), "Niezły klip");
  assert.equal(captionFromMessage({ content: "https://medal.tv/a", }, "Klip z Medal"), "Klip z Medal");
});

test("creates stable fixed-length import keys", () => {
  assert.equal(createImportKey("channel:message"), createImportKey("channel:message"));
  assert.match(createImportKey("channel:message"), /^[a-f0-9]{64}$/);
});
