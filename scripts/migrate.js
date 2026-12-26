import { createDevelopmentPool } from "../src/db.js";
import { runMigrations } from "../src/migrations.js";

let pool;

try {
  pool = createDevelopmentPool();
  const result = await runMigrations(pool);
  console.log(`Migration complete. Applied ${result.applied.length} new migration(s).`);
} catch (error) {
  const code = typeof error?.code === "string" ? ` (database code ${error.code})` : "";
  console.error(`Migration failed${code}. Connection details were not displayed.`);
  process.exitCode = 1;
} finally {
  if (pool) {
    await pool.end();
  }
}
