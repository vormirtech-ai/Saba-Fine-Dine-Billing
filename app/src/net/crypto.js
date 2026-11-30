/**
 * PIN hashing and random values for the browser till. Browsers have no scrypt,
 * so this uses PBKDF2. It protects a stored PIN from being read back; it cannot
 * protect records from somebody who controls the browser they are stored in.
 */
const ROUNDS = 600_000;
const TAG = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const web = globalThis.crypto;

const toText = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const random = (size) => web.getRandomValues(new Uint8Array(size));
const urlSafe = (text) => text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function derive(pin, salt, rounds) {
  const key = await web.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await web.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256,
  ));
}

export const crypto = {
  async hash(pin) {
    const salt = random(16);
    return { method: 'pbkdf2', rounds: ROUNDS, salt: toText(salt), hash: toText(await derive(pin, salt, ROUNDS)) };
  },
  async verify(pin, secret) {
    if (secret.method !== 'pbkdf2') return false;
    const wanted = toBytes(secret.hash);
    const found = await derive(pin, toBytes(secret.salt), secret.rounds);
    let difference = wanted.length ^ found.length;
    for (let i = 0; i < found.length; i += 1) difference |= found[i] ^ wanted[i];
    return difference === 0;
  },
  token: () => urlSafe(toText(random(32))),
  digest: async (text) => urlSafe(toText(await web.subtle.digest('SHA-256', new TextEncoder().encode(text)))),
  // 32 characters divide 256 evenly, so every letter is equally likely.
  tag: () => [...random(3)].map((byte) => TAG[byte % TAG.length]).join(''),
};

export const uid = (prefix) => `${prefix}-${urlSafe(toText(random(9)))}`;

export function randomPin() {
  const limit = 4_294_000_000; // a multiple of 900,000 below 2^32 keeps every PIN equally likely
  for (;;) {
    const [value] = web.getRandomValues(new Uint32Array(1));
    if (value < Math.floor(limit / 900_000) * 900_000) return String(100_000 + (value % 900_000));
  }
}
