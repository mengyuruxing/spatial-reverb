"""Create the local, synthetic stereo fixture used by the browser audio regression."""
from pathlib import Path
import argparse
import wave

import numpy as np


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    rate = 24000
    t = np.arange(rate * 45) / rate
    samples = np.column_stack([np.sin(2 * np.pi * 220 * t), np.sin(2 * np.pi * 660 * t)])
    samples = np.round(samples * 0.12 * 32767).astype('<i2')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(args.output), 'wb') as output:
        output.setnchannels(2)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(samples.tobytes())
    print(args.output)


if __name__ == '__main__':
    main()
