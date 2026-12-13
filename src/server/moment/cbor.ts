/**
 * Minimal bounds-checked RFC 8949 CBOR decoder for WebAuthn attestationObject
 * and COSE_Key payloads. Maps decode to `Map<unknown, unknown>` so negative
 * integer COSE keys (-1, -2, -3) remain numeric.
 */

export interface CborDecodeResult {
  value: unknown;
  nextOffset: number;
}

const MAX_CBOR_DEPTH = 16;
const MAX_COLLECTION_ITEMS = 1024;

function readUint(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  additionalInfo: number,
): { length: number; nextOffset: number } {
  if (additionalInfo < 24) {
    return { length: additionalInfo, nextOffset: offset };
  }
  if (additionalInfo === 24) {
    if (offset + 1 > bytes.byteLength) {
      throw new RangeError("Truncated CBOR uint8");
    }
    return { length: bytes[offset], nextOffset: offset + 1 };
  }
  if (additionalInfo === 25) {
    if (offset + 2 > bytes.byteLength) {
      throw new RangeError("Truncated CBOR uint16");
    }
    return { length: view.getUint16(offset, false), nextOffset: offset + 2 };
  }
  if (additionalInfo === 26) {
    if (offset + 4 > bytes.byteLength) {
      throw new RangeError("Truncated CBOR uint32");
    }
    return { length: view.getUint32(offset, false), nextOffset: offset + 4 };
  }
  if (additionalInfo === 27) {
    if (offset + 8 > bytes.byteLength) {
      throw new RangeError("Truncated CBOR uint64");
    }
    const big = view.getBigUint64(offset, false);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError("CBOR uint64 exceeds safe integer range");
    }
    return { length: Number(big), nextOffset: offset + 8 };
  }
  throw new TypeError(`Unsupported CBOR additional info: ${additionalInfo}`);
}

export function decodeCborItem(
  bytes: Uint8Array,
  startOffset = 0,
  depth = 0,
): CborDecodeResult {
  if (depth > MAX_CBOR_DEPTH) {
    throw new RangeError("CBOR nesting depth exceeded");
  }
  if (startOffset < 0 || startOffset >= bytes.byteLength) {
    throw new RangeError("CBOR unexpected end of input");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const initial = bytes[startOffset];
  const majorType = initial >> 5;
  const additionalInfo = initial & 0x1f;
  const { length, nextOffset } = readUint(
    bytes,
    view,
    startOffset + 1,
    additionalInfo,
  );

  switch (majorType) {
    case 0: // Unsigned integer
      return { value: length, nextOffset };

    case 1: // Negative integer (-1 - n)
      return { value: -1 - length, nextOffset };

    case 2: {
      // Byte string
      if (nextOffset + length > bytes.byteLength) {
        throw new RangeError("Truncated CBOR byte string");
      }
      return {
        value: bytes.subarray(nextOffset, nextOffset + length),
        nextOffset: nextOffset + length,
      };
    }

    case 3: {
      // UTF-8 text string
      if (nextOffset + length > bytes.byteLength) {
        throw new RangeError("Truncated CBOR text string");
      }
      const slice = bytes.subarray(nextOffset, nextOffset + length);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(slice);
      return { value: text, nextOffset: nextOffset + length };
    }

    case 4: {
      // Array
      if (length > MAX_COLLECTION_ITEMS) {
        throw new RangeError("CBOR array too large");
      }
      const items: unknown[] = [];
      let cursor = nextOffset;
      for (let i = 0; i < length; i += 1) {
        const item = decodeCborItem(bytes, cursor, depth + 1);
        items.push(item.value);
        cursor = item.nextOffset;
      }
      return { value: items, nextOffset: cursor };
    }

    case 5: {
      // Map
      if (length > MAX_COLLECTION_ITEMS) {
        throw new RangeError("CBOR map too large");
      }
      const map = new Map<unknown, unknown>();
      let cursor = nextOffset;
      for (let i = 0; i < length; i += 1) {
        const keyResult = decodeCborItem(bytes, cursor, depth + 1);
        const valResult = decodeCborItem(
          bytes,
          keyResult.nextOffset,
          depth + 1,
        );
        map.set(keyResult.value, valResult.value);
        cursor = valResult.nextOffset;
      }
      return { value: map, nextOffset: cursor };
    }

    case 7: {
      // Simple values / booleans / null
      if (additionalInfo === 20) return { value: false, nextOffset };
      if (additionalInfo === 21) return { value: true, nextOffset };
      if (additionalInfo === 22) return { value: null, nextOffset };
      if (additionalInfo === 23) return { value: undefined, nextOffset };
      throw new TypeError(
        `Unsupported CBOR simple/float info: ${additionalInfo}`,
      );
    }

    default:
      throw new TypeError(`Unsupported CBOR major type: ${majorType}`);
  }
}

export function decodeCbor(bytes: Uint8Array): unknown {
  const result = decodeCborItem(bytes, 0, 0);
  if (result.nextOffset !== bytes.byteLength) {
    throw new RangeError("Trailing bytes after CBOR root item");
  }
  return result.value;
}
