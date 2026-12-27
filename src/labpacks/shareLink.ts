import { byteLength } from "./canonicalize";
import { parseLabPackText, serializeLabPack } from "./integrity";
import type { LabPackContainer, LabPackValidationResult } from "./manifest";

export const LAB_PACK_SHARE_FRAGMENT_PREFIX = "#pslab-v1=" as const;
export const MAX_LAB_PACK_SHARE_FRAGMENT_CHARS = 32_768;
export const MAX_LAB_PACK_SHARE_PAYLOAD_BYTES = 24_000;

export interface LabPackShareEstimate {
  readonly payloadBytes: number;
  readonly estimatedFragmentCharacters: number;
  readonly allowed: boolean;
  readonly limitCharacters: number;
}

export function estimateLabPackShareFragment(container: LabPackContainer): LabPackShareEstimate {
  const text = serializeLabPack(container);
  const payloadBytes = byteLength(text);
  const base64Characters = Math.ceil(payloadBytes / 3) * 4;
  const estimatedFragmentCharacters = LAB_PACK_SHARE_FRAGMENT_PREFIX.length + base64Characters;
  return {
    payloadBytes,
    estimatedFragmentCharacters,
    allowed: payloadBytes <= MAX_LAB_PACK_SHARE_PAYLOAD_BYTES &&
      estimatedFragmentCharacters <= MAX_LAB_PACK_SHARE_FRAGMENT_CHARS,
    limitCharacters: MAX_LAB_PACK_SHARE_FRAGMENT_CHARS,
  };
}

export function encodeLabPackShareFragment(container: LabPackContainer): string {
  const text = serializeLabPack(container);
  const estimate = estimateLabPackShareFragment(container);
  if (!estimate.allowed) {
    throw new Error(
      `Lab Pack share fragment would require approximately ${estimate.estimatedFragmentCharacters} characters; limit is ${MAX_LAB_PACK_SHARE_FRAGMENT_CHARS}.`,
    );
  }
  const encoded = base64UrlEncode(new TextEncoder().encode(text));
  const fragment = `${LAB_PACK_SHARE_FRAGMENT_PREFIX}${encoded}`;
  if (fragment.length > MAX_LAB_PACK_SHARE_FRAGMENT_CHARS) throw new Error("Lab Pack share fragment exceeds its strict cap.");
  return fragment;
}

export function decodeLabPackShareFragment(fragment: string): LabPackValidationResult<LabPackContainer> {
  if (typeof fragment !== "string" || fragment.length > MAX_LAB_PACK_SHARE_FRAGMENT_CHARS ||
      !fragment.startsWith(LAB_PACK_SHARE_FRAGMENT_PREFIX)) {
    return { ok: false, error: "Lab Pack share fragment prefix or pre-decode size is invalid." };
  }
  const encoded = fragment.slice(LAB_PACK_SHARE_FRAGMENT_PREFIX.length);
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(encoded);
  } catch {
    return { ok: false, error: "Lab Pack share fragment is not valid base64url data." };
  }
  if (bytes.byteLength > MAX_LAB_PACK_SHARE_PAYLOAD_BYTES) {
    return { ok: false, error: `Lab Pack share payload exceeds ${MAX_LAB_PACK_SHARE_PAYLOAD_BYTES} decoded bytes.` };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, error: "Lab Pack share fragment is not valid UTF-8." };
  }
  return parseLabPackText(text);
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64UrlEncode(bytes: Uint8Array): string {
  let result = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const value = (first << 16) | (second << 8) | third;
    result += BASE64_ALPHABET[(value >>> 18) & 63];
    result += BASE64_ALPHABET[(value >>> 12) & 63];
    if (index + 1 < bytes.length) result += BASE64_ALPHABET[(value >>> 6) & 63];
    if (index + 2 < bytes.length) result += BASE64_ALPHABET[value & 63];
  }
  return result.replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) throw new Error("invalid base64url");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const output: number[] = [];
  for (let index = 0; index < normalized.length; index += 4) {
    const remaining = Math.min(4, normalized.length - index);
    const values = [0, 0, 0, 0];
    for (let offset = 0; offset < remaining; offset += 1) {
      const decoded = BASE64_ALPHABET.indexOf(normalized[index + offset]);
      if (decoded < 0) throw new Error("invalid base64url");
      values[offset] = decoded;
    }
    const combined = (values[0] << 18) | (values[1] << 12) | (values[2] << 6) | values[3];
    output.push((combined >>> 16) & 255);
    if (remaining >= 3) output.push((combined >>> 8) & 255);
    if (remaining === 4) output.push(combined & 255);
  }
  return Uint8Array.from(output);
}
