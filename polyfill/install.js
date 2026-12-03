// Installs the polyfill as globalThis.BitSet if the host doesn't provide one.
import { BitSet } from './bitset.js';

if (typeof globalThis.BitSet === 'undefined') {
  Object.defineProperty(globalThis, 'BitSet', {
    value: BitSet, writable: true, enumerable: false, configurable: true,
  });
}
