#!/usr/bin/env node
/**
 * One database dump, in your hands.
 *
 * The deployed app relies on the database host's own backups. This script makes
 * a copy you hold: every table in the `public` schema, as gzipped JSON, in
 * `backups/sbfp-<timestamp>.json.gz` (or `SBFP_BACKUP_DIR`).
 *
 *   SUPABASE_DB_URL=… npm run db:backup
 *   npm run db:restore-check          # load the newest dump into a throwaway DB
 *
 * Run it once a month and keep the file somewhere that is not the database host.
 * The dump holds learner data (names, birth dates, weights), so treat the file
 * like the database itself: keep it private and delete old copies on a schedule.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import pg from "pg";
import { databaseUrlFromEnv, pgPoolOptions } from "./pg-connection.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = databaseUrlFromEnv(process.env);
if (!url) {
  console.error(
    "[backup] Set SUPABASE_DB_URL (or DATABASE_URL) to the database you want to dump.",
  );
  process.exit(1);
}

const quote = (name) => `"${String(name).replaceAll('"', '""')}"`;
const pool = new pg.Pool(pgPoolOptions(url, { max: 1 }));

try {
  const { rows: tables } = await pool.query(
    "select table_name from information_schema.tables " +
      "where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
  );
  const dump = { format: "sbfp-backup/v1", createdAt: new Date().toISOString(), tables: {} };
  let total = 0;
  for (const { table_name: table } of tables) {
    const { rows } = await pool.query(`select * from ${quote(table)}`);
    dump.tables[table] = rows;
    total += rows.length;
  }

  const dir = process.env.SBFP_BACKUP_DIR ?? join(root, "backups");
  mkdirSync(dir, { recursive: true });
  const stamp = dump.createdAt.replace(/:/g, "-").replace(/\..*$/, "");
  const file = join(dir, `sbfp-${stamp}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify(dump)));
  console.log(`[backup] ${tables.length} tables, ${total} rows -> ${file}`);
} finally {
  await pool.end();
}
