import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "postgres";

const TOKEN_PREFIX = "plansplease_cli_";
const TOKEN_PATTERN = new RegExp(`^Bearer\\s+(${TOKEN_PREFIX}[A-Za-z0-9_-]+)$`, "i");

function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export function cliTokenHash(request: Request): Buffer | undefined {
  const token = TOKEN_PATTERN.exec(request.headers.get("authorization") ?? "")?.[1];
  return token ? hashToken(token) : undefined;
}

export async function issueCliCredential(sql: Sql, userId: string): Promise<string> {
  const secret = randomBytes(32).toString("base64url");
  await sql`
    insert into cli_credentials (token_hash, user_id)
    values (${hashToken(TOKEN_PREFIX + secret)}, ${userId})
  `;
  return secret;
}

export async function getCliUserId(sql: Sql, request: Request): Promise<string | undefined> {
  const hash = cliTokenHash(request);
  if (!hash) return undefined;

  const [credential] = await sql<{ user_id: string }[]>`
    select user_id from cli_credentials where token_hash = ${hash}
  `;
  return credential?.user_id;
}

export async function revokeCliCredential(sql: Sql, hash: Buffer): Promise<void> {
  await sql`delete from cli_credentials where token_hash = ${hash}`;
}

export function parseCliAuthorization(url: URL) {
  const { searchParams } = url;
  if (url.pathname !== "/cli/authorize" || url.hash || searchParams.size !== 2) return null;
  const redirectUri = searchParams.get("redirect_uri");
  const state = searchParams.get("state");
  const callback = redirectUri && URL.parse(redirectUri);
  if (
    !redirectUri ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/callback$/.test(redirectUri) ||
    !callback ||
    !callback.port ||
    !state ||
    !/^[A-Za-z0-9_-]{43}$/.test(state)
  ) {
    return null;
  }
  return { callback, state, path: `${url.pathname}${url.search}` };
}
