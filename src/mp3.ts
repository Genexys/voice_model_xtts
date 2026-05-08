import { spawn } from "node:child_process";

export function wavToMp3(wav: Buffer, bitrate = "128k"): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn("ffmpeg", [
      "-loglevel", "error",
      "-i", "pipe:0",
      "-codec:a", "libmp3lame",
      "-b:a", bitrate,
      "-f", "mp3",
      "pipe:1",
    ]);

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    ffmpeg.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
    ffmpeg.stderr.on("data", (c: Buffer) => stderrChunks.push(c));

    ffmpeg.on("error", (err) => {
      const message = (err as NodeJS.ErrnoException).code === "ENOENT"
        ? "ffmpeg not found on PATH. Install it (brew install ffmpeg) and retry."
        : `ffmpeg spawn failed: ${err.message}`;
      reject(new Error(message));
    });

    ffmpeg.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks));
      } else {
        const stderr = Buffer.concat(stderrChunks).toString("utf-8");
        reject(new Error(`ffmpeg exited ${code}: ${stderr}`));
      }
    });

    ffmpeg.stdin.on("error", (err) => reject(err));
    ffmpeg.stdin.end(wav);
  });
}
