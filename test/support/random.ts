// Random input for tests. The same seed always gives the same input, so a failure can be repeated and a normal run never changes.
import { errorMessage } from '../../src/values.ts';

export class Random {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  // From 0 up to, but not including, 1 (mulberry32).
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  }
  // A whole number from `least` to `most`, both included.
  between(least: number, most: number): number {
    return least + Math.floor(this.next() * (most - least + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[this.between(0, items.length - 1)];
  }
}

// Runs a check with many different inputs. To look further than a normal run does: FUZZ_SECONDS=20 npm test. That is the time for every check,
// because some try a thousand inputs in a moment, and others write files for each one. FUZZ_ROUNDS=100000 is the number of inputs instead.
// A failure names its seed. FUZZ_SEED=<that number> FUZZ_ROUNDS=1 repeats exactly that one.
export async function fuzz(check: (random: Random) => unknown, rounds = 200): Promise<void> {
  const first = Number(process.env.FUZZ_SEED) || 1;
  const count = Number(process.env.FUZZ_ROUNDS) || rounds;
  const time = Number(process.env.FUZZ_SECONDS) * 1000 || 0;
  const start = Date.now();
  for (let seed = first; time ? Date.now() - start < time : seed < first + count; seed++) {
    try {
      await check(new Random(seed));
    } catch (cause) {
      throw new Error(`Failed with FUZZ_SEED=${seed}: ${errorMessage(cause)}`, { cause });
    }
  }
}
