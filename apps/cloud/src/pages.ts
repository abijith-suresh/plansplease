import type { CloudSession } from "./auth.ts";
import { ACCOUNT_QUOTA_BYTES, type DocumentSummary } from "./documents.ts";

export interface SignInPageOptions {
  readonly githubEnabled: boolean;
  readonly emailAndPasswordEnabled: boolean;
  readonly error?: string | undefined;
  readonly email?: string | undefined;
  readonly oauthQuery?: string | undefined;
}

export interface WorkspacePageOptions {
  readonly documents: readonly DocumentSummary[];
  readonly usedBytes: number;
  readonly error?: string | undefined;
}

export interface ErrorPageOptions {
  readonly status: number;
  readonly title: string;
  readonly message: string;
  readonly backHref?: string | undefined;
  readonly backLabel?: string | undefined;
}

const icon = (body: string, size = 16) =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const MARK = `<svg class="brand-mark" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><rect class="brand-mark-bg" width="22" height="22" rx="6"/><path class="brand-mark-glyph" d="M7.5 5.5h4.75L15 8.25V16.5H7.5z M12 5.75V8.5h2.75" fill="none" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

const GITHUB_ICON = `<svg class="icon" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M9 19c-4.3 1.5-4.3-2.5-6-3m12 6v-3.7c0-1 .1-1.4-.5-2 2.7-.3 5.5-1.3 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.1s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.1A4.6 4.6 0 0 0 4 9.3c0 4.6 2.8 5.7 5.5 6-.6.6-.6 1.2-.5 2V21.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>`;
const DOCUMENTS_ICON = icon(
  '<path d="M4.5 2.5h4.75l2.25 2.25v8.75h-7z"/><path d="M9 2.75V5h2.25"/><path d="M6.5 8.5h3M6.5 10.75h3"/>'
);
const FILE_ICON = icon('<path d="M4.5 2.5h4.75l2.25 2.25v8.75h-7z"/><path d="M9 2.75V5h2.25"/>');
const FOLDER_ICON = icon(
  '<path d="M2.5 4.25c0-.4.34-.75.75-.75h2.9l1.35 1.5h5.25c.41 0 .75.34.75.75v6.5c0 .41-.34.75-.75.75H3.25a.75.75 0 0 1-.75-.75z"/>'
);
const COPY_ICON = icon(
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5H9A1.5 1.5 0 0 1 10.5 3v.5"/>'
).replace('class="icon"', 'class="icon icon-copy"');
const CHECK_ICON = icon('<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>').replace(
  'class="icon"',
  'class="icon icon-check"'
);
const TRASH_ICON = icon(
  '<path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4.25 4.25l.6 8.6c.05.53.48.9 1 .9h4.3c.52 0 .95-.37 1-.9l.6-8.6"/>'
);
const SIGN_OUT_ICON = icon(
  '<path d="M6.25 13.5H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h2.75"/><path d="M10.5 11 13.5 8l-3-3M13.25 8H6.5"/>'
);
const TERMINAL_ICON = icon(
  '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.75"/><path d="m4.75 6.5 2 1.75-2 1.75M8.5 10h2.75"/>',
  20
);
const ALERT_ICON = icon('<circle cx="8" cy="8" r="6"/><path d="M8 5v3.5M8 10.75v.01"/>');

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeImageUrl(value: string | null | undefined): string | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const parsed = new URL(value);
  return parsed.protocol === "https:" ? parsed.href : undefined;
}

function brand(href: string): string {
  return `<a class="brand" href="${escapeHtml(href)}">${MARK}<span class="wordmark" translate="no">plansplease</span></a>`;
}

function alert(message: string | undefined): string {
  return message
    ? `<p class="alert" role="alert">${ALERT_ICON}<span>${escapeHtml(message)}</span></p>`
    : "";
}

function documentShell(title: string, body: string, scriptPath?: string): string {
  const scriptTag = scriptPath ? `\n  <script src="${escapeHtml(scriptPath)}" defer></script>` : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)}</title>
  <link rel="preload" href="/assets/fonts/onest-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/assets/fonts/onest-latin-600-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/app.css">${scriptTag}
</head>
<body>
<a class="skip-link" href="#main-content">Skip to content</a>
${body}
</body>
</html>`;
}

function centeredPage(title: string, content: string, brandHref = "/"): string {
  return documentShell(
    title,
    `<main id="main-content" class="center-page">
  <div class="center-column">
    ${brand(brandHref)}
    ${content}
  </div>
</main>`
  );
}

export function renderSignInPage(options: SignInPageOptions): string {
  const emailValue = options.email ? ` value="${escapeHtml(options.email)}"` : "";
  const githubQuery = options.oauthQuery
    ? `?${new URLSearchParams({ oauth_query: options.oauthQuery })}`
    : "";
  const oauthField = options.oauthQuery
    ? `<input type="hidden" name="oauth_query" value="${escapeHtml(options.oauthQuery)}">`
    : "";
  const githubHtml = options.githubEnabled
    ? `<a class="btn btn-primary btn-lg btn-block" href="/auth/github${escapeHtml(githubQuery)}">${GITHUB_ICON}<span>Continue with GitHub</span></a>`
    : "";

  const emailSubmitClass = options.githubEnabled
    ? "btn btn-lg btn-block"
    : "btn btn-primary btn-lg btn-block";
  const emailPasswordHtml = options.emailAndPasswordEnabled
    ? `${options.githubEnabled ? `<div class="divider" role="presentation"><span>or</span></div>` : ""}
    <section class="stack" aria-labelledby="local-auth-heading">
      <h2 class="section-label" id="local-auth-heading">Local development</h2>
      <form class="stack" method="post" action="/auth/sign-in">
        ${oauthField}
        <div class="field">
          <label for="sign-in-email">Email</label>
          <input id="sign-in-email" name="email" type="email" autocomplete="email" spellcheck="false" placeholder="you@example.com" required${emailValue}>
        </div>
        <div class="field">
          <label for="sign-in-password">Password</label>
          <input id="sign-in-password" name="password" type="password" autocomplete="current-password" minlength="12" required>
        </div>
        <button class="${emailSubmitClass}" type="submit">Sign in with email</button>
      </form>
      <details class="disclosure">
        <summary>Create a local account</summary>
        <form class="stack" method="post" action="/auth/sign-up">
          ${oauthField}
          <div class="field">
            <label for="sign-up-name">Name</label>
            <input id="sign-up-name" name="name" type="text" autocomplete="name" maxlength="100" required>
          </div>
          <div class="field">
            <label for="sign-up-email">Email</label>
            <input id="sign-up-email" name="email" type="email" autocomplete="email" spellcheck="false" placeholder="you@example.com" required>
          </div>
          <div class="field">
            <label for="sign-up-password">Password</label>
            <input id="sign-up-password" name="password" type="password" autocomplete="new-password" minlength="12" aria-describedby="sign-up-password-hint" required>
            <p class="hint" id="sign-up-password-hint">At least 12 characters.</p>
          </div>
          <button class="btn btn-lg btn-block" type="submit">Create local account</button>
        </form>
      </details>
    </section>`
    : "";

  const unconfiguredHtml =
    !options.githubEnabled && !options.emailAndPasswordEnabled
      ? `<p class="note">No sign-in method is configured. Set <code translate="no">GITHUB_CLIENT_ID</code> and <code translate="no">GITHUB_CLIENT_SECRET</code>, or set <code translate="no">ALLOW_EMAIL_PASSWORD=true</code> outside production.</p>`
      : "";

  return centeredPage(
    "Sign in | plansplease",
    `<div class="center-heading">
      <h1>Sign in to your workspace</h1>
      <p>Share HTML previews uploaded from the plansplease CLI.</p>
    </div>
    <div class="panel stack">
      ${alert(options.error)}
      ${githubHtml}
      ${emailPasswordHtml}
      ${unconfiguredHtml}
    </div>`,
    "/sign-in"
  );
}

export function renderCliAuthorizationPage(user: CloudSession["user"], path: string): string {
  return centeredPage(
    "Authorize CLI | plansplease",
    `<div class="center-heading">
      <h1>Authorize this computer</h1>
      <p>The plansplease CLI wants to upload, list, and delete documents in your cloud workspace.</p>
    </div>
    <div class="panel stack">
      <dl class="details">
        <div><dt>Account</dt><dd>${escapeHtml(user.name || user.email)}</dd></div>
        <div><dt>Access</dt><dd>Upload, list, and delete documents</dd></div>
      </dl>
      <form class="actions" method="post" action="${escapeHtml(path)}">
        <a class="btn btn-lg" href="/">Cancel</a>
        <button class="btn btn-primary btn-lg" type="submit">Authorize local CLI</button>
      </form>
    </div>`
  );
}

export function renderMcpConsentPage(email: string, query: string): string {
  const params = new URLSearchParams(query);
  const clientId = params.get("client_id") ?? "";
  const scope = params.get("scope") ?? "";
  const scopeNote = scope.split(" ").includes("cloud:documents")
    ? `<p class="note">This lets the client list, read, upload, and delete your cloud documents.</p>`
    : "";

  return centeredPage(
    "Authorize cloud access | plansplease",
    `<div class="center-heading">
      <h1>Authorize cloud access</h1>
      <p>An MCP client is asking to use your plansplease workspace.</p>
    </div>
    <div class="panel stack">
      <dl class="details">
        <div><dt>Account</dt><dd>${escapeHtml(email)}</dd></div>
        <div><dt>Client</dt><dd><code translate="no">${escapeHtml(clientId)}</code></dd></div>
        <div><dt>Permissions</dt><dd><code translate="no">${escapeHtml(scope)}</code></dd></div>
      </dl>
      ${scopeNote}
      <form class="actions" method="post" action="/mcp/consent">
        <input type="hidden" name="oauth_query" value="${escapeHtml(query)}">
        <button class="btn btn-lg" type="submit" name="decision" value="deny">Deny</button>
        <button class="btn btn-primary btn-lg" type="submit" name="decision" value="allow">Allow access</button>
      </form>
    </div>`
  );
}

export function renderErrorPage(options: ErrorPageOptions): string {
  const backHref = options.backHref ?? "/";
  const backLabel = options.backLabel ?? "Back to documents";
  return centeredPage(
    `${options.title} | plansplease`,
    `<div class="center-heading">
      <p class="status-code">Error ${options.status}</p>
      <h1>${escapeHtml(options.title)}</h1>
      <p>${escapeHtml(options.message)}</p>
    </div>
    <div class="actions actions-center">
      <a class="btn btn-lg" href="${escapeHtml(backHref)}">${escapeHtml(backLabel)}</a>
    </div>`
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const fullDateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function documentRow(doc: DocumentSummary): string {
  const encodedId = encodeURIComponent(doc.id);
  const title = escapeHtml(doc.title);
  const kindLabel = doc.kind === "folder" ? "Folder" : "File";
  return `<tr class="doc-row">
          <td class="cell-name">
            <a class="doc-link" href="/d/${encodedId}/">
              <span class="doc-icon" title="${kindLabel}">${doc.kind === "folder" ? FOLDER_ICON : FILE_ICON}<span class="visually-hidden">${kindLabel}: </span></span>
              <span class="doc-text"><span class="doc-title">${title}</span><span class="doc-id" translate="no">${escapeHtml(doc.id)}</span></span>
            </a>
          </td>
          <td class="cell-size">${escapeHtml(formatBytes(doc.totalSizeBytes))}</td>
          <td class="cell-created"><time datetime="${escapeHtml(doc.createdAt.toISOString())}" title="${escapeHtml(fullDateFormat.format(doc.createdAt))} UTC">${escapeHtml(dateFormat.format(doc.createdAt))}</time></td>
          <td class="cell-actions">
            <div class="row-actions">
              <button type="button" class="icon-btn" data-copy-path="/d/${encodedId}/" aria-label="Copy link to ${title}" title="Copy link">${COPY_ICON}${CHECK_ICON}</button>
              <form class="delete-form" method="post" action="/documents/${encodedId}/delete" data-title="${title}">
                <button class="icon-btn icon-btn-danger" type="submit" aria-label="Delete ${title}" title="Delete">${TRASH_ICON}</button>
              </form>
            </div>
          </td>
        </tr>`;
}

export function renderWorkspacePage(
  user: CloudSession["user"],
  options: WorkspacePageOptions
): string {
  const displayName = user.name.trim() || user.email;
  const showEmail = Boolean(user.email && user.email !== displayName);
  const initial = escapeHtml(displayName.slice(0, 1).toUpperCase() || "U");
  const avatarUrl = safeImageUrl(user.image);
  const avatarHtml = avatarUrl
    ? `<img class="avatar" src="${escapeHtml(avatarUrl)}" alt="" width="28" height="28" referrerpolicy="no-referrer">`
    : `<span class="avatar" aria-hidden="true">${initial}</span>`;
  const count = options.documents.length;
  const countLabel = `${count} ${count === 1 ? "document" : "documents"}`;
  const quota = `${formatBytes(options.usedBytes)} of ${ACCOUNT_QUOTA_BYTES / 1_000_000} MB used`;

  const documentsHtml =
    count === 0
      ? `<div class="empty">
        <span class="empty-icon">${TERMINAL_ICON}</span>
        <h2>No documents yet</h2>
        <p>Upload an HTML file or folder from your terminal. It shows up here with a link you can share.</p>
        <div class="command">
          <code translate="no">plansplease upload ./report.html</code>
          <button type="button" class="icon-btn" data-copy-text="plansplease upload ./report.html" aria-label="Copy command" title="Copy command">${COPY_ICON}${CHECK_ICON}</button>
        </div>
      </div>`
      : `<div class="table-frame">
      <table class="doc-table">
        <caption class="visually-hidden">Cloud documents</caption>
        <thead>
          <tr>
            <th scope="col" class="cell-name">Name</th>
            <th scope="col" class="cell-size">Size</th>
            <th scope="col" class="cell-created">Created</th>
            <th scope="col" class="cell-actions"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
        ${options.documents.map(documentRow).join("\n        ")}
        </tbody>
      </table>
    </div>`;

  return documentShell(
    "Documents | plansplease",
    `<div class="app">
  <aside class="sidebar">
    ${brand("/")}
    <nav class="nav" aria-label="Workspace">
      <a class="nav-item" href="/" aria-current="page">${DOCUMENTS_ICON}<span>Documents</span><span class="nav-count">${count}</span></a>
    </nav>
    <div class="sidebar-foot">
      <div class="account">
        ${avatarHtml}
        <span class="account-text">
          <span class="account-name">${escapeHtml(displayName)}</span>
          ${showEmail ? `<span class="account-email">${escapeHtml(user.email)}</span>` : ""}
        </span>
      </div>
      <form method="post" action="/auth/sign-out">
        <button class="btn btn-ghost sign-out" type="submit" aria-label="Sign out">${SIGN_OUT_ICON}<span class="sign-out-label">Sign out</span></button>
      </form>
    </div>
  </aside>
  <main id="main-content" class="content">
    <header class="page-header">
      <h1>Documents</h1>
      <p class="page-meta"><span>${countLabel}</span><span aria-hidden="true">·</span><span>${escapeHtml(quota)}</span></p>
    </header>
    ${alert(options.error)}
    ${documentsHtml}
  </main>
</div>
<p class="toast" id="toast" role="status" aria-live="polite"></p>
<dialog class="dialog" id="delete-dialog" aria-labelledby="delete-dialog-title" aria-describedby="delete-dialog-description">
  <form method="dialog" class="stack">
    <h2 id="delete-dialog-title">Delete document?</h2>
    <p id="delete-dialog-description"><strong data-dialog-title></strong> and its share link are removed from your cloud workspace. Local snapshots are not affected. You can’t undo this.</p>
    <div class="actions">
      <button class="btn" type="submit" value="cancel" autofocus>Cancel</button>
      <button class="btn btn-danger" type="submit" value="delete">Delete document</button>
    </div>
  </form>
</dialog>`,
    "/assets/workspace.js"
  );
}
