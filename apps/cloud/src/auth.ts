import { betterAuth } from "better-auth";
import { PostgresJSDialect } from "kysely-postgres-js";
import type { Sql } from "postgres";
import type { CloudAppConfig } from "./config.ts";

export function createCloudAuth(sql: Sql, config: CloudAppConfig) {
  const baseOrigin = new URL(config.betterAuthUrl).origin;

  return betterAuth({
    appName: "plansplease",
    baseURL: config.betterAuthUrl,
    secret: config.betterAuthSecret,
    trustedOrigins: [baseOrigin],
    database: {
      // Reuse the existing postgres.js pool via Kysely rather than adding `pg`.
      dialect: new PostgresJSDialect({ postgres: sql }),
      type: "postgres",
      transaction: true,
    },
    emailAndPassword: {
      enabled: config.emailAndPasswordEnabled,
      minPasswordLength: 12,
    },
    session: {
      additionalFields: {
        signedInWithGitHub: { type: "boolean", defaultValue: false, input: false },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (_session, context) => {
            const { id } = context?.params ?? {};
            return {
              data: { signedInWithGitHub: context?.path === "/callback/:id" && id === "github" },
            };
          },
        },
      },
    },
    socialProviders: config.github
      ? {
          github: {
            clientId: config.github.clientId,
            clientSecret: config.github.clientSecret,
          },
        }
      : {},
    onAPIError: {
      errorURL: "/sign-in",
    },
    advanced: {
      // Schema is managed solely by numbered SQL migrations in apps/cloud/migrations/.
      database: {
        validateSchema: false,
      },
    },
  });
}

export type CloudAuth = ReturnType<typeof createCloudAuth>;
export type CloudSession = NonNullable<Awaited<ReturnType<CloudAuth["api"]["getSession"]>>>;
