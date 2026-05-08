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

        audio = row["path"]
        samples = np.asarray(audio["array"], dtype=np.float32)
        src_sr = int(audio["sampling_rate"])
        duration = len(samples) / src_sr

        if duration < MIN_DURATION_S or duration > MAX_DURATION_S:
            continue

        if samples.ndim > 1:
            samples = librosa.to_mono(samples)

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
