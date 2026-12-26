import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  hashPassword,
  issueAccessToken,
  TokenVerificationError,
  validateTokenSecret,
  verifyAccessToken,
  verifyPassword,
} from "./auth-crypto.js";
import { CANONICAL_ALLERGENS } from "./allergens.js";

const allowedDiets = new Set(["veg", "jain", "eggetarian", "nonveg"]);
const canonicalAllergens = CANONICAL_ALLERGENS;
const browserSessionTtlMs = 30 * 60_000;
const browserRecentAuthenticationMs = 5 * 60_000;
const allergenAliases = new Map([
  ["dairy", ["dairy"]],
  ["egg", ["egg"]],
  ["eggs", ["egg"]],
  ["gluten", ["gluten"]],
  ["ground_nut", ["peanut"]],
  ["ground_nuts", ["peanut"]],
  ["groundnut", ["peanut"]],
  ["groundnuts", ["peanut"]],
  ["milk", ["dairy"]],
  ["peanut", ["peanut"]],
  ["peanuts", ["peanut"]],
  ["shellfish", ["shellfish"]],
  ["soy", ["soy"]],
  ["soya", ["soy"]],
  ["tree_nut", ["tree_nut"]],
  ["tree_nuts", ["tree_nut"]],
  ["wheat", ["gluten"]],
  ["nuts", ["peanut", "tree_nut"]],
]);
const canonicalCities = new Map([
  "bengaluru",
  "mumbai",
  "delhi",
  "hyderabad",
  "chennai",
  "pune",
].map((city) => [city, city[0].toUpperCase() + city.slice(1)]));

export class AuthServiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalidRequest(message) {
  return new AuthServiceError(400, "invalid_request", message);
}

function hashBrowserSession(token) {
  return createHash("sha256").update(token).digest("hex");
}

function createCsrfToken(token, secret) {
  return createHmac("sha256", secret)
    .update(`twiggie-browser-csrf:${token}`)
    .digest("base64url");
}

function requireObject(value, field) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidRequest(`${field} must be an object.`);
  }
}

function normalizeEmail(email) {
  if (typeof email !== "string" || email.length > 254) {
    throw invalidRequest("A valid email address is required.");
  }
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw invalidRequest("A valid email address is required.");
  }
  return normalized;
}

function validatePassword(password) {
  if (
    typeof password !== "string"
    || Buffer.byteLength(password, "utf8") < 12
    || Buffer.byteLength(password, "utf8") > 256
  ) {
    throw invalidRequest("Password must be between 12 and 256 bytes.");
  }
}

function normalizeCity(city) {
  if (typeof city !== "string") {
    throw invalidRequest("A supported city is required.");
  }
  const normalized = canonicalCities.get(city.trim().toLowerCase());
  if (!normalized) {
    throw invalidRequest("City must be one of the supported Twiggy cities.");
  }
  return normalized;
}

function normalizeAllergens(allergens) {
  if (
    !Array.isArray(allergens)
    || allergens.length > 32
    || allergens.some((value) => typeof value !== "string")
  ) {
    throw invalidRequest(
      `Allergens must be an array of at most 32 values from: ${canonicalAllergens.join(", ")}.`,
    );
  }

  const normalized = new Set();
  for (const value of allergens) {
    if (value.length === 0 || value.trim().length === 0 || value.length > 64) {
      throw invalidRequest(
        `Allergens must be one or more of: ${canonicalAllergens.join(", ")}.`,
      );
    }

    const alias = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const canonical = allergenAliases.get(alias);
    if (!canonical) {
      throw invalidRequest(
        `Allergens must be one or more of: ${canonicalAllergens.join(", ")}.`,
      );
    }
    for (const allergen of canonical) {
      normalized.add(allergen);
    }
  }
  return [...normalized].sort();
}

function budgetToPaise(value, fieldName) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100000) {
    throw invalidRequest(`${fieldName} must be between 0 and 100000 rupees.`);
  }
  const paise = Math.round(value * 100);
  if (!Number.isSafeInteger(paise) || Math.abs(value * 100 - paise) > 1e-7) {
    throw invalidRequest(`${fieldName} must have no more than two decimal places.`);
  }
  return paise;
}

function normalizeAddress(address, profileCity) {
  if (address === null) {
    return null;
  }
  requireObject(address, "address");

  const addressLine = address.line1;
  if (
    typeof addressLine !== "string"
    || addressLine.trim().length < 5
    || addressLine.trim().length > 200
  ) {
    throw invalidRequest("Address line must contain between 5 and 200 characters.");
  }

  const city = normalizeCity(address.city ?? profileCity);
  if (city !== profileCity) {
    throw invalidRequest("Address city must match the profile city.");
  }

  const hasLatitude = address.lat !== undefined && address.lat !== null;
  const hasLongitude = address.lng !== undefined && address.lng !== null;
  if (hasLatitude !== hasLongitude) {
    throw invalidRequest("Address latitude and longitude must be supplied together.");
  }
  if (
    hasLatitude
    && (
      typeof address.lat !== "number"
      || !Number.isFinite(address.lat)
      || address.lat < -90
      || address.lat > 90
      || typeof address.lng !== "number"
      || !Number.isFinite(address.lng)
      || address.lng < -180
      || address.lng > 180
    )
  ) {
    throw invalidRequest("Address coordinates are invalid.");
  }

  return {
    line1: addressLine.trim(),
    city,
    lat: hasLatitude ? address.lat : null,
    lng: hasLongitude ? address.lng : null,
  };
}

function normalizeProfile(input, { budgetField = "default_budget", requireAddress = false } = {}) {
  requireObject(input, "profile");
  if (!allowedDiets.has(input.diet)) {
    throw invalidRequest("Diet must be veg, jain, eggetarian or nonveg.");
  }

  const city = normalizeCity(input.city);
  const profile = {
    diet: input.diet,
    city,
    allergens: normalizeAllergens(input.allergens),
    defaultBudgetPaise: budgetToPaise(input[budgetField], budgetField),
    address: null,
  };

  if (requireAddress && (input.address === undefined || input.address === null)) {
    throw invalidRequest("A delivery address is required.");
  }
  if (input.address !== undefined) {
    profile.address = normalizeAddress(input.address, city);
  }
  return profile;
}

function profileResponse(row, allergens, address) {
  return {
    email: row.email,
    diet: row.diet,
    allergens,
    city: row.city,
    default_budget: Number(row.default_budget_paise) / 100,
    address: address
      ? {
          id: address.id,
          line1: address.address_line,
          city: address.city,
          lat: address.latitude,
          lng: address.longitude,
        }
      : null,
  };
}

async function withTransaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    try {
      const result = await action(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Database transaction failed and could not be rolled back.",
        );
      }
      throw error;
    }
  } finally {
    client.release();
  }
}

async function insertProfile(client, userId, profile) {
  await client.query(
    `INSERT INTO twiggie_commerce.user_profiles
      (user_id, diet, city, default_budget_paise)
     VALUES ($1, $2, $3, $4)`,
    [userId, profile.diet, profile.city, profile.defaultBudgetPaise],
  );

  if (profile.allergens.length > 0) {
    await client.query(
      `INSERT INTO twiggie_commerce.user_profile_allergens (user_id, allergen)
       SELECT $1, unnest($2::text[])`,
      [userId, profile.allergens],
    );
  }

  if (profile.address) {
    await client.query(
      `INSERT INTO twiggie_commerce.user_addresses
        (user_id, address_line, city, latitude, longitude, is_default)
       VALUES ($1, $2, $3, $4, $5, true)`,
      [
        userId,
        profile.address.line1,
        profile.address.city,
        profile.address.lat,
        profile.address.lng,
      ],
    );
  }
}

async function readProfile(client, userId) {
  const profileResult = await client.query(
    `SELECT u.email, p.diet, p.city, p.default_budget_paise
     FROM twiggie_commerce.users AS u
     JOIN twiggie_commerce.user_profiles AS p ON p.user_id = u.id
     WHERE u.id = $1`,
    [userId],
  );
  if (profileResult.rows.length === 0) {
    throw new AuthServiceError(404, "profile_not_found", "Profile was not found.");
  }

  const allergenResult = await client.query(
    `SELECT allergen FROM twiggie_commerce.user_profile_allergens
     WHERE user_id = $1 ORDER BY allergen`,
    [userId],
  );
  const addressResult = await client.query(
    `SELECT id, address_line, city, latitude, longitude
     FROM twiggie_commerce.user_addresses
     WHERE user_id = $1 AND is_default`,
    [userId],
  );
  return profileResponse(
    profileResult.rows[0],
    allergenResult.rows.map((row) => row.allergen),
    addressResult.rows[0] ?? null,
  );
}

function validateProfilePatch(patch, currentProfile) {
  requireObject(patch, "profile");
  const allowedFields = new Set(["diet", "allergens", "city", "default_budget", "address"]);
  if (Object.keys(patch).some((field) => !allowedFields.has(field))) {
    throw invalidRequest("Profile contains an unsupported field.");
  }
  if (Object.keys(patch).length === 0) {
    throw invalidRequest("At least one profile field is required.");
  }

  const next = {
    diet: currentProfile.diet,
    city: currentProfile.city,
    allergens: currentProfile.allergens,
    defaultBudgetPaise: budgetToPaise(currentProfile.default_budget, "default_budget"),
    address: currentProfile.address
      ? {
          line1: currentProfile.address.line1,
          city: currentProfile.address.city,
          lat: currentProfile.address.lat,
          lng: currentProfile.address.lng,
        }
      : null,
  };

  if (patch.diet !== undefined) {
    if (!allowedDiets.has(patch.diet)) {
      throw invalidRequest("Diet must be veg, jain, eggetarian or nonveg.");
    }
    next.diet = patch.diet;
  }
  if (patch.city !== undefined) {
    next.city = normalizeCity(patch.city);
  }
  if (patch.allergens !== undefined) {
    next.allergens = normalizeAllergens(patch.allergens);
  }
  if (patch.default_budget !== undefined) {
    next.defaultBudgetPaise = budgetToPaise(patch.default_budget, "default_budget");
  }
  if (Object.hasOwn(patch, "address")) {
    next.address = normalizeAddress(patch.address, next.city);
  } else if (next.city !== currentProfile.city && currentProfile.address) {
    throw invalidRequest("Provide a new address when changing the profile city.");
  }
  return next;
}

export function createAuthService({
  pool,
  tokenSecret = process.env.AUTH_TOKEN_SECRET,
  now = Date.now,
  tokenTtlSeconds = 3600,
}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("An authenticated database pool is required.");
  }
  validateTokenSecret(tokenSecret);

  const newToken = (userId) => issueAccessToken(userId, tokenSecret, {
    now: now(),
    ttlSeconds: tokenTtlSeconds,
  });

  return {
    async signup(input) {
      requireObject(input, "request");
      const email = normalizeEmail(input.email);
      validatePassword(input.password);
      const profile = normalizeProfile(input.profile, { requireAddress: true });
      const passwordHash = await hashPassword(input.password);

      let userId;
      try {
        userId = await withTransaction(pool, async (client) => {
          const result = await client.query(
            `INSERT INTO twiggie_commerce.users (email, password_hash, is_eval_user)
             VALUES ($1, $2, false)
             RETURNING id`,
            [email, passwordHash],
          );
          const id = result.rows[0].id;
          await insertProfile(client, id, profile);
          return id;
        });
      } catch (error) {
        if (error?.code === "23505") {
          throw new AuthServiceError(409, "email_already_registered", "Email is already registered.");
        }
        throw error;
      }
      return { token: newToken(userId) };
    },

    async login(input) {
      requireObject(input, "request");
      const email = normalizeEmail(input.email);
      validatePassword(input.password);
      const result = await pool.query(
        `SELECT id, password_hash
         FROM twiggie_commerce.users
         WHERE lower(email) = $1 AND NOT is_eval_user`,
        [email],
      );

      const user = result.rows[0];
      if (!user || !await verifyPassword(input.password, user.password_hash)) {
        if (!user) {
          await hashPassword(input.password);
        }
        throw new AuthServiceError(401, "invalid_credentials", "Email or password is incorrect.");
      }
      return { token: newToken(user.id) };
    },

    async createBrowserSession(input) {
      requireObject(input, "request");
      if (
        Object.keys(input).some((field) => !["email", "password"].includes(field))
      ) {
        throw invalidRequest("Browser login contains an unsupported field.");
      }
      const email = normalizeEmail(input.email);
      validatePassword(input.password);
      const result = await pool.query(
        `SELECT id, password_hash
         FROM twiggie_commerce.users
         WHERE lower(email) = $1 AND NOT is_eval_user`,
        [email],
      );
      const user = result.rows[0];
      if (!user || !await verifyPassword(input.password, user.password_hash)) {
        if (!user) {
          await hashPassword(input.password);
        }
        throw new AuthServiceError(401, "invalid_credentials", "Email or password is incorrect.");
      }

      const sessionToken = randomBytes(32).toString("base64url");
      const authenticatedAt = new Date(now());
      const expiresAt = new Date(authenticatedAt.getTime() + browserSessionTtlMs);
      await pool.query(
        `INSERT INTO twiggie_commerce.browser_sessions
          (user_id, token_hash, authenticated_at, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [user.id, hashBrowserSession(sessionToken), authenticatedAt, expiresAt],
      );
      return {
        userId: user.id,
        sessionToken,
        csrfToken: createCsrfToken(sessionToken, tokenSecret),
        expiresAt: expiresAt.toISOString(),
      };
    },

    async authenticateBrowserSession(sessionToken, { requireRecent = false } = {}) {
      if (typeof sessionToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) {
        throw new AuthServiceError(
          401,
          "browser_session_required",
          "Sign in on the approval page to continue.",
        );
      }

      const currentTime = new Date(now());
      const result = await pool.query(
        `UPDATE twiggie_commerce.browser_sessions AS s
         SET last_used_at = $2
         FROM twiggie_commerce.users AS u
         WHERE s.user_id = u.id
           AND s.token_hash = $1
           AND s.revoked_at IS NULL
           AND s.expires_at > $2
           AND NOT u.is_eval_user
         RETURNING s.user_id, s.authenticated_at`,
        [hashBrowserSession(sessionToken), currentTime],
      );
      const session = result.rows[0];
      if (!session) {
        throw new AuthServiceError(
          401,
          "browser_session_required",
          "Sign in on the approval page to continue.",
        );
      }
      if (
        requireRecent
        && new Date(session.authenticated_at).getTime()
          < currentTime.getTime() - browserRecentAuthenticationMs
      ) {
        throw new AuthServiceError(
          401,
          "reauthentication_required",
          "Sign in again on the approval page before approving this order.",
        );
      }
      return session.user_id;
    },

    createBrowserCsrfToken(sessionToken) {
      return createCsrfToken(sessionToken, tokenSecret);
    },

    verifyBrowserCsrfToken(sessionToken, providedToken) {
      if (typeof providedToken !== "string") {
        return false;
      }
      const expected = Buffer.from(createCsrfToken(sessionToken, tokenSecret));
      const provided = Buffer.from(providedToken);
      return expected.length === provided.length
        && timingSafeEqual(expected, provided);
    },

    async revokeBrowserSession(sessionToken) {
      if (typeof sessionToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) {
        return;
      }
      await pool.query(
        `UPDATE twiggie_commerce.browser_sessions
         SET revoked_at = $2
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashBrowserSession(sessionToken), new Date(now())],
      );
    },

    async createEvalToken(input) {
      const profile = normalizeProfile(input, { budgetField: "budget" });
      if (!profile.address) {
        profile.address = normalizeAddress({
          line1: "Synthetic test address (evaluation only)",
          city: profile.city,
        }, profile.city);
      }
      const userId = await withTransaction(pool, async (client) => {
        const result = await client.query(
          `INSERT INTO twiggie_commerce.users (email, password_hash, is_eval_user)
           VALUES (NULL, NULL, true)
           RETURNING id`,
        );
        const id = result.rows[0].id;
        await insertProfile(client, id, profile);
        return id;
      });
      return { token: newToken(userId) };
    },

    authenticate(token) {
      try {
        return verifyAccessToken(token, tokenSecret, { now: now() }).userId;
      } catch (error) {
        if (error instanceof TokenVerificationError) {
          const code = error.code === "expired_token" ? "token_expired" : "invalid_token";
          throw new AuthServiceError(401, code, "Access token is invalid or expired.");
        }
        throw error;
      }
    },

    async getProfile(userId) {
      return readProfile(pool, userId);
    },

    async updateProfile(userId, patch) {
      return withTransaction(pool, async (client) => {
        await client.query(
          `SELECT user_id FROM twiggie_commerce.user_profiles
           WHERE user_id = $1 FOR UPDATE`,
          [userId],
        );
        const currentProfile = await readProfile(client, userId);
        const next = validateProfilePatch(patch, currentProfile);
        await client.query(
          `UPDATE twiggie_commerce.user_profiles
           SET diet = $2, city = $3, default_budget_paise = $4, updated_at = now()
           WHERE user_id = $1`,
          [userId, next.diet, next.city, next.defaultBudgetPaise],
        );

        if (Object.hasOwn(patch, "allergens")) {
          await client.query(
            "DELETE FROM twiggie_commerce.user_profile_allergens WHERE user_id = $1",
            [userId],
          );
          if (next.allergens.length > 0) {
            await client.query(
              `INSERT INTO twiggie_commerce.user_profile_allergens (user_id, allergen)
               SELECT $1, unnest($2::text[])`,
              [userId, next.allergens],
            );
          }
        }

        if (Object.hasOwn(patch, "address")) {
          if (next.address === null) {
            await client.query(
              "DELETE FROM twiggie_commerce.user_addresses WHERE user_id = $1 AND is_default",
              [userId],
            );
          } else {
            const existing = await client.query(
              "SELECT id FROM twiggie_commerce.user_addresses WHERE user_id = $1 AND is_default",
              [userId],
            );
            if (existing.rows.length > 0) {
              await client.query(
                `UPDATE twiggie_commerce.user_addresses
                 SET address_line = $2, city = $3, latitude = $4, longitude = $5, updated_at = now()
                 WHERE id = $1`,
                [
                  existing.rows[0].id,
                  next.address.line1,
                  next.address.city,
                  next.address.lat,
                  next.address.lng,
                ],
              );
            } else {
              await client.query(
                `INSERT INTO twiggie_commerce.user_addresses
                  (user_id, address_line, city, latitude, longitude, is_default)
                 VALUES ($1, $2, $3, $4, $5, true)`,
                [userId, next.address.line1, next.address.city, next.address.lat, next.address.lng],
              );
            }
          }
        }

        return readProfile(client, userId);
      });
    },
  };
}
