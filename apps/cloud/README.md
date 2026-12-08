# Plansplease cloud

Run `npm ci` from the repository root. From `apps/cloud`, start Postgres and the service.

```sh
docker compose up -d --wait
DATABASE_URL=postgres://plansplease:plansplease@127.0.0.1:5432/plansplease ALLOW_EMAIL_PASSWORD=true npm run dev
```

Check the service with `curl http://localhost:3001/health`, or open `http://localhost:3001/sign-in` in a browser. The dev command also reads variables from an optional `.env` file in this directory.

## Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Always | — | PostgreSQL connection URL (`postgres://` or `postgresql://`). |
| `PORT` | No | `3001` | HTTP port to bind. |
| `NODE_ENV` | No | — | Set to `production` in deployed environments. |
| `BETTER_AUTH_SECRET` | Production | Local dev fallback | Session signing secret (at least 32 characters in production). |
| `BETTER_AUTH_URL` | Production | `http://localhost:<PORT>` | Public base URL of this service. |
| `GITHUB_CLIENT_ID` | Production | — | GitHub OAuth App client ID. |
| `GITHUB_CLIENT_SECRET` | Production | — | GitHub OAuth App client secret. |
| `ALLOW_EMAIL_PASSWORD` | No | `false` | Set to `true` outside production to enable local email/password sign-in. Rejected in production. |
| `MCP_ALLOW_LEGACY_CLIENTS` | No | `false` | Enables dynamic client registration and the older stateless MCP transport for legacy clients. |

### GitHub OAuth callback URL

Register the GitHub OAuth App callback URL as:

```
<BETTER_AUTH_URL>/api/auth/callback/github
```

For local development on the default port, use `http://localhost:3001/api/auth/callback/github`.

## Hosted MCP

Connect your MCP client to `<BETTER_AUTH_URL>/mcp`. The client discovers the OAuth server, then opens the sign-in and consent flow. The public service URL uses HTTPS. Local loopback URLs can use HTTP.

The endpoint accepts clients that publish a Client ID Metadata Document. For clients that use dynamic registration, set `MCP_ALLOW_LEGACY_CLIENTS=true`.

## Integration tests

To run the integration tests, set `TEST_DATABASE_URL` or `DATABASE_URL` and run `npm test` from this directory. Test files run serially because Better Auth's schema check inspects the whole database while the tests create and remove temporary schemas. Run `docker compose down` to stop Postgres.
