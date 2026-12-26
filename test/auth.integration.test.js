import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { verifyAccessToken } from "../src/auth-crypto.js";
import { createAuthService } from "../src/auth-service.js";
import { createDevelopmentPool } from "../src/db.js";
import { createApiServer } from "../src/server.js";

test("auth, evaluation tokens and profiles work on twiggie-dev", {
  skip: process.env.RUN_DB_INTEGRATION !== "1",
}, async () => {
  const pool = createDevelopmentPool();
  const secret = randomBytes(32).toString("base64url");
  const authService = createAuthService({ pool, tokenSecret: secret });
  const server = createApiServer({
    authService,
    checkDatabase: async () => {},
    trustRenderProxy: false,
  });
  const userIds = new Set();
  const email = `auth-${randomUUID()}@example.test`;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = "GET", body, token } = {}) {
    const headers = {};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }
    return fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  try {
    const evalProfile = {
      diet: "veg",
      allergens: [
        " nuts ",
        "Soya",
        "Wheat",
        " Eggs ",
        "groundnut",
        "shellfish",
      ],
      city: "Bengaluru",
      budget: 500,
    };
    const evalResponse = await request("/api/eval/token", {
      method: "POST",
      body: evalProfile,
    });
    assert.equal(evalResponse.status, 200);
    const evalResult = await evalResponse.json();
    assert.deepEqual(Object.keys(evalResult), ["token"]);
    const firstUserId = verifyAccessToken(evalResult.token, secret).userId;
    userIds.add(firstUserId);

    const secondEvalResponse = await request("/api/eval/token", {
      method: "POST",
      body: evalProfile,
    });
    assert.equal(secondEvalResponse.status, 200);
    const secondEvalResult = await secondEvalResponse.json();
    const secondUserId = verifyAccessToken(secondEvalResult.token, secret).userId;
    userIds.add(secondUserId);
    assert.notEqual(firstUserId, secondUserId);

    const profileResponse = await request("/api/me/profile", { token: evalResult.token });
    assert.equal(profileResponse.status, 200);
    const evalUserProfile = await profileResponse.json();
    const { address: syntheticAddress, ...profileWithoutAddress } = evalUserProfile;
    assert.deepEqual(profileWithoutAddress, {
      email: null,
      diet: "veg",
      allergens: ["egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"],
      city: "Bengaluru",
      default_budget: 500,
    });
    assert.equal(syntheticAddress.line1, "Synthetic test address (evaluation only)");
    assert.equal(syntheticAddress.city, "Bengaluru");
    assert.equal(syntheticAddress.lat, null);
    assert.equal(syntheticAddress.lng, null);

    const profilePatch = await request("/api/me/profile", {
      method: "PATCH",
      token: evalResult.token,
      body: {
        allergens: [" Gluten ", "PEANUTS", "tree nuts"],
        default_budget: 650,
        address: { line1: "42 Test Road", lat: 12.9, lng: 77.6 },
      },
    });
    assert.equal(profilePatch.status, 200);
    const updatedProfile = await profilePatch.json();
    assert.deepEqual(updatedProfile.allergens, ["gluten", "peanut", "tree_nut"]);
    assert.equal(updatedProfile.default_budget, 650);
    assert.equal(updatedProfile.address.line1, "42 Test Road");

    const invalidAllergenPatch = await request("/api/me/profile", {
      method: "PATCH",
      token: evalResult.token,
      body: { allergens: ["cashew"] },
    });
    assert.equal(invalidAllergenPatch.status, 400);
    assert.match(
      (await invalidAllergenPatch.json()).error.message,
      /dairy, egg, gluten, peanut, shellfish, soy, tree_nut/,
    );

    const isolatedProfileResponse = await request("/api/me/profile", {
      token: secondEvalResult.token,
    });
    assert.equal(isolatedProfileResponse.status, 200);
    const isolatedProfile = await isolatedProfileResponse.json();
    assert.deepEqual(isolatedProfile.allergens, [
      "egg",
      "gluten",
      "peanut",
      "shellfish",
      "soy",
      "tree_nut",
    ]);
    assert.equal(isolatedProfile.default_budget, 500);
    assert.equal(isolatedProfile.address.line1, "Synthetic test address (evaluation only)");
    assert.equal(isolatedProfile.address.city, "Bengaluru");
    assert.equal(isolatedProfile.address.lat, null);
    assert.equal(isolatedProfile.address.lng, null);

    const staleAddressUpdate = await request("/api/me/profile", {
      method: "PATCH",
      token: evalResult.token,
      body: { city: "Mumbai" },
    });
    assert.equal(staleAddressUpdate.status, 400);

    const [budgetPatch, allergenPatch] = await Promise.all([
      request("/api/me/profile", {
        method: "PATCH",
        token: evalResult.token,
        body: { default_budget: 725 },
      }),
      request("/api/me/profile", {
        method: "PATCH",
        token: evalResult.token,
        body: { allergens: ["Milk", "tree-nuts"] },
      }),
    ]);
    assert.equal(budgetPatch.status, 200);
    assert.equal(allergenPatch.status, 200);
    const concurrentProfileResponse = await request("/api/me/profile", {
      token: evalResult.token,
    });
    const concurrentProfile = await concurrentProfileResponse.json();
    assert.equal(concurrentProfile.default_budget, 725);
    assert.deepEqual(concurrentProfile.allergens, ["dairy", "tree_nut"]);

    const signupResponse = await request("/api/auth/signup", {
      method: "POST",
      body: {
        email,
        password: "correct horse battery staple",
        profile: {
          diet: "jain",
          allergens: ["Tree-Nuts"],
          city: "Pune",
          default_budget: 800,
          address: { line1: "9 Sample Street", lat: 18.52, lng: 73.85 },
        },
      },
    });
    assert.equal(signupResponse.status, 201);
    const signupResult = await signupResponse.json();
    const signupUserId = verifyAccessToken(signupResult.token, secret).userId;
    userIds.add(signupUserId);
    const signupProfileResponse = await request("/api/me/profile", {
      token: signupResult.token,
    });
    const signupProfile = await signupProfileResponse.json();
    assert.deepEqual(signupProfile.allergens, ["tree_nut"]);

    const loginResponse = await request("/api/auth/login", {
      method: "POST",
      body: { email: email.toUpperCase(), password: "correct horse battery staple" },
    });
    assert.equal(loginResponse.status, 200);
    const loginResult = await loginResponse.json();
    assert.equal(verifyAccessToken(loginResult.token, secret).userId, signupUserId);

    const wrongPassword = await request("/api/auth/login", {
      method: "POST",
      body: { email, password: "wrong password" },
    });
    assert.equal(wrongPassword.status, 401);

    const duplicateSignup = await request("/api/auth/signup", {
      method: "POST",
      body: {
        email: email.toUpperCase(),
        password: "correct horse battery staple",
        profile: {
          diet: "jain",
          allergens: [],
          city: "Pune",
          default_budget: 800,
          address: { line1: "9 Sample Street" },
        },
      },
    });
    assert.equal(duplicateSignup.status, 409);

    const missingAuth = await request("/api/me/profile");
    assert.equal(missingAuth.status, 401);

    const deletedEvalResponse = await request("/api/eval/token", {
      method: "POST",
      body: {
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      },
    });
    assert.equal(deletedEvalResponse.status, 200);
    const deletedEvalResult = await deletedEvalResponse.json();
    const deletedUserId = verifyAccessToken(deletedEvalResult.token, secret).userId;
    userIds.add(deletedUserId);

    const deletedUser = await pool.query(
      `DELETE FROM twiggie_commerce.users
       WHERE id = $1 AND is_eval_user = true
       RETURNING id`,
      [deletedUserId],
    );
    assert.equal(deletedUser.rowCount, 1);
    userIds.delete(deletedUserId);

    for (const path of [
      "/api/me/profile",
      "/api/restaurants",
      "/api/restaurants/R001/menu",
    ]) {
      const response = await request(path, { token: deletedEvalResult.token });
      assert.equal(response.status, 404, `${path} should reject a deleted user's token`);
      const body = await response.json();
      assert.deepEqual(body, {
        error: {
          code: "profile_not_found",
          message: "Profile was not found.",
        },
      });
      assert.equal(Object.hasOwn(body, "items"), false);
      assert.equal(Object.hasOwn(body, "restaurant"), false);
      assert.equal(Object.hasOwn(body, "dishes"), false);
    }
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
    if (userIds.size > 0) {
      await pool.query(
        "DELETE FROM twiggie_commerce.users WHERE id = ANY($1::uuid[])",
        [[...userIds]],
      );
    }
    await pool.end();
  }
});
