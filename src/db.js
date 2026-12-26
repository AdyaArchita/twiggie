import { Pool } from "pg";

export function createDevelopmentPool() {
  if (process.env.NEON_BRANCH_NAME !== "twiggie-dev") {
    throw new Error("Database scripts require NEON_BRANCH_NAME=twiggie-dev.");
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for database scripts.");
  }

  return new Pool({ connectionString, max: 4 });
}
