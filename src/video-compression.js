import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const maxImportedVideoBytes = 20 * 1024 * 1024;

const inputExtensions = new Map([
  ["video/mp4", ".mp4"],
  ["video/webm", ".webm"],
  ["video/quicktime", ".mov"],
]);
const compressionLevels = [30, 36, 42, 48];

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const process = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    process.stderr.setEncoding("utf8");
    process.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-8192);
    });
    process.on("error", (error) => {
      if (error.code === "ENOENT") {
        reject(new Error("FFmpeg is required to compress imported videos. Install FFmpeg on the importer worker."));
      } else {
        reject(error);
      }
    });
    process.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed to compress the video (exit ${code}): ${stderr.trim()}`));
    });
  });
}

export async function compressImportedVideo(file) {
  if (file.buffer.byteLength <= maxImportedVideoBytes) return file;

  const extension = inputExtensions.get(file.contentType);
  if (!extension) throw new Error("Cannot compress an unsupported video format.");

  const directory = await mkdtemp(path.join(os.tmpdir(), "discord-video-"));
  const inputPath = path.join(directory, `input${extension}`);
  const outputPath = path.join(directory, "compressed.mp4");
  try {
    await writeFile(inputPath, file.buffer);
    for (const crf of compressionLevels) {
      await runFfmpeg([
        "-nostdin",
        "-y",
        "-i", inputPath,
        "-map", "0:v:0",
        "-map", "0:a?",
        "-vf", "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", String(crf),
        "-c:a", "aac",
        "-b:a", "96k",
        "-movflags", "+faststart",
        outputPath,
      ]);
      if ((await stat(outputPath)).size <= maxImportedVideoBytes) {
        return {
          buffer: await readFile(outputPath),
          contentType: "video/mp4",
          filename: `${path.parse(file.filename).name}.mp4`,
        };
      }
    }
    throw new Error("Compressed video still exceeds the 20 MiB import limit.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
