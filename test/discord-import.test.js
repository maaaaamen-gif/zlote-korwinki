import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATEGORIES } from "../src/clip-validation.js";
import {
  canonicalMedalUrl,
  captionFromMessage,
  createImportKey,
  detectSupportedImageType,
  extractMedalVideoUrl,
  getImportSourceMessages,
  getMedalUrls,
  maxImportedImageBytes,
  supportedImageExtension,
  supportedImageType,
  supportedVideoType,
} from "../src/discord-import.js";
import { compressImportedVideo, maxImportedVideoBytes } from "../src/video-compression.js";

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

test("supports common image formats for image-only Discord channels", () => {
  assert.equal(maxImportedImageBytes, 1024 * 1024);
  assert.equal(supportedImageType("image/jpeg", "art.jpg"), "image/jpeg");
  assert.equal(supportedImageType("application/octet-stream", "art.PNG"), "image/png");
  assert.equal(supportedImageType("image/gif", "art.gif"), "image/gif");
  assert.equal(supportedImageType("image/svg+xml", "art.svg"), null);
  assert.equal(supportedImageType(null, "art.tiff"), null);
});

test("detects supported image formats from downloaded bytes", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  const webp = Buffer.from("RIFF0000WEBP", "ascii");

  assert.equal(detectSupportedImageType(png), "image/png");
  assert.equal(detectSupportedImageType(jpeg), "image/jpeg");
  assert.equal(detectSupportedImageType(webp), "image/webp");
  assert.equal(detectSupportedImageType(Buffer.from("not an image")), null);
  assert.equal(supportedImageExtension("image/jpeg"), ".jpg");
});

test("maps the art-only Discord channels to their site categories", () => {
  const mappings = JSON.parse(readFileSync(new URL("../scripts/discord-channels.json", import.meta.url), "utf8"));
  assert.equal(mappings["1559309833855828080"], "Artysta roku");
  assert.equal(mappings["1559309811584213122"], "Antyartysta roku");
});

test("extracts unique HTTPS Medal links from message text and embeds", () => {
  const links = getMedalUrls({
    content: "Zobacz https://medal.tv/games/roblox/clips/abc.",
    embeds: [{ url: "https://medal.tv/games/roblox/clips/abc" }, { url: "https://example.com/clip" }],
  });
  assert.deepEqual(links, ["https://medal.tv/games/roblox/clips/abc"]);
});

test("includes forwarded message snapshots as import sources", () => {
  const source = { id: "original", channelId: "source-channel", attachments: new Map() };
  const forwarded = {
    id: "forwarded",
    channelId: "target-channel",
    attachments: new Map(),
    messageSnapshots: new Map([["original", source]]),
  };
  assert.deepEqual(getImportSourceMessages(forwarded), [forwarded, source]);
});

test("extracts a public Medal video URL from Open Graph metadata", () => {
  const html = '<meta property="og:video:secure_url" content="https://medal.tv/api/content/abc/socialVideoUrl?v=15.5&amp;i=123"><meta property="og:video:type" content="video/mp4">';
  assert.equal(
    extractMedalVideoUrl(html),
    "https://medal.tv/api/content/abc/socialVideoUrl?v=15.5&i=123",
  );
  assert.equal(extractMedalVideoUrl('<meta property="og:video" content="https://example.com/clip.mp4">'), null);
});

test("canonical Medal clip URLs ignore invite query strings for deduplication", () => {
  assert.equal(
    canonicalMedalUrl("https://medal.tv/games/roblox/clips/abc?invite=one"),
    canonicalMedalUrl("https://medal.tv/games/roblox/clips/abc?invite=two"),
  );
  assert.equal(canonicalMedalUrl("https://medal.tv/games/roblox/clips/abc?invite=one"), "https://medal.tv/games/roblox/clips/abc");
});

test("uses message text for captions and a fallback when it only contains a link", () => {
  assert.equal(captionFromMessage({ content: "Niezły klip https://medal.tv/a", }, "fallback"), "Niezły klip");
  assert.equal(captionFromMessage({ content: "https://medal.tv/a", }, "Klip z Medal"), "Klip z Medal");
});

test("creates stable fixed-length import keys", () => {
  assert.equal(createImportKey("channel:message"), createImportKey("channel:message"));
  assert.match(createImportKey("channel:message"), /^[a-f0-9]{64}$/);
});

test("keeps imported videos at or below the size limit unchanged", async () => {
  const file = {
    buffer: Buffer.alloc(maxImportedVideoBytes),
    contentType: "video/mp4",
    filename: "clip.mp4",
  };
  assert.equal(await compressImportedVideo(file), file);
});
