import { requireEnv } from "./env.ts";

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
      if (next.startsWith("--")) {
        throw new Error(`--threshold requires a value, got flag: ${next}`);
      }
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

async function fetchBalance(apiKey: string): Promise<number> {
  const res = await fetch("https://api.runpod.io/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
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
  const env = requireEnv(["RUNPOD_API_KEY"] as const);
  const balance = await fetchBalance(env.RUNPOD_API_KEY);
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
