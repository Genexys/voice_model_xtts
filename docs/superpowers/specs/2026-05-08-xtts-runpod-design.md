# XTTS-on-Runpod TTS Toolkit — Design

**Status:** approved
**Date:** 2026-05-08

## Goal

Replace ElevenLabs with self-hosted Coqui XTTS v2 on Runpod Serverless using the
prebuilt image `devbes/tts-runpod-serverless-worker`. Build a small Bun + TypeScript
toolkit that exposes a `generateSpeech(text)` function plus three helper scripts:
CLI smoke test, bulk generation, and balance monitoring. Voice is cloned from a
single ~10–20s reference wav extracted from the
`meoconxinhxan/trump-speech-dataset-tts` HuggingFace dataset and hosted on a public
GitHub repo via `raw.githubusercontent.com`.

The full deployment guide (Runpod registration, endpoint config, GPU sizing, MP3
worker fork, etc.) lives in [plan.md](../../../plan.md). This document covers the
**code** the toolkit ships with.

## Non-goals

- Streaming audio (worker returns full wav).
- Multi-language generation. Hardcoded `language: "en"`.
- Server-side MP3 (Variant B in plan.md). Backend-side ffmpeg only (Variant A).
- Unit tests. Manual smoke tests documented in the README instead.
- Persistent job queue / Redis-backed batching. Bulk script is a single-process
  runner with on-disk manifest for resume.

## Stack

- **Runtime:** Bun (native TS, fast, no bundler step needed)
- **Package manager:** Bun
- **Sample extraction:** Python via `uv`, using HuggingFace `datasets`
- **MP3 encoding:** `ffmpeg` from `$PATH` (must be installed on the host running CLI/bulk)

## Project layout

```
voice_model_xtts/
├── plan.md                              # already exists, deploy guide
├── docs/superpowers/specs/              # this doc lives here
├── package.json
├── tsconfig.json
├── .env.example
├── .gitignore
├── README.md
├── pyproject.toml                       # for extract_samples
├── scripts/
│   └── extract_samples.py
├── samples/                             # gitignored, candidates land here
├── voice/
│   └── trump.wav                        # chosen sample (committed to public repo)
├── output/                              # gitignored, bulk results
├── input.example.json
└── src/
    ├── env.ts
    ├── tts.ts
    ├── mp3.ts
    ├── cli.ts
    ├── bulk.ts
    └── balance.ts
```

## Components

### `scripts/extract_samples.py`

**Purpose:** export 10 voice-cloning candidates from the HF dataset for the user
to listen to and pick.

- Loads `meoconxinhxan/trump-speech-dataset-tts` train split via `datasets`.
- Filters rows with audio duration in `[8.0, 20.0]` seconds.
- Takes the first 10 matches (deterministic; no shuffling — re-runs are reproducible).
- For each, resamples to 22050 Hz mono, writes `samples/{NN}.wav` as 16-bit PCM
  using `soundfile`.
- Writes `samples/manifest.txt` — one row per candidate with index, duration,
  and transcript, so the user can read along while listening.

Dependencies (in `pyproject.toml`): `datasets`, `soundfile`, `librosa` (for resampling).

### `src/env.ts`

Reads from `Bun.env`. Exports a single helper:

```ts
export function requireEnv<K extends string>(keys: K[]): Record<K, string>
```

Validates the requested keys on call (lazy, not at import). Throws once with all
missing keys named in the message. `tts.ts` calls it for the three TTS keys;
`balance.ts` calls it for just `RUNPOD_API_KEY`. No top-level side effects so
that scripts that don't need a given key don't fail when it's absent.

### `src/tts.ts`

```ts
export async function generateSpeech(text: string): Promise<Buffer>
```

- POST `https://api.runpod.ai/v2/{ENDPOINT_ID}/runsync`
- Headers: `Authorization: Bearer {API_KEY}`, `Content-Type: application/json`
- Body:
  ```json
  {
    "input": {
      "language": "en",
      "voice": { "speaker_0": "{VOICE_SAMPLE_URL}" },
      "text": [["speaker_0", "{text}"]]
    }
  }
  ```
- On non-2xx → throws `Runpod error: {status} {body}`.
- On `data.status !== "COMPLETED"` → throws `TTS failed: {JSON}`.
- Returns `Buffer.from(data.output.audio, "base64")`.

### `src/mp3.ts`

```ts
export function wavToMp3(wav: Buffer, bitrate?: string): Promise<Buffer>
```

Spawns `ffmpeg -i pipe:0 -codec:a libmp3lame -b:a {bitrate ?? "128k"} -f mp3 pipe:1`,
pipes wav into stdin, collects stdout. Rejects on non-zero exit with stderr captured.
If `spawn` itself fails (e.g. ffmpeg not on PATH), rejects with a hint to install ffmpeg.

### `src/cli.ts`

```bash
bun src/cli.ts <text> [--mp3] [--out <path>]
```

- Default output: `out.wav` (or `out.mp3` if `--mp3`).
- Calls `generateSpeech`, optionally `wavToMp3`, writes to disk.
- Prints elapsed time and output path.

Arg parsing: hand-rolled. No `commander`/`yargs` for a 30-line CLI.

### `src/bulk.ts`

```bash
bun src/bulk.ts <input.json> [--mp3] [--concurrency N] [--out-dir <path>]
```

- Reads `input.json` of `[{id, text}, ...]`. Validates that `id`s are unique
  and filename-safe (`/^[A-Za-z0-9_-]+$/`).
- Default `--concurrency 5`, `--out-dir output`.
- Submit phase: parallel `/run` POSTs, concurrency 10. Result is a list of
  `{id, text, runpodId}` written to `{outDir}/_manifest.json` after each successful
  submit (incremental writes so a crash mid-submit doesn't lose progress).
- Resume: on startup, if `_manifest.json` exists, reuse already-submitted runpodIds
  and only submit jobs not yet in the manifest.
- Poll phase: with `--concurrency` workers, each picks the next un-finished
  submitted job and polls `/status/{runpodId}` with backoff 500ms → 1.5x → cap 3s.
  Per-job timeout 120s.
- On `COMPLETED`: writes `{outDir}/{id}.{wav|mp3}` (mp3 if flag set, via `wavToMp3`).
- On `FAILED` / timeout / write error: logs to stderr, continues with others.
- Final summary: `done X/Y, failed Z` with exit code 0 if all succeeded, 1 otherwise.

### `src/balance.ts`

```bash
bun src/balance.ts [--threshold N]
```

- POST `https://api.runpod.io/graphql` with `query { myself { clientBalance } }`
- Prints `Balance: $X.XX`.
- If `--threshold N` is given and balance < N, prints a warning to stderr
  and exits with code 1. Otherwise exits 0. (No Telegram/email integration —
  exit code is the contract; cron/CI can route alerts.)

## Configuration

`.env` (and `.env.example` template):

```
RUNPOD_ENDPOINT_ID=
RUNPOD_API_KEY=
VOICE_SAMPLE_URL=
```

`.gitignore` excludes: `.env`, `samples/`, `output/`, `node_modules/`,
`*.wav`, `*.mp3`. `voice/` is gitignored too — the chosen wav is staged here
locally, then the user copies it into a *separate* public GitHub repo that
serves as the static-asset host for `VOICE_SAMPLE_URL`. Keeping the audio
out of this repo keeps it lean; the public repo is purely a CDN.

## Data flow — end to end

1. `uv run scripts/extract_samples.py` → 10 candidates in `samples/` + manifest.
2. User listens, picks one → `cp samples/03.wav voice/trump.wav` (manual).
3. User creates public GitHub repo for the wav, pushes `voice/trump.wav`,
   copies raw URL.
4. User completes plan.md Steps 1–5 (Runpod manual setup) → fills `.env`.
5. `bun src/cli.ts "Hello world"` — smoke test.
6. `bun src/bulk.ts input.example.json --mp3` — bulk run.
7. `bun src/balance.ts --threshold 5` — periodic monitoring (cron).

## Error handling

| Site | Failure | Behavior |
|------|---------|----------|
| `env.ts` load | missing vars | throw at import, naming all missing keys |
| `tts.ts` | non-2xx HTTP | throw `Runpod error: {status} {body}` |
| `tts.ts` | status FAILED | throw `TTS failed: {payload}` |
| `mp3.ts` | ffmpeg not on PATH | reject with install hint |
| `mp3.ts` | ffmpeg non-zero exit | reject with stderr |
| `bulk.ts` | per-job failure | log to stderr, continue, count toward exit code |
| `bulk.ts` | submit fails before poll | abort run (no point polling nothing) |
| `bulk.ts` | crash mid-run | manifest on disk lets next run resume |
| `balance.ts` | API error | print error, exit 2 |
| `balance.ts` | balance < threshold | warn, exit 1 |

## Testing strategy

No automated tests. README documents a manual smoke-test plan:

1. After `cli.ts` works once, you've validated env, network, auth, voice URL,
   and the worker contract. Anything else that breaks will surface as a
   nonzero exit.
2. Mini-bulk: 3-row `input.example.json`, run `bulk.ts`, assert 3 files
   in `output/`.
3. `balance.ts` with deliberately high `--threshold 9999` to confirm exit-1
   path.

## Open items handed off to plan.md / user

- Runpod account creation, billing top-up, endpoint config (plan.md Steps 1–5).
- Public hosting: user creates a GitHub repo and pushes `voice/trump.wav` after
  picking it.
- Spending limit: user sets one in Runpod Settings (plan.md "Жёсткие лимиты").
- Active Worker tuning, FlashBoot toggle, Idle Timeout — covered in plan.md.

## Future work (explicitly deferred)

- Variant B MP3 (server-side encoding inside the worker). Saves egress and
  adds ~200–500ms savings; needs a forked Docker image. Pursue when traffic
  justifies it.
- Streaming output. Requires a Pod (not Serverless) or a different model
  (Orpheus/Chatterbox).
- Sentence-level chunking + parallel generation + ffmpeg concat for long-form
  text. Sketched in plan.md, can be added on top of `bulk.ts` later.
- Persistent queue (Redis/BullMQ) for batches > 1000 jobs.
