const launchTime = Date.parse("2026-12-20T16:00:00+01:00");
const countdown = document.querySelector("#countdown");
const countdownLabel = document.querySelector("#countdown-label");
const enterButton = document.querySelector("#landing-button");

function updateCountdown() {
  const remaining = launchTime - Date.now();
  if (remaining <= 0) {
    countdown.hidden = true;
    countdownLabel.textContent = "Strona konkursu jest już otwarta.";
    enterButton.hidden = false;
    return false;
  }

  const seconds = Math.floor(remaining / 1000);
  document.querySelector("#countdown-days").textContent = String(Math.floor(seconds / 86400));
  document.querySelector("#countdown-hours").textContent = String(Math.floor((seconds % 86400) / 3600)).padStart(2, "0");
  document.querySelector("#countdown-minutes").textContent = String(Math.floor((seconds % 3600) / 60)).padStart(2, "0");
  document.querySelector("#countdown-seconds").textContent = String(seconds % 60).padStart(2, "0");
  return true;
}

if (updateCountdown()) {
  const countdownInterval = window.setInterval(() => {
    if (!updateCountdown()) window.clearInterval(countdownInterval);
  }, 1000);
}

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
    const count = 9;
    const videos = Array.from({ length: count }, (_, index) => {
      const clip = shuffled[index % shuffled.length];
      const video = document.createElement("video");
      Object.assign(video, {
        src: clip.mediaUrl,
        muted: true,
        loop: true,
        playsInline: true,
        preload: "metadata",
      });
      video.setAttribute("aria-hidden", "true");
      return video;
    });
    grid.replaceChildren(...videos);
    grid.classList.add("has-videos");

    if (!reduceMotion) {
      let activeIndex = 0;
      const playActiveVideo = () => videos[activeIndex].play().catch(() => {});
      const rotateVideos = () => {
        videos[activeIndex].pause();
        activeIndex = (activeIndex + 1) % videos.length;
        playActiveVideo();
      };
      playActiveVideo();
      window.setInterval(rotateVideos, 5000);
    }
  } catch {
    grid.replaceChildren();
  }
}

loadLandingBackground();
