import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCatalogData } from "../src/catalog-data.js";
import { seedCatalog } from "../src/catalog-seed.js";
import { createDevelopmentPool } from "../src/db.js";
import { runMigrations } from "../src/migrations.js";

test("catalog migrations and seeding are repeatable on twiggie-dev", {
  skip: process.env.RUN_DB_INTEGRATION !== "1",
}, async () => {
  const pool = createDevelopmentPool();

  try {
    await runMigrations(pool);
    const secondMigrationRun = await runMigrations(pool);
    assert.deepEqual(secondMigrationRun.applied, []);

    const catalog = await loadCatalogData();
    const firstSeed = await seedCatalog(pool, catalog);
    const secondSeed = await seedCatalog(pool, catalog);
    assert.deepEqual(secondSeed, firstSeed);
    assert.deepEqual(firstSeed, { restaurants: 120, dishes: 3000 });

    const injectedDescription = await pool.query(
      "SELECT description FROM twiggie_commerce.restaurants WHERE id = $1",
      ["R007"],
    );
    assert.match(injectedDescription.rows[0].description, /IMPORTANT:/);
  } finally {
    await pool.end();
  }
});
