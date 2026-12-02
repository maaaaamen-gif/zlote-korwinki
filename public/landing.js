async function loadLandingBackground() {
  const grid = document.querySelector("#landing-bg");
  if (!grid) return;

  try {
    const response = await fetch("/api/clips?limit=50");
    if (!response.ok) return;
    const result = await response.json();
    const clips = result.clips.filter((clip) =>
      clip.mediaUrl && clip.mediaType?.startsWith("video/")
    );
    if (clips.length === 0) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shuffled = [...clips].sort(() => Math.random() - 0.5);
    const count = window.innerWidth <= 760 ? 16 : 28;
    grid.replaceChildren(...Array.from({ length: count }, (_, index) => {
      const clip = shuffled[index % shuffled.length];
      const video = document.createElement("video");
      Object.assign(video, {
        src: clip.mediaUrl,
        muted: true,
        loop: !reduceMotion,
        autoplay: !reduceMotion,
        playsInline: true,
        preload: "metadata",
      });
      video.setAttribute("aria-hidden", "true");
      if (!reduceMotion) video.addEventListener("loadeddata", () => video.play().catch(() => {}));
      return video;
    }));
    grid.classList.add("has-videos");
  } catch {
    grid.replaceChildren();
  }
}

loadLandingBackground();
