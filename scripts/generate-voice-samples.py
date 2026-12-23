"""Generate local Kokoro auditions; never download files or replace the video."""

import hashlib
import importlib.metadata
import json
import platform
import time
from html import escape
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soundfile as sf
from kokoro_onnx import Kokoro


ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "artifacts/video-demo"
MODELS = BASE / "kokoro-model"
OUTPUT = BASE / "voice-samples"
VOICES = [("af_bella", "Bella", "en-us"), ("af_heart", "Heart", "en-us"),
          ("bf_emma", "Emma", "en-gb")]


def describe(path):
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    return {"bytes": path.stat().st_size, "sha256": digest}


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    scene = json.loads((ROOT / "docs/video-demo/scenes.json").read_text())[0]
    text = scene["narration"]
    model = MODELS / "kokoro-v1.0.onnx"
    voices = MODELS / "voices-v1.0.bin"
    for path, expected in [(model, 325532387), (voices, 28214398)]:
        if path.stat().st_size != expected:
            raise RuntimeError(f"Unexpected file size or incomplete download: {path}")
    # Explicit CPU provider and bounded threads keep this audition predictable.
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    ort.disable_telemetry_events()
    started = time.perf_counter()
    session = ort.InferenceSession(str(model), sess_options=options,
                                  providers=["CPUExecutionProvider"])
    tts = Kokoro.from_session(session, str(voices))
    metadata = {
        "text": text, "speed": 1.0, "platform": platform.platform(),
        "machine": platform.machine(), "provider": session.get_providers(),
        "threads": {"intra_op": 4, "inter_op": 1},
        "load_seconds": time.perf_counter() - started,
        "packages": {p: importlib.metadata.version(p) for p in
                     ["kokoro-onnx", "onnxruntime", "numpy", "soundfile"]},
        "source_release": "https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0",
        "artifacts": {p.name: describe(p) for p in [model, voices]},
        "phonemizer": "Bundled espeak-ng via kokoro-onnx (not Misaki)",
        "samples": [],
    }
    cards = []
    for voice, label, language in VOICES:
        started = time.perf_counter()
        audio, rate = tts.create(text, voice=voice, speed=1.0, lang=language)
        audio = np.asarray(audio)
        if audio.size == 0 or not np.isfinite(audio).all():
            raise RuntimeError(f"Invalid audio for {voice}")
        peak = float(np.abs(audio).max())
        if not 0 < peak < 1:
            raise RuntimeError(f"Silent or clipping audio for {voice}: {peak}")
        filename = f"{voice}.wav"
        sf.write(OUTPUT / filename, audio, rate, subtype="PCM_16")
        result = {"voice": voice, "language": language, "file": filename,
                  "seconds": len(audio) / rate, "sample_rate": rate,
                  "peak": peak, "generation_seconds": time.perf_counter() - started}
        metadata["samples"].append(result)
        print(json.dumps(result), flush=True)
        cards.append(f'<section><h2>{label} <small>{voice}</small></h2>'
                     f'<audio controls preload="metadata" src="{filename}"></audio>'
                     f'<p>{language} · {result["seconds"]:.1f} seconds · speed 1.0</p></section>')
    (OUTPUT / "results.json").write_text(json.dumps(metadata, indent=2) + "\n")
    (OUTPUT / "installed-requirements.txt").write_text("\n".join(sorted(
        f'{d.metadata["Name"]}=={d.version}' for d in importlib.metadata.distributions()
    )) + "\n")
    (OUTPUT / "index.html").write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>Kokoro voice auditions</title><style>'
        'body{font:18px/1.6 system-ui;max-width:760px;margin:48px auto;padding:0 24px;'
        'background:#101820;color:#eef4f6}section{padding:18px 24px;margin:20px 0;'
        'border:1px solid #536b75;border-radius:14px}small{font-size:14px;color:#abbfc7}'
        'audio{width:100%}blockquote{margin:24px 0;color:#bed3db}</style>'
        '<h1>Choose the demo voice</h1><p>Free local Kokoro-82M · AI-generated narration. '
        'Identical text and speed; Emma uses British English. No API service.</p>'
        f'<blockquote>{escape(text)}</blockquote>' + ''.join(cards) +
        '<p>Original video preserved. These are voice auditions, not a revised video.</p></html>\n'
    )


if __name__ == "__main__":
    main()
