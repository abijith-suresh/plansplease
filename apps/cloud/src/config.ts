export interface GitHubOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface CloudAppConfig {
  readonly isProduction: boolean;
  readonly betterAuthSecret: string;
  readonly betterAuthUrl: string;
  readonly github: GitHubOAuthConfig | undefined;
  readonly emailAndPasswordEnabled: boolean;
  readonly mcpAllowLegacyClients?: boolean;
}

export interface CloudConfig extends CloudAppConfig {
  readonly databaseUrl: string;
  readonly port: number;
}

const LOCAL_DEV_AUTH_SECRET = "plansplease-local-dev-auth-secret-not-for-production";

function parseNonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parsePort(value: string | undefined): number {
  const raw = parseNonEmpty(value) ?? "3001";
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid PORT "${raw}". Expected an integer between 0 and 65535.`);
  }
  return parsed;
}

function parseDatabaseUrl(value: string | undefined): string {
  const raw = parseNonEmpty(value);
  if (!raw || !URL.canParse(raw)) {
    throw new Error("Set DATABASE_URL to a PostgreSQL connection URL.");
  }
  const url = new URL(raw);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use the postgres:// or postgresql:// scheme.");
  }
  return raw;
}

function parseBaseUrl(value: string, label: string): string {
  if (!URL.canParse(value)) {
    throw new Error(`${label} must be a valid http:// or https:// URL.`);
  }
  const url = new URL(value);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(`${label} must be a clean http:// or https:// origin URL.`);
  }
  const pathname = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

function parseBooleanFlag(value: string | undefined, name: string): boolean {
  const raw = parseNonEmpty(value);
  if (raw === undefined || raw === "false") return false;
  if (raw === "true") return true;
  throw new Error(`${name} must be "true" or "false" when set.`);
}

export function loadCloudAppConfig(
  env: Record<string, string | undefined> = process.env,
  defaultPort = 3001
): CloudAppConfig {
  const {
    NODE_ENV,
    ALLOW_EMAIL_PASSWORD,
    BETTER_AUTH_SECRET,
    BETTER_AUTH_URL,
    GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET,
    MCP_ALLOW_LEGACY_CLIENTS,
  } = env;
  const isProduction = parseNonEmpty(NODE_ENV) === "production";
  const allowEmailPassword = parseBooleanFlag(ALLOW_EMAIL_PASSWORD, "ALLOW_EMAIL_PASSWORD");

  if (isProduction && allowEmailPassword) {
    throw new Error("ALLOW_EMAIL_PASSWORD cannot be enabled when NODE_ENV=production.");
  }

  const configuredSecret = parseNonEmpty(BETTER_AUTH_SECRET);
  if (isProduction && (!configuredSecret || configuredSecret.length < 32)) {
    throw new Error(
      "BETTER_AUTH_SECRET must be set to at least 32 characters when NODE_ENV=production."
    );
  }
  const betterAuthSecret = configuredSecret ?? LOCAL_DEV_AUTH_SECRET;

  const configuredUrl = parseNonEmpty(BETTER_AUTH_URL);
  if (isProduction && !configuredUrl) {
    throw new Error("BETTER_AUTH_URL must be set when NODE_ENV=production.");
  }
  const betterAuthUrl = configuredUrl
    ? parseBaseUrl(configuredUrl, "BETTER_AUTH_URL")
    : `http://localhost:${defaultPort === 0 ? 3001 : defaultPort}`;

  const githubClientId = parseNonEmpty(GITHUB_CLIENT_ID);
  const githubClientSecret = parseNonEmpty(GITHUB_CLIENT_SECRET);
  if (Boolean(githubClientId) !== Boolean(githubClientSecret)) {
    throw new Error("Set both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or neither.");
  }
  if (isProduction && (!githubClientId || !githubClientSecret)) {
    throw new Error(
      "GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set when NODE_ENV=production."
    );
  }

  const github =
    githubClientId && githubClientSecret
      ? { clientId: githubClientId, clientSecret: githubClientSecret }
      : undefined;

  return {
    isProduction,
    betterAuthSecret,
    betterAuthUrl,
    github,
    emailAndPasswordEnabled: !isProduction && allowEmailPassword,
    mcpAllowLegacyClients: parseBooleanFlag(MCP_ALLOW_LEGACY_CLIENTS, "MCP_ALLOW_LEGACY_CLIENTS"),
  };
}

export function loadCloudConfig(
  env: Record<string, string | undefined> = process.env
): CloudConfig {
  const { DATABASE_URL, PORT } = env;
  const databaseUrl = parseDatabaseUrl(DATABASE_URL);
  const port = parsePort(PORT);
  const appConfig = loadCloudAppConfig(env, port);
  return {
    ...appConfig,
    databaseUrl,
    port,
  };
}
