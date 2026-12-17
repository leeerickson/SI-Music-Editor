"""Turns the Beat This! beat tracker (CPJKU, MIT licence) into ONNX files the app runs offline.

Run by .github/workflows/model.yml on a GitHub runner, which can download the checkpoints.
Writes, into the folder given as the first argument:
  beat_this_<name>.onnx   model: input "spect" [1, 1500, 128] log-mel frames, outputs "beat", "downbeat" [1, 1500] logits
  ref.wav                 a 22050 Hz test song made here (no copyright)
  ref-mel.bin             float32 [frames, 128] log-mel of ref.wav as Beat This! computes it
  ref-<name>-logits.bin   float32 [2, frames] beat and downbeat logits from PyTorch
  ref.json                shapes, the beats/downbeats PyTorch finds, and ONNX-vs-PyTorch differences
The app's own mel code and ONNX runner are tested against these (test/model-test.js).
"""
import json
import os
import sys

import numpy as np
import soundfile as sf
import torch

from beat_this.inference import Audio2Beats, load_model, split_piece
from beat_this.preprocessing import LogMelSpect

OUT = sys.argv[1] if len(sys.argv) > 1 else "model-out"
NAMES = sys.argv[2].split(",") if len(sys.argv) > 2 else ["final0", "small0"]
os.makedirs(OUT, exist_ok=True)
SR = 22050
CHUNK = 1500


def make_ref_song(seconds=40.0, bpm=124.0, seed=7):
    """Drums, bass and chords; 2 bars of chords alone, then the band. Downbeats every 4 beats from t=0.5 s."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    y = np.zeros(n)
    t0, beat = 0.5, 60.0 / bpm
    chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]  # Am F C G
    def tone(f, dur, amp, kind="sine"):
        tt = np.arange(int(dur * SR)) / SR
        env = np.exp(-tt * 3.0)
        if kind == "saw":
            w = 2 * ((tt * f) % 1) - 1
        else:
            w = np.sin(2 * np.pi * f * tt)
        return amp * env * w
    def add(at, sig):
        i = int(at * SR)
        if i >= n:
            return
        j = min(n, i + len(sig))
        y[i:j] += sig[: j - i]
    nbeats = int((seconds - t0) / beat)
    for b in range(nbeats):
        at = t0 + b * beat
        bar, pos = divmod(b, 4)
        if pos == 0:
            for m in chords[bar % 4]:
                add(at, tone(440 * 2 ** ((m - 69) / 12), beat * 4, 0.08, "saw"))
        if bar < 2:
            continue
        if pos in (0, 2):  # kick
            tt = np.arange(int(0.25 * SR)) / SR
            add(at, 0.9 * np.sin(2 * np.pi * (50 + 120 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 12))
        if pos in (1, 3):  # snare
            tt = np.arange(int(0.18 * SR)) / SR
            add(at, 0.35 * rng.standard_normal(len(tt)) * np.exp(-tt * 22))
        for h in (0, 0.5):  # hats
            tt = np.arange(int(0.05 * SR)) / SR
            hat = rng.standard_normal(len(tt))
            hat = np.diff(hat, prepend=0) * np.exp(-tt * 80)
            add(at + h * beat, 0.12 * hat)
        root = chords[bar % 4][0] - 24
        add(at, tone(440 * 2 ** ((root - 69) / 12), beat * 0.9, 0.3))
    y /= np.max(np.abs(y)) * 1.12
    return y.astype(np.float32)


def run_chunks(fn, spect):
    """Beat This! inference split (border 6, keep_first) with every chunk padded to CHUNK frames."""
    chunks, starts = split_piece(spect, CHUNK, border_size=6, avoid_short_end=True)
    n = spect.shape[0]
    beat = torch.full((n,), -1000.0)
    down = torch.full((n,), -1000.0)
    for start, ch in reversed(list(zip(starts, chunks))):
        L = ch.shape[0]
        if L < CHUNK:
            ch = torch.nn.functional.pad(ch, (0, 0, 0, CHUNK - L))
        b, d = fn(ch.unsqueeze(0))
        b, d = b[0, :L], d[0, :L]
        s, e = start + 6, start + L - 6
        beat[s:e] = b[6 : L - 6][: max(0, min(e, n) - s)]
        down[s:e] = d[6 : L - 6][: max(0, min(e, n) - s)]
    return beat, down


class Wrap(torch.nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, spect):
        o = self.m(spect)
        return o["beat"], o["downbeat"]


y = make_ref_song()
sf.write(os.path.join(OUT, "ref.wav"), y, SR, subtype="FLOAT")
mel = LogMelSpect()(torch.tensor(y))
mel.numpy().astype(np.float32).tofile(os.path.join(OUT, "ref-mel.bin"))
ref = {"sr": SR, "frames": int(mel.shape[0]), "bins": 128, "fps": 50, "models": {}}

import onnxruntime as ort

for name in NAMES:
    model = load_model(name, "cpu").eval()
    wrap = Wrap(model).eval()
    path = os.path.join(OUT, f"beat_this_{name}.onnx")
    with torch.inference_mode():
        torch.onnx.export(
            wrap, torch.zeros(1, CHUNK, 128), path,
            input_names=["spect"], output_names=["beat", "downbeat"],
            opset_version=17, do_constant_folding=True, dynamo=False,
        )
    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    def torch_fn(x):
        with torch.inference_mode():
            return wrap(x)
    def onnx_fn(x):
        b, d = sess.run(None, {"spect": x.numpy().astype(np.float32)})
        return torch.tensor(b), torch.tensor(d)
    tb, td = run_chunks(torch_fn, mel)
    ob, od = run_chunks(onnx_fn, mel)
    np.stack([tb.numpy(), td.numpy()]).astype(np.float32).tofile(os.path.join(OUT, f"ref-{name}-logits.bin"))
    a2b = Audio2Beats(checkpoint_path=name, device="cpu")
    beats, downs = a2b(y, SR)
    ref["models"][name] = {
        "file": os.path.basename(path),
        "bytes": os.path.getsize(path),
        "maxdiff_beat": float((tb - ob).abs().max()),
        "maxdiff_downbeat": float((td - od).abs().max()),
        "beats": [round(float(x), 3) for x in beats],
        "downbeats": [round(float(x), 3) for x in downs],
    }
    print(name, json.dumps({k: v for k, v in ref["models"][name].items() if k not in ("beats", "downbeats")}))
    print("  beats", len(beats), "downbeats", len(downs), "first", ref["models"][name]["beats"][:6])

with open(os.path.join(OUT, "ref.json"), "w") as f:
    json.dump(ref, f, indent=1)
