import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Events, GatewayIntentBits } from "discord.js";
import { CATEGORIES } from "../src/clip-validation.js";
import { discordMemberProfile, MAX_DISCORD_USER_BATCH_SIZE } from "../src/discord-users.js";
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const channelCategories = JSON.parse(
  await readFile(path.join(__dirname, "discord-channels.json"), "utf8"),
);
const botToken = process.env.DISCORD_BOT_TOKEN;
const importToken = process.env.DISCORD_IMPORT_TOKEN;
const apiBaseUrl = process.env.IMPORT_API_URL;
const maxUploadBytes = 100 * 1024 * 1024;
const imageOnlyChannelIds = new Set(["1559309833855828080", "1559309811584213122"]);
const allowedDiscordHosts = new Set(["cdn.discordapp.com", "cdn.discordapp.net", "media.discordapp.net"]);
const medalHost = (hostname) => hostname === "medal.tv" || hostname.endsWith(".medal.tv");
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
  ],
});
const counts = { imported: 0, duplicates: 0, skipped: 0, failed: 0 };
let messageQueue = Promise.resolve();
let memberSyncQueue = Promise.resolve();

class MediaNotFoundError extends Error {}
class MediaTooLargeError extends Error {}

if (!botToken || !importToken || !apiBaseUrl) {
  throw new Error("DISCORD_BOT_TOKEN, DISCORD_IMPORT_TOKEN, and IMPORT_API_URL are required.");
}

for (const [channelId, category] of Object.entries(channelCategories)) {
  if (!/^\d{17,20}$/.test(channelId) || !CATEGORIES.includes(category)) {
    throw new Error(`Invalid Discord channel mapping: ${channelId} -> ${category}`);
  }
}

const importUrl = new URL("/api/import/clips", apiBaseUrl);
const discordUsersImportUrl = new URL("/api/import/discord-users", apiBaseUrl);
if (!["http:", "https:"].includes(importUrl.protocol)) {
  throw new Error("IMPORT_API_URL must use HTTP or HTTPS.");
}

function isAllowedHost(hostname, kind) {
  if (kind === "discord") return allowedDiscordHosts.has(hostname);
  return medalHost(hostname);
}

async function downloadMedia(urlString, kind, expectedType = null, filename = "", {
  maxBytes = maxUploadBytes,
  typeResolver = supportedVideoType,
  detectType = null,
} = {}) {
  let url = new URL(urlString);
  if (url.protocol !== "https:" || !isAllowedHost(url.hostname, kind)) {
    throw new Error("Media URL is not from an allowed HTTPS host.");
  }

  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirects === 3) throw new Error("Too many or invalid media redirects.");
      url = new URL(location, url);
      if (url.protocol !== "https:" || !isAllowedHost(url.hostname, kind)) {
        throw new Error("Media redirect points to an untrusted host.");
      }
      continue;
    }
    if (!response.ok || !response.body) {
      if (response.status === 404) throw new MediaNotFoundError("Media file returned HTTP 404.");
      throw new Error(`Media download failed with HTTP ${response.status}.`);
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new MediaTooLargeError(`Media exceeds the ${maxBytes}-byte import limit.`);
    }
    const responseType = response.headers.get("content-type")?.split(";")[0].trim();
    const type = expectedType || typeResolver(responseType, filename || url.pathname);
    if (!type) throw new Error("Media is not an accepted format.");
    if (!detectType && responseType && responseType !== "application/octet-stream"
        && typeResolver(responseType, filename || url.pathname) !== type) {
      throw new Error("Media content type does not match the file.");
    }

    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        throw new MediaTooLargeError(`Media exceeds the ${maxBytes}-byte import limit.`);
      }
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    const detectedType = detectType?.(buffer);
    if (detectType && !detectedType) {
      throw new Error("Downloaded media is not a supported image format.");
    }
    return { buffer, contentType: detectedType ?? type };
  }
  throw new Error("Media download could not be completed.");
}

async function getMedalPageVideoUrl(pageUrl) {
  let url = new URL(pageUrl);
  if (url.protocol !== "https:" || !isAllowedHost(url.hostname, "medal")) {
    throw new Error("Medal page URL is not from an allowed HTTPS host.");
  }

  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirects === 3) throw new Error("Too many or invalid Medal page redirects.");
      url = new URL(location, url);
      if (url.protocol !== "https:" || !isAllowedHost(url.hostname, "medal")) {
        throw new Error("Medal page redirected to an untrusted host.");
      }
      continue;
    }
    if (!response.ok || !response.body) {
      if (response.status === 404) throw new MediaNotFoundError("Medal page returned HTTP 404.");
      throw new Error(`Medal page request failed with HTTP ${response.status}.`);
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > 2 * 1024 * 1024) {
      throw new Error("Medal page metadata is unexpectedly large.");
    }
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("Medal page metadata is unexpectedly large.");
      }
      chunks.push(Buffer.from(value));
    }
    const videoUrl = extractMedalVideoUrl(Buffer.concat(chunks).toString("utf8"));
    if (!videoUrl) throw new Error("Medal page does not expose a public video URL.");
    return videoUrl;
  }
  throw new Error("Medal page could not be fetched.");
}

async function submitClip({ category, caption, importKey, file, videoUrl }) {
  const form = new FormData();
  form.set("caption", caption);
  form.set("gallery_category", category);
  form.set("import_key", importKey);
  if (file) {
    form.set("media", new Blob([file.buffer], { type: file.contentType }), file.filename);
  } else {
    form.set("video_url", videoUrl);
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(importUrl, {
      method: "POST",
      headers: { "x-import-token": importToken },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 1000 * (2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Site import failed with HTTP ${response.status}.`);
    return result;
  }
  throw new Error("Site import failed after retrying.");
}

async function submitDiscordUsers(users) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(discordUsersImportUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-import-token": importToken,
      },
      body: JSON.stringify({ users }),
      signal: AbortSignal.timeout(30_000),
    });
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 1000 * (2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `User sync failed with HTTP ${response.status}.`);
    return result;
  }
  throw new Error("Discord user sync failed after retrying.");
}

async function syncDiscordMembers() {
  const guildIds = new Set();
  for (const channelId of Object.keys(channelCategories)) {
    try {
      const channel = await client.channels.fetch(channelId);
      if (channel?.guildId) guildIds.add(channel.guildId);
    } catch (error) {
      counts.failed += 1;
      console.error(`Nie udało się ustalić serwera kanału ${channelId}: ${error.message}`);
    }
  }
  if (guildIds.size === 0) throw new Error("Could not find any guild containing a mapped channel.");

  let totalSynced = 0;
  for (const guildId of guildIds) {
    const guild = await client.guilds.fetch(guildId);
    const members = await guild.members.fetch();
    const profiles = [...members.values()].map(discordMemberProfile).filter(Boolean);
    for (let offset = 0; offset < profiles.length; offset += MAX_DISCORD_USER_BATCH_SIZE) {
      const batch = profiles.slice(offset, offset + MAX_DISCORD_USER_BATCH_SIZE);
      await submitDiscordUsers(batch);
      totalSynced += batch.length;
    }
    console.log(`Discord: zsynchronizowano ${profiles.length} osób z serwera ${guild.name} (pominięto konta botów).`);
  }
  console.log(`Discord: łącznie zsynchronizowano ${totalSynced} użytkowników.`);
}

function queueMemberProfileSync(member) {
  const profile = discordMemberProfile(member);
  if (!profile) return;
  memberSyncQueue = memberSyncQueue
    .then(() => submitDiscordUsers([profile]))
    .catch((error) => {
      counts.failed += 1;
      console.error(`Nie udało się zaktualizować profilu Discord ${profile.id}: ${error.message}`);
    });
}

async function saveClip(data) {
  if (data.file) data.file = await compressImportedVideo(data.file);
  if (data.file && data.file.buffer.byteLength > maxImportedVideoBytes) {
    throw new Error("Media file exceeds the 8 MiB import limit after compression.");
  }
  const result = await submitClip(data);
  if (result.duplicate) counts.duplicates += 1;
  else counts.imported += 1;
}

function attachmentName(attachment) {
  return attachment.name || `discord-${attachment.id}.mp4`;
}

async function processMessage(message, category) {
  const isImageChannel = imageOnlyChannelIds.has(message.channelId);
  for (const sourceMessage of getImportSourceMessages(message)) {
    let importedVideoAttachment = false;
    for (const attachment of sourceMessage.attachments.values()) {
      const filename = attachmentName(attachment);
      const contentType = isImageChannel
        ? supportedImageType(attachment.contentType, filename)
        : supportedVideoType(attachment.contentType, filename);
      if (!contentType) {
        counts.skipped += 1;
        continue;
      }

      try {
        if (isImageChannel && attachment.size > maxImportedImageBytes) {
          counts.skipped += 1;
          console.warn(`Pomijam obraz ${filename}: przekracza limit 1 MiB.`);
          continue;
        }
        const file = await downloadMedia(
          attachment.url,
          "discord",
          contentType,
          filename,
          isImageChannel
            ? {
              maxBytes: maxImportedImageBytes,
              typeResolver: supportedImageType,
              detectType: detectSupportedImageType,
            }
            : undefined,
        );
        const importFilename = isImageChannel
          ? `${path.parse(filename).name}${supportedImageExtension(file.contentType)}`
          : filename;
        await saveClip({
          category,
          caption: captionFromMessage(sourceMessage, path.parse(filename).name || "Klip z Discorda"),
          importKey: createImportKey(`discord:${message.channelId}:attachment:${attachment.id}`),
          file: { ...file, filename: importFilename },
        });
        importedVideoAttachment = true;
      } catch (error) {
        if (isImageChannel && error instanceof MediaTooLargeError) {
          counts.skipped += 1;
          console.warn(`Pomijam obraz ${filename}: przekracza limit 1 MiB.`);
          continue;
        }
        counts.failed += 1;
        console.error(`Nie udało się zaimportować załącznika ${attachment.id}: ${error.message}`);
      }
    }

    if (isImageChannel) continue;

    const medalUrls = getMedalUrls(sourceMessage);
    if (importedVideoAttachment) {
      for (const videoUrl of medalUrls) {
        counts.skipped += 1;
        console.log(`Pomijam link Medal ${canonicalMedalUrl(videoUrl)}: wiadomość zawiera już zaimportowane wideo.`);
      }
      continue;
    }

    for (const videoUrl of medalUrls) {
      const sourceUrl = new URL(videoUrl);
      sourceUrl.hash = "";
      const stableUrl = canonicalMedalUrl(sourceUrl.toString());
      const normalizedUrl = new URL(sourceUrl);
      const fileExtension = path.extname(normalizedUrl.pathname).toLowerCase();
      const directType = supportedVideoType(null, `video${fileExtension}`);
      let file = null;
      let notFound = false;
      if (directType) {
        try {
          file = await downloadMedia(sourceUrl.toString(), "medal", directType);
        } catch (error) {
          if (error instanceof MediaNotFoundError) notFound = true;
          else console.warn(`Bezpośredni plik Medal jest niedostępny; sprawdzam stronę klipu: ${error.message}`);
        }
      }
      if (!file && !notFound) {
        try {
          const mediaUrl = await getMedalPageVideoUrl(sourceUrl.toString());
          file = await downloadMedia(mediaUrl, "medal");
        } catch (error) {
          if (error instanceof MediaNotFoundError) notFound = true;
          else console.warn(`Nie udało się pobrać wideo Medal; zapisuję link: ${error.message}`);
        }
      }
      if (notFound) {
        counts.skipped += 1;
        console.warn(`Pomijam niedziałający link Medal ${stableUrl}: HTTP 404.`);
        continue;
      }

      try {
        await saveClip({
          category,
          caption: captionFromMessage(sourceMessage, "Klip z Medal"),
          importKey: createImportKey(`discord:${message.channelId}:medal:${stableUrl}`),
          ...(file
            ? {
              file: {
                ...file,
                filename: `medal-${sourceMessage.id}${file.contentType === "video/webm"
                  ? ".webm"
                  : file.contentType === "video/quicktime" ? ".mov" : ".mp4"}`,
              },
            }
            : { videoUrl: sourceUrl.toString() }),
        });
      } catch (error) {
        counts.failed += 1;
        console.error(`Nie udało się zaimportować linku Medal ${stableUrl}: ${error.message}`);
      }
    }
  }
}

async function backfillChannel(channelId, category) {
  const channel = await client.channels.fetch(channelId);
  if (!channel || !("messages" in channel)) {
    console.error(`Kanał ${channelId} jest niedostępny albo nie obsługuje historii wiadomości.`);
    return;
  }

  let before;
  let processed = 0;
  while (true) {
    const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (page.size === 0) break;
    const messages = [...page.values()].sort((a, b) => {
      const left = BigInt(a.id);
      const right = BigInt(b.id);
      return left < right ? -1 : left > right ? 1 : 0;
    });
    for (const message of messages) {
      await processMessage(message, category);
      processed += 1;
    }
    before = messages[0].id;
    if (page.size < 100) break;
  }
  console.log(`Historia kanału ${channelId} (${category}): sprawdzono ${processed} wiadomości.`);
}

client.on(Events.MessageCreate, (message) => {
  const category = channelCategories[message.channelId];
  if (!category) return;
  messageQueue = messageQueue
    .then(() => processMessage(message, category))
    .catch((error) => {
      counts.failed += 1;
      console.error(`Nie udało się przetworzyć nowej wiadomości ${message.id}: ${error.message}`);
    });
});

client.on(Events.GuildMemberAdd, queueMemberProfileSync);
client.on(Events.GuildMemberUpdate, (_oldMember, newMember) => queueMemberProfileSync(newMember));

client.once(Events.ClientReady, async () => {
  console.log(`Importer zalogowany jako ${client.user.tag}. Rozpoczynam skanowanie historii.`);
  try {
    await syncDiscordMembers();
  } catch (error) {
    counts.failed += 1;
    console.error(
      `Nie udało się pobrać członków serwera Discord. Włącz Server Members Intent w Developer Portal i uruchom importer ponownie: ${error.message}`,
    );
  }
  for (const [channelId, category] of Object.entries(channelCategories)) {
    try {
      await backfillChannel(channelId, category);
    } catch (error) {
      counts.failed += 1;
      console.error(`Nie udało się odczytać historii kanału ${channelId}: ${error.message}`);
    }
  }
  console.log("Skanowanie historii zakończone. Bot pozostaje online i importuje nowe klipy.");
  setInterval(() => {
    console.log(`Import: ${counts.imported} nowych, ${counts.duplicates} duplikatów, ${counts.skipped} pominiętych, ${counts.failed} błędów.`);
  }, 60_000).unref();
});

await client.login(botToken);
