import { readdir, readFile } from "node:fs/promises";
import type { Sql } from "postgres";

const migrationsDirectory = new URL("../migrations/", import.meta.url);

export async function migrate(sql: Sql, directory = migrationsDirectory): Promise<void> {
  const files = (await readdir(directory)).filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/.test(file));
  files.sort();

  await sql.begin("isolation level read committed", async (transaction) => {
    await transaction`select pg_advisory_xact_lock(hashtext('plansplease.cloud.schema_migrations'))`;
    await transaction`
      create table if not exists schema_migrations (
        filename text primary key,
        applied_at timestamptz not null default now()
      )
    `;
    const rows = await transaction<{ filename: string }[]>`select filename from schema_migrations`;
    const applied = new Set(rows.map(({ filename }) => filename));

    for (const file of files) {
      if (applied.has(file)) continue;
      const source = await readFile(new URL(file, directory), "utf8");
      if (source.trim()) await transaction.unsafe(source).simple();
      await transaction`insert into schema_migrations (filename) values (${file})`;
    }
  });
}
