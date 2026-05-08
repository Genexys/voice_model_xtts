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
