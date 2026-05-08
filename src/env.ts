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
