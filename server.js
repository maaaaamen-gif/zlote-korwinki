import "dotenv/config";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import express from "express";
import rateLimit from "express-rate-limit";
import { GridFSBucket, MongoClient, ObjectId } from "mongodb";
import multer from "multer";
import helmet from "helmet";
import { CATEGORIES, validateClipInput, ValidationError } from "./src/clip-validation.js";
import {
  ADMIN_SESSION_DURATION_MS,
  createAdminSession,
  credentialsMatch,
  verifyAdminSession,
} from "./src/admin-auth.js";
import { isCategoryVotingEnabled, normalizeVotingCategories } from "./src/site-settings.js";
import {
  normalizeContributorIds,
  normalizeDiscordUserBatch,
  publicDiscordUser,
} from "./src/discord-users.js";
import { findDuplicateMedalLinkIds } from "./src/clip-deduplication.js";
import {
  normalizeRaigbaiterPollInput,
  normalizeRaigbaiterVoteInput,
  MAX_RAIGBAITER_NOMINEES,
  RAIGBAITER_AWARDS,
  selectRaigbaiterAwardWinners,
} from "./src/raigbaiter-poll.js";
import { parseByteRange } from "./src/http-range.js";
import {
  BEST_CLIP_CATEGORY,
  getFinalistIds,
  getNextVotingCategory,
  groupFinalistsBySourceCategory,
  selectCategoryWinners,
  VOTING_CATEGORY_ORDER,
} from "./src/voting-flow.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const maxUploadBytes = 100 * 1024 * 1024;
const allowedMediaTypes = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_request, _file, callback) => callback(null, `clip-${randomUUID()}`),
  }),
  limits: { fileSize: maxUploadBytes, files: 1, fields: 5, fieldSize: 2048 },
  fileFilter: (_request, file, callback) => {
    if (allowedMediaTypes.has(file.mimetype)) {
      callback(null, true);
    } else {
      callback(new ValidationError("Wybierz plik MP4, WebM, MOV, JPG, PNG, WebP, GIF, AVIF lub BMP."));
    }
  },
});

const app = express();
app.disable("x-powered-by");
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY));
else if (process.env.VERCEL === "1") app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      "img-src": ["'self'", "data:", "blob:", "https://i.ytimg.com", "https://cdn.discordapp.com"],
      "media-src": ["'self'", "blob:"],
      "frame-src": ["https://www.youtube-nocookie.com"],
      "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      "font-src": ["'self'", "https://fonts.gstatic.com"],
    },
  },
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public"), { index: false, maxAge: "1h" }));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: (request) => ["/import/clips", "/import/discord-users"].includes(request.path),
});
const importLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const submissionLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const voteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
app.use("/api", apiLimiter);
app.use("/api/admin", (_request, response, next) => {
  response.set("Cache-Control", "no-store");
  return next();
});

let clips;
let votes;
let settings;
let discordUsers;
let raigbaiterVotes;
let bucket;
let mongoClient;
let databasePromise;

const defaultSiteSettings = Object.freeze({
  uploadsEnabled: true,
  votingCategories: [],
  winnersRevealed: false,
});

async function getSiteSettings() {
  const current = await settings.findOne({ _id: "site" });
  const uploadsEnabled = current?.uploadsEnabled !== false;
  const finalized = current?.categoryVotingFinalized === true;
  const finalistCount = Array.isArray(current?.bestClipFinalists) ? current.bestClipFinalists.length : 0;
  const votingCategories = normalizeVotingCategories(
    current?.votingCategories,
    current?.votingEnabled === true,
    uploadsEnabled,
  ).filter((category) => category !== BEST_CLIP_CATEGORY || (finalized && finalistCount > 0));
  return {
    uploadsEnabled,
    votingCategories,
    votingEnabled: votingCategories.length > 0,
    categoryVotingFinalized: finalized,
    finalistCount,
    winnersRevealed: current?.winnersRevealed === true,
  };
}

async function getRaigbaiterSettings() {
  const saved = await settings.findOne({ _id: "site" });
  const finalized = saved?.raigbaiterFinalized === true || saved?.categoryVotingFinalized === true;
  return {
    title: "Ekipa",
    enabled: saved?.raigbaiterEnabled === true && !finalized,
    finalized,
    winnersRevealed: saved?.winnersRevealed === true,
    nomineeIds: Array.isArray(saved?.raigbaiterNomineeIds) ? saved.raigbaiterNomineeIds : [],
    version: Number.isInteger(saved?.raigbaiterPollVersion) ? saved.raigbaiterPollVersion : 1,
  };
}

async function getRaigbaiterAwardResults(version) {
  const rows = await raigbaiterVotes.aggregate([
    { $match: { pollVersion: version } },
    { $group: { _id: { awardId: "$awardId", nomineeIds: "$nomineeIds" }, votes: { $sum: 1 } } },
    { $sort: { votes: -1 } },
  ]).toArray();
  const results = new Map(RAIGBAITER_AWARDS.map(({ id }) => [id, []]));
  for (const row of rows) {
    results.get(row._id.awardId)?.push({
      nomineeIds: row._id.nomineeIds,
      votes: row.votes,
    });
  }
  return results;
}

function readCookie(request, name) {
  const prefix = `${name}=`;
  return (request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function adminSessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: ADMIN_SESSION_DURATION_MS,
    path: "/",
  };
}

function requireSameOrigin(request, response, next) {
  const origin = request.get("origin");
  const expectedOrigin = `${request.protocol}://${request.get("host")}`;
  if (origin !== expectedOrigin) {
    return response.status(403).json({ error: "Żądanie musi pochodzić z tej strony." });
  }
  return next();
}

function requireAdmin(request, response, next) {
  const valid = verifyAdminSession(
    readCookie(request, "adminSession"),
    process.env.ADMIN_USERNAME,
    process.env.ADMIN_SESSION_SECRET,
  );
  if (!valid) return response.status(401).json({ error: "Zaloguj się jako administrator." });
  return next();
}

async function requireImportToken(request, response, next) {
  const expected = process.env.DISCORD_IMPORT_TOKEN;
  const provided = request.get("x-import-token") || "";
  if (!expected) {
    return response.status(503).json({ error: "Import z Discorda nie jest skonfigurowany." });
  }
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  if (expectedBuffer.length !== providedBuffer.length || !timingSafeEqual(expectedBuffer, providedBuffer)) {
    return response.status(401).json({ error: "Nieprawidłowy token importu." });
  }
  return next();
}

async function requireUploadsEnabled(_request, response, next) {
  try {
    const siteSettings = await getSiteSettings();
    if (!siteSettings.uploadsEnabled) {
      return response.status(403).json({ error: "Przesyłanie klipów jest obecnie wyłączone." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

function getVoterId(request, response) {
  const existing = readVoterCookie(request);
  if (existing) return existing;
  const voterId = randomUUID();
  response.cookie("clipVoter", voterId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 365 * 24 * 60 * 60 * 1000,
    path: "/",
  });
  return voterId;
}

function readVoterCookie(request) {
  const cookieHeader = request.headers.cookie || "";
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith("clipVoter="));
  const voterId = cookie?.slice("clipVoter=".length);
  return voterId && /^[0-9a-f-]{36}$/i.test(voterId) ? voterId : null;
}

async function getVoterProgress(request, response, siteSettings) {
  if (!siteSettings.votingEnabled) {
    return {
      voterId: null,
      voted: [],
      votedCategories: new Set(),
      activeCategories: [],
      nextVotingCategory: null,
    };
  }
  const categoriesWithClips = new Set(await clips.distinct(
    "category",
    { category: { $in: siteSettings.votingCategories } },
  ));
  const activeCategories = siteSettings.votingCategories.filter((category) => categoriesWithClips.has(category));
  if (activeCategories.length === 0) {
    return {
      voterId: readVoterCookie(request),
      voted: [],
      votedCategories: new Set(),
      activeCategories,
      nextVotingCategory: null,
    };
  }
  const voterId = readVoterCookie(request) ?? getVoterId(request, response);
  const voted = await votes.find(
    { voterId, category: { $in: activeCategories } },
    { projection: { category: 1, clipId: 1 } },
  ).toArray();
  const votedCategories = new Set(voted.map((vote) => vote.category));
  return {
    voterId,
    voted,
    votedCategories,
    activeCategories,
    nextVotingCategory: getNextVotingCategory(activeCategories, votedCategories),
  };
}

async function findDiscordUsersByIds(ids) {
  if (ids.length === 0) return new Map();
  const users = await discordUsers.find(
    { _id: { $in: ids } },
    { projection: { username: 1, displayName: 1, avatarUrl: 1 } },
  ).toArray();
  return new Map(users.map((user) => [user._id, publicDiscordUser(user)]));
}

function publicClip(clip, votedIds, userById) {
  const mediaId = clip.mediaId?.toString();
  return {
    id: clip._id.toString(),
    caption: clip.caption,
    category: clip.category,
    videoUrl: clip.videoUrl,
    mediaType: clip.mediaType,
    mediaUrl: mediaId ? `/api/media/${mediaId}` : null,
    createdAt: clip.createdAt,
    votes: clip.votes,
    hasVoted: votedIds.has(clip._id.toString()),
    contributors: (clip.contributorIds ?? [])
      .map((id) => userById.get(id))
      .filter(Boolean),
  };
}

async function migrateVotesToCategoryLimit() {
  const legacyVotes = await votes.find({ category: { $exists: false } })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  if (legacyVotes.length === 0) return;

  const clipIds = [...new Set(legacyVotes.map((vote) => vote.clipId.toString()))]
    .map((id) => new ObjectId(id));
  const voteClips = await clips.find(
    { _id: { $in: clipIds } },
    { projection: { category: 1 } },
  ).toArray();
  const categoryByClipId = new Map(voteClips.map((clip) => [clip._id.toString(), clip.category]));
  const seenVoterCategories = new Set();
  const updates = [];
  const duplicates = [];

  for (const vote of legacyVotes) {
    const category = categoryByClipId.get(vote.clipId.toString());
    if (!category || !vote.voterId) {
      duplicates.push(vote._id);
      continue;
    }

    const key = `${vote.voterId}:${category}`;
    if (seenVoterCategories.has(key)) {
      duplicates.push(vote._id);
      continue;
    }
    seenVoterCategories.add(key);
    updates.push({ updateOne: { filter: { _id: vote._id }, update: { $set: { category } } } });
  }

  if (updates.length > 0) await votes.bulkWrite(updates);
  if (duplicates.length > 0) await votes.deleteMany({ _id: { $in: duplicates } });
}

async function removeTempFile(filePath) {
  if (!filePath) return;
  try {
    await unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function finalizeCategoryVoting() {
  return mongoClient.withSession((session) => session.withTransaction(async () => {
    const current = await settings.findOne({ _id: "site" }, { session });
    if (current?.categoryVotingFinalized === true) {
      await settings.updateOne(
        { _id: "site" },
        { $set: { raigbaiterEnabled: false, raigbaiterFinalized: true } },
        { session },
      );
      return {
        finalistCount: Array.isArray(current.bestClipFinalists) ? current.bestClipFinalists.length : 0,
      };
    }

    const voteRows = await votes.aggregate([
      { $match: { category: { $in: CATEGORIES } } },
      { $group: { _id: { clipId: "$clipId", category: "$category" }, votes: { $sum: 1 } } },
    ], { session }).toArray();
    const clipIds = voteRows.map((row) => row._id.clipId);
    const clipRows = clipIds.length
      ? await clips.find({ _id: { $in: clipIds } }, { session }).toArray()
      : [];
    const categoryWinners = selectCategoryWinners(
      CATEGORIES,
      voteRows.map((row) => ({ clipId: row._id.clipId, category: row._id.category, votes: row.votes })),
      clipRows,
    );
    const finalistIds = getFinalistIds(categoryWinners).map((id) => new ObjectId(id));

    if (finalistIds.length > 0) {
      await clips.updateMany(
        { _id: { $in: finalistIds } },
        { $set: { category: BEST_CLIP_CATEGORY } },
        { session },
      );
      await votes.deleteMany({ clipId: { $in: finalistIds } }, { session });
    }
    await settings.updateOne(
      { _id: "site" },
      {
        $set: {
          votingCategories: [],
          votingEnabled: false,
          categoryVotingFinalized: true,
          categoryWinners,
          bestClipFinalists: finalistIds,
          raigbaiterEnabled: false,
          raigbaiterFinalized: true,
          winnersRevealed: false,
        },
      },
      { session },
    );
    return { finalistCount: finalistIds.length };
  }));
}

app.get("/", (_request, response) => response.sendFile(path.join(__dirname, "public", "index.html")));

app.get("/api/categories", async (_request, response, next) => {
  try {
    const siteSettings = await getSiteSettings();
    return response.json({
      categories: siteSettings.finalistCount > 0 ? VOTING_CATEGORY_ORDER : CATEGORIES,
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/winners", async (_request, response, next) => {
  try {
    const savedSettings = await settings.findOne(
      { _id: "site" },
      {
        projection: {
          categoryVotingFinalized: 1,
          categoryWinners: 1,
          bestClipFinalists: 1,
          winnersRevealed: 1,
        },
      },
    );
    const finalized = savedSettings?.categoryVotingFinalized === true;
    if (!finalized || savedSettings?.winnersRevealed !== true) {
      return response
        .set("Cache-Control", "no-store")
        .json({ finalized, revealed: false, winners: [] });
    }

    let categoryWinners;
    if (Array.isArray(savedSettings.categoryWinners)) {
      categoryWinners = savedSettings.categoryWinners;
    } else {
      const voteRows = await votes.aggregate([
        { $match: { category: { $in: CATEGORIES } } },
        { $group: { _id: { clipId: "$clipId", category: "$category" }, votes: { $sum: 1 } } },
      ]).toArray();
      const clipIds = voteRows.map((row) => row._id.clipId);
      const clipRows = clipIds.length ? await clips.find({ _id: { $in: clipIds } }).toArray() : [];
      categoryWinners = selectCategoryWinners(
        CATEGORIES,
        voteRows.map((row) => ({ clipId: row._id.clipId, category: row._id.category, votes: row.votes })),
        clipRows,
      );
    }

    const finalistIds = Array.isArray(savedSettings?.bestClipFinalists)
      ? savedSettings.bestClipFinalists
      : [];
    if (finalistIds.length > 0) {
      const finalVoteRows = await votes.aggregate([
        { $match: { category: BEST_CLIP_CATEGORY, clipId: { $in: finalistIds } } },
        { $group: { _id: "$clipId", votes: { $sum: 1 } } },
      ]).toArray();
      const finalClipRows = await clips.find({ _id: { $in: finalistIds } }).toArray();
      categoryWinners = [
        ...categoryWinners,
        ...selectCategoryWinners(
          [BEST_CLIP_CATEGORY],
          finalVoteRows.map((row) => ({
            clipId: row._id,
            category: BEST_CLIP_CATEGORY,
            votes: row.votes,
          })),
          finalClipRows,
        ),
      ];
    }

    const winnerIds = [...new Set(categoryWinners.flatMap(({ clips: winnersForCategory }) =>
      winnersForCategory.map(({ id }) => id)))].map((id) => new ObjectId(id));
    const winnerClips = winnerIds.length ? await clips.find({ _id: { $in: winnerIds } }).toArray() : [];
    const clipById = new Map(winnerClips.map((clip) => [clip._id.toString(), clip]));
    const userIds = [...new Set(winnerClips.flatMap((clip) => clip.contributorIds ?? []))];
    const userById = await findDiscordUsersByIds(userIds);
    return response
      .set("Cache-Control", "no-store")
      .json({
        finalized: true,
        revealed: true,
        winners: categoryWinners.map(({ category, clips: winnersForCategory }) => ({
          category,
          clips: winnersForCategory.flatMap(({ id, votes: voteCount }) => {
            const clip = clipById.get(id);
            return clip ? [publicClip({ ...clip, votes: voteCount }, new Set(), userById)] : [];
          }),
        })),
      });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/winners/category", async (request, response, next) => {
  try {
    const category = typeof request.query.category === "string" ? request.query.category : "";
    if (!CATEGORIES.includes(category) && category !== BEST_CLIP_CATEGORY) {
      return response.status(400).json({ error: "Nieprawidłowa kategoria." });
    }
    const savedSettings = await settings.findOne(
      { _id: "site" },
      {
        projection: {
          categoryVotingFinalized: 1,
          categoryWinners: 1,
          bestClipFinalists: 1,
          winnersRevealed: 1,
        },
      },
    );
    if (savedSettings?.categoryVotingFinalized !== true || savedSettings?.winnersRevealed !== true) {
      return response.status(403).json({ error: "Zwycięzcy nie zostali jeszcze odkryci." });
    }

    let winnerRows = [];
    let clipRows = [];
    if (category === BEST_CLIP_CATEGORY) {
      const finalistIds = Array.isArray(savedSettings.bestClipFinalists) ? savedSettings.bestClipFinalists : [];
      clipRows = finalistIds.length
        ? await clips.find({ _id: { $in: finalistIds } }).sort({ createdAt: -1, _id: 1 }).toArray()
        : [];
      const finalVoteRows = finalistIds.length
        ? await votes.aggregate([
          { $match: { category: BEST_CLIP_CATEGORY, clipId: { $in: finalistIds } } },
          { $group: { _id: "$clipId", votes: { $sum: 1 } } },
        ]).toArray()
        : [];
      winnerRows = selectCategoryWinners(
        [BEST_CLIP_CATEGORY],
        finalVoteRows.map((row) => ({ clipId: row._id, category: BEST_CLIP_CATEGORY, votes: row.votes })),
        clipRows,
      )[0].clips;
    } else {
      const categoryResult = Array.isArray(savedSettings.categoryWinners)
        ? savedSettings.categoryWinners.find((result) => result.category === category)
        : null;
      winnerRows = categoryResult?.clips ?? [];
      const winnerIds = new Set(winnerRows.map(({ id }) => id));
      const movedWinnerIds = (savedSettings.bestClipFinalists ?? [])
        .filter((id) => winnerIds.has(id.toString()));
      const filter = movedWinnerIds.length
        ? { $or: [{ category }, { _id: { $in: movedWinnerIds } }] }
        : { category };
      clipRows = await clips.find(filter).sort({ createdAt: -1, _id: 1 }).toArray();
    }

    const clipIds = clipRows.map((clip) => clip._id);
    const voteRows = clipIds.length
      ? await votes.aggregate([
        { $match: { clipId: { $in: clipIds } } },
        { $group: { _id: "$clipId", votes: { $sum: 1 } } },
      ]).toArray()
      : [];
    const voteCountById = new Map(voteRows.map((row) => [row._id.toString(), row.votes]));
    const winnerById = new Map(winnerRows.map(({ id, votes: count }) => [id, count]));
    const winnerIds = new Set(winnerRows.map(({ id }) => id));
    const userIds = [...new Set(clipRows.flatMap((clip) => clip.contributorIds ?? []))];
    const userById = await findDiscordUsersByIds(userIds);
    return response
      .set("Cache-Control", "no-store")
      .json({
        category,
        clips: clipRows.map((clip) => ({
          ...publicClip({
            ...clip,
            votes: winnerById.get(clip._id.toString()) ?? voteCountById.get(clip._id.toString()) ?? 0,
          }, new Set(), userById),
          isWinner: winnerIds.has(clip._id.toString()),
        })),
      });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/raigbaiter", async (request, response, next) => {
  try {
    const poll = await getRaigbaiterSettings();
    const users = poll.nomineeIds.length > 0
      ? await discordUsers.find(
        { _id: { $in: poll.nomineeIds } },
        { projection: { username: 1, displayName: 1, avatarUrl: 1 } },
      ).toArray()
      : [];
    const userById = new Map(users.map((user) => [user._id, publicDiscordUser(user)]));
    const results = await getRaigbaiterAwardResults(poll.version);
    const showResults = !poll.finalized || poll.winnersRevealed;
    const winners = poll.finalized && poll.winnersRevealed
      ? selectRaigbaiterAwardWinners(results)
      : null;
    const voterId = readVoterCookie(request);
    const ownVotes = voterId
      ? await raigbaiterVotes.find(
        { voterId, pollVersion: poll.version },
        { projection: { awardId: 1, nomineeIds: 1 } },
      ).toArray()
      : [];
    const ownVoteByAward = new Map(ownVotes.map((vote) => [vote.awardId, vote.nomineeIds]));
    return response
      .set("Cache-Control", "no-store")
      .json({
        title: poll.title,
        enabled: poll.enabled,
        finalized: poll.finalized,
        winnersRevealed: poll.winnersRevealed,
        nominees: poll.nomineeIds.map((id) => userById.get(id)).filter(Boolean),
        awards: RAIGBAITER_AWARDS.map((award) => ({
          ...award,
          results: showResults ? results.get(award.id) ?? [] : [],
          winners: winners?.get(award.id) ?? [],
          hasVoted: ownVoteByAward.has(award.id),
          votedNomineeIds: ownVoteByAward.get(award.id) ?? [],
        })),
      });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/site-settings", async (request, response, next) => {
  try {
    const siteSettings = await getSiteSettings();
    const progress = await getVoterProgress(request, response, siteSettings);
    return response
      .set("Cache-Control", "no-store")
      .json({ ...siteSettings, nextVotingCategory: progress.nextVotingCategory });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/admin/login", adminLoginLimiter, requireSameOrigin, (request, response) => {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!credentialsMatch(request.body?.username, username)
      || !credentialsMatch(request.body?.password, password)) {
    return response.status(401).json({ error: "Nieprawidłowy login lub hasło." });
  }

  response.cookie(
    "adminSession",
    createAdminSession(username, process.env.ADMIN_SESSION_SECRET),
    adminSessionCookieOptions(),
  );
  return response.json({ authenticated: true });
});

app.post("/api/admin/logout", requireSameOrigin, (_request, response) => {
  response.clearCookie("adminSession", adminSessionCookieOptions());
  return response.json({ authenticated: false });
});

app.get("/api/admin/session", requireAdmin, async (_request, response, next) => {
  try {
    return response.json({ authenticated: true, settings: await getSiteSettings() });
  } catch (error) {
    return next(error);
  }
});

app.patch("/api/admin/settings", requireSameOrigin, requireAdmin, async (request, response, next) => {
  try {
    const { setting, enabled, category } = request.body ?? {};
    const validBulkVotingChange = setting === "votingAll" && typeof enabled === "boolean";
    const validFinalizeVoting = setting === "finalizeVoting";
    const validRevealWinners = setting === "revealWinners" && enabled === true;
    const validCategoryVotingChange = setting === "votingCategory"
      && VOTING_CATEGORY_ORDER.includes(category)
      && typeof enabled === "boolean";
    if ((!["uploadsEnabled"].includes(setting) || typeof enabled !== "boolean")
        && !validBulkVotingChange
        && !validFinalizeVoting
        && !validRevealWinners
        && !validCategoryVotingChange) {
      return response.status(400).json({ error: "Nieprawidłowe ustawienie." });
    }

    if (validRevealWinners) {
      const result = await settings.updateOne(
        { _id: "site", categoryVotingFinalized: true, raigbaiterFinalized: true },
        { $set: { winnersRevealed: true } },
      );
      if (result.matchedCount === 0) {
        return response.status(409).json({
          error: "Najpierw zamknij głosowanie klipami i Ekipą.",
        });
      }
    } else if (setting === "uploadsEnabled" && enabled) {
      if ((await getSiteSettings()).categoryVotingFinalized) {
        return response.status(409).json({
          error: "Głosowanie zostało już rozstrzygnięte. Nie można ponownie włączać zgłoszeń.",
        });
      }
      await settings.updateOne(
        { _id: "site" },
        { $set: { uploadsEnabled: true, votingCategories: [], votingEnabled: false } },
      );
    } else if (setting === "uploadsEnabled") {
      await settings.updateOne(
        { _id: "site" },
        { $set: { uploadsEnabled: false } },
      );
    } else if (validFinalizeVoting || (validBulkVotingChange && !enabled)) {
      const current = await getSiteSettings();
      if (current.uploadsEnabled) {
        return response.status(409).json({
          error: "Aby zamknąć głosowanie, najpierw wyłącz przesyłanie klipów.",
        });
      }
      if (current.categoryVotingFinalized) {
        return response.status(409).json({ error: "Głosowanie kategoriami zostało już zamknięte." });
      }
      if (!current.votingCategories.some((votingCategory) => CATEGORIES.includes(votingCategory))) {
        return response.status(409).json({ error: "Najpierw włącz głosowanie w co najmniej jednej kategorii." });
      }
      const result = await finalizeCategoryVoting();
      const siteSettings = await getSiteSettings();
      const progress = await getVoterProgress(request, response, siteSettings);
      return response
        .set("Cache-Control", "no-store")
        .json({
          settings: { ...siteSettings, nextVotingCategory: progress.nextVotingCategory },
          ...result,
        });
    } else if (validBulkVotingChange || validCategoryVotingChange) {
      const current = await getSiteSettings();
      if (current.categoryVotingFinalized
          && (validBulkVotingChange || category !== BEST_CLIP_CATEGORY)) {
        return response.status(409).json({
          error: "Po zamknięciu głosowania kategorii można już tylko zarządzać finałem.",
        });
      }
      if (validCategoryVotingChange && category === BEST_CLIP_CATEGORY && enabled) {
        if (current.finalistCount === 0) {
          return response.status(409).json({ error: "Najpierw przygotuj finalistów." });
        }
        if (current.votingCategories.length > 0) {
          return response.status(409).json({
            error: "Zamknij najpierw głosowanie w pozostałych kategoriach.",
          });
        }
      }
      const modifier = validBulkVotingChange
        ? enabled
          ? { $set: { votingCategories: [...CATEGORIES], votingEnabled: true } }
          : { $set: { votingCategories: [], votingEnabled: false } }
        : enabled
          ? { $addToSet: { votingCategories: category }, $set: { votingEnabled: true } }
          : { $pull: { votingCategories: category } };
      const result = await settings.updateOne({ _id: "site", uploadsEnabled: false }, modifier);
      if (result.matchedCount === 0) {
        return response.status(409).json({
          error: "Aby włączyć głosowanie, najpierw wyłącz przesyłanie klipów.",
        });
      }
      if (validCategoryVotingChange && !enabled) {
        const updated = await settings.findOne({ _id: "site" });
        const votingCategories = normalizeVotingCategories(updated?.votingCategories, false, false);
        await settings.updateOne(
          { _id: "site", uploadsEnabled: false },
          { $set: { votingEnabled: votingCategories.length > 0 } },
        );
      }
    }

    const siteSettings = await getSiteSettings();
    const progress = await getVoterProgress(request, response, siteSettings);
    return response
      .set("Cache-Control", "no-store")
      .json({ settings: { ...siteSettings, nextVotingCategory: progress.nextVotingCategory } });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/admin/reset-votes", requireSameOrigin, requireAdmin, async (_request, response, next) => {
  try {
    const result = await mongoClient.withSession((session) => session.withTransaction(async () => {
      const current = await settings.findOne({ _id: "site" }, { session });
      let restoredClips = 0;
      for (const { category, ids } of groupFinalistsBySourceCategory(
        current?.categoryWinners ?? [],
        current?.bestClipFinalists ?? [],
      )) {
        const restored = await clips.updateMany(
          { _id: { $in: ids.map((id) => new ObjectId(id)) }, category: BEST_CLIP_CATEGORY },
          { $set: { category } },
          { session },
        );
        restoredClips += restored.matchedCount;
      }
      const deletedClipVotes = await votes.deleteMany({}, { session });
      const deletedTeamVotes = await raigbaiterVotes.deleteMany({}, { session });
      const pollVersion = Number.isInteger(current?.raigbaiterPollVersion)
        ? current.raigbaiterPollVersion + 1
        : 2;
      await settings.updateOne(
        { _id: "site" },
        {
          $inc: { clipVoteWriteGuard: 1, raigbaiterVoteWriteGuard: 1 },
          $set: {
            votingCategories: [],
            votingEnabled: false,
            categoryVotingFinalized: false,
            categoryWinners: [],
            bestClipFinalists: [],
            winnersRevealed: false,
            raigbaiterEnabled: false,
            raigbaiterFinalized: false,
            raigbaiterPollVersion: pollVersion,
          },
        },
        { session },
      );
      return {
        deletedClipVotes: deletedClipVotes.deletedCount,
        deletedTeamVotes: deletedTeamVotes.deletedCount,
        restoredClips,
      };
    }));
    return response.json({ ...result, settings: await getSiteSettings() });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/admin/discord-users", requireAdmin, async (_request, response, next) => {
  try {
    const users = await discordUsers.find(
      {},
      { projection: { username: 1, displayName: 1, avatarUrl: 1 } },
    ).sort({ displayName: 1, _id: 1 }).toArray();
    return response.json({ users: users.map(publicDiscordUser) });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/admin/raigbaiter", requireAdmin, async (_request, response, next) => {
  try {
    const [poll, users] = await Promise.all([
      getRaigbaiterSettings(),
      discordUsers.find(
        {},
        { projection: { username: 1, displayName: 1, avatarUrl: 1 } },
      ).sort({ displayName: 1, _id: 1 }).toArray(),
    ]);
    return response.json({
      title: poll.title,
      enabled: poll.enabled,
      nomineeIds: poll.nomineeIds,
      totalVotes: await raigbaiterVotes.countDocuments({ pollVersion: poll.version }),
      finalized: poll.finalized,
      users: users.map(publicDiscordUser),
    });
  } catch (error) {
    return next(error);
  }
});

app.patch("/api/admin/raigbaiter", requireSameOrigin, requireAdmin, async (request, response, next) => {
  try {
    const pollInput = normalizeRaigbaiterPollInput(request.body);
    const matchingUsers = pollInput.nomineeIds.length > 0
      ? await discordUsers.find(
        { _id: { $in: pollInput.nomineeIds } },
        { projection: { _id: 1 } },
      ).toArray()
      : [];
    if (matchingUsers.length !== pollInput.nomineeIds.length) {
      return response.status(400).json({ error: "Kandydaci muszą pochodzić z zaimportowanej listy Discorda." });
    }

    const current = await getRaigbaiterSettings();
    if (current.finalized) {
      return response.status(409).json({ error: "Głosowanie Ekipy zostało już zamknięte." });
    }
    const newNomineeIds = new Set(pollInput.nomineeIds);
    const nomineesChanged = current.nomineeIds.length !== pollInput.nomineeIds.length
      || current.nomineeIds.some((id) => !newNomineeIds.has(id));
    const version = nomineesChanged ? current.version + 1 : current.version;
    const updated = await settings.updateOne(
      {
        _id: "site",
        raigbaiterFinalized: { $ne: true },
        categoryVotingFinalized: { $ne: true },
      },
      {
        $set: {
          raigbaiterEnabled: pollInput.enabled,
          raigbaiterNomineeIds: pollInput.nomineeIds,
          raigbaiterPollVersion: version,
        },
      },
    );
    if (updated.matchedCount === 0) {
      return response.status(409).json({ error: "Głosowanie Ekipy zostało już zamknięte." });
    }
    return response.json({ title: "Ekipa", enabled: pollInput.enabled, nomineeIds: pollInput.nomineeIds });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/admin/clips", requireAdmin, async (request, response, next) => {
  try {
    const page = Number.parseInt(String(request.query.page ?? "0"), 10);
    const limit = Number.parseInt(String(request.query.limit ?? "30"), 10);
    if (!Number.isInteger(page) || page < 0 || page > 1000
        || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      return response.status(400).json({ error: "Nieprawidłowe parametry strony." });
    }

    const rows = await clips.aggregate([
      {
        $lookup: {
          from: "clip_votes",
          localField: "_id",
          foreignField: "clipId",
          pipeline: [{ $count: "count" }],
          as: "voteSummary",
        },
      },
      { $addFields: { votes: { $ifNull: [{ $arrayElemAt: ["$voteSummary.count", 0] }, 0] } } },
      { $sort: { createdAt: -1, _id: 1 } },
      { $skip: page * limit },
      { $limit: limit + 1 },
      {
        $project: {
          _id: 1,
          caption: 1,
          category: 1,
          votes: 1,
          createdAt: 1,
          contributorIds: 1,
          videoUrl: 1,
          mediaType: 1,
          mediaId: 1,
        },
      },
    ]).toArray();

    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const userIds = [...new Set(pageRows.flatMap((clip) => clip.contributorIds ?? []))];
    const userById = await findDiscordUsersByIds(userIds);
    return response.json({
      clips: pageRows.map((clip) => ({
        id: clip._id.toString(),
        caption: clip.caption,
        category: clip.category,
        votes: clip.votes,
        createdAt: clip.createdAt,
        videoUrl: clip.videoUrl,
        mediaType: clip.mediaType,
        mediaUrl: clip.mediaId ? `/api/media/${clip.mediaId.toString()}` : null,
        contributors: (clip.contributorIds ?? [])
          .map((id) => userById.get(id))
          .filter(Boolean),
      })),
      hasMore,
    });
  } catch (error) {
    return next(error);
  }
});

app.put("/api/admin/clips/:id/contributors", requireSameOrigin, requireAdmin, async (request, response, next) => {
  if (!ObjectId.isValid(request.params.id)) {
    return response.status(404).json({ error: "Nie znaleziono klipu." });
  }
  try {
    const contributorIds = normalizeContributorIds(request.body?.contributorIds);
    const matchingUsers = await discordUsers.find(
      { _id: { $in: contributorIds } },
      { projection: { username: 1, displayName: 1, avatarUrl: 1 } },
    ).toArray();
    if (matchingUsers.length !== contributorIds.length) {
      return response.status(400).json({ error: "Nie znaleziono jednego lub więcej użytkowników Discorda." });
    }

    const result = await clips.updateOne(
      { _id: new ObjectId(request.params.id) },
      { $set: { contributorIds } },
    );
    if (result.matchedCount === 0) return response.status(404).json({ error: "Nie znaleziono klipu." });

    const userById = new Map(matchingUsers.map((user) => [user._id, publicDiscordUser(user)]));
    return response.json({
      contributors: contributorIds.map((id) => userById.get(id)),
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/admin/cleanup-duplicate-medal-links", requireSameOrigin, requireAdmin, async (_request, response, next) => {
  try {
    const cleanupResult = await mongoClient.withSession((session) => session.withTransaction(async () => {
      const links = await clips.find(
        { videoUrl: { $type: "string" }, mediaId: null },
        { session, projection: { _id: 1, caption: 1, category: 1, videoUrl: 1, mediaId: 1 } },
      ).toArray();
      const mediaClips = await clips.find(
        { mediaId: { $type: "objectId" } },
        { session, projection: { caption: 1, category: 1 } },
      ).toArray();
      const duplicateIds = findDuplicateMedalLinkIds(links, mediaClips);
      if (duplicateIds.length === 0) return { deletedClips: 0, deletedVotes: 0 };

      const voteResult = await votes.deleteMany({ clipId: { $in: duplicateIds } }, { session });
      const clipResult = await clips.deleteMany({ _id: { $in: duplicateIds }, mediaId: null }, { session });
      return { deletedClips: clipResult.deletedCount, deletedVotes: voteResult.deletedCount };
    }));
    return response.json(cleanupResult);
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/admin/clips", requireSameOrigin, requireAdmin, async (_request, response, next) => {
  try {
    if ((await getSiteSettings()).uploadsEnabled) {
      return response.status(409).json({
        error: "Najpierw wyłącz przesyłanie klipów w panelu administratora.",
      });
    }

    const mediaFiles = await bucket.find({}).toArray();
    const deletedClips = await mongoClient.withSession((session) => session.withTransaction(async () => {
      const clipsResult = await clips.deleteMany({}, { session });
      await votes.deleteMany({}, { session });
      await settings.updateOne(
        { _id: "site" },
        {
          $set: {
            votingCategories: [],
            votingEnabled: false,
            categoryVotingFinalized: false,
            categoryWinners: [],
            bestClipFinalists: [],
          },
        },
        { session },
      );
      return clipsResult.deletedCount;
    }));

    let deletedMedia = 0;
    const cleanupErrors = [];
    for (const file of mediaFiles) {
      try {
        await bucket.delete(file._id);
        deletedMedia += 1;
      } catch (error) {
        cleanupErrors.push(error);
        console.error(`Failed to delete media file ${file._id} during bulk clip deletion.`, error);
      }
    }

    if (cleanupErrors.length > 0) {
      return response.status(500).json({
        error: `Usunięto klipy, ale nie udało się usunąć ${cleanupErrors.length} plików multimedialnych.`,
        deletedClips,
        deletedMedia,
      });
    }
    return response.json({ deletedClips, deletedMedia });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/admin/clips/:id/votes", requireSameOrigin, requireAdmin, async (request, response, next) => {
  if (!ObjectId.isValid(request.params.id)) {
    return response.status(404).json({ error: "Nie znaleziono klipu." });
  }
  try {
    const clipId = new ObjectId(request.params.id);
    const clip = await clips.findOne({ _id: clipId }, { projection: { _id: 1 } });
    if (!clip) return response.status(404).json({ error: "Nie znaleziono klipu." });
    const result = await votes.deleteMany({ clipId });
    return response.json({ deletedVotes: result.deletedCount });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/admin/clips/:id", requireSameOrigin, requireAdmin, async (request, response, next) => {
  if (!ObjectId.isValid(request.params.id)) {
    return response.status(404).json({ error: "Nie znaleziono klipu." });
  }
  try {
    const clipId = new ObjectId(request.params.id);
    let deletedClip;
    await mongoClient.withSession((session) => session.withTransaction(async () => {
      deletedClip = await clips.findOne({ _id: clipId }, { session });
      if (!deletedClip) return;
      await clips.deleteOne({ _id: clipId }, { session });
      await votes.deleteMany({ clipId }, { session });
      if (deletedClip.category === BEST_CLIP_CATEGORY) {
        const current = await settings.findOne({ _id: "site" }, { session });
        const remainingFinalists = (current?.bestClipFinalists ?? [])
          .filter((id) => id.toString() !== clipId.toString());
        const update = { bestClipFinalists: remainingFinalists };
        if (remainingFinalists.length === 0) {
          const votingCategories = normalizeVotingCategories(
            current?.votingCategories,
            false,
            false,
          ).filter((category) => category !== BEST_CLIP_CATEGORY);
          update.votingCategories = votingCategories;
          update.votingEnabled = votingCategories.length > 0;
        }
        await settings.updateOne({ _id: "site" }, { $set: update }, { session });
      }
    }));
    if (!deletedClip) return response.status(404).json({ error: "Nie znaleziono klipu." });

    if (deletedClip.mediaId) {
      const [file] = await bucket.find({ _id: deletedClip.mediaId }).limit(1).toArray();
      if (file) await bucket.delete(deletedClip.mediaId);
    }
    return response.json({ deleted: true });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/clips", async (request, response, next) => {
  try {
    const siteSettings = await getSiteSettings();
    const requestedCategory = typeof request.query.category === "string" ? request.query.category : "";
    const category = requestedCategory || CATEGORIES[0];
    if (!CATEGORIES.includes(category)
        && !(category === BEST_CLIP_CATEGORY && siteSettings.finalistCount > 0)) {
      return response.status(400).json({ error: "Nieprawidłowa kategoria." });
    }
    const page = Number.parseInt(String(request.query.page ?? "0"), 10);
    const limit = Number.parseInt(String(request.query.limit ?? "20"), 10);
    if (!Number.isInteger(page) || page < 0 || page > 1000 || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      return response.status(400).json({ error: "Nieprawidłowe parametry strony." });
    }

    const filter = { category };
    const progress = await getVoterProgress(request, response, siteSettings);
    const rows = await clips.aggregate([
      { $match: filter },
      {
        $lookup: {
          from: "clip_votes",
          localField: "_id",
          foreignField: "clipId",
          pipeline: [{ $count: "count" }],
          as: "voteSummary",
        },
      },
      {
        $addFields: {
          votes: {
            $cond: [
              siteSettings.winnersRevealed,
              { $ifNull: [{ $arrayElemAt: ["$voteSummary.count", 0] }, 0] },
              0,
            ],
          },
        },
      },
      { $sort: siteSettings.winnersRevealed ? { votes: -1, createdAt: -1, _id: 1 } : { createdAt: -1, _id: 1 } },
      { $skip: page * limit },
      { $limit: limit + 1 },
      { $project: { voteSummary: 0, email: 0 } },
    ]).toArray();

    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const votedIds = new Set(progress.voted.map((vote) => vote.clipId.toString()));
    const userIds = [...new Set(pageRows.flatMap((clip) => clip.contributorIds ?? []))];
    const userById = await findDiscordUsersByIds(userIds);
    return response
      .set("Cache-Control", "no-store")
      .json({
        clips: pageRows.map((clip) => ({
          ...publicClip(
            clip,
            isCategoryVotingEnabled(siteSettings, clip.category) ? votedIds : new Set(),
            userById,
          ),
          hasVotedCategory: progress.votedCategories.has(clip.category),
        })),
        hasMore,
        nextVotingCategory: progress.nextVotingCategory,
      });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/clips", submissionLimiter, requireUploadsEnabled, upload.single("media"), async (request, response, next) => {
  let mediaId;
  let mediaStored = false;
  try {
    const input = validateClipInput(request.body, Boolean(request.file));
    if (request.file) {
      const uploadStream = bucket.openUploadStream(`clip-${randomUUID()}`, {
        contentType: request.file.mimetype,
      });
      mediaId = uploadStream.id;
      mediaStored = true;
      await pipeline(createReadStream(request.file.path), uploadStream);
    }

    if (!(await getSiteSettings()).uploadsEnabled) {
      if (mediaId && mediaStored) {
        await bucket.delete(mediaId);
        mediaStored = false;
      }
      return response.status(403).json({ error: "Przesyłanie klipów jest obecnie wyłączone." });
    }

    const result = await clips.insertOne({
      ...input,
      mediaId: mediaId ?? null,
      mediaType: request.file?.mimetype ?? null,
      createdAt: new Date(),
    });
    mediaStored = false;
    return response.status(201).json({ id: result.insertedId.toString() });
  } catch (error) {
    if (mediaId && mediaStored) {
      try {
        await bucket.delete(mediaId);
      } catch (cleanupError) {
        console.error("Failed to clean up media after submission failed.", cleanupError);
      }
    }
    return next(error);
  } finally {
    try {
      await removeTempFile(request.file?.path);
    } catch (cleanupError) {
      console.error("Failed to remove temporary uploaded file.", cleanupError);
    }
  }
});

app.post("/api/import/discord-users", requireImportToken, importLimiter, async (request, response, next) => {
  try {
    const users = normalizeDiscordUserBatch(request.body?.users);
    const syncedAt = new Date();
    const result = await discordUsers.bulkWrite(
      users.map((user) => ({
        updateOne: {
          filter: { _id: user.id },
          update: {
            $set: {
              username: user.username,
              displayName: user.displayName,
              avatarUrl: user.avatarUrl,
              updatedAt: syncedAt,
            },
            $setOnInsert: { createdAt: syncedAt },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
    return response.json({
      synced: users.length,
      inserted: result.upsertedCount,
      updated: result.modifiedCount,
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/import/clips", requireImportToken, importLimiter, requireUploadsEnabled, upload.single("media"), async (request, response, next) => {
  let mediaId;
  let mediaStored = false;
  const importKey = request.body?.import_key;
  try {
    if (typeof importKey !== "string" || !/^[a-f0-9]{64}$/i.test(importKey)) {
      throw new ValidationError("Nieprawidłowy identyfikator importu.");
    }
    const input = validateClipInput(request.body, Boolean(request.file));
    const existing = await clips.findOne({ importKey }, { projection: { _id: 1 } });
    if (existing) {
      return response.json({ id: existing._id.toString(), duplicate: true });
    }

    if (request.file) {
      const uploadStream = bucket.openUploadStream(`clip-${randomUUID()}`, {
        contentType: request.file.mimetype,
      });
      mediaId = uploadStream.id;
      mediaStored = true;
      await pipeline(createReadStream(request.file.path), uploadStream);
    }

    const result = await clips.insertOne({
      ...input,
      mediaId: mediaId ?? null,
      mediaType: request.file?.mimetype ?? null,
      importKey,
      createdAt: new Date(),
    });
    mediaStored = false;
    return response.status(201).json({ id: result.insertedId.toString(), duplicate: false });
  } catch (error) {
    if (error.code === 11000 && typeof importKey === "string") {
      const existing = await clips.findOne({ importKey }, { projection: { _id: 1 } });
      if (existing) {
        if (mediaId && mediaStored) {
          try {
            await bucket.delete(mediaId);
            mediaStored = false;
          } catch (cleanupError) {
            console.error("Failed to remove duplicate imported media.", cleanupError);
          }
        }
        return response.json({ id: existing._id.toString(), duplicate: true });
      }
    }
    if (mediaId && mediaStored) {
      try {
        await bucket.delete(mediaId);
      } catch (cleanupError) {
        console.error("Failed to clean up imported media after submission failed.", cleanupError);
      }
    }
    return next(error);
  } finally {
    try {
      await removeTempFile(request.file?.path);
    } catch (cleanupError) {
      console.error("Failed to remove temporary imported file.", cleanupError);
    }
  }
});

app.get("/api/media/:id", async (request, response, next) => {
  if (!ObjectId.isValid(request.params.id)) {
    return response.status(404).json({ error: "Nie znaleziono pliku." });
  }
  try {
    const mediaId = new ObjectId(request.params.id);
    const [file] = await bucket.find({ _id: mediaId }).limit(1).toArray();
    if (!file) return response.status(404).json({ error: "Nie znaleziono pliku." });
    const rangeHeader = request.get("range");
    const range = rangeHeader ? parseByteRange(rangeHeader, file.length) : null;
    if (rangeHeader && !range) {
      return response
        .status(416)
        .set({ "Content-Range": `bytes */${file.length}`, "Accept-Ranges": "bytes" })
        .end();
    }

    const start = range?.start ?? 0;
    const end = range?.end ?? file.length - 1;
    response.status(range ? 206 : 200).set({
      "Content-Type": file.contentType || "application/octet-stream",
      "Content-Length": String(end - start + 1),
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${file.length}` } : {}),
    });
    const stream = range
      ? bucket.openDownloadStream(mediaId, { start, end: end + 1 })
      : bucket.openDownloadStream(mediaId);
    stream.on("error", (error) => {
      if (response.headersSent) response.destroy(error);
      else next(error);
    });
    return stream.pipe(response);
  } catch (error) {
    return next(error);
  }
});

app.post("/api/clips/:id/vote", voteLimiter, async (request, response, next) => {
  if (!ObjectId.isValid(request.params.id)) {
    return response.status(404).json({ error: "Nie znaleziono klipu." });
  }
  try {
    const clipId = new ObjectId(request.params.id);
    const clip = await clips.findOne({ _id: clipId }, { projection: { _id: 1, category: 1 } });
    if (!clip) return response.status(404).json({ error: "Nie znaleziono klipu." });
    const siteSettings = await getSiteSettings();
    if (!isCategoryVotingEnabled(siteSettings, clip.category)) {
      return response.status(403).json({ error: "Głosowanie w tej kategorii jest obecnie wyłączone." });
    }
    const progress = await getVoterProgress(request, response, siteSettings);
    const alreadyVotedInCategory = progress.voted.some((vote) => vote.category === clip.category);
    if (progress.nextVotingCategory !== clip.category && !alreadyVotedInCategory) {
      return response.status(409).json({
        error: progress.nextVotingCategory
          ? `Najpierw oddaj głos w kategorii „${progress.nextVotingCategory}”.`
          : "Oddano już głosy we wszystkich aktywnych kategoriach.",
        nextVotingCategory: progress.nextVotingCategory,
      });
    }
    let voteChanged;
    try {
      voteChanged = await mongoClient.withSession((session) => session.withTransaction(async () => {
        const activeSettings = await settings.updateOne(
          {
            _id: "site",
            uploadsEnabled: false,
            votingCategories: clip.category,
            categoryVotingFinalized: clip.category === BEST_CLIP_CATEGORY ? true : { $ne: true },
          },
          { $inc: { clipVoteWriteGuard: 1 } },
          { session },
        );
        if (activeSettings.matchedCount === 0) return null;
        const currentVotes = await votes.find(
          { voterId: progress.voterId },
          { session, projection: { _id: 1, category: 1, clipId: 1 } },
        ).toArray();
        const existingVote = currentVotes.find((vote) => vote.category === clip.category);
        if (existingVote) {
          const changed = existingVote.clipId.toString() !== clipId.toString();
          if (changed) {
            await votes.updateOne(
              { _id: existingVote._id },
              { $set: { clipId, updatedAt: new Date() } },
              { session },
            );
          }
          return changed;
        }
        const nextVotingCategory = getNextVotingCategory(
          progress.activeCategories,
          new Set(currentVotes.map((vote) => vote.category)),
        );
        if (nextVotingCategory !== clip.category) return null;
        await votes.insertOne({
          clipId,
          voterId: progress.voterId,
          category: clip.category,
          createdAt: new Date(),
        }, { session });
        return true;
      }));
    } catch (error) {
      if (error.code === 11000) {
        return response.status(409).json({ error: "Z tej przeglądarki oddano już głos w tej kategorii." });
      }
      throw error;
    }
    if (voteChanged === null) {
      return response.status(409).json({ error: "Głosowanie w tej kategorii zostało zamknięte lub zmienione." });
    }
    const count = await votes.countDocuments({ clipId, category: clip.category });
    const latestSettings = await getSiteSettings();
    const latestProgress = await getVoterProgress(request, response, latestSettings);
    return response.json({
      votes: latestSettings.winnersRevealed ? count : 0,
      changed: voteChanged,
      nextVotingCategory: latestProgress.nextVotingCategory,
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/raigbaiter/vote", voteLimiter, requireSameOrigin, async (request, response, next) => {
  try {
    const poll = await getRaigbaiterSettings();
    if (!poll.enabled) {
      return response.status(403).json({ error: "Głosowanie jest obecnie zamknięte." });
    }
    const vote = normalizeRaigbaiterVoteInput(request.body, poll.nomineeIds);
    const voterId = readVoterCookie(request) ?? getVoterId(request, response);
    let voteResult;
    try {
      voteResult = await mongoClient.withSession((session) => session.withTransaction(async () => {
        const activePoll = await settings.updateOne(
          {
            _id: "site",
            raigbaiterEnabled: true,
            raigbaiterFinalized: { $ne: true },
            categoryVotingFinalized: { $ne: true },
            raigbaiterPollVersion: poll.version,
          },
          { $inc: { raigbaiterVoteWriteGuard: 1 } },
          { session },
        );
        if (activePoll.matchedCount === 0) return null;
        const existingVote = await raigbaiterVotes.findOne(
          { pollVersion: poll.version, voterId, awardId: vote.awardId },
          { session, projection: { _id: 1, nomineeIds: 1 } },
        );
        if (existingVote) {
          const changed = existingVote.nomineeIds.length !== vote.nomineeIds.length
            || existingVote.nomineeIds.some((id, index) => id !== vote.nomineeIds[index]);
          if (changed) {
            await raigbaiterVotes.updateOne(
              { _id: existingVote._id },
              { $set: { nomineeIds: vote.nomineeIds, updatedAt: new Date() } },
              { session },
            );
          }
          return { changed };
        }
        await raigbaiterVotes.insertOne({
          pollVersion: poll.version,
          voterId,
          awardId: vote.awardId,
          nomineeIds: vote.nomineeIds,
          createdAt: new Date(),
        }, { session });
        return { changed: true };
      }));
    } catch (error) {
      if (error.code === 11000) {
        return response.status(409).json({ error: "Z tej przeglądarki oddano już głos w tej kategorii." });
      }
      throw error;
    }
    if (!voteResult) {
      return response.status(409).json({ error: "Głosowanie zostało zamknięte lub zmienione." });
    }
    return response.json({ success: true, changed: voteResult.changed });
  } catch (error) {
    return next(error);
  }
});

app.use((request, response) => response.status(404).json({ error: "Nie znaleziono strony." }));

app.use((error, _request, response, _next) => {
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE"
      ? "Plik jest większy niż limit 100 MB."
      : "Nieprawidłowy formularz lub zbyt wiele plików.";
    return response.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: message });
  }
  if (error instanceof ValidationError) {
    return response.status(400).json({ error: error.message });
  }
  console.error("Request failed.", error);
  return response.status(500).json({ error: "Wystąpił błąd serwera. Spróbuj ponownie później." });
});

export async function connectToDatabase() {
  if (databasePromise) return databasePromise;
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required.");
  if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
    throw new Error("ADMIN_USERNAME and ADMIN_PASSWORD are required.");
  }
  if (!process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_SESSION_SECRET.length < 32) {
    throw new Error("ADMIN_SESSION_SECRET must contain at least 32 characters.");
  }

  databasePromise = (async () => {
    mongoClient = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
    await mongoClient.connect();
    const database = mongoClient.db(process.env.MONGODB_DB || "zlote_korwinki");
    clips = database.collection("clips");
    votes = database.collection("clip_votes");
    settings = database.collection("site_settings");
    discordUsers = database.collection("discord_users");
    raigbaiterVotes = database.collection("raigbaiter_votes");
    bucket = new GridFSBucket(database, { bucketName: "clip_media" });
    await Promise.all([
      clips.createIndex({ category: 1, createdAt: -1 }),
      clips.createIndex(
        { importKey: 1 },
        { unique: true, partialFilterExpression: { importKey: { $type: "string" } } },
      ),
      votes.createIndex({ clipId: 1, voterId: 1 }, { unique: true }),
      votes.createIndex({ clipId: 1 }),
      votes.createIndex({ category: 1, clipId: 1 }),
      settings.updateOne(
        { _id: "site" },
        { $setOnInsert: defaultSiteSettings },
        { upsert: true },
      ),
    ]);
    await raigbaiterVotes.createIndex(
      { pollVersion: 1, voterId: 1, awardId: 1 },
      { unique: true },
    );
    const legacyRaigbaiterIndex = (await raigbaiterVotes.indexes()).find((index) =>
      index.unique === true
      && index.key.pollVersion === 1
      && index.key.voterId === 1
      && Object.keys(index.key).length === 2
    );
    if (legacyRaigbaiterIndex) {
      try {
        await raigbaiterVotes.dropIndex(legacyRaigbaiterIndex.name);
      } catch (error) {
        if (error.code !== 27) throw error;
      }
    }
    await settings.updateOne(
      { _id: "site", raigbaiterVoteSchemaVersion: { $ne: 2 } },
      {
        $inc: { raigbaiterPollVersion: 1 },
        $set: { raigbaiterVoteSchemaVersion: 2 },
      },
    );
    if (process.env.VERCEL === "1") {
      const launchFilter = {
        _id: "site",
        clipVotingLaunchConfigured: { $ne: 1 },
        categoryVotingFinalized: { $ne: true },
      };
      const launchSettings = await settings.findOne(launchFilter);
      if (launchSettings) {
        const hasTenNominees = Array.isArray(launchSettings.raigbaiterNomineeIds)
          && new Set(launchSettings.raigbaiterNomineeIds).size === MAX_RAIGBAITER_NOMINEES;
        const validNomineeCount = hasTenNominees
          ? await discordUsers.countDocuments({ _id: { $in: launchSettings.raigbaiterNomineeIds } })
          : 0;
        await settings.updateOne(
          launchFilter,
          {
            $set: {
              uploadsEnabled: false,
              votingCategories: [...CATEGORIES],
              votingEnabled: true,
              clipVotingLaunchConfigured: 1,
              winnersRevealed: false,
              raigbaiterEnabled: validNomineeCount === MAX_RAIGBAITER_NOMINEES
                && launchSettings.raigbaiterFinalized !== true,
            },
          },
        );
      }
    }
    if (process.env.VERCEL !== "1") await migrateVotesToCategoryLimit();
    await votes.createIndex({ voterId: 1, category: 1 }, { unique: true });
    const savedSettings = await settings.findOne({ _id: "site" });
    const uploadsEnabled = savedSettings?.uploadsEnabled !== false;
    const votingCategories = normalizeVotingCategories(
      savedSettings?.votingCategories,
      savedSettings?.votingEnabled === true,
      uploadsEnabled,
    );
    await settings.updateOne(
      { _id: "site" },
      {
        $set: {
          uploadsEnabled,
          votingCategories,
          votingEnabled: votingCategories.length > 0,
        },
      },
    );
  })().catch(async (error) => {
    databasePromise = null;
    await mongoClient?.close();
    mongoClient = null;
    throw error;
  });
  return databasePromise;
}

async function start() {
  await connectToDatabase();
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, () => console.log(`Clip site listening on port ${port}.`));
  const close = () => {
    server.close((error) => {
      if (error) {
        console.error("Could not close the clip site cleanly.", error);
        process.exitCode = 1;
      }
      mongoClient.close().catch((closeError) => {
        console.error("Could not close the MongoDB connection cleanly.", closeError);
        process.exitCode = 1;
      });
    });
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}

export { app };
export default app;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch((error) => {
    console.error("Could not start clip site.", error);
    process.exitCode = 1;
  });
}
