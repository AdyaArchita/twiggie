import { readdir, readFile } from "node:fs/promises";

const schemaName = "twiggie_commerce";
const migrationFilePattern = /^\d{3}_[a-z0-9_]+\.sql$/;

export async function runMigrations(
  pool,
  directory = new URL("../migrations/", import.meta.url),
) {
  const files = (await readdir(directory))
    .filter((file) => migrationFilePattern.test(file))
    .sort();
  if (files.length === 0) {
    throw new Error("No valid migration files were found.");
  }

  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${schemaName}.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const appliedResult = await client.query(
      `SELECT version FROM ${schemaName}.schema_migrations`,
    );
    const appliedVersions = new Set(appliedResult.rows.map((row) => row.version));
    const newlyApplied = [];

    for (const file of files) {
      const version = file.slice(0, -4);
      if (appliedVersions.has(version)) {
        continue;
      }

      const sql = await readFile(new URL(file, directory), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO ${schemaName}.schema_migrations (version) VALUES ($1)`,
          [version],
        );
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            "Migration failed and its transaction could not be rolled back.",
          );
        }
        throw error;
      }
      newlyApplied.push(version);
    }

    return { applied: newlyApplied };
  } finally {
    client.release();
  }
}
