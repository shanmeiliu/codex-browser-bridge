# Local voice auditions and public listening page

Listen and share: https://shanmeiliu.github.io/codex-browser-bridge/

The static `site/` page compares Bella (`af_bella`), Heart (`af_heart`) and Emma
(`bf_emma`) reading the same demo introduction. Listeners send their preference
in chat; there is no voting backend, analytics script or third-party font.
The browser plays prerecorded WAV files, not a model running in the browser.

The original video is preserved locally. Only the listening page and three
short samples are published; the model, voice archive, virtual environment,
full recording and local metadata remain in ignored `artifacts/`.

## Generate samples locally

Use Python 3.12 in an isolated environment. The initial installation uses a
December 8, 2026 package cutoff to honor the fourteen-day release-age policy
on December 22, 2026. Release age alone does not establish dependency safety.

```bash
uv venv --python 3.12 --no-python-downloads artifacts/video-demo/kokoro-venv
uv pip install --python artifacts/video-demo/kokoro-venv/bin/python \
  --exclude-newer 2026-12-08 --only-binary :all: \
  kokoro-onnx==0.4.9 soundfile==0.13.1
```

Download `kokoro-v1.0.onnx` and `voices-v1.0.bin` from the runtime project's
[tagged model release](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0)
into `artifacts/video-demo/kokoro-model/`. Reuse complete existing files.
Expected lengths are 325,532,387 and 28,214,398 bytes respectively. The release
does not provide upstream digests for these assets; the generator records local
SHA-256 values for reproducibility, not independent authenticity verification.

```bash
artifacts/video-demo/kokoro-venv/bin/python scripts/generate-voice-samples.py
```

The generator reads the introduction from `docs/video-demo/scenes.json` and writes
WAV files, a local comparison page, `results.json` and installed package versions
under `artifacts/video-demo/voice-samples/`. It makes no model downloads and does
not replace the video. Settings: full-precision CPU, four intra-op threads, one
inter-op thread, speed 1.0, 24 kHz mono PCM16. Bella/Heart use `en-us`; Emma uses
`en-gb`. Bundled espeak-ng phonemization can sound different from Misaki-based
Kokoro demos. Generation checks nonempty, finite audio and peak amplitude.

The original auditions last 13.099, 12.949 and 11.584 seconds respectively.
Listening quality is subjective; no equivalence to ChatGPT voices is claimed.
Model weights are [Apache-2.0](https://huggingface.co/hexgrad/Kokoro-82M);
the [kokoro-onnx runtime](https://github.com/thewh1teagle/kokoro-onnx) is MIT.

## Publishing

The `Publish voice samples` workflow deploys only `site/`, on changes to that
folder or its workflow on `main`, or through manual workflow dispatch. GitHub
Pages uses the Actions publishing source. Action references are commit-pinned.
No npm installation or model execution is needed for deployment.

To publish new auditions, copy only the reviewed WAV files into `site/`, update
the page text and timings as needed, validate playback, then commit and push
with authorization. The source generator does not automatically overwrite the
public page. Existing local recording work remains separate.

Validation before the initial publication: `npm run check` and all 41 existing
JavaScript tests passed. Disposable Chromium loaded and played all three WAVs,
reported their expected durations without page errors, and rendered the page
at 375 px without horizontal overflow. The mobile screenshot was reviewed.
