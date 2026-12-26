import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const passwordHashBytes = 64;
const scryptParameters = Object.freeze({
  cost: 32768,
  blockSize: 8,
  parallelization: 1,
  maxmem: 64 * 1024 * 1024,
});

export class TokenVerificationError extends Error {
  constructor(code) {
    super("The access token is invalid or expired.");
    this.code = code;
  }
}

export function validateTokenSecret(secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("AUTH_TOKEN_SECRET must contain at least 32 bytes.");
  }
}

export async function hashPassword(password) {
  if (typeof password !== "string") {
    throw new Error("Password must be a string.");
  }

  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt, passwordHashBytes, scryptParameters);
  return [
    "scrypt",
    scryptParameters.cost,
    scryptParameters.blockSize,
    scryptParameters.parallelization,
    salt.toString("base64url"),
    derivedKey.toString("base64url"),
  ].join("$");
}

export async function verifyPassword(password, encodedHash) {
  if (typeof password !== "string" || typeof encodedHash !== "string") {
    return false;
  }

  const [algorithm, cost, blockSize, parallelization, saltValue, keyValue, extra] =
    encodedHash.split("$");
  if (
    algorithm !== "scrypt"
    || cost !== String(scryptParameters.cost)
    || blockSize !== String(scryptParameters.blockSize)
    || parallelization !== String(scryptParameters.parallelization)
    || !saltValue
    || !keyValue
    || extra !== undefined
  ) {
    return false;
  }

  const salt = Buffer.from(saltValue, "base64url");
  const expectedKey = Buffer.from(keyValue, "base64url");
  if (salt.length !== 16 || expectedKey.length !== passwordHashBytes) {
    return false;
  }

  const actualKey = await scrypt(password, salt, passwordHashBytes, scryptParameters);
  return timingSafeEqual(actualKey, expectedKey);
}

function encodeSegment(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function issueAccessToken(
  userId,
  secret,
  { now = Date.now(), ttlSeconds = 3600 } = {},
) {
  validateTokenSecret(secret);
  const issuedAt = Math.floor(now / 1000);
  const header = encodeSegment({ alg: "HS256", typ: "JWT" });
  const payload = encodeSegment({
    sub: userId,
    iss: "twiggie-api",
    aud: "twiggie-api",
    iat: issuedAt,
    exp: issuedAt + ttlSeconds,
    jti: randomUUID(),
  });
  const content = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(content).digest("base64url");
  return `${content}.${signature}`;
}

export function verifyAccessToken(token, secret, { now = Date.now() } = {}) {
  validateTokenSecret(secret);
  if (typeof token !== "string" || token.length > 4096) {
    throw new TokenVerificationError("invalid_token");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw new TokenVerificationError("invalid_token");
  }

  let header;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    throw new TokenVerificationError("invalid_token");
  }
  if (
    header === null
    || typeof header !== "object"
    || header.alg !== "HS256"
    || header.typ !== "JWT"
  ) {
    throw new TokenVerificationError("invalid_token");
  }

  const content = `${parts[0]}.${parts[1]}`;
  const expectedSignature = createHmac("sha256", secret).update(content).digest();
  const providedSignature = Buffer.from(parts[2], "base64url");
  if (
    providedSignature.length !== expectedSignature.length
    || !timingSafeEqual(providedSignature, expectedSignature)
  ) {
    throw new TokenVerificationError("invalid_token");
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new TokenVerificationError("invalid_token");
  }

  if (
    payload === null
    || typeof payload !== "object"
    || Array.isArray(payload)
    || typeof payload.sub !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.sub)
    || payload.iss !== "twiggie-api"
    || payload.aud !== "twiggie-api"
    || !Number.isInteger(payload.exp)
    || payload.exp <= Math.floor(now / 1000)
  ) {
    throw new TokenVerificationError(
      payload !== null
      && typeof payload === "object"
      && Number.isInteger(payload.exp)
      && payload.exp <= Math.floor(now / 1000)
        ? "expired_token"
        : "invalid_token",
    );
  }

  return { userId: payload.sub, expiresAt: payload.exp };
}
