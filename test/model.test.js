// Randomized differential test: polyfill vs. a naive array-of-booleans model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BitSet } from '../polyfill/bitset.js';

// Small deterministic PRNG so failures reproduce.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const toModel = (bs) => Array.from({ length: bs.length }, (_, k) => bs.has(k));
const randomSet = (r, bits) => {
  const bs = new BitSet(bits);
  for (let k = 0; k < bs.length; k++) if (r() < 0.4) bs.add(k);
  return bs;
};

test('random operations agree with the naive model', () => {
  const r = rng(12345);
  const int = (n) => Math.floor(r() * n);
  for (let iter = 0; iter < 3000; iter++) {
    const a = randomSet(r, int(70));
    const b = randomSet(r, int(70));
    const m = toModel(a);
    const mb = toModel(b);
    const len = m.length;
    const s = int(len + 10);
    const e = int(len + 10);
    const lo = Math.min(s, len), hi = Math.min(e, len);
    const bAt = (k) => k < mb.length && mb[k];
    const op = int(12);
    let expected;
    switch (op) {
      case 0: a.fill(s, e); expected = m.map((v, k) => v || (k >= lo && k < hi)); break;
      case 1: a.clearRange(s, e); expected = m.map((v, k) => v && !(k >= lo && k < hi)); break;
      case 2: a.toggleRange(s, e); expected = m.map((v, k) => (k >= lo && k < hi) ? !v : v); break;
      case 3: {
        const n = int(80);
        a.shiftLeft(n); expected = m.map((_, k) => k - n >= 0 && m[k - n]); break;
      }
      case 4: {
        const n = int(80);
        a.shiftRight(n); expected = m.map((_, k) => k + n < len && m[k + n]); break;
      }
      case 5: a.and(b); expected = m.map((v, k) => v && bAt(k)); break;
      case 6: a.andNot(b); expected = m.map((v, k) => v && !bAt(k)); break;
      case 7: {
        // xor/or may need growth; skip cases a fixed set can't hold
        if (mb.lastIndexOf(true) >= len) { assert.throws(() => a.xor(b), RangeError); expected = m; break; }
        a.xor(b); expected = m.map((v, k) => v !== bAt(k)); break;
      }
      case 8: {
        const c = a.count(s, e);
        assert.equal(c, m.slice(lo, Math.max(lo, hi)).filter(Boolean).length);
        expected = m; break;
      }
      case 9: {
        const from = int(len + 5);
        const ns = m.findIndex((v, k) => k >= from && v);
        const nc = m.findIndex((v, k) => k >= from && !v);
        assert.equal(a.nextSetBit(from), ns);
        assert.equal(a.nextClearBit(from), nc);
        const f = Math.min(from, len - 1);
        let ps = -1, pc = -1;
        for (let k = f; k >= 0; k--) { if (ps < 0 && m[k]) ps = k; if (pc < 0 && !m[k]) pc = k; }
        assert.equal(a.previousSetBit(from), ps);
        assert.equal(a.previousClearBit(from), pc);
        expected = m; break;
      }
      case 10: {
        const sl = a.slice(s, e);
        const want = m.slice(lo, Math.max(lo, hi));
        assert.deepEqual(toModel(sl).slice(0, want.length), want);
        assert.equal(sl.size, want.filter(Boolean).length);
        expected = m; break;
      }
      case 11: {
        const u = a.union(b), i = a.intersection(b), d = a.difference(b), x = a.symmetricDifference(b);
        const n = Math.max(len, mb.length);
        const at = (k) => k < len && m[k];
        for (let k = 0; k < n; k++) {
          assert.equal(u.has(k), at(k) || bAt(k));
          assert.equal(i.has(k), at(k) && bAt(k));
          assert.equal(d.has(k), at(k) && !bAt(k));
          assert.equal(x.has(k), at(k) !== bAt(k));
        }
        assert.equal(a.isSubsetOf(b), m.every((v, k) => !v || bAt(k)));
        assert.equal(a.isDisjointFrom(b), m.every((v, k) => !(v && bAt(k))));
        expected = m; break;
      }
    }
    assert.deepEqual(toModel(a), expected, `iteration ${iter}, op ${op}`);
    assert.equal(a.size, expected.filter(Boolean).length);
    assert.deepEqual([...a], expected.flatMap((v, k) => (v ? [k] : [])));
  }
});

test('unaligned views agree with an aligned copy', () => {
  const r = rng(99);
  for (let iter = 0; iter < 500; iter++) {
    const ab = new ArrayBuffer(16);
    const u8 = new Uint8Array(ab);
    for (let i = 0; i < 16; i++) u8[i] = Math.floor(r() * 256);
    const off = Math.floor(r() * 8);
    const len = Math.floor(r() * (16 - off));
    const view = new BitSet(ab, off, len);
    const copy = new BitSet(len * 8);
    new Uint8Array(copy.buffer).set(u8.subarray(off, off + len));
    assert.ok(view.equals(copy));
    assert.equal(view.size, copy.size);
    view.not(); copy.not();
    assert.deepEqual([...view], [...copy]);
  }
});
