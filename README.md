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
