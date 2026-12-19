function medalLink(url) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:"
      && (parsed.hostname === "medal.tv" || parsed.hostname.endsWith(".medal.tv"));
  } catch {
    return false;
  }
}

function clipKey(clip) {
  if (typeof clip.caption !== "string" || typeof clip.category !== "string") return null;
  return JSON.stringify([clip.category, clip.caption]);
}

export function findDuplicateMedalLinkIds(links, mediaClips) {
  const mediaKeys = new Set(mediaClips.map(clipKey).filter(Boolean));
  return links
    .filter((clip) => (clip.mediaId === null || clip.mediaId === undefined)
      && medalLink(clip.videoUrl)
      && mediaKeys.has(clipKey(clip)))
    .map((clip) => clip._id);
}
