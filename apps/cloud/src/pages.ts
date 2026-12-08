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

const SHARED_CSS = `
:root {
  color-scheme: dark;
  --bg: #0c0c0e;
  --surface: #121214;
  --surface-elevated: #17171a;
  --border: rgba(255, 255, 255, 0.1);
  --border-strong: rgba(255, 255, 255, 0.2);
  --text: #d9d9dc;
  --text-strong: #f6f5f3;
  --muted: #a1a1a6;
  --accent: #e5795a;
  --accent-soft: rgba(229, 121, 90, 0.1);
  --accent-border: rgba(229, 121, 90, 0.35);
  --ink: #0c0c0e;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100svh;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 0.95rem;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; }
button, input { font: inherit; }
h1, h2 {
  margin: 0;
  color: var(--text-strong);
  letter-spacing: -0.025em;
  line-height: 1.2;
}
.wordmark {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  font-size: 1.15rem;
  font-weight: 700;
  letter-spacing: -0.04em;
  text-decoration: none;
}
.brand-plans { color: var(--text-strong); }
.brand-please { color: var(--accent); }
.eyebrow {
  margin: 0;
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.75rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.button-primary, .button-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.55rem;
  min-height: 44px;
  padding: 0.65rem 1.2rem;
  border-radius: 8px;
  font-size: 0.92rem;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.button-primary {
  border: 1px solid transparent;
  background: var(--text-strong);
  color: var(--ink);
}
.button-primary:hover, .button-primary:focus-visible {
  background: #e6e5e2;
}
.button-secondary {
  border: 1px solid var(--border-strong);
  background: var(--surface-elevated);
  color: var(--text-strong);
}
.button-secondary:hover, .button-secondary:focus-visible {
  border-color: rgba(255, 255, 255, 0.32);
  background: #1d1d21;
}
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.alert {
  margin: 0;
  padding: 0.75rem 0.95rem;
  border: 1px solid var(--accent-border);
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 0.9rem;
}
.note {
  margin: 0;
  color: var(--muted);
  font-size: 0.9rem;
}
.sign-in-page {
  display: flex;
  min-height: 100svh;
  align-items: center;
  justify-content: center;
  padding: 2rem 1.25rem;
}
.sign-in-card {
  display: grid;
  gap: 1.25rem;
  width: min(100%, 24rem);
  padding: 2rem;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}
.sign-in-card h1 { font-size: 1.55rem; }
.auth-form {
  display: grid;
  gap: 0.75rem;
  padding-top: 1rem;
  border-top: 1px solid var(--border);
}
.field {
  display: grid;
  gap: 0.35rem;
}
.field label {
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--text-strong);
}
.field input {
  width: 100%;
  min-height: 44px;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text-strong);
}
details.local-signup {
  border-top: 1px solid var(--border);
  padding-top: 0.85rem;
}
details.local-signup summary {
  cursor: pointer;
  color: var(--muted);
  font-size: 0.88rem;
  font-weight: 500;
}
details.local-signup .auth-form {
  border-top: 0;
  padding-top: 0.85rem;
}
.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  max-width: 56rem;
  margin: 0 auto;
  padding: 1.25rem 1.5rem;
  border-bottom: 1px solid var(--border);
}
.topbar-user {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.9rem;
}
.avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--surface-elevated);
  color: var(--text-strong);
  font-size: 0.85rem;
  font-weight: 600;
  overflow: hidden;
}
.avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.user-meta {
  display: grid;
  line-height: 1.3;
}
.user-name {
  color: var(--text-strong);
  font-size: 0.9rem;
  font-weight: 600;
}
.user-email {
  color: var(--muted);
  font-size: 0.8rem;
}
.workspace-main {
  display: grid;
  gap: 1.25rem;
  max-width: 56rem;
  margin: 0 auto;
  padding: 2.25rem 1.5rem 3.5rem;
}
.workspace-card {
  display: grid;
  gap: 0.9rem;
  padding: 1.5rem;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}
.workspace-card p { margin: 0; }
.workspace-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 1rem;
}
.quota-summary {
  display: grid;
  gap: 0.4rem;
  min-width: min(100%, 16rem);
}
.quota-label {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  color: var(--muted);
  font-size: 0.85rem;
  font-variant-numeric: tabular-nums;
}
.quota-label strong {
  color: var(--text-strong);
  font-weight: 600;
}
.quota-bar {
  width: 100%;
  height: 8px;
  border: 0;
  border-radius: 999px;
  overflow: hidden;
  background: var(--bg);
}
.quota-bar::-webkit-progress-bar {
  background: var(--bg);
  border-radius: 999px;
}
.quota-bar::-webkit-progress-value {
  background: var(--accent);
  border-radius: 999px;
}
.quota-bar::-moz-progress-bar {
  background: var(--accent);
  border-radius: 999px;
}
.upload-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1rem;
}
.upload-panel {
  display: grid;
  gap: 0.75rem;
  padding: 1.15rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-elevated);
}
.upload-panel h2 {
  font-size: 1rem;
}
.file-input {
  width: 100%;
  padding: 0.55rem 0.7rem;
  border: 1px dashed var(--border-strong);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-size: 0.85rem;
  cursor: pointer;
}
.file-input::file-selector-button {
  margin-right: 0.7rem;
  padding: 0.45rem 0.8rem;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface-elevated);
  color: var(--text-strong);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}
.doc-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--border);
}
.doc-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.85rem 1.25rem;
  padding: 1rem 0;
  border-bottom: 1px solid var(--border);
}
.doc-info {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
}
.doc-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem;
}
.doc-title {
  color: var(--text-strong);
  font-weight: 600;
  word-break: break-word;
}
.doc-kind {
  padding: 0.1rem 0.45rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.doc-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem 0.9rem;
  color: var(--muted);
  font-size: 0.84rem;
  font-variant-numeric: tabular-nums;
}
.doc-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem;
}
.button-sm {
  min-height: 44px;
  padding: 0.5rem 0.95rem;
  font-size: 0.86rem;
}
.button-danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0.5rem 0.95rem;
  border: 1px solid var(--accent-border);
  border-radius: 8px;
  background: transparent;
  color: var(--accent);
  font-size: 0.86rem;
  font-weight: 600;
  cursor: pointer;
}
.button-danger:hover, .button-danger:focus-visible {
  background: var(--accent-soft);
}
`;

const BRAND_ICON = `<svg aria-hidden="true" width="22" height="22" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#e5795a"/><path d="M14.904 54V10H33.513Q41.304 10 45.2 13.239Q49.096 16.478 49.096 22.772Q49.096 28.975 45.047 32.26Q40.999 35.544 32.779 35.544H22.818V54ZM22.818 29.311H33.146Q37.057 29.311 39.104 27.585Q41.151 25.858 41.151 22.833Q41.151 20.053 39.257 18.143Q37.363 16.233 33.054 16.233H22.818Z" fill="#0c0c0e"/></svg>`;

const GITHUB_ICON = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M9 19c-4.3 1.5-4.3-2.5-6-3m12 6v-3.7c0-1 .1-1.4-.5-2 2.7-.3 5.5-1.3 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.1s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.1A4.6 4.6 0 0 0 4 9.3c0 4.6 2.8 5.7 5.5 6-.6.6-.6 1.2-.5 2V21.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"/></svg>`;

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
  return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
}

function documentShell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)}</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
${body}
</body>
</html>`;
}

export function renderSignInPage(options: SignInPageOptions): string {
  const emailValue = options.email ? ` value="${escapeHtml(options.email)}"` : "";
  const alertHtml = options.error
    ? `<p class="alert" role="alert">${escapeHtml(options.error)}</p>`
    : "";

  const githubQuery = options.oauthQuery
    ? `?${new URLSearchParams({ oauth_query: options.oauthQuery })}`
    : "";
  const oauthField = options.oauthQuery
    ? `<input type="hidden" name="oauth_query" value="${escapeHtml(options.oauthQuery)}">`
    : "";
  const githubHtml = options.githubEnabled
    ? `<a class="button-primary" href="/auth/github${escapeHtml(githubQuery)}">${GITHUB_ICON}<span>Continue with GitHub</span></a>`
    : "";

  const emailPasswordHtml = options.emailAndPasswordEnabled
    ? `<section aria-labelledby="local-auth-heading">
        <form class="auth-form" method="post" action="/auth/sign-in">
          ${oauthField}
          <p class="eyebrow" id="local-auth-heading">Local development</p>
          <div class="field">
            <label for="sign-in-email">Email</label>
            <input id="sign-in-email" name="email" type="email" autocomplete="email" required${emailValue}>
          </div>
          <div class="field">
            <label for="sign-in-password">Password</label>
            <input id="sign-in-password" name="password" type="password" autocomplete="current-password" minlength="12" required>
          </div>
          <button class="button-secondary" type="submit">Sign in with email</button>
        </form>
        <details class="local-signup">
          <summary>Create a local account</summary>
          <form class="auth-form" method="post" action="/auth/sign-up">
            ${oauthField}
            <div class="field">
              <label for="sign-up-name">Name</label>
              <input id="sign-up-name" name="name" type="text" autocomplete="name" maxlength="100" required>
            </div>
            <div class="field">
              <label for="sign-up-email">Email</label>
              <input id="sign-up-email" name="email" type="email" autocomplete="email" required>
            </div>
            <div class="field">
              <label for="sign-up-password">Password (12+ characters)</label>
              <input id="sign-up-password" name="password" type="password" autocomplete="new-password" minlength="12" required>
            </div>
            <button class="button-secondary" type="submit">Create local account</button>
          </form>
        </details>
      </section>`
    : "";

  const unconfiguredHtml =
    !options.githubEnabled && !options.emailAndPasswordEnabled
      ? `<p class="note">No sign-in method is configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or set ALLOW_EMAIL_PASSWORD=true outside production.</p>`
      : "";

  return documentShell(
    "Sign in | plansplease",
    `<main class="sign-in-page">
  <div class="sign-in-card">
    <a class="wordmark" href="/sign-in">${BRAND_ICON}<span><span class="brand-plans">plans</span><span class="brand-please">please</span></span></a>
    <div>
      <p class="eyebrow">Cloud workspace</p>
      <h1>Sign in to your workspace</h1>
    </div>
    ${alertHtml}
    ${githubHtml}
    ${emailPasswordHtml}
    ${unconfiguredHtml}
  </div>
</main>`
  );
}

export function renderCliAuthorizationPage(user: CloudSession["user"], path: string): string {
  return documentShell(
    "Authorize CLI | plansplease",
    `<main class="sign-in-page">
  <div class="sign-in-card">
    <h1>Authorize this computer</h1>
    <p>The plansplease CLI is requesting permission to upload, list, and delete documents as ${escapeHtml(user.name || user.email)}.</p>
    <form class="auth-form" method="post" action="${escapeHtml(path)}">
      <button class="button-primary" type="submit">Authorize local CLI</button>
      <a href="/">Cancel</a>
    </form>
  </div>
</main>`
  );
}

export function renderMcpConsentPage(email: string, query: string) {
  const params = new URLSearchParams(query);
  const clientId = params.get("client_id") ?? "";
  const scope = params.get("scope") ?? "";
  return documentShell(
    "Authorize cloud access | plansplease",
    `
    <main>
      <h1>Authorize cloud access</h1>
      <p>Signed in as ${escapeHtml(email)}.</p>
      <p>Client: ${escapeHtml(clientId)}</p>
      <p>Requested permissions: ${escapeHtml(scope)}</p>
      ${scope.split(" ").includes("cloud:documents") ? "<p>This lets the client list, read, upload, and delete your cloud documents.</p>" : ""}
      <form method="post" action="/mcp/consent">
        <input type="hidden" name="oauth_query" value="${escapeHtml(query)}">
        <button class="button-primary" name="decision" value="allow">Allow access</button>
        <button class="button-secondary" name="decision" value="deny">Deny</button>
      </form>
    </main>`
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function formatCreatedAt(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function renderWorkspacePage(
  user: CloudSession["user"],
  options: WorkspacePageOptions
): string {
  const displayName = user.name.trim() || user.email;
  const initial = displayName.slice(0, 1).toUpperCase() || "U";
  const avatarUrl = safeImageUrl(user.image);
  const avatarHtml = avatarUrl
    ? `<img src="${escapeHtml(avatarUrl)}" alt="">`
    : `<span>${escapeHtml(initial)}</span>`;
  const { usedBytes } = options;
  const alertHtml = options.error
    ? `<p class="alert" role="alert">${escapeHtml(options.error)}</p>`
    : "";

  const documentsHtml =
    options.documents.length === 0
      ? `<p class="note">No documents uploaded yet.</p>`
      : `<ul class="doc-list">
      ${options.documents
        .map((doc) => {
          const encodedId = encodeURIComponent(doc.id);
          return `<li class="doc-row">
        <div class="doc-info">
          <div class="doc-title-row">
            <span class="doc-title">${escapeHtml(doc.title)}</span>
            <span class="doc-kind">${escapeHtml(doc.kind)}</span>
          </div>
          <div class="doc-meta">
            <span>${escapeHtml(formatBytes(doc.totalSizeBytes))}</span>
            <time datetime="${escapeHtml(doc.createdAt.toISOString())}">${escapeHtml(formatCreatedAt(doc.createdAt))}</time>
          </div>
        </div>
        <div class="doc-actions">
          <a class="button-secondary button-sm" href="/d/${encodedId}/">View</a>
          <form method="post" action="/documents/${encodedId}/delete">
            <button class="button-danger" type="submit">Delete</button>
          </form>
        </div>
      </li>`;
        })
        .join("\n")}
    </ul>`;

  return documentShell(
    "Workspace | plansplease",
    `<header class="topbar">
  <a class="wordmark" href="/">${BRAND_ICON}<span><span class="brand-plans">plans</span><span class="brand-please">please</span></span></a>
  <div class="topbar-user">
    <span class="avatar" aria-hidden="true">${avatarHtml}</span>
    <div class="user-meta">
      <span class="user-name">${escapeHtml(displayName)}</span>
      <span class="user-email">${escapeHtml(user.email)}</span>
    </div>
    <form method="post" action="/auth/sign-out">
      <button class="button-secondary" type="submit">Sign out</button>
    </form>
  </div>
</header>
<main class="workspace-main">
  ${alertHtml}
  <section class="workspace-card" aria-labelledby="upload-heading">
    <div class="workspace-header">
      <div>
        <p class="eyebrow">Cloud workspace</p>
        <h1 id="upload-heading">Upload a document</h1>
      </div>
      <div class="quota-summary">
        <div class="quota-label">
          <span>Storage quota</span>
          <strong>${formatBytes(usedBytes)} of 500 MB</strong>
        </div>
        <progress class="quota-bar" aria-label="Storage used" max="${ACCOUNT_QUOTA_BYTES}" value="${usedBytes}"></progress>
      </div>
    </div>
    <p class="note">Upload one <code>.html</code> file or a folder with a root <code>index.html</code> (8 MiB max per document).</p>
    <div class="upload-grid">
      <form class="upload-panel" method="post" action="/documents" enctype="multipart/form-data">
        <h2>HTML file</h2>
        <div class="field">
          <label for="file-title">Title (optional)</label>
          <input id="file-title" name="title" type="text" maxlength="200" placeholder="Defaults to file name">
        </div>
        <div class="field">
          <label for="upload-file">Choose a file</label>
          <input id="upload-file" class="file-input" name="files" type="file" accept=".html" required>
        </div>
        <button class="button-primary" type="submit">Upload file</button>
      </form>
      <form class="upload-panel" method="post" action="/documents" enctype="multipart/form-data">
        <h2>Folder</h2>
        <div class="field">
          <label for="folder-title">Title (optional)</label>
          <input id="folder-title" name="title" type="text" maxlength="200" placeholder="Defaults to folder name">
        </div>
        <div class="field">
          <label for="upload-folder">Choose a folder</label>
          <input id="upload-folder" class="file-input" name="files" type="file" webkitdirectory required>
        </div>
        <button class="button-secondary" type="submit">Upload folder</button>
      </form>
    </div>
  </section>
  <section class="workspace-card" aria-labelledby="documents-heading">
    <div>
      <h2 id="documents-heading">Your documents (${options.documents.length})</h2>
    </div>
    ${documentsHtml}
  </section>
</main>`
  );
}
