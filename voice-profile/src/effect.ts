type Filter = (sample: number) => number;

/** Each call gets independent filter history. Live playback must keep it across packets. */
export function createVoiceEffect(rate: number): Filter {
  const removeRumble = crossover(rate, 65, true);
  const warmth = lowShelf(rate, 170, 3.5);
  const clarity = peak(rate, 450, 1.1, -1.5);
  const softenMids = soften(rate, 2.2, 8, 130);
  const softenHighs = soften(rate, 2, 5, 110);
  const upper = split(rate, 5500, softenMids, softenHighs);
  // Matching crossover phase keeps the bass and the compressed bands in sync.
  const alignBass = split(rate, 5500, (x) => x, (x) => x);
  const blend = split(rate, 1900, alignBass, upper);
  const power = envelope(rate, 12, 180);
  const pitch = raiseHalfSemitone(rate);
  const gain = speechGain(rate);

  return (sample) => {
    const equalized = clarity(warmth(removeRumble(sample * gain(sample))));
    const saturated = Math.tanh(blend(equalized) * 1.6) / 1.6;
    const over = 10 * Math.log10(power(saturated ** 2) + 1e-10) + 22;
    const compression = 10 ** (-Math.max(0, over) * (1 - 1 / 1.8) / 20);

    const output = saturated * compression * 1.9;
    const peak = Math.abs(output);

    if (peak <= 0.8) return pitch(output);

    return pitch(Math.sign(output) * (0.8 + 0.17 * Math.tanh((peak - 0.8) / 0.17)));
  };
}

/** Approximate the recording's active RMS slowly. Silence never drives the gain up. */
function speechGain(rate: number): Filter {
  const weight = 1 - Math.exp(-1 / (0.8 * rate));
  let meanSquare = 0.03 ** 2;

  return (x) => {
    if (Math.abs(x) > 40 / 32768) meanSquare += weight * (x * x - meanSquare);

    return Math.max(0.7, Math.min(4.5, 0.085 / Math.sqrt(meanSquare)));
  };
}

function biquad(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Filter {
  let first = 0;
  let second = 0;

  return (x) => {
    const y = (b0 * x + first) / a0;
    first = b1 * x - a1 * y + second;
    second = b2 * x - a2 * y;

    return y;
  };
}

function crossover(rate: number, frequency: number, high: boolean): Filter {
  const angle = 2 * Math.PI * frequency / rate;
  const cosine = Math.cos(angle);
  const alpha = Math.sin(angle) / Math.SQRT2;
  const b = (1 + (high ? cosine : -cosine)) / 2;

  return biquad(b, high ? -2 * b : 2 * b, b, 1 + alpha, -2 * cosine, 1 - alpha);
}

function lowShelf(rate: number, frequency: number, db: number): Filter {
  const angle = 2 * Math.PI * frequency / rate;
  const gain = 10 ** (db / 40);
  const c = Math.cos(angle);
  const s = Math.sqrt(2 * gain) * Math.sin(angle);
  const plus = gain + 1;
  const minus = gain - 1;

  return biquad(
    gain * (plus - minus * c + s),
    2 * gain * (minus - plus * c),
    gain * (plus - minus * c - s),
    plus + minus * c + s,
    -2 * (minus + plus * c),
    plus + minus * c - s,
  );
}

function peak(rate: number, frequency: number, q: number, db: number): Filter {
  const angle = 2 * Math.PI * frequency / rate;
  const gain = 10 ** (db / 40);
  const alpha = Math.sin(angle) / (2 * q);
  const center = -2 * Math.cos(angle);

  return biquad(1 + alpha * gain, center, 1 - alpha * gain, 1 + alpha / gain, center, 1 - alpha / gain);
}

/** Fourth-order Linkwitz–Riley crossover. Both bands always reach the speaker. */
function split(rate: number, frequency: number, low: Filter, high: Filter): Filter {
  const low1 = crossover(rate, frequency, false);
  const low2 = crossover(rate, frequency, false);
  const high1 = crossover(rate, frequency, true);
  const high2 = crossover(rate, frequency, true);

  return (x) => low(low2(low1(x))) + high(high2(high1(x)));
}

function envelope(rate: number, attackMs: number, releaseMs: number): Filter {
  const attack = 1 - Math.exp(-1000 / (attackMs * rate));
  const release = 1 - Math.exp(-1000 / (releaseMs * rate));
  let value = 0;

  return (x) => {
    value += (x - value) * (x > value ? attack : release);

    return value;
  };
}

function soften(rate: number, ratio: number, attackMs: number, releaseMs: number): Filter {
  const power = envelope(rate, attackMs, releaseMs);
  const reduction = envelope(rate, 12, 60);
  const thresholdDb = -35;
  const kneeDb = 10;
  const maxCutDb = 9;

  return (x) => {
    const over = 10 * Math.log10(power(x * x) + 1e-12) - thresholdDb;
    const soft = Math.max(0, over + kneeDb / 2) ** 2 / (2 * kneeDb);
    const excess = over > kneeDb / 2 ? over : soft;
    const cut = reduction(Math.min(maxCutDb, excess * (1 - 1 / ratio)));

    return x * 10 ** (-cut / 20);
  };
}

/**
 * Read 2.93% faster. Crossfade back one matching period before catching up with
 * the writer, keeping exactly one sample out per sample in, even on long replies.
 */
function raiseHalfSemitone(rate: number): Filter {
  const speed = 2 ** (0.5 / 12);
  const overlap = Math.round(rate * 0.01);
  const minPeriod = Math.round(rate / 400);
  const maxPeriod = Math.round(rate / 80);
  const size = 2 ** Math.ceil(Math.log2(4 * maxPeriod));
  const buffer = new Float32Array(size);
  const mask = size - 1;
  let written = 0;
  let position = -overlap - maxPeriod;
  let jump = 0;
  let fade = 0;

  function match(start: number): number {
    let best = Infinity;
    let period = maxPeriod;

    for (let lag = maxPeriod; lag >= minPeriod; lag--) {
      let difference = 0;

      for (let i = 0; i < overlap; i += 4) {
        difference += (buffer[(start + i) & mask] - buffer[(start + i - lag) & mask]) ** 2;
        if (difference >= best) break;
      }

      if (difference < best) {
        best = difference;
        period = lag;
      }
    }

    return period;
  }

  function read(position: number): number {
    const index = Math.floor(position);
    const left = buffer[index & mask];

    return left + (buffer[(index + 1) & mask] - left) * (position - index);
  }

  return (x) => {
    buffer[written++ & mask] = x;

    if (!fade && written - position <= overlap + 2) {
      jump = match(Math.floor(position));
      fade = overlap;
    }

    let y = read(position);

    if (fade) {
      const mix = (1 + Math.cos(Math.PI * fade / overlap)) / 2;
      y += (read(position - jump) - y) * mix;

      if (--fade === 0) position -= jump;
    }

    position += speed;

    return y;
  };
}
