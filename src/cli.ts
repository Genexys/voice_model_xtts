import { writeFileSync } from "node:fs";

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
      if (next.startsWith("--")) {
        throw new Error(`--out requires a value, got flag: ${next}`);
      }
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

  const { generateSpeech } = await import("./tts.ts");

  console.log(`Generating: "${args.text}"`);
  let audio = await generateSpeech(args.text);
  let ext = "wav";

  if (args.mp3) {
    const { wavToMp3 } = await import("./mp3.ts");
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
