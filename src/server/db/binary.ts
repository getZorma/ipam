/** Umwandlung zwischen `bigint` (lib/ip) und `Buffer` (BINARY(16)-Spalten). */
import { fromBytes, toBytes } from '../../lib/ip/core';
import type { IpFamily, IpPrefix } from '../../lib/ip/types';

export function ipToBuffer(family: IpFamily, value: bigint): Buffer {
  return Buffer.from(toBytes(family, value));
}

export function bufferToIp(family: IpFamily, buffer: Uint8Array): bigint {
  return fromBytes(family, buffer);
}

/** Spaltenwerte `start`/`end` eines Prefix. */
export function prefixToBuffers(prefix: IpPrefix): { start: Buffer; end: Buffer } {
  return {
    start: ipToBuffer(prefix.family, prefix.start),
    end: ipToBuffer(prefix.family, prefix.end),
  };
}
