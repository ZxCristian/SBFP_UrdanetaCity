#!/usr/bin/env node
/**
 * Test one restore.
 *
 * A backup you have never restored is only a hope. This script takes a dump
 * (`npm run db:backup`), builds a throwaway in-memory Postgres (PGlite), applies
 * the real `migrations/`, loads every row from the dump, and compares the row
 * count of each table with the backup. Nothing touches the live database.
 *
 *   npm run db:restore-check                 # newest dump in backups/
 *   npm run db:restore-check -- path/to.json.gz
 *
 * It exits non-zero if any table is short, so it can run on a schedule.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.env.SBFP_BACKUP_DIR ?? join(root, "backups");
const quote = (name) => `"${String(name).replaceAll('"', '""')}"`;
const skipped = new Set(["_migrations"]);

function newestBackup() {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json.gz"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No backup in ${dir}. Run npm run db:backup first.`);
  }
  return join(dir, files[files.length - 1]);
}

const file = process.argv[2] ?? newestBackup();
const dump = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
if (dump?.format !== "sbfp-backup/v1" || typeof dump.tables !== "object") {
  throw new Error(`${file} is not an SBFP backup.`);
}

const { PGlite } = await import("@electric-sql/pglite");
const db = new PGlite();
await db.waitReady;

// The auth schema first, then the app's own migrations in order — the same
// shape the app builds on a fresh database.
const authSchema = join(root, "migrations", "auth", "0001_auth.sql");
const appMigrations = readdirSync(join(root, "migrations"))
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => join(root, "migrations", name));
for (const path of [authSchema, ...appMigrations]) {
  await db.exec(readFileSync(path, "utf8"));
}

let loaded = 0;
for (const [table, rows] of Object.entries(dump.tables)) {
  if (skipped.has(table) || !Array.isArray(rows)) continue;
  for (const row of rows) {
    const columns = Object.keys(row);
    if (columns.length === 0) continue;
    await db.query(
      `insert into ${quote(table)} (${columns.map(quote).join(", ")}) ` +
        `values (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      columns.map((column) => row[column]),
    );
    loaded += 1;
  }
}

let failed = 0;
const lines = [];
for (const [table, rows] of Object.entries(dump.tables)) {
  if (skipped.has(table) || !Array.isArray(rows)) continue;
  const { rows: counted } = await db.query(`select count(*)::int as n from ${quote(table)}`);
  const restored = Number(counted[0]?.n ?? -1);
  const same = restored === rows.length;
  if (!same) failed += 1;
  lines.push(`${same ? "ok  " : "FAIL"} ${table}: ${rows.length} in the backup, ${restored} restored`);
}

// Restored rows carry their original ids, so move each id sequence past them;
// otherwise the next insert would collide.
for (const table of Object.keys(dump.tables)) {
  if (skipped.has(table)) continue;
  try {
    const { rows } = await db.query("select pg_get_serial_sequence($1, 'id') as seq", [table]);
    const sequence = rows[0]?.seq;
    if (sequence) {
      await db.query(
        `select setval('${sequence}', coalesce((select max(id) from ${quote(table)}), 1), true)`,
      );
    }
  } catch {
    // A table without a serial id needs no sequence.
  }
}

await db.close();

console.log(`[restore-check] ${file}`);
for (const line of lines) console.log(`  ${line}`);
console.log(`[restore-check] ${loaded} rows loaded into a throwaway database.`);
if (failed > 0) {
  console.error(`[restore-check] ${failed} table(s) did not restore fully.`);
  process.exit(1);
}
console.log("[restore-check] every table restored. Keep this dump somewhere safe.");
