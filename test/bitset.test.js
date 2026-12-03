import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BitSet } from '../polyfill/bitset.js';

const members = (bs) => [...bs];
const bytes = (bs) => [...new Uint8Array(bs.buffer, bs.byteOffset, bs.byteLength)];

/** Simulates an Immutable ArrayBuffer on hosts that don't have one yet. */
function immutableBuffer(fill) {
  const ab = new ArrayBuffer(fill.length);
  new Uint8Array(ab).set(fill);
  if (typeof ab.transferToImmutable === 'function') return ab.transferToImmutable();
  Object.defineProperty(ab, 'immutable', { value: true });
  return ab;
}

describe('constructor', () => {
  test('owned, fixed: capacity rounds up to whole bytes', () => {
    const bs = new BitSet(10);
    assert.equal(bs.length, 16);
    assert.equal(bs.byteLength, 2);
    assert.equal(bs.byteOffset, 0);
    assert.equal(bs.buffer.resizable, false);
    assert.equal(bs.size, 0);
  });

  test('default length is 0', () => {
    assert.equal(new BitSet().length, 0);
  });

  test('owned, growable', () => {
    const bs = new BitSet(8, { maxLength: 64 });
    assert.equal(bs.buffer.resizable, true);
    assert.equal(bs.buffer.maxByteLength, 8);
    assert.equal(bs.length, 8);
  });

  test('requires new', () => {
    assert.throws(() => BitSet(8), TypeError);
  });

  test('BitSet.length is 0', () => {
    assert.equal(BitSet.length, 0);
  });

  test('no coercion of length', () => {
    assert.throws(() => new BitSet('8'), TypeError);
    assert.throws(() => new BitSet(1.5), TypeError);
    assert.throws(() => new BitSet(NaN), TypeError);
    assert.throws(() => new BitSet(Infinity), TypeError);
    assert.throws(() => new BitSet(-1), RangeError);
    assert.throws(() => new BitSet(new Uint8Array(4)), TypeError);
  });

  test('options validation', () => {
    assert.throws(() => new BitSet(8, 64), TypeError);
    assert.throws(() => new BitSet(64, { maxLength: 8 }), RangeError);
    assert.throws(() => new BitSet(8, { maxLength: '64' }), TypeError);
    assert.equal(new BitSet(8, {}).buffer.resizable, false);
  });

  test('view over a fixed buffer', () => {
    const ab = new ArrayBuffer(8);
    const bs = new BitSet(ab, 2, 3);
    assert.equal(bs.buffer, ab);
    assert.equal(bs.byteOffset, 2);
    assert.equal(bs.byteLength, 3);
    assert.equal(bs.length, 24);
    assert.equal(new BitSet(ab, 3).byteLength, 5);
  });

  test('view bounds', () => {
    const ab = new ArrayBuffer(4);
    assert.throws(() => new BitSet(ab, 5), RangeError);
    assert.throws(() => new BitSet(ab, 2, 3), RangeError);
    assert.throws(() => new BitSet(ab, '1'), TypeError);
    assert.doesNotThrow(() => new BitSet(ab, 4));
  });

  test('view over a detached buffer throws', () => {
    const ab = new ArrayBuffer(4);
    ab.transfer();
    assert.throws(() => new BitSet(ab), TypeError);
  });

  test('view over SharedArrayBuffer', () => {
    const sab = new SharedArrayBuffer(2);
    const bs = new BitSet(sab);
    bs.add(9);
    assert.equal(new Uint8Array(sab)[1], 2);
  });

  test('subclassing uses NewTarget for the prototype', () => {
    class Sub extends BitSet {}
    const s = new Sub(8);
    assert.ok(s instanceof Sub);
    s.add(1);
    assert.equal(Object.getPrototypeOf(s.union(new BitSet(8))), BitSet.prototype);
  });
});

describe('bit layout', () => {
  test('LSB-0 within each byte', () => {
    const bs = new BitSet(16);
    bs.add(0).add(3).add(8).add(15);
    assert.deepEqual(bytes(bs), [0b00001001, 0b10000001]);
  });

  test('respects byteOffset and leaves other bytes alone', () => {
    const ab = new ArrayBuffer(4);
    const u8 = new Uint8Array(ab);
    u8.fill(0xaa);
    const bs = new BitSet(ab, 1, 2);
    bs.clear();
    assert.deepEqual([...u8], [0xaa, 0, 0, 0xaa]);
  });
});

describe('element operations', () => {
  test('has / add / delete', () => {
    const bs = new BitSet(16);
    assert.equal(bs.add(5), bs);
    assert.equal(bs.has(5), true);
    assert.equal(bs.has(4), false);
    assert.equal(bs.delete(5), true);
    assert.equal(bs.delete(5), false);
    assert.equal(bs.has(5), false);
  });

  test('has/delete never throw on arbitrary values', () => {
    const bs = new BitSet(8).add(1);
    for (const v of ['1', 1.5, -1, NaN, null, undefined, {}, 1n, Symbol(), 100]) {
      assert.equal(bs.has(v), false);
      assert.equal(bs.delete(v), false);
    }
    assert.equal(bs.has(-0), false);
    bs.add(0);
    assert.equal(bs.has(-0), true);
  });

  test('add validates without coercion', () => {
    const bs = new BitSet(8);
    assert.throws(() => bs.add('1'), TypeError);
    assert.throws(() => bs.add(1.5), TypeError);
    assert.throws(() => bs.add(), TypeError);
    assert.throws(() => bs.add(-1), RangeError);
    assert.throws(() => bs.add(2 ** 53), RangeError);
  });

  test('add past capacity on a fixed set throws RangeError', () => {
    const bs = new BitSet(8);
    assert.throws(() => bs.add(8), RangeError);
  });

  test('toggle', () => {
    const bs = new BitSet(8);
    assert.equal(bs.toggle(3), true);
    assert.equal(bs.toggle(3), false);
    assert.throws(() => bs.toggle(8), RangeError);
  });

  test('clear empties the set', () => {
    const bs = new BitSet(16).fill();
    assert.equal(bs.clear(), undefined);
    assert.equal(bs.size, 0);
    assert.equal(bs.length, 16);
  });
});

describe('growth (resizable backing)', () => {
  test('add grows minimally', () => {
    const bs = new BitSet(0, { maxLength: 1024 });
    bs.add(20);
    assert.equal(bs.byteLength, 3);
    assert.equal(bs.buffer.byteLength, 3);
    assert.deepEqual(members(bs), [20]);
  });

  test('growth beyond maxLength throws and leaves buffer unchanged', () => {
    const bs = new BitSet(8, { maxLength: 16 });
    assert.throws(() => bs.add(16), RangeError);
    assert.equal(bs.byteLength, 1);
  });

  test('toggle of an absent bit grows', () => {
    const bs = new BitSet(0, { maxLength: 64 });
    assert.equal(bs.toggle(9), true);
    assert.equal(bs.length, 16);
  });

  test('fixed view over resizable buffer does not grow', () => {
    const ab = new ArrayBuffer(1, { maxByteLength: 8 });
    const bs = new BitSet(ab, 0, 1);
    assert.throws(() => bs.add(8), RangeError);
  });

  test('growth honors byteOffset', () => {
    const ab = new ArrayBuffer(2, { maxByteLength: 8 });
    const bs = new BitSet(ab, 2);
    assert.equal(bs.length, 0);
    bs.add(0);
    assert.equal(ab.byteLength, 3);
  });

  test('length-tracking follows external resize; shrink below fixed view → OOB', () => {
    const ab = new ArrayBuffer(4, { maxByteLength: 8 });
    const tracking = new BitSet(ab);
    const fixed = new BitSet(ab, 0, 4);
    ab.resize(8);
    assert.equal(tracking.length, 64);
    ab.resize(2);
    assert.equal(tracking.length, 16);
    assert.equal(fixed.length, 0);
    assert.equal(fixed.byteLength, 0);
    assert.throws(() => fixed.size, TypeError);
    assert.throws(() => fixed.has(0), TypeError);
  });

  test('growable SharedArrayBuffer', () => {
    const sab = new SharedArrayBuffer(1, { maxByteLength: 4 });
    const bs = new BitSet(sab);
    bs.add(17);
    assert.equal(sab.byteLength, 3);
  });

  test('or/xor grow to fit other\'s highest set bit, not its length', () => {
    const bs = new BitSet(8, { maxLength: 1024 });
    const other = new BitSet(128).add(12);
    bs.or(other);
    assert.equal(bs.length, 16);
    assert.deepEqual(members(bs), [12]);
    bs.xor(new BitSet(64).add(40));
    assert.equal(bs.length, 48);
  });

  test('or into a non-growable set that would lose bits throws, nothing written', () => {
    const bs = new BitSet(8).add(1);
    const other = new BitSet(16).add(0).add(9);
    assert.throws(() => bs.or(other), RangeError);
    assert.deepEqual(members(bs), [1]);
    // zero bits beyond capacity are fine
    assert.doesNotThrow(() => bs.or(new BitSet(64).add(2)));
  });

  test('and/andNot/not/delete never grow', () => {
    const bs = new BitSet(8, { maxLength: 64 }).add(1);
    bs.and(new BitSet(64).fill());
    bs.andNot(new BitSet(64));
    bs.not();
    bs.delete(40);
    assert.equal(bs.length, 8);
  });
});

describe('immutable backing', () => {
  const imm = () => new BitSet(immutableBuffer([0b101, 0x80]));

  test('reads work', () => {
    const bs = imm();
    assert.deepEqual(members(bs), [0, 2, 15]);
    assert.equal(bs.size, 3);
    assert.equal(bs.has(2), true);
    assert.equal(bs.count(0, 8), 2);
    assert.equal(bs.nextSetBit(3), 15);
    assert.equal(bs.isSubsetOf(new BitSet(16).fill()), true);
  });

  test('every mutator throws TypeError, including no-ops', () => {
    const bs = imm();
    const all = new BitSet(16).fill();
    const cases = [
      () => bs.add(0), // already present
      () => bs.add(1),
      () => bs.delete(1), // absent
      () => bs.delete('x'),
      () => bs.toggle(0),
      () => bs.clear(),
      () => bs.fill(0, 0), // empty range
      () => bs.clearRange(),
      () => bs.toggleRange(),
      () => bs.and(all), // no change
      () => bs.or(new BitSet(0)),
      () => bs.xor(new BitSet(0)),
      () => bs.andNot(new BitSet(0)),
      () => bs.not(),
      () => bs.shiftLeft(0),
      () => bs.shiftRight(0),
    ];
    for (const fn of cases) assert.throws(fn, TypeError, fn.toString());
    assert.deepEqual(members(bs), [0, 2, 15]);
  });

  test('immutability is checked before argument validation', () => {
    assert.throws(() => imm().add('nope'), TypeError);
    assert.throws(() => imm().add(-1), TypeError);
  });

  test('copying ops return mutable fixed-length results', () => {
    const r = imm().union(new BitSet(8).add(1));
    assert.notEqual(r.buffer.immutable, true);
    assert.equal(r.buffer.resizable, false);
    r.add(3);
    assert.deepEqual(members(r), [0, 1, 2, 3, 15]);
    assert.deepEqual(members(imm().slice(0, 8)), [0, 2]);
  });

  test('can be used as the other operand', () => {
    const bs = new BitSet(16).or(imm());
    assert.deepEqual(members(bs), [0, 2, 15]);
  });
});

describe('ranges', () => {
  test('fill / clearRange / toggleRange across byte boundaries', () => {
    const bs = new BitSet(32);
    bs.fill(3, 21);
    assert.equal(bs.size, 18);
    assert.equal(bs.nextSetBit(), 3);
    assert.equal(bs.last(), 20);
    bs.clearRange(5, 19);
    assert.deepEqual(members(bs), [3, 4, 19, 20]);
    bs.toggleRange(0, 8);
    assert.deepEqual(members(bs), [0, 1, 2, 5, 6, 7, 19, 20]);
  });

  test('defaults cover the whole set', () => {
    const bs = new BitSet(12).fill();
    assert.equal(bs.size, 16);
    assert.equal(bs.count(), 16);
  });

  test('clamping and empty ranges', () => {
    const bs = new BitSet(16);
    bs.fill(10, 1000);
    assert.equal(bs.count(), 6);
    bs.fill(8, 4);
    assert.equal(bs.count(), 6);
    assert.equal(bs.count(1000), 0);
  });

  test('ranges never grow', () => {
    const bs = new BitSet(8, { maxLength: 64 });
    bs.fill(0, 64);
    assert.equal(bs.length, 8);
  });

  test('range arguments are not coerced', () => {
    const bs = new BitSet(16);
    assert.throws(() => bs.fill('1'), TypeError);
    assert.throws(() => bs.count(0, 1.5), TypeError);
    assert.throws(() => bs.clearRange(-1), RangeError);
    assert.throws(() => bs.toggleRange(0, null), TypeError);
  });

  test('count over a range', () => {
    const bs = BitSet.from([1, 2, 9, 30]);
    assert.equal(bs.count(2, 10), 2);
    assert.equal(bs.count(0, 1), 0);
  });
});

describe('scanning', () => {
  const bs = BitSet.from([3, 9, 17], { length: 24 });

  test('nextSetBit / previousSetBit', () => {
    assert.equal(bs.nextSetBit(), 3);
    assert.equal(bs.nextSetBit(4), 9);
    assert.equal(bs.nextSetBit(18), -1);
    assert.equal(bs.nextSetBit(1000), -1);
    assert.equal(bs.previousSetBit(), 17);
    assert.equal(bs.previousSetBit(16), 9);
    assert.equal(bs.previousSetBit(2), -1);
    assert.equal(bs.previousSetBit(1000), 17);
  });

  test('nextClearBit / previousClearBit', () => {
    const full = new BitSet(16).fill();
    full.delete(7);
    assert.equal(full.nextClearBit(), 7);
    assert.equal(full.nextClearBit(8), -1);
    assert.equal(full.previousClearBit(), 7);
    assert.equal(full.previousClearBit(6), -1);
  });

  test('first / last', () => {
    assert.equal(bs.first(), 3);
    assert.equal(bs.last(), 17);
    assert.equal(new BitSet(8).first(), -1);
    assert.equal(new BitSet(0).last(), -1);
  });

  test('from is not coerced', () => {
    assert.throws(() => bs.nextSetBit('1'), TypeError);
    assert.throws(() => bs.previousSetBit(-1), RangeError);
  });
});

describe('in-place bitwise', () => {
  const a = () => BitSet.from([1, 2, 3, 10], { length: 16 });
  const b = () => BitSet.from([2, 3, 4], { length: 8 });

  test('and / or / xor / andNot with zero-extension', () => {
    assert.deepEqual(members(a().and(b())), [2, 3]);
    assert.deepEqual(members(a().or(b())), [1, 2, 3, 4, 10]);
    assert.deepEqual(members(a().xor(b())), [1, 4, 10]);
    assert.deepEqual(members(a().andNot(b())), [1, 10]);
  });

  test('not flips the whole capacity', () => {
    const bs = new BitSet(10).add(0);
    bs.not();
    assert.equal(bs.size, 15);
    assert.equal(bs.has(0), false);
    assert.equal(bs.has(15), true);
  });

  test('other must be a BitSet', () => {
    assert.throws(() => a().and(new Set([1])), TypeError);
    assert.throws(() => a().or(new Uint8Array(2)), TypeError);
  });

  test('aliasing: same object', () => {
    const x = a();
    assert.deepEqual(members(x.xor(x)), []);
    const y = a();
    assert.deepEqual(members(y.or(y)), [1, 2, 3, 10]);
  });

  test('aliasing: overlapping views behave as if other were copied first', () => {
    const ab = new ArrayBuffer(3);
    const u8 = new Uint8Array(ab);
    u8.set([0b0001, 0b0010, 0b0100]);
    const lo = new BitSet(ab, 0, 2);
    const hi = new BitSet(ab, 1, 2);
    lo.or(hi);
    assert.deepEqual([...u8], [0b0011, 0b0110, 0b0100]);
  });

  test('shifts stay within capacity', () => {
    const bs = BitSet.from([0, 7, 14], { length: 16 });
    bs.shiftLeft(2);
    assert.deepEqual(members(bs), [2, 9]);
    bs.shiftRight(3);
    assert.deepEqual(members(bs), [6]);
    bs.shiftLeft(100);
    assert.equal(bs.size, 0);
    const g = new BitSet(8, { maxLength: 64 }).add(7);
    g.shiftLeft(1);
    assert.equal(g.length, 8);
    assert.equal(g.size, 0);
  });

  test('shift by multiples of 8 and odd amounts', () => {
    const bs = BitSet.from([1, 13, 22], { length: 32 });
    assert.deepEqual(members(bs.shiftLeft(8)), [9, 21, 30]);
    assert.deepEqual(members(bs.shiftRight(5)), [4, 16, 25]);
  });
});

describe('copying set algebra', () => {
  const a = () => BitSet.from([1, 2, 3, 10], { length: 16 });

  test('BitSet fast paths', () => {
    const b = BitSet.from([2, 3, 4, 20], { length: 24 });
    const u = a().union(b);
    assert.deepEqual(members(u), [1, 2, 3, 4, 10, 20]);
    assert.equal(u.length, 24);
    const i = a().intersection(b);
    assert.deepEqual(members(i), [2, 3]);
    assert.equal(i.length, 16);
    assert.deepEqual(members(a().difference(b)), [1, 10]);
    const s = a().symmetricDifference(b);
    assert.deepEqual(members(s), [1, 4, 10, 20]);
    assert.equal(s.length, 24);
  });

  test('do not mutate operands', () => {
    const x = a();
    const y = BitSet.from([5]);
    x.union(y);
    assert.deepEqual(members(x), [1, 2, 3, 10]);
    assert.deepEqual(members(y), [5]);
  });

  test('set-like operands (Set)', () => {
    assert.deepEqual(members(a().union(new Set([4, 30]))), [1, 2, 3, 4, 10, 30]);
    assert.deepEqual(members(a().intersection(new Set([2, 'x', 10, 99]))), [2, 10]);
    assert.deepEqual(members(a().intersection(new Set([2]))), [2]);
    assert.deepEqual(members(a().difference(new Set([2, 'x']))), [1, 3, 10]);
    assert.deepEqual(members(a().difference(new Set([1, 2, 3, 10, 11, 12]))), []);
    assert.deepEqual(members(a().symmetricDifference(new Set([2, 40]))), [1, 3, 10, 40]);
  });

  test('union with a non-index member throws TypeError and closes the iterator', () => {
    let closed = false;
    const setLike = {
      size: 2,
      has: () => false,
      keys() {
        const vals = [1, 'x'];
        let i = 0;
        return {
          next: () => (i < vals.length ? { value: vals[i++], done: false } : { done: true }),
          return() { closed = true; return {}; },
        };
      },
    };
    assert.throws(() => a().union(setLike), TypeError);
    assert.equal(closed, true);
    assert.throws(() => a().symmetricDifference(new Set([1.5])), TypeError);
  });

  test('GetSetRecord validation', () => {
    assert.throws(() => a().union([1, 2]), TypeError);
    assert.throws(() => a().union({ size: NaN, has() {}, keys() {} }), TypeError);
    assert.throws(() => a().union({ size: -1, has() {}, keys() {} }), RangeError);
    assert.throws(() => a().union(5), TypeError);
  });

  test('result inherits resizability', () => {
    const g = new BitSet(16, { maxLength: 256 }).add(1);
    const r = g.union(new BitSet(8).add(3));
    assert.equal(r.buffer.resizable, true);
    assert.equal(r.buffer.maxByteLength, 32);
    r.add(200);
    assert.ok(r.has(200));
    const f = new BitSet(16).add(1).union(new BitSet(8));
    assert.equal(f.buffer.resizable, false);
  });

  test('generic path snapshots this before running user code', () => {
    const bs = BitSet.from([1, 2, 3], { length: 8 });
    const sneaky = {
      size: 100,
      has(k) { bs.clear(); return k !== 2; },
      keys() { return [][Symbol.iterator](); },
    };
    assert.deepEqual(members(bs.intersection(sneaky)), [1, 3]);
  });
});

describe('predicates', () => {
  const a = BitSet.from([1, 2], { length: 8 });
  const big = BitSet.from([1, 2, 30], { length: 32 });

  test('BitSet operands with zero-extension', () => {
    assert.equal(a.isSubsetOf(big), true);
    assert.equal(big.isSubsetOf(a), false);
    assert.equal(big.isSupersetOf(a), true);
    assert.equal(a.isDisjointFrom(BitSet.from([3, 30])), true);
    assert.equal(a.isDisjointFrom(big), false);
    assert.equal(new BitSet(8).isSubsetOf(new BitSet(0)), true);
  });

  test('set-like operands', () => {
    assert.equal(a.isSubsetOf(new Set([1, 2, 'z'])), true);
    assert.equal(a.isSupersetOf(new Set([1])), true);
    assert.equal(a.isSupersetOf(new Set(['1'])), false);
    assert.equal(a.isDisjointFrom(new Set([3, 'q'])), true);
    assert.equal(a.isDisjointFrom(new Set([5, 6, 7, 2])), false);
  });

  test('equals ignores capacity', () => {
    assert.equal(a.equals(BitSet.from([1, 2], { length: 64 })), true);
    assert.equal(a.equals(big), false);
    assert.throws(() => a.equals(new Set([1, 2])), TypeError);
  });
});

describe('Set interop (BitSet as the set-like argument)', () => {
  const bs = BitSet.from([1, 2, 3]);

  test('Set methods accept a BitSet', () => {
    assert.deepEqual([...new Set([3, 4]).union(bs)].sort(), [1, 2, 3, 4]);
    assert.deepEqual([...new Set([2, 'a', 9]).intersection(bs)], [2]);
    assert.equal(new Set(['a']).isSubsetOf(bs), false);
    assert.equal(new Set([1, 3]).isSubsetOf(bs), true);
    assert.equal(new Set([1, 2, 3, 4]).isSupersetOf(bs), true);
  });
});

describe('slice', () => {
  test('bit-granular, re-based to 0', () => {
    const bs = BitSet.from([3, 9, 10, 20], { length: 24 });
    const s = bs.slice(9, 21);
    assert.deepEqual(members(s), [0, 1, 11]);
    assert.equal(s.length, 16);
    assert.equal(bs.slice().equals(bs), true);
    assert.equal(bs.slice(30).length, 0);
  });
});

describe('iteration', () => {
  test('keys === values === @@iterator, named values', () => {
    assert.equal(BitSet.prototype.keys, BitSet.prototype.values);
    assert.equal(BitSet.prototype[Symbol.iterator], BitSet.prototype.values);
    assert.equal(BitSet.prototype.values.name, 'values');
  });

  test('entries', () => {
    assert.deepEqual([...BitSet.from([0, 5]).entries()], [[0, 0], [5, 5]]);
  });

  test('iterator prototype shape', () => {
    const it = new BitSet(8).values();
    const proto = Object.getPrototypeOf(it);
    assert.equal(Object.prototype.toString.call(it), '[object BitSet Iterator]');
    assert.equal(typeof it.map, 'function'); // inherits Iterator.prototype helpers
    assert.equal(Object.hasOwn(proto, 'constructor'), false);
  });

  test('live: sees additions past the cursor, not before', () => {
    const bs = new BitSet(16).add(2).add(5);
    const it = bs.values();
    assert.equal(it.next().value, 2);
    bs.add(1).add(9);
    assert.deepEqual([...it], [5, 9]);
  });

  test('shrink ends iteration; done stays done', () => {
    const ab = new ArrayBuffer(4, { maxByteLength: 4 });
    const bs = new BitSet(ab);
    bs.add(1).add(30);
    const it = bs.values();
    assert.equal(it.next().value, 1);
    ab.resize(1);
    assert.deepEqual(it.next(), { value: undefined, done: true });
    ab.resize(4);
    new Uint8Array(ab)[3] = 0xff;
    assert.equal(it.next().done, true);
  });

  test('detached or out-of-bounds view throws (TypedArray parity)', () => {
    const ab = new ArrayBuffer(2, { maxByteLength: 4 });
    const bs = new BitSet(ab).add(1).add(9);
    const it = bs.values();
    it.next();
    ab.transfer();
    assert.throws(() => it.next(), TypeError);

    const ab2 = new ArrayBuffer(4, { maxByteLength: 4 });
    const fixed = new BitSet(ab2, 0, 4).add(0).add(20);
    const it2 = fixed.values();
    it2.next();
    ab2.resize(2);
    assert.throws(() => it2.next(), TypeError);
    assert.throws(() => fixed.values(), TypeError);
    assert.throws(() => fixed.entries(), TypeError);
  });

  test('forEach', () => {
    const seen = [];
    const bs = BitSet.from([1, 4]);
    const ctx = {};
    bs.forEach(function (v, k, s) { seen.push([v, k, s === bs, this === ctx]); }, ctx);
    assert.deepEqual(seen, [[1, 1, true, true], [4, 4, true, true]]);
    assert.throws(() => bs.forEach(), TypeError);
  });
});

describe('BitSet.from', () => {
  test('smallest capacity by default', () => {
    const bs = BitSet.from([0, 9]);
    assert.equal(bs.length, 16);
    assert.deepEqual(members(bs), [0, 9]);
    assert.equal(BitSet.from([]).length, 0);
  });

  test('explicit length / maxLength', () => {
    assert.equal(BitSet.from([1], { length: 64 }).length, 64);
    assert.throws(() => BitSet.from([100], { length: 8 }), RangeError);
    const g = BitSet.from([100], { length: 8, maxLength: 256 });
    assert.equal(g.has(100), true);
    assert.equal(g.buffer.resizable, true);
  });

  test('validates items and closes the iterator', () => {
    let closed = false;
    const iterable = {
      [Symbol.iterator]() {
        let i = 0;
        return {
          next: () => ({ value: [1, '2'][i++], done: i > 2 }),
          return() { closed = true; return {}; },
        };
      },
    };
    assert.throws(() => BitSet.from(iterable), TypeError);
    assert.equal(closed, true);
    assert.throws(() => BitSet.from([-1]), RangeError);
  });

  test('options are read before items are iterated', () => {
    const log = [];
    const items = { *[Symbol.iterator]() { log.push('iterate'); yield 1; } };
    const options = { get length() { log.push('length'); return undefined; }, get maxLength() { log.push('maxLength'); return undefined; } };
    BitSet.from(items, options);
    assert.deepEqual(log, ['length', 'maxLength', 'iterate']);
  });

  test('always creates a %BitSet%', () => {
    class Sub extends BitSet {}
    assert.equal(Object.getPrototypeOf(Sub.from([1])), BitSet.prototype);
  });
});

describe('brand checks and misc', () => {
  test('methods reject non-BitSet receivers', () => {
    assert.throws(() => BitSet.prototype.has.call(new Set([1]), 1), TypeError);
    assert.throws(() => Object.getOwnPropertyDescriptor(BitSet.prototype, 'size').get.call({}), TypeError);
    assert.throws(() => BitSet.prototype.values.call(null), TypeError);
  });

  test('toStringTag', () => {
    assert.equal(Object.prototype.toString.call(new BitSet()), '[object BitSet]');
    assert.equal(String(new BitSet()), '[object BitSet]');
    const d = Object.getOwnPropertyDescriptor(BitSet.prototype, Symbol.toStringTag);
    assert.deepEqual(d, { value: 'BitSet', writable: false, enumerable: false, configurable: true });
  });

  test('no indexed access', () => {
    const bs = new BitSet(8).add(0);
    assert.equal(bs[0], undefined);
  });

  test('accessors on a detached view', () => {
    const ab = new ArrayBuffer(2);
    const bs = new BitSet(ab, 1);
    ab.transfer();
    assert.equal(bs.buffer, ab);
    assert.equal(bs.byteOffset, 0);
    assert.equal(bs.byteLength, 0);
    assert.equal(bs.length, 0);
    assert.throws(() => bs.size, TypeError);
    assert.throws(() => bs.add(0), TypeError);
  });

  test('method lengths', () => {
    const P = BitSet.prototype;
    const expected = {
      has: 1, add: 1, delete: 1, toggle: 1, clear: 0, fill: 0, clearRange: 0,
      toggleRange: 0, count: 0, nextSetBit: 0, nextClearBit: 0, previousSetBit: 0,
      previousClearBit: 0, first: 0, last: 0, and: 1, or: 1, xor: 1, andNot: 1, not: 0,
      shiftLeft: 1, shiftRight: 1, union: 1, intersection: 1, difference: 1,
      symmetricDifference: 1, isSubsetOf: 1, isSupersetOf: 1, isDisjointFrom: 1,
      equals: 1, slice: 0, values: 0, entries: 0, forEach: 1,
    };
    for (const [name, len] of Object.entries(expected)) assert.equal(P[name].length, len, name);
    assert.equal(BitSet.from.length, 1);
  });
});
