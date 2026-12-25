import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

export async function runMigrations() {
  const adminUrl =
    process.env.DATABASE_ADMIN_URL ||
    "postgresql://pillloop_admin:pillloop_dev_password@127.0.0.1:5433/pillloop";

  const pool = new Pool({ connectionString: adminUrl });
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const migrationsDir = path.resolve(process.cwd(), "db/migrations");
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const exists = await pool.query(
        "SELECT 1 FROM schema_migrations WHERE filename = $1",
        [file]
      );
      if (exists.rowCount && exists.rowCount > 0) {
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf-8");
      await pool.query("BEGIN");
      try {
        await pool.query(sql);
        await pool.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [
          file,
        ]);
        await pool.query("COMMIT");
        console.log(`[migrate] applied ${file}`);
      } catch (err) {
        await pool.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log("[migrate] done");
      process.exit(0);
    })
    .catch((err) => {
      console.error("[migrate] failed", err);
      process.exit(1);
    });
}
