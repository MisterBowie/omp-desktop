import { x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { fromBase64 } from "./channel.js";

/** Validate a canonical Montgomery u-coordinate, including the low-order inputs. */
export function desktopFingerprint(encoded: string): string {
  const key = fromBase64(encoded);
  if (key.length !== 32 || BigInt("0x" + bytesToHex(key.slice().reverse())) >= (1n << 255n) - 19n) {
    throw new Error("invalid desktop key");
  }
  // The fixed public test scalar suffices to identify a zero shared secret.
  x25519.getSharedSecret(new Uint8Array(32).fill(42), key);
  return bytesToHex(sha256(key));
}
