import { loadCatalogData } from "../src/catalog-data.js";
import { seedCatalog } from "../src/catalog-seed.js";
import { createDevelopmentPool } from "../src/db.js";

let pool;

try {
  const catalog = await loadCatalogData();
  pool = createDevelopmentPool();
  const counts = await seedCatalog(pool, catalog);
  console.log(`Seed complete. Loaded ${counts.restaurants} restaurants and ${counts.dishes} dishes.`);
} catch (error) {
  const code = typeof error?.code === "string" ? ` (database code ${error.code})` : "";
  console.error(`Catalog seed failed${code}. Connection details were not displayed.`);
  process.exitCode = 1;
} finally {
  if (pool) {
    await pool.end();
  }
}
