"""Deterministic original ambience for tunnel drips and a bedroom window bed."""
from pathlib import Path
import wave

import numpy as np

RATE = 24000
OUT = Path(__file__).resolve().parents[1] / 'assets' / 'audio-raw'


def write(name, samples):
    samples = np.asarray(samples, dtype=np.float64)
    samples *= 0.5 / max(np.max(np.abs(samples)), 1e-9)
    # Short edge fades are audible-event hygiene, not a claim of seamless natural recording.
    edge = min(480, len(samples) // 2)
    samples[:edge] *= np.linspace(0, 1, edge)
    samples[-edge:] *= np.linspace(1, 0, edge)
    with wave.open(str(OUT / name), 'wb') as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(np.round(samples * 32767).astype('<i2').tobytes())


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, seed, count in [('tunnel-drip.wav', 593650, 5), ('drip-alt.wav', 159172, 6)]:
        rng = np.random.default_rng(seed)
        duration = 12.0
        t = np.arange(int(RATE * duration)) / RATE
        signal = np.zeros_like(t)
        for time in np.sort(rng.uniform(0.3, duration - 0.3, count)):
            local = t - time
            active = local >= 0
            tau = np.maximum(local, 0)
            pitch = rng.uniform(1250, 2300)
            drop = (np.sin(2 * np.pi * pitch * tau + 28 * np.exp(-tau * 90))
                    * np.exp(-tau * 90) * active)
            drop += 0.15 * np.sin(2 * np.pi * pitch * 2.01 * tau) * np.exp(-tau * 170) * active
            drop *= 1 - np.exp(-tau * 2500)
            signal += drop * rng.uniform(0.5, 1.0)
        write(name, signal)
    duration = 14.0
    rng = np.random.default_rng(398741)
    n = int(RATE * duration)
    noise = rng.standard_normal(n)
    smooth = np.convolve(noise, np.ones(180) / 180, mode='same')
    t = np.arange(n) / RATE
    envelope = 0.45 + 0.13 * np.sin(2 * np.pi * t / duration) + 0.08 * np.sin(2 * np.pi * t / duration * 3)
    distant = 0.008 * np.sin(2 * np.pi * 73 * t) * envelope
    window = smooth * envelope + distant
    write('street.wav', window)
    print('Wrote tunnel-drip.wav, drip-alt.wav, street.wav (original deterministic synthesis)')


if __name__ == '__main__':
    main()
