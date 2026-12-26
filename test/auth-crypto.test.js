import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  hashPassword,
  issueAccessToken,
  verifyAccessToken,
  verifyPassword,
} from "../src/auth-crypto.js";

test("password hashes use a salted slow hash and verify safely", async () => {
  const password = "correct horse battery staple";
  const firstHash = await hashPassword(password);
  const secondHash = await hashPassword(password);

  assert.match(firstHash, /^scrypt\$32768\$8\$1\$/);
  assert.notEqual(firstHash, secondHash);
  assert.ok(!firstHash.includes(password));
  assert.equal(await verifyPassword(password, firstHash), true);
  assert.equal(await verifyPassword("wrong password", firstHash), false);
  assert.equal(await verifyPassword(password, "invalid-hash"), false);
});

test("signed access tokens expire and reject tampering", () => {
  const secret = Buffer.alloc(32, 0x3a).toString("base64url");
  const issuedAt = 1_800_000_000_000;
  const token = issueAccessToken(randomUUID(), secret, {
    now: issuedAt,
    ttlSeconds: 60,
  });

  assert.equal(verifyAccessToken(token, secret, { now: issuedAt + 59_000 }).expiresAt, 1_800_000_060);
  assert.throws(
    () => verifyAccessToken(token, secret, { now: issuedAt + 60_000 }),
    (error) => error.code === "expired_token",
  );
  assert.throws(
    () => verifyAccessToken(`${token}x`, secret, { now: issuedAt }),
    (error) => error.code === "invalid_token",
  );
  assert.throws(() => issueAccessToken(randomUUID(), "short"), /32 bytes/);
});

test("signed tokens with non-object headers or payloads are rejected", () => {
  const secret = Buffer.alloc(32, 0x4b).toString("base64url");
  const sign = (header, payload) => {
    const content = [
      Buffer.from(JSON.stringify(header)).toString("base64url"),
      Buffer.from(JSON.stringify(payload)).toString("base64url"),
    ].join(".");
    const signature = createHmac("sha256", secret).update(content).digest("base64url");
    return `${content}.${signature}`;
  };

  assert.throws(
    () => verifyAccessToken(sign(null, {}), secret),
    (error) => error.code === "invalid_token",
  );
  assert.throws(
    () => verifyAccessToken(sign({ alg: "HS256", typ: "JWT" }, null), secret),
    (error) => error.code === "invalid_token",
  );
});

test("tokens signed with another secret or unexpected algorithm are invalid", () => {
  const secret = Buffer.alloc(32, 0x5c).toString("base64url");
  const anotherSecret = Buffer.alloc(32, 0x6d).toString("base64url");
  const token = issueAccessToken(randomUUID(), secret);
  const sign = (header, payload) => {
    const content = [
      Buffer.from(JSON.stringify(header)).toString("base64url"),
      Buffer.from(JSON.stringify(payload)).toString("base64url"),
    ].join(".");
    const signature = createHmac("sha256", secret).update(content).digest("base64url");
    return `${content}.${signature}`;
  };
  const unexpectedAlgorithmToken = sign(
    { alg: "none", typ: "JWT" },
    {
      sub: randomUUID(),
      iss: "twiggie-api",
      aud: "twiggie-api",
      exp: Math.floor(Date.now() / 1000) + 60,
    },
  );

  assert.throws(
    () => verifyAccessToken(token, anotherSecret),
    (error) => error.code === "invalid_token",
  );
  assert.throws(
    () => verifyAccessToken(unexpectedAlgorithmToken, secret),
    (error) => error.code === "invalid_token",
  );
});
