import { Buffer } from "node:buffer";

// The list as phones read it: every site as a 64-bit hash, sorted, so a lookup
// is a binary search over a memory-mapped file. The Cornblock app reads the
// same bytes; keep the two in step.
//
//   bytes 0-3    "CBDL"
//   bytes 4-7    format version, u32 little endian (1)
//   bytes 8-15   number of sites, u64 little endian
//   bytes 16-23  when it was built, unix seconds, u64 little endian
//   bytes 24-31  zero
//   then         one u64 little endian hash per site, ascending

export const headerBytes = 32;
export const formatVersion = 1;
const magic = "CBDL";
const mask = 0xffffffffffffffffn;

/** FNV-1a 64 over the host's bytes, then a final mix so the bits spread evenly. */
export function hashDomain(domain) {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < domain.length; index += 1) {
    hash ^= BigInt(domain.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & mask;
  }
  hash ^= hash >> 33n;
  hash = (hash * 0xff51afd7ed558ccdn) & mask;
  hash ^= hash >> 33n;
  return hash;
}

export function encodeDomains(domains, { builtAt }) {
  const hashes = new BigUint64Array(domains.length);
  for (let index = 0; index < domains.length; index += 1) hashes[index] = hashDomain(domains[index]);
  hashes.sort();
  for (let index = 1; index < hashes.length; index += 1) {
    if (hashes[index] === hashes[index - 1]) throw new Error("Two sites share a hash, or a site is listed twice.");
  }

  const buffer = Buffer.alloc(headerBytes + hashes.length * 8);
  buffer.write(magic, 0, "latin1");
  buffer.writeUInt32LE(formatVersion, 4);
  buffer.writeBigUInt64LE(BigInt(hashes.length), 8);
  buffer.writeBigUInt64LE(BigInt(Math.floor(builtAt / 1000)), 16);
  for (let index = 0; index < hashes.length; index += 1) {
    buffer.writeBigUInt64LE(hashes[index], headerBytes + index * 8);
  }
  return buffer;
}

/** Checks the whole file, then answers lookups the way the phone does. */
export function openList(buffer) {
  if (buffer.length < headerBytes || buffer.toString("latin1", 0, 4) !== magic) throw new Error("Not a Cornblock list.");
  if (buffer.readUInt32LE(4) !== formatVersion) throw new Error("Unknown list format version.");
  const count = Number(buffer.readBigUInt64LE(8));
  if (buffer.length !== headerBytes + count * 8) throw new Error("The list is cut short or has extra bytes.");

  const at = (index) => buffer.readBigUInt64LE(headerBytes + index * 8);
  for (let index = 1; index < count; index += 1) {
    if (at(index) <= at(index - 1)) throw new Error("The list is not sorted.");
  }

  function has(domain) {
    const hash = hashDomain(domain);
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (at(middle) < hash) low = middle + 1;
      else high = middle;
    }
    return low < count && at(low) === hash;
  }

  return { count, builtAt: Number(buffer.readBigUInt64LE(16)) * 1000, has };
}
