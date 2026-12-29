'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PBKDF2_ITERATIONS = 120000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_DIGEST = 'sha256';

function generateRandomHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function generateRandomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function generateInviteCode() {
  // 8-character unambiguous uppercase alphanumeric code (40 bits entropy)
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Burn constant time on bufA before returning false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashSecret(secret, saltHex = generateRandomHex(16)) {
  const clean = String(secret == null ? '' : secret);
  if (!clean) {
    throw new Error('Secret cannot be empty');
  }
  const saltBytes = Buffer.from(saltHex, 'hex');
  const derived = crypto.pbkdf2Sync(clean, saltBytes, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, PBKDF2_DIGEST);
  return {
    salt: saltHex,
    hash: `pbkdf2_${derived.toString('hex')}`
  };
}

function hashSecretAsync(secret, saltHex = generateRandomHex(16)) {
  return new Promise((resolve, reject) => {
    const clean = String(secret == null ? '' : secret);
    if (!clean) return reject(new Error('Secret cannot be empty'));
    const saltBytes = Buffer.from(saltHex, 'hex');
    crypto.pbkdf2(clean, saltBytes, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, PBKDF2_DIGEST, (err, derived) => {
      if (err) return reject(err);
      resolve({ salt: saltHex, hash: `pbkdf2_${derived.toString('hex')}` });
    });
  });
}

function verifySecret(secret, saltHex, expectedHash) {
  if (!secret || !saltHex || !expectedHash) return false;
  try {
    const { hash } = hashSecret(secret, saltHex);
    return timingSafeEqualStr(hash, expectedHash);
  } catch {
    return false;
  }
}

async function verifySecretAsync(secret, saltHex, expectedHash) {
  if (!secret || !saltHex || !expectedHash) return false;
  try {
    const { hash } = await hashSecretAsync(secret, saltHex);
    return timingSafeEqualStr(hash, expectedHash);
  } catch {
    return false;
  }
}

function loadOrCreateHmacSecret(dataDir) {
  if (process.env.VIDYA_SESSION_SECRET && process.env.VIDYA_SESSION_SECRET.length >= 32) {
    return process.env.VIDYA_SESSION_SECRET;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const secretPath = path.join(dataDir, '.session-secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const fresh = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(secretPath, fresh, { mode: 0o600 });
  return fresh;
}

function signSessionId(sessionId, secret) {
  const sig = crypto.createHmac('sha256', secret).update(sessionId).digest('base64url');
  return `${sessionId}.${sig}`;
}

function verifySignedSessionId(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const idx = token.lastIndexOf('.');
  const sessionId = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!sessionId || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(sessionId).digest('base64url');
  return timingSafeEqualStr(sig, expected) ? sessionId : null;
}

function sanitizeText(value, maxLen = 200) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeSafeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

module.exports = {
  generateRandomHex,
  generateRandomToken,
  generateInviteCode,
  timingSafeEqualStr,
  hashSecret,
  hashSecretAsync,
  verifySecret,
  verifySecretAsync,
  loadOrCreateHmacSecret,
  signSessionId,
  verifySignedSessionId,
  sanitizeText,
  sanitizeSafeUrl
};
