import { createHash } from "node:crypto";

const videoTypes = new Map([
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
]);
const imageTypes = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
]);
const acceptedImageTypes = new Set(imageTypes.values());
export const maxImportedImageBytes = 1024 * 1024;

export function createImportKey(source) {
  return createHash("sha256").update(source).digest("hex");
}

export function supportedVideoType(contentType, filename) {
  const type = contentType?.split(";")[0].trim().toLowerCase();
  if (["video/mp4", "video/webm", "video/quicktime"].includes(type)) return type;
  if (type && type !== "application/octet-stream") return null;
  return videoTypes.get(filename.toLowerCase().slice(filename.lastIndexOf("."))) ?? null;
}

export function supportedImageType(contentType, filename) {
  const type = contentType?.split(";")[0].trim().toLowerCase();
  if (acceptedImageTypes.has(type)) return type;
  if (type && type !== "application/octet-stream") return null;
  return imageTypes.get(filename.toLowerCase().slice(filename.lastIndexOf("."))) ?? null;
}

export function detectSupportedImageType(buffer) {
  if (buffer.length >= 8
      && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 12
      && buffer.toString("ascii", 0, 4) === "RIFF"
      && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export function supportedImageExtension(contentType) {
  return ({
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
  })[contentType] ?? null;
}

export function getImportSourceMessages(message) {
  return [message, ...(message.messageSnapshots?.values() ?? [])];
}

export function getMedalUrls(message) {
  const candidates = [
    ...(message.content?.match(/https?:\/\/[^\s<>]+/g) ?? []),
    ...(message.embeds ?? []).flatMap((embed) => [embed.url, embed.video?.url].filter(Boolean)),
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

export function canonicalMedalUrl(value) {
  const url = new URL(value);
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function extractMedalVideoUrl(html) {
  const metadata = new Map();
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = new Map();
    for (const attribute of tag[0].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
      attributes.set(attribute[1].toLowerCase(), value.replace(/&amp;/gi, "&"));
    }
    const key = attributes.get("property")?.toLowerCase() ?? attributes.get("name")?.toLowerCase();
    const value = attributes.get("content");
    if (key && value) metadata.set(key, value);
  }

  for (const key of ["og:video:secure_url", "og:video", "twitter:player:stream"]) {
    const candidate = metadata.get(key);
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === "https:" && (url.hostname === "medal.tv" || url.hostname.endsWith(".medal.tv"))) {
        return url.toString();
      }
    } catch {
      // Ignore malformed metadata URLs.
    }
  }
  return null;
}

export function captionFromMessage(message, fallback) {
  const caption = (message.content ?? "")
    .replace(/https?:\/\/[^\s<>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (caption || fallback).slice(0, 120);
}
