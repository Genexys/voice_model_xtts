
Замена ElevenLabs на self-hosted TTS с клонированием голоса. Используется готовый Docker-образ `devbes/tts-runpod-serverless-worker`, свой образ собирать не нужно.

**Что получится в итоге:** HTTP-эндпоинт, в который POST'ишь текст и URL референс-голоса, в ответ получаешь base64-аудио.

---

## Шаг 0. Что подготовить заранее

1. **Референс-аудио голоса** — wav-файл, 6–30 секунд чистой речи без музыки и шума. Моно, 22050 или 24000 Hz. Чем чище — тем лучше клон.
2. **Публичный URL для этого wav** — воркер будет его скачивать. Варианты:
    - Cloudflare R2 / AWS S3 (правильно для прода)
    - Публичный GitHub-репозиторий + `raw.githubusercontent.com` (норм для прототипа)
    - Любой свой бакет/CDN
3. **Карта** для Runpod, минимум $10 на старт.

---

## Шаг 1. Регистрация и пополнение

1. Заходишь на [runpod.io](https://runpod.io/), регаешься.
2. Settings → Billing → пополняешь баланс ($10 хватит на сотни тестовых генераций).

---

## Шаг 2. Создание Serverless Endpoint

1. Сайдбар слева → **Serverless** → **New Endpoint**.
    
2. Выбираешь **Custom Source** → **Docker Image**.
    
3. В поле **Container Image** вставляешь готовый образ:
    
    ```
    devbes/tts-runpod-serverless-worker:latest
    ```
    
    Это XTTS v2, упакованный под формат Runpod-воркера.
    
4. **Container Disk**: `20 GB` (модель ~2 GB + кеш).
    
5. Жмёшь **Next**.
    

---

## Шаг 3. Конфигурация GPU и воркеров

1. **GPU Configuration**: **16 GB GPU** (RTX 4000 Ada / A4000 / RTX 4090). XTTS в 16 ГБ влезает с запасом. A100/H100 — переплата.
2. **Workers**:
    - **Active Workers**: `0` — платишь только за обработку запросов.
    - **Max Workers**: `1–3` (масштабирование при пиках).
    - **Idle Timeout**: `5` секунд — после ответа воркер живёт ещё 5 сек и ловит следующий запрос без cold start.
3. **FlashBoot**: **обязательно включить**. Кешированный старт, режет cold start с 30 сек до 2–5 сек. Бесплатно.
4. **Endpoint Name**: `xtts-prod` или что-то осмысленное.
5. **Deploy Endpoint**.

Дождись статуса `Ready` (1–3 минуты, пока тянет образ).

---

## Шаг 4. Тест из UI

На странице эндпоинта → вкладка **Requests** → вставляешь:

```json
{
  "input": {
    "language": "en",
    "voice": {
      "speaker_0": "https://your-cdn.com/voice-sample.wav"
    },
    "text": [
      ["speaker_0", "Hello, this is a test of my self-hosted TTS."]
    ]
  }
}
```

Жмёшь **Run**.

- **Первый запрос**: 10–30 секунд (cold start + загрузка модели в VRAM).
- **Последующие**: 1–3 секунды на короткую фразу.

Ответ придёт в `output.audio` в виде base64-кодированного wav.

---

## Шаг 5. Получаешь креды для интеграции

1. На странице эндпоинта запомни **Endpoint ID** (виден в URL и сверху).
    
2. Settings → **API Keys** → **Create API Key** → копируешь и сохраняешь (второй раз не покажет).
    
3. Кладёшь в `.env`:
    
    ```env
    RUNPOD_ENDPOINT_ID=xxxxx
    RUNPOD_API_KEY=rpa_xxxxx
    VOICE_SAMPLE_URL=https://your-cdn.com/voice-sample.wav
    ```
    

---

## Шаг 6. Замена ElevenLabs в коде

У Runpod два режима вызова:

- `/runsync` — синхронный, лимит 30 секунд, для коротких фраз.
- `/run` + поллинг `/status/{id}` — асинхронный для длинных текстов.

Для чата подходит `/runsync`:

```ts
const { RUNPOD_ENDPOINT_ID, RUNPOD_API_KEY, VOICE_SAMPLE_URL } = process.env;

export async function generateSpeech(text: string): Promise<Buffer> {
  const res = await fetch(
    `https://api.runpod.ai/v2/${RUNPOD_ENDPOINT_ID}/runsync`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RUNPOD_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input: {
          language: "en",
          voice: { speaker_0: VOICE_SAMPLE_URL },
          text: [["speaker_0", text]],
        },
      }),
    }
  );

  if (!res.ok) {
    throw new Error(`Runpod error: ${res.status} ${await res.text()}`);
  }

  const data = await res.json();
  if (data.status !== "COMPLETED") {
    throw new Error(`TTS failed: ${JSON.stringify(data)}`);
  }

  // Точное поле зависит от воркера, у bes-dev обычно output.audio
  const base64Audio = data.output.audio;
  return Buffer.from(base64Audio, "base64");
}
```

В своём проекте просто меняешь старый вызов ElevenLabs на `generateSpeech(text)`. Логика проигрывания на фронте не меняется — `<audio>` или `Web Audio API` играют wav без проблем.

---

## Шаг 7. (Опционально) MP3 вместо WAV

Когда базово заработает и захочешь ужать трафик — два варианта:

### Вариант A. Конвертить на своём бэке (проще)

```ts
import { spawn } from "child_process";

function wavToMp3(wavBuffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn("ffmpeg", [
      "-i", "pipe:0",
      "-codec:a", "libmp3lame",
      "-b:a", "128k",
      "-f", "mp3",
      "pipe:1",
    ]);
    const chunks: Buffer[] = [];
    ffmpeg.stdout.on("data", (c) => chunks.push(c));
    ffmpeg.on("close", () => resolve(Buffer.concat(chunks)));
    ffmpeg.on("error", reject);
    ffmpeg.stdin.end(wavBuffer);
  });
}
```

### Вариант B. Кодировать на стороне Runpod (правильно для прода)

Форкаешь `bes-dev/tts-runpod-serverless-worker`:

- В Dockerfile добавляешь: `RUN apt-get update && apt-get install -y ffmpeg`
- В `requirements.txt`: `pydub`
- В `handler.py` после генерации wav:

```python
from pydub import AudioSegment
import io, base64

audio = AudioSegment.from_wav(io.BytesIO(wav_bytes))
mp3_io = io.BytesIO()
audio.export(mp3_io, format="mp3", bitrate="128k")
mp3_b64 = base64.b64encode(mp3_io.getvalue()).decode()
```

Трафик ужимается примерно в 10 раз — экономит и время, и деньги на egress.

**Для старта** — гоняй wav, не парься.

---

## Подводные камни

1. **Cold start даже с FlashBoot.** Первый запрос после 5+ минут простоя будет на 3–8 секунд медленнее. Если для UX критична минимальная задержка — ставь **1 Active Worker** (~$0.20/час, ~$144/мес за RTX 4090, всегда тёплый).
    
2. **Streaming-аудио из коробки нет.** XTTS на Serverless отдаёт готовый wav целиком. Если ElevenLabs стримил чанки — будет +1–3 сек к воспринимаемой задержке. Если критично — нужен **Pod** (не Serverless) с XTTS streaming server, или другая модель (Orpheus, Chatterbox умеют стриминг).
    
3. **Качество клона на английском** будет хорошее, но не уровня ElevenLabs Multilingual v2. Заметнее всего на эмоциях, шёпоте, смехе. Нейтральная речь — почти неотличимо.
    
4. **Лимит 30 сек на `/runsync`.** Если генерируешь длинные тексты — переходи на `/run` с поллингом. Лучше всё равно бить длинный текст на предложения и генерить параллельно.
    
5. **VOICE_SAMPLE_URL качается на каждый запрос.** Если сэмпл редко меняется — форкни воркер, забейкай его прямо в Docker-образ. Сэкономишь 200–500 мс на запрос.
    
6. **Биллинг считается посекундно**, в том числе во время Idle Timeout. Не ставь Idle больше 5–10 секунд, если запросы не идут плотным потоком.
    
7. **Логи и ошибки** смотришь во вкладке **Logs** на странице эндпоинта. Если воркер падает — почти всегда это OOM (увеличь GPU) или баг в handler.
    

---

## Мониторинг затрат

### Где смотреть

- **Billing → Usage** — общий расход по дням, разбивка по эндпоинтам.
- **Endpoint → Metrics** — для каждого эндпоинта: количество запросов, среднее время выполнения, cold start rate, утилизация воркеров.
- **Endpoint → Logs** — лог каждого запроса с длительностью (полезно для аномалий).

### Как считается биллинг

Посекундно, по формуле: `(время работы воркера в секундах) × (тариф GPU)`.

Тарифы Serverless варьируются и иногда меняются — актуальные цены смотри на [runpod.io/pricing](https://www.runpod.io/pricing). Ориентировочно для понимания порядка:

|GPU|~$/час|~$/сек|На что хватит $10|
|---|---|---|---|
|RTX 4000 Ada (16 GB)|~$0.40|~$0.00011|~25 часов работы воркера|
|RTX 4090 (24 GB)|~$1.10|~$0.00031|~9 часов|
|A100 80GB|~$2.70|~$0.00076|~3.5 часа|

В работу воркера засчитываются:

- Cold start (10–30 сек) — **платно**, и эту секунду тебе не вернут
- Обработка запроса
- Idle Timeout — **тоже платно**

При Idle Timeout `5s` и среднем запросе `2s` фактический биллинг = `~7 секунд` за запрос. Если запросы плотные (раз в 3 сек) — Idle Timeout платится один раз на серию, а не за каждый запрос.

### На что обращать внимание

1. **Cold start rate** — если высокий (>20%), значит запросы редкие, имеет смысл либо снизить Idle Timeout, либо включить Active Worker.
2. **Среднее время запроса растёт** — обычно баг (модель не закеширована, перекачивается VOICE_SAMPLE_URL, утечка памяти). Проверь логи.
3. **Max Workers держится на максимуме** — нагрузка превышает capacity, апни лимит или подними более мощный GPU.

### Скрипт для проверки расхода через API

Runpod не присылает алерты сам — придётся проверять баланс самому. Простой cron-скрипт:

```ts
// check-runpod-balance.ts
const RUNPOD_API_KEY = process.env.RUNPOD_API_KEY!;
const ALERT_THRESHOLD = 5; // долларов

async function checkBalance() {
  const res = await fetch("https://api.runpod.io/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RUNPOD_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: `query { myself { clientBalance } }`,
    }),
  });

  const { data } = await res.json();
  const balance = data.myself.clientBalance;

  console.log(`Balance: $${balance.toFixed(2)}`);

  if (balance < ALERT_THRESHOLD) {
    // отправить уведомление: Telegram-бот, email, etc.
    await sendTelegramAlert(`⚠️ Runpod balance low: $${balance.toFixed(2)}`);
  }
}

checkBalance();
```

Запускай раз в час по cron или в GitHub Actions schedule.

### Жёсткие лимиты как страховка

В **Settings → Spending Limits** можно поставить дневной/месячный лимит. Если упрёшься — Runpod остановит обработку, аккаунт не уйдёт в минус. **Включи это сразу**, особенно пока тестируешь — забытый воркер с 1 Active может за неделю сжечь сотни долларов.

---

## Bulk-генерация

Когда нужно озвучить много текстов сразу (например, обработать большую статью или подготовить датасет реплик), `/runsync` в цикле — плохой вариант: запросы идут последовательно и упираются в лимит 30 секунд.

Правильный подход: submit всех задач через `/run` (асинхронный), потом polling статусов с контролем concurrency.

### Скрипт

```ts
// bulk-tts.ts
import fs from "node:fs/promises";
import path from "node:path";

const {
  RUNPOD_ENDPOINT_ID,
  RUNPOD_API_KEY,
  VOICE_SAMPLE_URL,
} = process.env as Record<string, string>;

const BASE_URL = `https://api.runpod.ai/v2/${RUNPOD_ENDPOINT_ID}`;
const HEADERS = {
  Authorization: `Bearer ${RUNPOD_API_KEY}`,
  "Content-Type": "application/json",
};

interface TtsJob {
  id: string; // твой внешний id, для имени файла
  text: string;
}

interface SubmittedJob extends TtsJob {
  runpodId: string;
}

// Отправить одну задачу в очередь
async function submit(job: TtsJob): Promise<SubmittedJob> {
  const res = await fetch(`${BASE_URL}/run`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      input: {
        language: "en",
        voice: { speaker_0: VOICE_SAMPLE_URL },
        text: [["speaker_0", job.text]],
      },
    }),
  });

  if (!res.ok) throw new Error(`Submit failed: ${res.status}`);
  const data = await res.json();
  return { ...job, runpodId: data.id };
}

// Дождаться завершения задачи (с таймаутом и backoff)
async function waitFor(job: SubmittedJob, timeoutMs = 120_000): Promise<Buffer> {
  const start = Date.now();
  let delay = 500;

  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${BASE_URL}/status/${job.runpodId}`, {
      headers: HEADERS,
    });
    const data = await res.json();

    if (data.status === "COMPLETED") {
      return Buffer.from(data.output.audio, "base64");
    }
    if (data.status === "FAILED") {
      throw new Error(`Job ${job.id} failed: ${JSON.stringify(data)}`);
    }

    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 1.5, 3000); // exponential backoff до 3s
  }

  throw new Error(`Job ${job.id} timed out`);
}

// Обработать массив задач с ограничением concurrency
async function processWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i]);
    }
  }

  await Promise.all(Array.from({ length: limit }, next));
  return results;
}

async function main() {
  // Источник может быть любой: JSON-файл, БД, аргументы CLI
  const jobs: TtsJob[] = JSON.parse(
    await fs.readFile("./input.json", "utf-8"),
  );

  const outDir = "./output";
  await fs.mkdir(outDir, { recursive: true });

  console.log(`Submitting ${jobs.length} jobs...`);
  const submitted = await processWithConcurrency(jobs, 10, submit);

  console.log("Waiting for completion...");
  const concurrency = 5; // не больше Max Workers на эндпоинте
  let done = 0;

  await processWithConcurrency(submitted, concurrency, async (job) => {
    try {
      const audio = await waitFor(job);
      await fs.writeFile(path.join(outDir, `${job.id}.wav`), audio);
      done++;
      console.log(`[${done}/${jobs.length}] ${job.id} ✓`);
    } catch (e) {
      console.error(`[${job.id}] ✗ ${(e as Error).message}`);
    }
  });

  console.log("Done.");
}

main().catch(console.error);
```

### Формат `input.json`

```json
[
  { "id": "intro", "text": "Welcome to the show." },
  { "id": "scene-01", "text": "It was a dark and stormy night." },
  { "id": "scene-02", "text": "Suddenly, the door creaked open." }
]
```

### Запуск

```bash
RUNPOD_ENDPOINT_ID=xxx RUNPOD_API_KEY=xxx VOICE_SAMPLE_URL=https://... \
  npx tsx bulk-tts.ts
```

### Несколько практичных моментов

- **Concurrency на polling** должен соответствовать **Max Workers** на эндпоинте (или быть меньше). Если поллингов больше, чем воркеров, лишние просто будут ждать в очереди — не страшно, но и пользы нет.
- **Submit можно делать параллельно** с большой concurrency (10–20) — это просто HTTP POST, не упирается в воркеры.
- **Длинные тексты** (> ~250 слов) лучше резать на предложения через что-нибудь вроде `compromise` или `sentence-splitter`, генерить отдельными задачами, потом склеивать через ffmpeg. Качество и скорость лучше.
- **Сохраняй маппинг id → runpodId** в файл — если процесс упадёт, сможешь дочекать статусы по уже отправленным задачам, не отправляя их повторно.
- **Для очень больших batch'ей** (>1000 задач) лучше использовать очередь с персистентностью (Redis, BullMQ) и обработчик-демон — тогда падение скрипта не теряет прогресс.

---

## Полезные ссылки

- [Runpod Serverless Docs](https://docs.runpod.io/serverless/overview)
- [bes-dev/tts-runpod-serverless-worker](https://github.com/bes-dev/tts-runpod-serverless-worker) — исходник воркера, чтобы форкнуть
- [Coqui XTTS v2 на HuggingFace](https://huggingface.co/coqui/XTTS-v2)
- [Альтернативы для стриминга: Orpheus](https://github.com/canopyai/Orpheus-TTS), [Chatterbox](https://github.com/resemble-ai/chatterbox)
