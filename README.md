# BitSet

A built-in set of non-negative integers, stored as bits in an `ArrayBuffer`.

**Stage:** 0  
**Champion:** _TBD_

[Spec text](./spec.emu) · [Polyfill](./polyfill) · [Tests](./test)

## Motivation

Dense integer sets show up in graph search, compiler dataflow, ECS component
masks, Bloom filters, Arrow validity bitmaps, and bitboards. The natural
representation is one bit per member, and JavaScript has no good way to
express it:

- `Set<number>` costs tens of bytes per member and has no bulk operations.
- `Uint32Array` with hand-written bit math is compact but error-prone, and
  every project rewrites the same helpers.
- `BigInt` is immutable, so every update allocates.

None of these can use hardware popcount or bit scanning, and userland code
is limited to 32-bit words.

## Overview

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

`BitSet` implements the set-like protocol, so it works with the ES2025 `Set`
methods in both directions. It is not a TypedArray and has no indexed access.

```js
// Construction
new BitSet(length?)
new BitSet(length, { maxLength })              // growable
new BitSet(buffer, byteOffset?, byteLength?)   // view over an (Shared)ArrayBuffer
BitSet.from(indices, { length, maxLength }?)

// Properties
buffer  byteOffset  byteLength
length                                         // capacity in bits
size                                           // number of members

// Elements
has(i)  add(i)  delete(i)  toggle(i)  clear()

// Ranges [start, end)
fill()  clearRange()  toggleRange()  count()

// Scanning (-1 if none)
nextSetBit(from?)  nextClearBit(from?)  previousSetBit(from?)  previousClearBit(from?)
first()  last()

// In place, other must be a BitSet
and(other)  or(other)  xor(other)  andNot(other)  not()  shiftLeft(n)  shiftRight(n)

// Copying, other may be any set-like
union(other)  intersection(other)  difference(other)  symmetricDifference(other)

// Predicates
isSubsetOf(other)  isSupersetOf(other)  isDisjointFrom(other)  equals(other)

// Other
slice(start?, end?)  values()  keys()  entries()  forEach(cb, thisArg?)
```

## Design

**Layout.** Bit `i` is in byte `byteOffset + floor(i / 8)` at position
`i % 8`, LSB first. This is endian-independent, matches Arrow, and on
little-endian hardware is identical to an array of 64-bit words.

**Capacity comes from the buffer.** `length` is always `byteLength * 8`, so
`new BitSet(10).length` is 16. There is never a partial final byte to handle.

**Backing buffers.**
- *Fixed-length*: adding past capacity throws `RangeError`.
- *Resizable*: a length-tracking view grows the buffer as needed, up to
  `maxByteLength`. `add`, `toggle`, `or` and `xor` can grow; nothing shrinks
  automatically.
- *Immutable* ([proposal](https://github.com/tc39/proposal-immutable-arraybuffer)):
  reads work; every mutating method throws `TypeError`, even if it would be a
  no-op. Copying methods return mutable sets.

**Set interop.** `has` and `delete` return `false` for any value that isn't
an in-range integer, since `Set` methods call them with arbitrary values.
Operands of different lengths are zero-extended. If `or`/`xor` would drop
bits from a set that can't grow, it throws before writing.

**No coercion.** Integer arguments must be integral Numbers. Nothing calls
`valueOf`, so argument validation never runs user code.

**Optimizable.** Each method validates everything up front, then computes
with no observable side effects: no getters, no species, no user callbacks.
Engines can use word-at-a-time loops, SIMD, `popcnt`, and `tzcnt`. Generic
set-like paths snapshot the receiver before calling user code.

## FAQ

**Why not a TypedArray?**
TypedArray elements are at least a byte wide, and its methods (`map`, `sort`,
`reduce`) aren't useful for bits.

**Why not a library?**
A library processes one 32-bit word at a time and can't use SIMD. A built-in
can run a bulk operation as one native loop. A standard type also lets APIs
exchange bitsets.

**How does this relate to [Bitwise Counting](https://github.com/js-choi/proposal-popcount)?**
They're complementary. That proposal adds scalar popcount and ctz for single
integers; `BitSet` is a container with bulk operations over many bits.

**Why `has`/`add`/`delete`?**
So `BitSet` works as a `Set`. For the same reason, `add` returns `this`.

**SharedArrayBuffer?**
Supported, with non-atomic access like TypedArray bulk methods.

## Open questions

- `Atomics` operations for shared bitsets.
- Bit-granular copy between sets.
- Whether copying results should inherit the receiver's resizability (current
  behavior) or always be fixed-length, as TypedArray copies are.
- Dependency on Immutable ArrayBuffer (Stage 2.7).
- HTML structured clone support.

## Running the tests

```sh
npm test   # Node 22+
```
