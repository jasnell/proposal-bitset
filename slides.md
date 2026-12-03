---
theme: default
title: "TC39 Proposal: BitSet"
info: |
  A built-in set of non-negative integers, stored as bits in an ArrayBuffer.
  Stage 0 — Seeking Stage 1
class: text-center
---

# BitSet

A TC39 Proposal

Stage 0 — Seeking Stage 1

James M Snell

---

# The Problem

Dense integer sets are everywhere, and JavaScript has no good way to express them

Graph search, compiler dataflow, ECS component masks, Bloom filters, Arrow validity bitmaps, bitboards

```js
// A visited set over 1M node IDs
const visited = new Set();              // tens of bytes per member

const bits = new Uint32Array(1 << 15);  // 128 KB, but...
bits[i >>> 5] |= 1 << (i & 31);         // add
(bits[i >>> 5] >>> (i & 31)) & 1;       // has
```

Every project rewrites these helpers. Easy to get wrong: `>>` vs `>>>`, bit 31, the tail word.

---

# The Problem

Counting and scanning fall back to software

```js
function popcount32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
```

- `Math.clz32` exists; popcount and count-trailing-zeros don't
- Userland works one 32-bit word at a time; engines could use 64-bit words and SIMD
- `BigInt` as a bit vector is immutable: every update allocates

---

# The Proposal

A built-in set of non-negative integers, stored as bits in an `ArrayBuffer`

```js
const visited = new BitSet(1024);
visited.add(42).add(7);
visited.has(42);              // true
visited.size;                 // 2
[...visited];                 // [7, 42]

const a = BitSet.from([1, 2, 3]);
const b = BitSet.from([2, 3, 4]);
a.intersection(b);            // new BitSet {2, 3}
a.and(b);                     // a is now {2, 3}

new Set([1, 99]).union(a);    // Set {1, 99, 2, 3}
```

Not a TypedArray. No indexed access; everything goes through methods.

---

# API

```js
new BitSet(length?)
new BitSet(length, { maxLength })              // growable
new BitSet(buffer, byteOffset?, byteLength?)   // view
BitSet.from(indices, { length, maxLength }?)

buffer  byteOffset  byteLength  length  size
has(i)  add(i)  delete(i)  toggle(i)  clear()
fill()  clearRange()  toggleRange()  count()                  // ranges [start, end)
nextSetBit()  nextClearBit()  previousSetBit()  previousClearBit()  first()  last()

and()  or()  xor()  andNot()  not()  shiftLeft()  shiftRight()  // in place
union()  intersection()  difference()  symmetricDifference()   // copying
isSubsetOf()  isSupersetOf()  isDisjointFrom()  equals()

slice()  values()  keys()  entries()  forEach()
```

---

# Layout and Capacity

Bit `i` is in byte `byteOffset + floor(i / 8)` at position `i % 8`, LSB first

- Endian-independent; matches Apache Arrow
- On little-endian hardware, identical to an array of 64-bit words

```js
// Count nulls in an Arrow column without copying
const valid = new BitSet(validity.buffer, validity.byteOffset, validity.byteLength);
const nulls = rowCount - valid.count(0, rowCount);
```

Capacity comes from the buffer: `length` is always `byteLength * 8`

```js
new BitSet(10).length;        // 16
```

No partial final byte, ever

---

# Backing Buffers

| Buffer | Capacity | Mutation |
| --- | --- | --- |
| Fixed-length | Fixed; adding past it throws `RangeError` | Yes |
| Resizable, length-tracking view | Grows on demand, up to `maxByteLength` | Yes |
| Immutable | Fixed | Every mutator throws `TypeError` |

```js
const seen = new BitSet(0, { maxLength: 1 << 20 });
seen.add(1000);               // buffer grows to 126 bytes

const frozen = new BitSet(buf.transferToImmutable());
frozen.has(3);                // fine
frozen.add(3);                // TypeError, even if 3 is already present
```

`add`, `toggle`, `or`, `xor` can grow. Nothing shrinks automatically.

---

# Set Interop

`BitSet` is set-like: `size`, `has`, `keys`

```js
const bs = BitSet.from([1, 2, 3]);

new Set(['a', 2]).intersection(bs);   // Set {2}
bs.union(new Set([10]));              // BitSet {1, 2, 3, 10}

bs.has('2');                          // false
bs.add('2');                          // TypeError
```

- `has` / `delete` return `false` for anything that isn't an in-range integer
- Copying methods and predicates accept any set-like; in-place methods require a `BitSet`
- Different lengths: the shorter operand is zero-extended
- `or` / `xor` that would drop bits from a set that can't grow throw before writing

---

# Designed to Be Fast

- Validate everything up front, then compute with nothing observable
  - No coercion: integer arguments must be integral Numbers
  - No getters, no `valueOf`, no `Symbol.species`, no callbacks
- Algorithms specified over abstract bit indices, not word loops
- Aliased operands behave as if copied first
- Generic set-like paths snapshot the receiver before calling user code

Engines are free to use word-at-a-time loops, SIMD, `popcnt`, `tzcnt`

---

# Why Not...

**A TypedArray?**
Elements are at least a byte wide. `map`, `sort`, `reduce` aren't useful for bits.

**A library?**
One 32-bit word at a time, no SIMD, and no shared type for APIs to exchange.

**[Bitwise Counting](https://github.com/js-choi/proposal-popcount)?**
Complementary. Scalar popcount and ctz for single integers; `BitSet` is the container.

---

# Open Questions

- `Atomics` operations for `SharedArrayBuffer`-backed sets
- Bit-granular copy between sets
- Copying results: inherit the receiver's resizability (current), or always fixed-length like TypedArray copies?
- Dependency on Immutable ArrayBuffer (Stage 2.7)
- HTML structured clone

---

# Scope

**Non-goals**

- Compressed representations (Roaring, run-length)
- Rank / select
- Configurable bit order

**Related work**

- `Set` methods (ES2025)
- Resizable `ArrayBuffer`, Immutable `ArrayBuffer`
- `DataView`
- Bitwise Counting proposal
- Java `BitSet`, C++ `std::bitset`, Apache Arrow bitmaps

---
layout: center
class: text-center
---

# BitSet

Stage 1?

<br>

[Proposal](https://github.com/jasnell/proposal-bitset)
