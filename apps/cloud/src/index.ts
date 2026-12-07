import postgres from "postgres";
import { loadCloudConfig } from "./config.ts";
import { startCloud } from "./server.ts";

const config = loadCloudConfig(process.env);
const sql = postgres(config.databaseUrl, { connect_timeout: 5 });

try {
  await startCloud(sql, config.port, config);
} catch (error) {
  await sql.end({ timeout: 0 });
  throw error;
}
