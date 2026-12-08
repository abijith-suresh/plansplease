import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { stripAccessTokenAuthorizationScheme } from "better-auth/oauth2";
import type { Sql } from "postgres";
import { type CloudAuth, MCP_DOCUMENT_SCOPE } from "./auth.ts";
import { createMcpDocumentTools } from "./mcp-document-tools.ts";

export function createHostedMcpHandler(
  sql: Sql,
  auth: CloudAuth,
  origin: string,
  allowLegacy: boolean
) {
  const resource = new URL("/mcp", origin);
  const transport = createMcpHandler(
    ({ authInfo }) => {
      const { userId } = authInfo?.extra ?? {};
      if (typeof userId !== "string" || !userId) throw new Error("MCP identity is missing");
      return createMcpDocumentTools(sql, userId, origin);
    },
    {
      legacy: allowLegacy ? "stateless" : "reject",
      // JSON escaping can expand an 8 MiB HTML string by up to six times.
      maxRequestBodySize: 50 * 1024 * 1024,
    }
  );
  const authorized = requireMcpAuth(
    auth,
    (request, claims) => {
      const token = stripAccessTokenAuthorizationScheme(request.headers.get("authorization") ?? "");
      const { azp: clientId, scope, sub: userId } = claims;
      if (!userId || typeof clientId !== "string" || !token) {
        return new Response(null, { status: 401 });
      }
      return transport.fetch(request, {
        authInfo: {
          token,
          clientId,
          scopes: typeof scope === "string" ? scope.split(" ") : [],
          resource,
          extra: { userId },
        },
      });
    },
    { resource: resource.href, requiredScopes: [MCP_DOCUMENT_SCOPE] }
  );

  return (request: Request) => {
    const requestOrigin = request.headers.get("origin");
    if (requestOrigin && requestOrigin !== origin) return new Response(null, { status: 403 });
    // Verify against the public URL even when the reverse proxy terminates TLS.
    return authorized(new Request(resource, request));
  };
}
