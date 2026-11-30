/** PIN hashing and random values for the server till. */
import { scrypt, randomBytes, timingSafeEqual, createHash, randomInt } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
// Tags skip letters and digits that look alike on a printed bill.
const TAG = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const crypto = {
  async hash(pin) {
    const salt = randomBytes(16);
    return { method: 'scrypt', salt: salt.toString('base64'), hash: (await derive(pin, salt, 32)).toString('base64') };
  },
  async verify(pin, secret) {
    if (secret.method !== 'scrypt') return false;
    const wanted = Buffer.from(secret.hash, 'base64');
    return timingSafeEqual(await derive(pin, Buffer.from(secret.salt, 'base64'), wanted.length), wanted);
  },
  token: () => randomBytes(32).toString('base64url'),
  digest: async (text) => createHash('sha256').update(text).digest('base64url'),
  tag: () => Array.from({ length: 3 }, () => TAG[randomInt(TAG.length)]).join(''),
};

export const uid = (prefix) => `${prefix}-${randomBytes(9).toString('base64url')}`;
export const randomPin = () => String(randomInt(100000, 1000000));
