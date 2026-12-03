// Reference polyfill for the BitSet proposal.
//
// This aims for semantic fidelity with the spec text, not speed. It works one
// byte at a time over a Uint8Array view of the backing buffer. A native
// implementation would use machine words, SIMD, popcnt and tzcnt/lzcnt.
//
// Bit k lives in byte (byteOffset + floor(k / 8)) at bit position (k % 8)
// (LSB-0).

const MAX_INDEX = Number.MAX_SAFE_INTEGER;
// A BitSet spans at most 2^50 - 1 bytes, so length <= 2^53 - 8 and every bit
// can be named by a valid index. Derived lengths clamp, like ToLength.
const MAX_BYTE_LENGTH = 2 ** 50 - 1;

const getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name)?.get;

const abByteLength = getter(ArrayBuffer.prototype, 'byteLength');
const abMaxByteLength = getter(ArrayBuffer.prototype, 'maxByteLength');
const abResizable = getter(ArrayBuffer.prototype, 'resizable');
const abDetached = getter(ArrayBuffer.prototype, 'detached');
const abImmutable = getter(ArrayBuffer.prototype, 'immutable'); // Immutable ArrayBuffer proposal, if present
const abResize = ArrayBuffer.prototype.resize;

const HAS_SAB = typeof SharedArrayBuffer === 'function';
const sabByteLength = HAS_SAB ? getter(SharedArrayBuffer.prototype, 'byteLength') : undefined;
const sabMaxByteLength = HAS_SAB ? getter(SharedArrayBuffer.prototype, 'maxByteLength') : undefined;
const sabGrowable = HAS_SAB ? getter(SharedArrayBuffer.prototype, 'growable') : undefined;
const sabGrow = HAS_SAB ? SharedArrayBuffer.prototype.grow : undefined;

const IteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));

const POPCOUNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) POPCOUNT[i] = (i & 1) + POPCOUNT[i >> 1];

// ---------------------------------------------------------------------------
// Generic helpers

const isObject = (v) => (typeof v === 'object' && v !== null) || typeof v === 'function';

/** 'ab' | 'sab' | null */
function bufferKind(v) {
  if (!isObject(v)) return null;
  try { abByteLength.call(v); return 'ab'; } catch {}
  if (HAS_SAB) {
    try { sabByteLength.call(v); return 'sab'; } catch {}
  }
  return null;
}

const bufferByteLength = (buf, kind) =>
  kind === 'ab' ? abByteLength.call(buf) : sabByteLength.call(buf);
const bufferMaxByteLength = (buf, kind) =>
  kind === 'ab' ? abMaxByteLength.call(buf) : sabMaxByteLength.call(buf);
const isResizable = (buf, kind) =>
  kind === 'ab' ? abResizable.call(buf) : sabGrowable.call(buf);
const isDetached = (buf, kind) => kind === 'ab' && abDetached.call(buf);

function isImmutable(buf, kind) {
  if (kind !== 'ab') return false;
  if (abImmutable) return abImmutable.call(buf);
  // Hosts without Immutable ArrayBuffer: an own data property
  // `immutable: true` on the buffer simulates one (used by the tests).
  return Object.getOwnPropertyDescriptor(buf, 'immutable')?.value === true;
}

/**
 * Integer argument validation. There is no coercion. `undefined` gives the
 * default. A non-Number or non-integral value is a TypeError; a negative
 * value or one above 2^53 - 1 is a RangeError.
 */
function intArg(value, dflt, name) {
  if (value === undefined) return dflt;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`${name} must be an integral Number`);
  }
  if (value < 0 || value > MAX_INDEX) {
    throw new RangeError(`${name} must be in the range [0, 2^53 - 1]`);
  }
  return value + 0; // normalize -0
}

const isValidIndex = (v) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_INDEX;

const bytesFor = (bits) => Math.ceil(bits / 8);

// ---------------------------------------------------------------------------
// Bit primitives over a Uint8Array

const getBit = (u8, k) => (u8[Math.floor(k / 8)] >> (k % 8)) & 1;
const setBit = (u8, k) => { u8[Math.floor(k / 8)] |= 1 << (k % 8); };
const clearBit = (u8, k) => { u8[Math.floor(k / 8)] &= ~(1 << (k % 8)); };
const ctz8 = (b) => 31 - Math.clz32(b & -b);
const msb8 = (b) => 31 - Math.clz32(b);

function popcount(u8) {
  let n = 0;
  for (let i = 0; i < u8.length; i++) n += POPCOUNT[u8[i]];
  return n;
}

function nextSet(u8, from) {
  if (from >= u8.length * 8) return -1;
  let i = Math.floor(from / 8);
  let b = u8[i] & (0xff << (from % 8)) & 0xff;
  for (;;) {
    if (b) return i * 8 + ctz8(b);
    if (++i >= u8.length) return -1;
    b = u8[i];
  }
}

function nextClear(u8, from) {
  if (from >= u8.length * 8) return -1;
  let i = Math.floor(from / 8);
  let b = ~u8[i] & (0xff << (from % 8)) & 0xff;
  for (;;) {
    if (b) return i * 8 + ctz8(b);
    if (++i >= u8.length) return -1;
    b = ~u8[i] & 0xff;
  }
}

function prevSet(u8, from) {
  if (from < 0) return -1;
  let i = Math.floor(from / 8);
  let b = u8[i] & ((2 << (from % 8)) - 1);
  for (;;) {
    if (b) return i * 8 + msb8(b);
    if (--i < 0) return -1;
    b = u8[i];
  }
}

function prevClear(u8, from) {
  if (from < 0) return -1;
  let i = Math.floor(from / 8);
  let b = ~u8[i] & ((2 << (from % 8)) - 1);
  for (;;) {
    if (b) return i * 8 + msb8(b);
    if (--i < 0) return -1;
    b = ~u8[i] & 0xff;
  }
}

/** Calls fn(byteIndex, mask) for each byte overlapping bits [start, end). */
function forRange(start, end, fn) {
  if (start >= end) return;
  const sb = Math.floor(start / 8);
  const eb = Math.floor((end - 1) / 8);
  for (let i = sb; i <= eb; i++) {
    const lo = i === sb ? start % 8 : 0;
    const hi = i === eb ? ((end - 1) % 8) + 1 : 8;
    fn(i, ((1 << hi) - 1) & ~((1 << lo) - 1) & 0xff);
  }
}

/** Byte at index i, zero-extended past the end. */
const byteAt = (u8, i) => (i < u8.length ? u8[i] : 0);

// ---------------------------------------------------------------------------
// Set-like protocol (ES2025 GetSetRecord and keys iteration)

function getSetRecord(obj) {
  if (!isObject(obj)) throw new TypeError('set-like argument must be an object');
  const rawSize = obj.size;
  const numSize = +rawSize; // ToNumber (throws on BigInt/Symbol)
  if (Number.isNaN(numSize)) throw new TypeError('size must be a number');
  const intSize = Math.trunc(numSize) + 0; // ToIntegerOrInfinity
  if (intSize < 0) throw new RangeError('size must be non-negative');
  const has = obj.has;
  if (typeof has !== 'function') throw new TypeError('has must be callable');
  const keys = obj.keys;
  if (typeof keys !== 'function') throw new TypeError('keys must be callable');
  return { set: obj, size: intSize, has, keys };
}

function closeIterator(iter, abrupt) {
  if (abrupt) {
    try {
      const ret = iter.return;
      if (ret !== undefined && ret !== null) ret.call(iter);
    } catch {}
    return;
  }
  const ret = iter.return;
  if (ret === undefined || ret === null) return;
  if (typeof ret !== 'function') throw new TypeError('iterator.return is not callable');
  const result = ret.call(iter);
  if (!isObject(result)) throw new TypeError('iterator.return() must return an object');
}

/**
 * Iterates rec.keys(). fn(value) returns true to stop early (the iterator is
 * then closed normally). If fn throws, the iterator is closed and the error
 * rethrown.
 */
function forEachKey(rec, fn) {
  const iter = rec.keys.call(rec.set);
  if (!isObject(iter)) throw new TypeError('keys() must return an object');
  const next = iter.next;
  if (typeof next !== 'function') throw new TypeError('iterator.next is not callable');
  for (;;) {
    const result = next.call(iter);
    if (!isObject(result)) throw new TypeError('iterator result must be an object');
    if (result.done) return;
    const value = result.value;
    let stop;
    try {
      stop = fn(value);
    } catch (e) {
      closeIterator(iter, true);
      throw e;
    }
    if (stop) {
      closeIterator(iter, false);
      return;
    }
  }
}

const snapHas = (snap, v) => isValidIndex(v) && v < snap.length * 8 && getBit(snap, v) === 1;

function* setBits(snap) {
  for (let k = nextSet(snap, 0); k !== -1; k = nextSet(snap, k + 1)) yield k;
}

// ---------------------------------------------------------------------------
// BitSet

let isBitSet;
let iterNext;

export class BitSet {
  #buffer;
  #kind; // 'ab' | 'sab'
  #byteOffset;
  #byteLength; // undefined means length-tracking

  constructor(...args) {
    const [a, b, c] = args;
    const kind = bufferKind(a);
    if (kind !== null) {
      // View form: new BitSet(buffer, byteOffset?, byteLength?)
      const byteOffset = intArg(b, 0, 'byteOffset');
      const byteLengthArg = intArg(c, undefined, 'byteLength');
      if (isDetached(a, kind)) throw new TypeError('buffer is detached');
      const bufLen = bufferByteLength(a, kind);
      if (byteOffset > bufLen) throw new RangeError('byteOffset is out of bounds');
      let byteLength;
      if (byteLengthArg === undefined) {
        byteLength = isResizable(a, kind) ? undefined : bufLen - byteOffset;
      } else {
        if (byteOffset + byteLengthArg > bufLen) throw new RangeError('byteLength is out of bounds');
        byteLength = byteLengthArg;
      }
      this.#buffer = a;
      this.#kind = kind;
      this.#byteOffset = byteOffset;
      this.#byteLength = byteLength;
      return;
    }

    // Owned form: new BitSet(length?, { maxLength }?)
    const length = intArg(a, 0, 'length');
    let maxLength;
    if (b !== undefined) {
      if (!isObject(b)) throw new TypeError('options must be an object');
      maxLength = intArg(b.maxLength, undefined, 'maxLength');
    }
    if (maxLength !== undefined && maxLength < length) {
      throw new RangeError('maxLength must be >= length');
    }
    const bytes = bytesFor(length);
    this.#kind = 'ab';
    this.#byteOffset = 0;
    if (maxLength === undefined) {
      this.#buffer = new ArrayBuffer(bytes);
      this.#byteLength = bytes;
    } else {
      this.#buffer = new ArrayBuffer(bytes, { maxByteLength: bytesFor(maxLength) });
      this.#byteLength = undefined;
    }
  }

  static {
    isBitSet = (v) => isObject(v) && #buffer in v;
    iterNext = (bs, cursor) => nextSet(bs.#view(), cursor);
  }

  // --- internal -------------------------------------------------------------

  static #brand(o) {
    if (!isBitSet(o)) throw new TypeError('receiver is not a BitSet');
  }

  #assertMutable() {
    if (isImmutable(this.#buffer, this.#kind)) {
      throw new TypeError('BitSet is backed by an immutable ArrayBuffer');
    }
  }

  /** Returns the current Uint8Array window or null if out of bounds. */
  #tryView() {
    const buf = this.#buffer;
    const kind = this.#kind;
    if (isDetached(buf, kind)) return null;
    const bufLen = bufferByteLength(buf, kind);
    const off = this.#byteOffset;
    if (off > bufLen) return null;
    let len;
    if (this.#byteLength === undefined) {
      len = bufLen - off;
    } else {
      if (off + this.#byteLength > bufLen) return null;
      len = this.#byteLength;
    }
    return new Uint8Array(buf, off, Math.min(len, MAX_BYTE_LENGTH));
  }

  #view() {
    const u8 = this.#tryView();
    if (u8 === null) throw new TypeError('BitSet is out of bounds or detached');
    return u8;
  }

  #isGrowable() {
    return this.#byteLength === undefined && isResizable(this.#buffer, this.#kind);
  }

  /** Grows (if allowed) so bitIndex is addressable. Returns the current view. */
  #ensureCapacity(u8, bitIndex) {
    if (bitIndex < u8.length * 8) return u8;
    if (!this.#isGrowable()) throw new RangeError('bit index exceeds BitSet capacity');
    const newByteLength = this.#byteOffset + Math.floor(bitIndex / 8) + 1;
    const buf = this.#buffer;
    if (newByteLength > bufferMaxByteLength(buf, this.#kind)) {
      throw new RangeError('bit index exceeds BitSet maximum capacity');
    }
    if (newByteLength > bufferByteLength(buf, this.#kind)) {
      if (this.#kind === 'ab') abResize.call(buf, newByteLength);
      else sabGrow.call(buf, newByteLength);
    }
    return this.#view();
  }

  /** New %BitSet% owning a copy of `bytes`, inheriting this's resizability (D13). */
  #allocateResult(bytes) {
    const byteLen = bytes.length;
    let buffer;
    if (this.#isGrowable()) {
      const inherited = bufferMaxByteLength(this.#buffer, this.#kind) - this.#byteOffset;
      buffer = new ArrayBuffer(byteLen, { maxByteLength: Math.max(byteLen, inherited) });
    } else {
      buffer = new ArrayBuffer(byteLen);
    }
    new Uint8Array(buffer).set(bytes);
    return new BitSet(buffer);
  }

  #rangeArgs(start, end) {
    const s = intArg(start, 0, 'start');
    const e = intArg(end, undefined, 'end');
    return [s, e];
  }

  static #clampRange(u8, s, e) {
    const len = u8.length * 8;
    return [Math.min(s, len), e === undefined ? len : Math.min(e, len)];
  }

  static #otherBitSet(other) {
    if (!isBitSet(other)) throw new TypeError('argument must be a BitSet');
  }

  // --- accessors ------------------------------------------------------------

  get buffer() { BitSet.#brand(this); return this.#buffer; }

  get byteOffset() {
    BitSet.#brand(this);
    return this.#tryView() === null ? 0 : this.#byteOffset;
  }

  get byteLength() {
    BitSet.#brand(this);
    return this.#tryView()?.length ?? 0;
  }

  get length() {
    BitSet.#brand(this);
    return (this.#tryView()?.length ?? 0) * 8;
  }

  get size() {
    BitSet.#brand(this);
    return popcount(this.#view());
  }

  // --- element operations ---------------------------------------------------

  has(value) {
    BitSet.#brand(this);
    const u8 = this.#view();
    return isValidIndex(value) && value < u8.length * 8 && getBit(u8, value) === 1;
  }

  add(value) {
    BitSet.#brand(this);
    this.#assertMutable();
    const i = intArg(value, undefined, 'value');
    if (i === undefined) throw new TypeError('value must be an integral Number');
    const u8 = this.#ensureCapacity(this.#view(), i);
    setBit(u8, i);
    return this;
  }

  delete(value) {
    BitSet.#brand(this);
    this.#assertMutable();
    const u8 = this.#view();
    if (!isValidIndex(value) || value >= u8.length * 8) return false;
    if (getBit(u8, value) === 0) return false;
    clearBit(u8, value);
    return true;
  }

  toggle(value) {
    BitSet.#brand(this);
    this.#assertMutable();
    const i = intArg(value, undefined, 'value');
    if (i === undefined) throw new TypeError('value must be an integral Number');
    const u8 = this.#ensureCapacity(this.#view(), i);
    u8[Math.floor(i / 8)] ^= 1 << (i % 8);
    return getBit(u8, i) === 1;
  }

  clear() {
    BitSet.#brand(this);
    this.#assertMutable();
    this.#view().fill(0);
  }

  // --- ranges ---------------------------------------------------------------

  fill(start = undefined, end = undefined) {
    BitSet.#brand(this);
    this.#assertMutable();
    const [s0, e0] = this.#rangeArgs(start, end);
    const u8 = this.#view();
    const [s, e] = BitSet.#clampRange(u8, s0, e0);
    forRange(s, e, (i, m) => { u8[i] |= m; });
    return this;
  }

  clearRange(start = undefined, end = undefined) {
    BitSet.#brand(this);
    this.#assertMutable();
    const [s0, e0] = this.#rangeArgs(start, end);
    const u8 = this.#view();
    const [s, e] = BitSet.#clampRange(u8, s0, e0);
    forRange(s, e, (i, m) => { u8[i] &= ~m; });
    return this;
  }

  toggleRange(start = undefined, end = undefined) {
    BitSet.#brand(this);
    this.#assertMutable();
    const [s0, e0] = this.#rangeArgs(start, end);
    const u8 = this.#view();
    const [s, e] = BitSet.#clampRange(u8, s0, e0);
    forRange(s, e, (i, m) => { u8[i] ^= m; });
    return this;
  }

  count(start = undefined, end = undefined) {
    BitSet.#brand(this);
    const [s0, e0] = this.#rangeArgs(start, end);
    const u8 = this.#view();
    const [s, e] = BitSet.#clampRange(u8, s0, e0);
    let n = 0;
    forRange(s, e, (i, m) => { n += POPCOUNT[u8[i] & m]; });
    return n;
  }

  // --- scanning -------------------------------------------------------------

  nextSetBit(from = undefined) {
    BitSet.#brand(this);
    const f = intArg(from, 0, 'from');
    return nextSet(this.#view(), f);
  }

  nextClearBit(from = undefined) {
    BitSet.#brand(this);
    const f = intArg(from, 0, 'from');
    return nextClear(this.#view(), f);
  }

  previousSetBit(from = undefined) {
    BitSet.#brand(this);
    const f = intArg(from, undefined, 'from');
    const u8 = this.#view();
    const last = u8.length * 8 - 1;
    return prevSet(u8, f === undefined ? last : Math.min(f, last));
  }

  previousClearBit(from = undefined) {
    BitSet.#brand(this);
    const f = intArg(from, undefined, 'from');
    const u8 = this.#view();
    const last = u8.length * 8 - 1;
    return prevClear(u8, f === undefined ? last : Math.min(f, last));
  }

  first() {
    BitSet.#brand(this);
    return nextSet(this.#view(), 0);
  }

  last() {
    BitSet.#brand(this);
    const u8 = this.#view();
    return prevSet(u8, u8.length * 8 - 1);
  }

  // --- in-place bitwise -----------------------------------------------------

  #inPlace(other, op, mayGrow) {
    BitSet.#brand(this);
    this.#assertMutable();
    BitSet.#otherBitSet(other);
    let u8 = this.#view();
    const src = other.#view().slice(); // snapshot: aliasing behaves as a copy
    if (mayGrow) {
      const h = prevSet(src, src.length * 8 - 1);
      if (h !== -1) u8 = this.#ensureCapacity(u8, h);
    }
    for (let i = 0; i < u8.length; i++) u8[i] = op(u8[i], byteAt(src, i)) & 0xff;
    return this;
  }

  and(other) { return this.#inPlace(other, (a, b) => a & b, false); }
  or(other) { return this.#inPlace(other, (a, b) => a | b, true); }
  xor(other) { return this.#inPlace(other, (a, b) => a ^ b, true); }
  andNot(other) { return this.#inPlace(other, (a, b) => a & ~b, false); }

  not() {
    BitSet.#brand(this);
    this.#assertMutable();
    const u8 = this.#view();
    for (let i = 0; i < u8.length; i++) u8[i] = ~u8[i] & 0xff;
    return this;
  }

  shiftLeft(n) {
    BitSet.#brand(this);
    this.#assertMutable();
    const amount = intArg(n, undefined, 'n');
    if (amount === undefined) throw new TypeError('n must be an integral Number');
    const u8 = this.#view();
    const src = u8.slice();
    const byteShift = Math.floor(amount / 8);
    const bitShift = amount % 8;
    for (let i = u8.length - 1; i >= 0; i--) {
      const j = i - byteShift;
      const lo = j >= 0 ? src[j] << bitShift : 0;
      const hi = bitShift && j - 1 >= 0 ? src[j - 1] >> (8 - bitShift) : 0;
      u8[i] = (lo | hi) & 0xff;
    }
    return this;
  }

  shiftRight(n) {
    BitSet.#brand(this);
    this.#assertMutable();
    const amount = intArg(n, undefined, 'n');
    if (amount === undefined) throw new TypeError('n must be an integral Number');
    const u8 = this.#view();
    const src = u8.slice();
    const byteShift = Math.floor(amount / 8);
    const bitShift = amount % 8;
    for (let i = 0; i < u8.length; i++) {
      const j = i + byteShift;
      const lo = byteAt(src, j) >> bitShift;
      const hi = bitShift ? byteAt(src, j + 1) << (8 - bitShift) : 0;
      u8[i] = (lo | hi) & 0xff;
    }
    return this;
  }

  // --- copying set algebra --------------------------------------------------

  /**
   * Shared prologue: brand → (BitSet: validate both | set-like: GetSetRecord,
   * then validate this) → snapshot.
   */
  #prologue(other) {
    BitSet.#brand(this);
    if (isBitSet(other)) {
      const mine = this.#view().slice();
      const theirs = other.#view().slice();
      return { mine, theirs, rec: null };
    }
    const rec = getSetRecord(other);
    const mine = this.#view().slice();
    return { mine, theirs: null, rec };
  }

  #bytewise(mine, theirs, len, op) {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = op(byteAt(mine, i), byteAt(theirs, i)) & 0xff;
    return this.#allocateResult(out);
  }

  /** Builds a result from a snapshot plus extra member indices. */
  #fromMembers(base, members) {
    let max = -1;
    for (const k of members) if (k > max) max = k;
    const out = new Uint8Array(Math.max(base.length, bytesFor(max + 1)));
    out.set(base);
    for (const k of members) setBit(out, k);
    return this.#allocateResult(out);
  }

  union(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) {
      return this.#bytewise(mine, theirs, Math.max(mine.length, theirs.length), (a, b) => a | b);
    }
    const added = [];
    forEachKey(rec, (v) => {
      if (!isValidIndex(v)) throw new TypeError('set-like contains a non-index value');
      added.push(v + 0);
    });
    return this.#fromMembers(mine, added);
  }

  intersection(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) return this.#bytewise(mine, theirs, mine.length, (a, b) => a & b);
    const out = new Uint8Array(mine.length);
    if (popcount(mine) <= rec.size) {
      for (const k of setBits(mine)) {
        if (rec.has.call(rec.set, k)) setBit(out, k);
      }
    } else {
      forEachKey(rec, (v) => {
        if (snapHas(mine, v)) setBit(out, v);
      });
    }
    return this.#allocateResult(out);
  }

  difference(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) return this.#bytewise(mine, theirs, mine.length, (a, b) => a & ~b);
    const out = mine.slice();
    if (popcount(mine) <= rec.size) {
      for (const k of setBits(mine)) {
        if (rec.has.call(rec.set, k)) clearBit(out, k);
      }
    } else {
      forEachKey(rec, (v) => {
        if (snapHas(mine, v)) clearBit(out, v);
      });
    }
    return this.#allocateResult(out);
  }

  symmetricDifference(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) {
      return this.#bytewise(mine, theirs, Math.max(mine.length, theirs.length), (a, b) => a ^ b);
    }
    // Same shape as Set.prototype.symmetricDifference: keys found in the
    // snapshot are removed and other keys are added. Duplicates don't toggle back.
    const removed = new Set();
    const added = new Set();
    forEachKey(rec, (v) => {
      if (snapHas(mine, v)) {
        removed.add(v + 0);
      } else {
        if (!isValidIndex(v)) throw new TypeError('set-like contains a non-index value');
        added.add(v + 0);
      }
    });
    const base = mine.slice();
    for (const k of removed) clearBit(base, k);
    return this.#fromMembers(base, added);
  }

  // --- predicates -----------------------------------------------------------

  isSubsetOf(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) {
      for (let i = 0; i < mine.length; i++) if (mine[i] & ~byteAt(theirs, i)) return false;
      return true;
    }
    if (popcount(mine) > rec.size) return false;
    for (const k of setBits(mine)) {
      if (!rec.has.call(rec.set, k)) return false;
    }
    return true;
  }

  isSupersetOf(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) {
      for (let i = 0; i < theirs.length; i++) if (theirs[i] & ~byteAt(mine, i)) return false;
      return true;
    }
    if (popcount(mine) < rec.size) return false;
    let result = true;
    forEachKey(rec, (v) => {
      if (!snapHas(mine, v)) { result = false; return true; }
      return false;
    });
    return result;
  }

  isDisjointFrom(other) {
    const { mine, theirs, rec } = this.#prologue(other);
    if (theirs) {
      const n = Math.min(mine.length, theirs.length);
      for (let i = 0; i < n; i++) if (mine[i] & theirs[i]) return false;
      return true;
    }
    if (popcount(mine) <= rec.size) {
      for (const k of setBits(mine)) {
        if (rec.has.call(rec.set, k)) return false;
      }
      return true;
    }
    let result = true;
    forEachKey(rec, (v) => {
      if (snapHas(mine, v)) { result = false; return true; }
      return false;
    });
    return result;
  }

  equals(other) {
    BitSet.#brand(this);
    BitSet.#otherBitSet(other);
    const a = this.#view();
    const b = other.#view();
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) if (byteAt(a, i) !== byteAt(b, i)) return false;
    return true;
  }

  // --- copying --------------------------------------------------------------

  slice(start = undefined, end = undefined) {
    BitSet.#brand(this);
    const [s0, e0] = this.#rangeArgs(start, end);
    const u8 = this.#view();
    const [s, e] = BitSet.#clampRange(u8, s0, e0);
    const n = Math.max(0, e - s);
    const out = new Uint8Array(bytesFor(n));
    for (let k = nextSet(u8, s); k !== -1 && k < e; k = nextSet(u8, k + 1)) setBit(out, k - s);
    return this.#allocateResult(out);
  }

  // --- iteration ------------------------------------------------------------

  values() {
    BitSet.#brand(this);
    this.#view(); // OOB → TypeError (TypedArray parity)
    return createBitSetIterator(this, 'value');
  }

  entries() {
    BitSet.#brand(this);
    this.#view();
    return createBitSetIterator(this, 'key+value');
  }

  forEach(callback, thisArg = undefined) {
    BitSet.#brand(this);
    if (typeof callback !== 'function') throw new TypeError('callback must be callable');
    let cursor = 0;
    for (;;) {
      const k = nextSet(this.#view(), cursor);
      if (k === -1) return;
      callback.call(thisArg, k, k, this);
      cursor = k + 1;
    }
  }

  // --- statics --------------------------------------------------------------

  static from(items, options = undefined) {
    let length;
    let maxLength;
    if (options !== undefined) {
      if (!isObject(options)) throw new TypeError('options must be an object');
      length = intArg(options.length, undefined, 'length');
      maxLength = intArg(options.maxLength, undefined, 'maxLength');
    }
    const indices = [];
    let max = -1;
    for (const v of items) {
      if (typeof v !== 'number' || !Number.isInteger(v)) throw new TypeError('items must be integral Numbers');
      if (v < 0 || v > MAX_INDEX) throw new RangeError('items must be in the range [0, 2^53 - 1]');
      indices.push(v + 0);
      if (v > max) max = v;
    }
    if (length === undefined) length = max + 1;
    if (maxLength !== undefined && maxLength < length) throw new RangeError('maxLength must be >= length');
    const result = new BitSet(length, maxLength === undefined ? undefined : { maxLength });
    let u8 = result.#view();
    for (const k of indices) {
      u8 = result.#ensureCapacity(u8, k);
      setBit(u8, k);
    }
    return result;
  }
}

Object.defineProperty(BitSet, 'length', { value: 0 });

for (const key of ['keys', Symbol.iterator]) {
  Object.defineProperty(BitSet.prototype, key, {
    value: BitSet.prototype.values, writable: true, enumerable: false, configurable: true,
  });
}

Object.defineProperty(BitSet.prototype, Symbol.toStringTag, {
  value: 'BitSet', writable: false, enumerable: false, configurable: true,
});

// ---------------------------------------------------------------------------
// %BitSetIteratorPrototype%

const BitSetIteratorPrototype = Object.create(IteratorPrototype);
const iterState = new WeakMap();

function createBitSetIterator(bs, kind) {
  const it = Object.create(BitSetIteratorPrototype);
  iterState.set(it, { bs, kind, cursor: 0, done: false });
  return it;
}

Object.defineProperties(BitSetIteratorPrototype, {
  next: {
    value: function next() {
      const st = iterState.get(this);
      if (st === undefined) throw new TypeError('not a BitSet Iterator');
      if (st.done) return { value: undefined, done: true };
      const k = iterNext(st.bs, st.cursor); // throws if OOB/detached (TypedArray parity)
      if (k === -1) {
        st.done = true;
        st.bs = undefined;
        return { value: undefined, done: true };
      }
      st.cursor = k + 1;
      return { value: st.kind === 'value' ? k : [k, k], done: false };
    },
    writable: true, enumerable: false, configurable: true,
  },
  [Symbol.toStringTag]: {
    value: 'BitSet Iterator', writable: false, enumerable: false, configurable: true,
  },
});

export default BitSet;
