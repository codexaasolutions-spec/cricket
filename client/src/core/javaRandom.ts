/**
 * Bit-exact port of java.util.Random (48-bit LCG). Used so DemoMatch.play(seed) and the SIX spark
 * burst produce exactly the same sequence as the Android app.
 */
const MULT = 0x5deece66dn;
const ADD = 0xbn;
const MASK = (1n << 48n) - 1n;

export class JavaRandom {
  private seed: bigint;

  constructor(seed: number | bigint) {
    this.seed = (BigInt.asIntN(64, BigInt(seed)) ^ MULT) & MASK;
  }

  private next(bits: number): number {
    this.seed = (this.seed * MULT + ADD) & MASK;
    return Number(BigInt.asIntN(32, this.seed >> BigInt(48 - bits)));
  }

  nextInt(bound?: number): number {
    if (bound === undefined) return this.next(32);
    if (bound <= 0) throw new Error('bound must be positive');
    if ((bound & -bound) === bound) return Number((BigInt(bound) * BigInt(this.next(31))) >> 31n);
    let bits: number;
    let val: number;
    do {
      bits = this.next(31);
      val = bits % bound;
    } while (bits - val + (bound - 1) > 0x7fffffff);
    return val;
  }

  nextBoolean(): boolean {
    return this.next(1) !== 0;
  }

  nextFloat(): number {
    return this.next(24) / (1 << 24);
  }

  /** java.util.Collections.shuffle(list, rnd) — what Kotlin's shuffled(java.util.Random) uses. */
  shuffled<T>(list: readonly T[]): T[] {
    const a = [...list];
    for (let i = a.length; i > 1; i--) {
      const j = this.nextInt(i);
      const t = a[i - 1];
      a[i - 1] = a[j];
      a[j] = t;
    }
    return a;
  }
}
