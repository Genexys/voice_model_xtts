import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { requireEnv } from "./env.ts";
import { wavToMp3 } from "./mp3.ts";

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
      if (next.startsWith("--")) throw new Error(`--concurrency requires a value, got flag: ${next}`);
      const n = Number(next);
      if (!Number.isInteger(n) || n < 1) throw new Error("--concurrency must be a positive integer");
      pollConcurrency = n;
      i++;
    } else if (arg === "--out-dir") {
      const next = argv[i + 1];
      if (!next) throw new Error("--out-dir requires a value");
      if (next.startsWith("--")) throw new Error(`--out-dir requires a value, got flag: ${next}`);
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

  // Defer env validation until after arg parsing so --help works without env vars.
  // Pattern established in Task 6 fix (commit on cli.ts).
  const env = requireEnv(["RUNPOD_ENDPOINT_ID", "RUNPOD_API_KEY", "VOICE_SAMPLE_URL"] as const);
  const BASE_URL = `https://api.runpod.ai/v2/${env.RUNPOD_ENDPOINT_ID}`;
  const HEADERS = {
    Authorization: `Bearer ${env.RUNPOD_API_KEY}`,
    "Content-Type": "application/json",
  };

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
        // push + saveManifest run synchronously between awaits, so concurrent
        // workers cannot interleave between them — each save includes every
        // entry pushed up to this point.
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
    if (submitFailed > 0) {
      console.warn(`Submitted ${submitted.length - existing.length}/${toSubmit.length}, ${submitFailed} failed`);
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
