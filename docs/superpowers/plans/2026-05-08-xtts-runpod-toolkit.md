# XTTS-on-Runpod TTS Toolkit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Bun + TypeScript toolkit that calls a Runpod-hosted Coqui XTTS v2 endpoint to generate cloned-voice speech, plus a Python helper that picks 10 voice-reference candidates from a HuggingFace dataset.

**Architecture:** A core `generateSpeech(text)` function wraps Runpod's `/runsync` endpoint. CLI, bulk, and balance scripts compose on top of it. MP3 conversion is an optional post-step via piped ffmpeg. Voice extraction is a one-shot Python script that exports candidates the user listens to and picks from. See [docs/superpowers/specs/2026-05-08-xtts-runpod-design.md](../specs/2026-05-08-xtts-runpod-design.md) for the full design.

**Tech Stack:** Bun, TypeScript, Node-style `child_process` for ffmpeg, Python (uv) with `datasets`, `soundfile`, `librosa` for sample extraction.

**Verification approach:** No unit tests (per spec). Each task produces a smoke-test that either (a) runs locally without external dependencies (env validation, ffmpeg roundtrip, sample extraction) or (b) is documented in the README to be run by the user after Runpod setup is complete.

**Prerequisites already verified:** `bun`, `uv`, `ffmpeg`, `ffprobe` are on PATH.

---

## Task 1: Project scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`
- Create: `.env.example`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "voice-model-xtts",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "tts": "bun src/cli.ts",
    "bulk": "bun src/bulk.ts",
    "balance": "bun src/balance.ts",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@types/bun": "latest",
    "typescript": "^5.5.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ESNext"],
    "types": ["bun"],
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": false
  },
  "include": ["src/**/*.ts"]
}
```

- [ ] **Step 3: Create `.gitignore`**

```
node_modules/
.env
samples/
output/
voice/
*.wav
*.mp3
.DS_Store
.bun/
dist/
__pycache__/
.venv/
.python-version
.uv-cache/
```

- [ ] **Step 4: Create `.env.example`**

```
RUNPOD_ENDPOINT_ID=
RUNPOD_API_KEY=
VOICE_SAMPLE_URL=
```

- [ ] **Step 5: Install dependencies and typecheck**

Run: `bun install && bun run typecheck`
Expected: install succeeds, typecheck passes (no `src/` files yet, so no errors).

- [ ] **Step 6: Commit**

```bash
git add package.json tsconfig.json .gitignore .env.example bun.lock
git commit -m "chore: scaffold Bun + TS project"
```

---

## Task 2: Python sample extraction

**Files:**
- Create: `pyproject.toml`
- Create: `scripts/extract_samples.py`

- [ ] **Step 1: Create `pyproject.toml`**

```toml
[project]
name = "voice-model-xtts-tools"
version = "0.1.0"
description = "Voice sample extraction helpers for XTTS toolkit"
requires-python = ">=3.10"
dependencies = [
    "datasets>=3.0.0",
    "soundfile>=0.12.1",
    "librosa>=0.10.2",
    "numpy>=1.26.0",
]

[tool.uv]
package = false
```

- [ ] **Step 2: Create `scripts/extract_samples.py`**

```python
"""Export 10 voice-cloning candidates from the HuggingFace Trump speech dataset.

Filters clips between 8 and 20 seconds, resamples to 22050 Hz mono, writes
samples/01.wav ... 10.wav plus a manifest.txt with transcripts so the user
can read along while listening.

Run: uv run scripts/extract_samples.py
"""

from __future__ import annotations

from pathlib import Path

import librosa
import numpy as np
import soundfile as sf
from datasets import load_dataset

DATASET_ID = "meoconxinhxan/trump-speech-dataset-tts"
OUT_DIR = Path("samples")
TARGET_SR = 22050
MIN_DURATION_S = 8.0
MAX_DURATION_S = 20.0
N_CANDIDATES = 10


def main() -> None:
    OUT_DIR.mkdir(exist_ok=True)

    print(f"Loading dataset {DATASET_ID} ...")
    ds = load_dataset(DATASET_ID, split="train")

    manifest_lines: list[str] = ["idx\tduration_s\ttranscript"]
    picked = 0

    for row in ds:
        if picked >= N_CANDIDATES:
            break

        audio = row["audio"]
        samples = np.asarray(audio["array"], dtype=np.float32)
        src_sr = int(audio["sampling_rate"])
        duration = len(samples) / src_sr

        if duration < MIN_DURATION_S or duration > MAX_DURATION_S:
            continue

        if samples.ndim > 1:
            samples = samples.mean(axis=1)

        if src_sr != TARGET_SR:
            samples = librosa.resample(samples, orig_sr=src_sr, target_sr=TARGET_SR)

        picked += 1
        out_path = OUT_DIR / f"{picked:02d}.wav"
        sf.write(out_path, samples, TARGET_SR, subtype="PCM_16")

        transcript = (row.get("transcript") or "").replace("\t", " ").replace("\n", " ").strip()
        manifest_lines.append(f"{picked:02d}\t{duration:.2f}\t{transcript}")
        print(f"  {out_path}  duration={duration:.2f}s")

    if picked == 0:
        raise SystemExit(
            f"No clips matched {MIN_DURATION_S}-{MAX_DURATION_S}s range. "
            "Loosen the filter and rerun."
        )

    (OUT_DIR / "manifest.txt").write_text("\n".join(manifest_lines) + "\n", encoding="utf-8")
    print(f"\nWrote {picked} candidates to {OUT_DIR}/")
    print(f"See {OUT_DIR}/manifest.txt for transcripts.")


if __name__ == "__main__":
    main()
```

- [ ] **Step 3: Run extraction**

Run: `uv run scripts/extract_samples.py`
Expected:
- First run downloads the dataset (~340 MB, takes a minute or two).
- Prints `samples/01.wav ... samples/10.wav  duration=…s` lines.
- Writes `samples/manifest.txt`.
- Exits 0.

- [ ] **Step 4: Verify output**

Run: `ls samples/ && head samples/manifest.txt && ffprobe -v error -show_entries stream=sample_rate,channels,codec_name -of default=nw=1 samples/01.wav`
Expected:
- 10 wav files plus `manifest.txt` listed.
- manifest header: `idx\tduration_s\ttranscript`.
- ffprobe shows: `codec_name=pcm_s16le`, `sample_rate=22050`, `channels=1`.

- [ ] **Step 5: Commit**

```bash
git add pyproject.toml scripts/extract_samples.py uv.lock
git commit -m "feat: add HF dataset sample extractor"
```

(Note: `samples/` is gitignored and not committed.)

---

## Task 3: `src/env.ts` — env validation helper

**Files:**
- Create: `src/env.ts`

- [ ] **Step 1: Implement `requireEnv`**

```ts
export function requireEnv<K extends string>(keys: readonly K[]): Record<K, string> {
  const missing: string[] = [];
  const out = {} as Record<K, string>;

  for (const key of keys) {
    const value = Bun.env[key];
    if (!value) {
      missing.push(key);
    } else {
      out[key] = value;
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}. ` +
        `Copy .env.example to .env and fill them in.`,
    );
  }

  return out;
}
```

- [ ] **Step 2: Smoke-test the helper**

Run:
```bash
bun -e 'import { requireEnv } from "./src/env.ts"; try { requireEnv(["DEFINITELY_NOT_SET_X9Z"]); console.error("should have thrown"); process.exit(1); } catch (e) { console.log("threw as expected:", (e as Error).message); }'
```
Expected: prints `threw as expected: Missing required environment variables: DEFINITELY_NOT_SET_X9Z. Copy .env.example to .env and fill them in.` and exits 0.

- [ ] **Step 3: Typecheck**

Run: `bun run typecheck`
Expected: passes.

- [ ] **Step 4: Commit**

```bash
git add src/env.ts
git commit -m "feat: add requireEnv helper"
```

---

## Task 4: `src/tts.ts` — `generateSpeech`

**Files:**
- Create: `src/tts.ts`

- [ ] **Step 1: Implement `generateSpeech`**

```ts
import { requireEnv } from "./env.ts";

const env = requireEnv(["RUNPOD_ENDPOINT_ID", "RUNPOD_API_KEY", "VOICE_SAMPLE_URL"] as const);

const RUNSYNC_URL = `https://api.runpod.ai/v2/${env.RUNPOD_ENDPOINT_ID}/runsync`;

interface RunpodResponse {
  status: string;
  output?: { audio?: string };
  error?: unknown;
}

export async function generateSpeech(text: string): Promise<Buffer> {
  const res = await fetch(RUNSYNC_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RUNPOD_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      input: {
        language: "en",
        voice: { speaker_0: env.VOICE_SAMPLE_URL },
        text: [["speaker_0", text]],
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Runpod error: ${res.status} ${await res.text()}`);
  }

  const data = (await res.json()) as RunpodResponse;
  if (data.status !== "COMPLETED") {
    throw new Error(`TTS failed: ${JSON.stringify(data)}`);
  }

  const base64Audio = data.output?.audio;
  if (!base64Audio) {
    throw new Error(`TTS response missing output.audio: ${JSON.stringify(data)}`);
  }

  return Buffer.from(base64Audio, "base64");
}
```

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: passes.

- [ ] **Step 3: Commit**

```bash
git add src/tts.ts
git commit -m "feat: add generateSpeech wrapper for Runpod /runsync"
```

(End-to-end smoke-test deferred to Task 10, after user populates `.env`.)

---

## Task 5: `src/mp3.ts` — wav→mp3 helper

**Files:**
- Create: `src/mp3.ts`

- [ ] **Step 1: Implement `wavToMp3`**

```ts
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
```

- [ ] **Step 2: Generate a test wav with ffmpeg**

Run:
```bash
ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=440:duration=1" -ar 22050 -ac 1 -sample_fmt s16 /tmp/sine.wav
ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -of default=nw=1 /tmp/sine.wav
```
Expected: `codec_name=pcm_s16le`, `sample_rate=22050`, `channels=1`.

- [ ] **Step 3: Smoke-test the conversion**

Run:
```bash
bun -e '
import { readFileSync, writeFileSync } from "node:fs";
import { wavToMp3 } from "./src/mp3.ts";
const wav = readFileSync("/tmp/sine.wav");
const mp3 = await wavToMp3(wav);
writeFileSync("/tmp/sine.mp3", mp3);
console.log("wav bytes:", wav.length, "mp3 bytes:", mp3.length);
'
ffprobe -v error -show_entries stream=codec_name,sample_rate -of default=nw=1 /tmp/sine.mp3
```
Expected:
- Prints `wav bytes: ... mp3 bytes: ...` with mp3 size > 0 and noticeably smaller than wav.
- ffprobe shows `codec_name=mp3`.

- [ ] **Step 4: Cleanup test artifacts**

Run: `rm /tmp/sine.wav /tmp/sine.mp3`
Expected: no output.

- [ ] **Step 5: Commit**

```bash
git add src/mp3.ts
git commit -m "feat: add wavToMp3 ffmpeg-pipe helper"
```

---

## Task 6: `src/cli.ts` — smoke-test CLI

**Files:**
- Create: `src/cli.ts`

- [ ] **Step 1: Implement the CLI**

```ts
import { writeFileSync } from "node:fs";
import { generateSpeech } from "./tts.ts";
import { wavToMp3 } from "./mp3.ts";

interface Args {
  text: string;
  mp3: boolean;
  out: string | null;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  let mp3 = false;
  let out: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--mp3") {
      mp3 = true;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next) throw new Error("--out requires a value");
      out = next;
      i++;
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length === 0) {
    printUsage();
    process.exit(1);
  }

  return { text: positional.join(" "), mp3, out };
}

function printUsage(): void {
  console.error("Usage: bun src/cli.ts <text> [--mp3] [--out <path>]");
  console.error("");
  console.error("Generates speech from <text> using the configured Runpod XTTS endpoint.");
  console.error("Default output: out.wav (or out.mp3 with --mp3).");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const start = Date.now();

  console.log(`Generating: "${args.text}"`);
  let audio = await generateSpeech(args.text);
  let ext = "wav";

  if (args.mp3) {
    audio = await wavToMp3(audio);
    ext = "mp3";
  }

  const path = args.out ?? `out.${ext}`;
  writeFileSync(path, audio);

  const elapsed = ((Date.now() - start) / 1000).toFixed(2);
  console.log(`Wrote ${path} (${audio.length} bytes, ${elapsed}s)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
```

- [ ] **Step 2: Smoke-test arg parsing without env**

Run: `bun src/cli.ts --help`
Expected: prints usage, exits 0.

Run: `bun src/cli.ts`
Expected: prints usage to stderr, exits 1.

(Both invocations finish before `tts.ts`'s top-level `requireEnv` matters, because the `--help` and missing-arg paths exit before the imported module's side effects run? Actually `requireEnv` runs at import time. So this WILL fail without env. Adjust expectation:)

Run: `bun src/cli.ts --help`
Expected if `.env` is missing or empty: prints `Missing required environment variables: ...` and exits 1. **This is fine** — the env is genuinely required; we don't want to hide that.

To bypass for argument-parsing testing only:
```bash
RUNPOD_ENDPOINT_ID=x RUNPOD_API_KEY=x VOICE_SAMPLE_URL=x bun src/cli.ts --help
```
Expected: prints usage, exits 0.

- [ ] **Step 3: Typecheck**

Run: `bun run typecheck`
Expected: passes.

- [ ] **Step 4: Commit**

```bash
git add src/cli.ts
git commit -m "feat: add CLI smoke-test entrypoint"
```

---

## Task 7: `src/bulk.ts` — bulk generation

**Files:**
- Create: `src/bulk.ts`

- [ ] **Step 1: Implement bulk generation**

```ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { requireEnv } from "./env.ts";
import { wavToMp3 } from "./mp3.ts";

const env = requireEnv(["RUNPOD_ENDPOINT_ID", "RUNPOD_API_KEY", "VOICE_SAMPLE_URL"] as const);
const BASE_URL = `https://api.runpod.ai/v2/${env.RUNPOD_ENDPOINT_ID}`;
const HEADERS = {
  Authorization: `Bearer ${env.RUNPOD_API_KEY}`,
  "Content-Type": "application/json",
};

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const SUBMIT_CONCURRENCY = 10;

interface InputJob {
  id: string;
  text: string;
}

interface SubmittedJob extends InputJob {
  runpodId: string;
}

interface Args {
  inputPath: string;
  mp3: boolean;
  pollConcurrency: number;
  outDir: string;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  let mp3 = false;
  let pollConcurrency = 5;
  let outDir = "output";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--mp3") {
      mp3 = true;
    } else if (arg === "--concurrency") {
      const next = argv[i + 1];
      if (!next) throw new Error("--concurrency requires a value");
      const n = Number(next);
      if (!Number.isInteger(n) || n < 1) throw new Error("--concurrency must be a positive integer");
      pollConcurrency = n;
      i++;
    } else if (arg === "--out-dir") {
      const next = argv[i + 1];
      if (!next) throw new Error("--out-dir requires a value");
      outDir = next;
      i++;
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 1) {
    printUsage();
    process.exit(1);
  }

  return { inputPath: positional[0]!, mp3, pollConcurrency, outDir };
}

function printUsage(): void {
  console.error("Usage: bun src/bulk.ts <input.json> [--mp3] [--concurrency N] [--out-dir <path>]");
}

function loadJobs(inputPath: string): InputJob[] {
  const raw = JSON.parse(readFileSync(inputPath, "utf-8")) as unknown;
  if (!Array.isArray(raw)) throw new Error(`${inputPath}: expected an array`);

  const seen = new Set<string>();
  const jobs: InputJob[] = [];
  for (const [i, item] of raw.entries()) {
    if (typeof item !== "object" || item === null) {
      throw new Error(`${inputPath}[${i}]: expected an object`);
    }
    const obj = item as Record<string, unknown>;
    const id = obj.id;
    const text = obj.text;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      throw new Error(`${inputPath}[${i}].id: must match ${ID_PATTERN.source}, got ${JSON.stringify(id)}`);
    }
    if (typeof text !== "string" || text.length === 0) {
      throw new Error(`${inputPath}[${i}].text: must be a non-empty string`);
    }
    if (seen.has(id)) throw new Error(`${inputPath}: duplicate id ${id}`);
    seen.add(id);
    jobs.push({ id, text });
  }
  return jobs;
}

function loadManifest(manifestPath: string): SubmittedJob[] {
  if (!existsSync(manifestPath)) return [];
  return JSON.parse(readFileSync(manifestPath, "utf-8")) as SubmittedJob[];
}

function saveManifest(manifestPath: string, jobs: SubmittedJob[]): void {
  writeFileSync(manifestPath, JSON.stringify(jobs, null, 2));
}

async function submitOne(job: InputJob): Promise<SubmittedJob> {
  const res = await fetch(`${BASE_URL}/run`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      input: {
        language: "en",
        voice: { speaker_0: env.VOICE_SAMPLE_URL },
        text: [["speaker_0", job.text]],
      },
    }),
  });
  if (!res.ok) throw new Error(`Submit ${job.id}: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { id?: string };
  if (!data.id) throw new Error(`Submit ${job.id}: response missing id: ${JSON.stringify(data)}`);
  return { ...job, runpodId: data.id };
}

async function pollOne(job: SubmittedJob, timeoutMs: number): Promise<Buffer> {
  const start = Date.now();
  let delay = 500;

  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${BASE_URL}/status/${job.runpodId}`, { headers: HEADERS });
    if (!res.ok) throw new Error(`Status ${job.id}: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { status: string; output?: { audio?: string } };

    if (data.status === "COMPLETED") {
      const b64 = data.output?.audio;
      if (!b64) throw new Error(`Job ${job.id}: response missing output.audio`);
      return Buffer.from(b64, "base64");
    }
    if (data.status === "FAILED" || data.status === "CANCELLED") {
      throw new Error(`Job ${job.id}: ${data.status}: ${JSON.stringify(data)}`);
    }

    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 1.5, 3000);
  }
  throw new Error(`Job ${job.id}: timed out after ${timeoutMs}ms`);
}

async function processWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  async function next(): Promise<void> {
    while (cursor < items.length) {
      const i = cursor++;
      await worker(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const jobs = loadJobs(args.inputPath);

  mkdirSync(args.outDir, { recursive: true });
  const manifestPath = path.join(args.outDir, "_manifest.json");

  const existing = loadManifest(manifestPath);
  const existingById = new Map(existing.map((j) => [j.id, j]));
  const toSubmit = jobs.filter((j) => !existingById.has(j.id));

  console.log(`Total jobs: ${jobs.length}, already submitted: ${existing.length}, to submit: ${toSubmit.length}`);

  const submitted: SubmittedJob[] = [...existing];
  if (toSubmit.length > 0) {
    let submitFailed = 0;
    await processWithConcurrency(toSubmit, SUBMIT_CONCURRENCY, async (job) => {
      try {
        const s = await submitOne(job);
        submitted.push(s);
        saveManifest(manifestPath, submitted);
      } catch (err) {
        submitFailed++;
        console.error((err as Error).message);
      }
    });
    if (submitFailed > 0 && submitted.length === existing.length) {
      throw new Error(`All ${submitFailed} submits failed; nothing to poll`);
    }
  }

  console.log(`Polling ${submitted.length} jobs (concurrency=${args.pollConcurrency}) ...`);

  let done = 0;
  let failed = 0;
  await processWithConcurrency(submitted, args.pollConcurrency, async (job) => {
    const ext = args.mp3 ? "mp3" : "wav";
    const outPath = path.join(args.outDir, `${job.id}.${ext}`);
    if (existsSync(outPath)) {
      done++;
      console.log(`[${done + failed}/${submitted.length}] ${job.id} ✓ (cached)`);
      return;
    }
    try {
      let audio = await pollOne(job, 120_000);
      if (args.mp3) audio = await wavToMp3(audio);
      writeFileSync(outPath, audio);
      done++;
      console.log(`[${done + failed}/${submitted.length}] ${job.id} ✓`);
    } catch (err) {
      failed++;
      console.error(`[${done + failed}/${submitted.length}] ${job.id} ✗ ${(err as Error).message}`);
    }
  });

  console.log(`\nDone: ${done}, failed: ${failed}, total: ${submitted.length}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
```

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: passes.

- [ ] **Step 3: Smoke-test arg parsing**

Run: `RUNPOD_ENDPOINT_ID=x RUNPOD_API_KEY=x VOICE_SAMPLE_URL=x bun src/bulk.ts --help`
Expected: prints usage to stderr, exits 0.

Run: `RUNPOD_ENDPOINT_ID=x RUNPOD_API_KEY=x VOICE_SAMPLE_URL=x bun src/bulk.ts`
Expected: prints usage, exits 1.

- [ ] **Step 4: Commit**

```bash
git add src/bulk.ts
git commit -m "feat: add bulk TTS runner with manifest-based resume"
```

---

## Task 8: `src/balance.ts` — balance check

**Files:**
- Create: `src/balance.ts`

- [ ] **Step 1: Implement balance check**

```ts
import { requireEnv } from "./env.ts";

const env = requireEnv(["RUNPOD_API_KEY"] as const);

interface Args {
  threshold: number | null;
}

function parseArgs(argv: string[]): Args {
  let threshold: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--threshold") {
      const next = argv[i + 1];
      if (!next) throw new Error("--threshold requires a value");
      const n = Number(next);
      if (Number.isNaN(n)) throw new Error("--threshold must be a number");
      threshold = n;
      i++;
    } else if (arg === "--help" || arg === "-h") {
      console.error("Usage: bun src/balance.ts [--threshold N]");
      process.exit(0);
    } else {
      throw new Error(`Unknown arg: ${arg}`);
    }
  }
  return { threshold };
}

interface GraphQLResponse {
  data?: { myself?: { clientBalance?: number } };
  errors?: unknown;
}

async function fetchBalance(): Promise<number> {
  const res = await fetch("https://api.runpod.io/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RUNPOD_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query: "query { myself { clientBalance } }" }),
  });
  if (!res.ok) {
    throw new Error(`Runpod GraphQL ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as GraphQLResponse;
  if (data.errors) {
    throw new Error(`Runpod GraphQL errors: ${JSON.stringify(data.errors)}`);
  }
  const balance = data.data?.myself?.clientBalance;
  if (typeof balance !== "number") {
    throw new Error(`Unexpected response shape: ${JSON.stringify(data)}`);
  }
  return balance;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const balance = await fetchBalance();
  console.log(`Balance: $${balance.toFixed(2)}`);

  if (args.threshold !== null && balance < args.threshold) {
    console.error(`⚠️  Balance below threshold $${args.threshold.toFixed(2)}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(2);
});
```

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: passes.

- [ ] **Step 3: Smoke-test arg parsing**

Run: `RUNPOD_API_KEY=x bun src/balance.ts --help`
Expected: prints usage to stderr, exits 0.

- [ ] **Step 4: Commit**

```bash
git add src/balance.ts
git commit -m "feat: add Runpod balance check with --threshold gate"
```

---

## Task 9: `input.example.json` and `README.md`

**Files:**
- Create: `input.example.json`
- Create: `README.md`

- [ ] **Step 1: Create `input.example.json`**

```json
[
  { "id": "intro",    "text": "Welcome, my fellow Americans." },
  { "id": "scene-01", "text": "It was a tremendous evening, truly fantastic." },
  { "id": "scene-02", "text": "Nobody knows the system better than me, believe me." }
]
```

- [ ] **Step 2: Create `README.md`**

````markdown
# voice_model_xtts

Bun + TypeScript toolkit that calls a Runpod-hosted Coqui XTTS v2 endpoint to generate cloned-voice speech. Companion to [`plan.md`](./plan.md), which covers the manual Runpod deployment steps.

## Layout

- `scripts/extract_samples.py` — exports 10 voice-cloning candidates from the HuggingFace Trump speech dataset
- `src/tts.ts` — `generateSpeech(text)` core function
- `src/mp3.ts` — wav → mp3 helper (ffmpeg pipe)
- `src/cli.ts` — single-shot CLI smoke test
- `src/bulk.ts` — batch generation with resume
- `src/balance.ts` — Runpod balance monitor
- `voice/trump.wav` — chosen reference sample (gitignored; copy here from `samples/`)

## Setup

### 1. Install runtime dependencies

```bash
bun install
ffmpeg -version  # required for --mp3
```

### 2. Pick a voice reference

```bash
uv run scripts/extract_samples.py
# Listen to samples/01.wav ... samples/10.wav, read samples/manifest.txt
# Copy the best one:
mkdir -p voice && cp samples/03.wav voice/trump.wav
```

### 3. Host the wav publicly (GitHub raw)

Create a separate public GitHub repo (e.g. `your-handle/tts-assets`), push `voice/trump.wav` into it, then grab the raw URL:

```
https://raw.githubusercontent.com/<user>/<repo>/main/voice/trump.wav
```

### 4. Deploy the Runpod endpoint

Follow [`plan.md`](./plan.md) Steps 1–5 (registration, billing, Serverless endpoint config, GPU, FlashBoot, API key).

### 5. Configure `.env`

```bash
cp .env.example .env
# Fill in: RUNPOD_ENDPOINT_ID, RUNPOD_API_KEY, VOICE_SAMPLE_URL
```

## Usage

```bash
# Single shot
bun src/cli.ts "Hello world"                    # → out.wav
bun src/cli.ts "Hello world" --mp3              # → out.mp3
bun src/cli.ts "Hello world" --mp3 --out hi.mp3 # → hi.mp3

# Bulk
bun src/bulk.ts input.example.json --mp3                          # → output/{id}.mp3
bun src/bulk.ts input.example.json --concurrency 3 --out-dir out  # custom

# Balance
bun src/balance.ts                  # prints balance, exits 0
bun src/balance.ts --threshold 5    # exits 1 if balance < $5
```

## Manual smoke-test plan

After `.env` is configured:

1. `bun src/cli.ts "This is a test" --mp3` — should write `out.mp3` in 1–30s (first call cold-starts the worker). Play it.
2. `bun src/bulk.ts input.example.json --mp3` — should produce 3 mp3s in `output/`.
3. `bun src/balance.ts --threshold 9999` — should print balance and exit 1 (since balance is presumably < $9999).
4. `bun src/balance.ts --threshold 0` — should print balance and exit 0.

## Cost monitoring

Runpod doesn't push alerts. Wire `balance.ts --threshold` into cron / GitHub Actions to get notified before you hit zero. Also set a hard spending limit in **Runpod Settings → Spending Limits**.

## Troubleshooting

- **`Missing required environment variables: ...`** — copy `.env.example` to `.env` and fill in.
- **`ffmpeg not found on PATH`** — `brew install ffmpeg` (macOS) or use your distro's package manager.
- **First request takes 30s+** — cold start. See [`plan.md`](./plan.md) "Подводные камни" for FlashBoot / Active Worker tradeoffs.
- **`TTS failed: { ... status: 'IN_QUEUE' ... }`** — `/runsync` should never return queued; check that the endpoint is `Ready` in the Runpod UI.
- **Bulk job stuck** — manifest is at `output/_manifest.json`. Re-run; already-submitted jobs are reused. Delete `_manifest.json` to force fresh submits.
````

- [ ] **Step 3: Commit**

```bash
git add input.example.json README.md
git commit -m "docs: add README and bulk input example"
```

---

## Task 10: End-to-end smoke (post-deployment)

This task is documented for the user to run after they have completed the manual Runpod setup from `plan.md` and populated `.env`. The agentic worker should NOT attempt this task without confirmation that the user has completed the prerequisites.

- [ ] **Step 1: Verify env**

Run: `bun src/balance.ts`
Expected: `Balance: $X.XX` printed, exits 0. If this fails the API key is wrong.

- [ ] **Step 2: Single-shot smoke**

Run: `bun src/cli.ts "This is a test of my self-hosted TTS." --mp3`
Expected:
- First call: 5–30 seconds (cold start).
- Writes `out.mp3` (~30–80 KB for a short phrase).
- Playing the file should yield recognizable cloned-voice audio.

- [ ] **Step 3: Bulk smoke**

Run: `bun src/bulk.ts input.example.json --mp3`
Expected:
- Logs `Total jobs: 3, already submitted: 0, to submit: 3`.
- Logs three `[N/3] {id} ✓` lines.
- Writes `output/intro.mp3`, `output/scene-01.mp3`, `output/scene-02.mp3`.
- Writes `output/_manifest.json`.
- Final summary: `Done: 3, failed: 0, total: 3`. Exits 0.

- [ ] **Step 4: Resume smoke**

Run: `bun src/bulk.ts input.example.json --mp3` again.
Expected:
- Logs `Total jobs: 3, already submitted: 3, to submit: 0`.
- All three lines say `✓ (cached)`.
- Exits 0.

- [ ] **Step 5: Threshold gate smoke**

Run: `bun src/balance.ts --threshold 9999`
Expected: prints balance, prints `⚠️  Balance below threshold $9999.00`, exits 1.

If all steps pass, the toolkit is verified end-to-end.
