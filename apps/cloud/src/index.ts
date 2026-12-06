import postgres from "postgres";
import { startCloud } from "./server.ts";

const { DATABASE_URL: databaseUrl, PORT: port = "3001" } = process.env;
if (!databaseUrl || !URL.canParse(databaseUrl)) {
  throw new Error("Set DATABASE_URL to a PostgreSQL connection URL.");
}

const sql = postgres(databaseUrl, { connect_timeout: 5 });
try {
  await startCloud(sql, Number(port));
} catch (error) {
  await sql.end({ timeout: 0 });
  throw error;
}
