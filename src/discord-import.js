import { createHash } from "node:crypto";

const videoTypes = new Map([
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
]);

export function createImportKey(source) {
  return createHash("sha256").update(source).digest("hex");
}

export function supportedVideoType(contentType, filename) {
  const type = contentType?.split(";")[0].trim().toLowerCase();
  if (["video/mp4", "video/webm", "video/quicktime"].includes(type)) return type;
  if (type && type !== "application/octet-stream") return null;
  return videoTypes.get(filename.toLowerCase().slice(filename.lastIndexOf("."))) ?? null;
}

export function getMedalUrls(message) {
  const candidates = [
    ...(message.content.match(/https?:\/\/[^\s<>]+/g) ?? []),
    ...message.embeds.flatMap((embed) => [embed.url, embed.video?.url].filter(Boolean)),
  ];
  const urls = new Set();
  for (const candidate of candidates) {
    const trimmed = candidate.replace(/[.,!?;:)]+$/g, "");
    try {
      const url = new URL(trimmed);
      if (url.protocol === "https:" && (url.hostname === "medal.tv" || url.hostname.endsWith(".medal.tv"))) {
        urls.add(url.toString());
      }
    } catch {
      // Ignore malformed and non-Medal links.
    }
  }
  return [...urls];
}

export function captionFromMessage(message, fallback) {
  const caption = message.content
    .replace(/https?:\/\/[^\s<>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (caption || fallback).slice(0, 120);
}
