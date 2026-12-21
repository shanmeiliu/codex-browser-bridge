# Colab GPU environment check

Checked on 2026-12-21 at approximately 03:25 UTC through the installed Node
bridge and an explicitly shared Colab notebook. The free T4 runtime was
selected in the notebook UI. Availability is account/session-specific; this
allocation does not guarantee future GPU access or session duration.

## Observed environment

| Item                               | Observed result                                     |
| ---------------------------------- | --------------------------------------------------- |
| Platform                           | Linux 6.6.159+, x86_64, glibc 2.39                  |
| GPU                                | NVIDIA Tesla T4                                     |
| GPU memory                         | 15,360 MiB total; 0 MiB used at inspection          |
| NVIDIA driver                      | 580.82.07                                           |
| Driver-reported CUDA compatibility | 13.0                                                |
| CUDA toolkit compiler              | `nvcc` 13.0.88, CUDA compilation tools release 13.0 |
| Host RAM (`free -h`)               | 12 GiB total; about 11 GiB available                |
| Swap                               | 0 B                                                 |
| Disk at `/content` (`df -h`)       | 113G size/available, 86M used, as displayed         |
| `rustc`                            | Not found on PATH                                   |
| `cargo`                            | Not found on PATH                                   |

`nvidia-smi`, `nvcc --version`, `free -h` and `df -h /content` all returned exit
status 0. The cell checked `shutil.which` before attempting Rust commands;
no Rust installation was performed. The GPU reported no running processes
and 0% utilization. This was environment inspection, not an inference benchmark.

## Reproducible inspection cell

```python
import platform
import shutil
import subprocess

print(platform.platform())
for command in [
    ["nvidia-smi"],
    ["nvcc", "--version"],
    ["rustc", "--version"],
    ["cargo", "--version"],
    ["free", "-h"],
    ["df", "-h", "/content"],
]:
    print("\n$", " ".join(command))
    if shutil.which(command[0]) is None:
        print("Not installed; setup is required before the Rust/CUDA build.")
        continue
    result = subprocess.run(command, text=True, capture_output=True, timeout=30)
    print(result.stdout)
    if result.stderr:
        print(result.stderr)
    print("exit:", result.returncode)
```

## Bridge verification

An earlier attempt expired awaiting edit approval and made no change. On retry,
the user approved the exact 616-character source replacement. The bridge
returned `verified: true` after model readback. A new page read confirmed the
source; a separately approved Run cell click executed it. A fresh read showed
execution count 2, successful completion and the command outputs above.

The prior harmless print check also passed. This demonstrates editing,
model verification, separate execution approval and output inspection on this
Colab notebook. It is not an automated test against a signed-in profile;
disposable-browser regression tests remain separate. Notebook/account IDs
and shared-tab grants are omitted from this record.

## WeightForge readiness

The GPU and CUDA compiler are present. A native Rust/Candle run still needs:

1. A pinned Rust toolchain in this disposable runtime.
2. A reviewed source snapshot and small reference corpus; cloning a remote
   branch may omit uncommitted WeightForge work and ignored reference files.
3. An isolated Candle 0.11.0 CUDA probe preserving the CPU path, F32 precision,
   tokenizer behavior, pooling, normalization and existing tolerances.
4. An actual build to establish CUDA 13/T4 compatibility. Neither compiler
   presence nor driver visibility proves that Candle's dependencies will build.
5. Explicit authorization before downloading/transferring large model weights.
   Then run reference correctness checks before comparable CPU/CUDA timings.

No WeightForge files, model weights or reference vectors were transferred.
No model was downloaded, no software installed in Colab, and no Candle build
or inference benchmark ran. No public service, tunnel or remote shell was
opened. The next work belongs in WeightForge; the browser bridge has completed
this environment-inspection flow. Free runtimes are ephemeral and can disconnect
while inactive; stop the session when it is no longer needed.
