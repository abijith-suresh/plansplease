import type { CloudSession } from "./auth.ts";

export interface SignInPageOptions {
  readonly githubEnabled: boolean;
  readonly emailAndPasswordEnabled: boolean;
  readonly error?: string | undefined;
  readonly email?: string | undefined;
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
  padding: 2.25rem 1.5rem;
}
.workspace-card {
  display: grid;
  gap: 0.75rem;
  padding: 1.5rem;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}
.workspace-card p { margin: 0; }
.account-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.45rem 1.25rem;
  margin: 0.25rem 0 0;
}
.account-dl dt {
  color: var(--muted);
  font-size: 0.88rem;
}
.account-dl dd {
  margin: 0;
  color: var(--text-strong);
  font-size: 0.9rem;
  word-break: break-word;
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

  const githubHtml = options.githubEnabled
    ? `<a class="button-primary" href="/auth/github">${GITHUB_ICON}<span>Continue with GitHub</span></a>`
    : "";

  const emailPasswordHtml = options.emailAndPasswordEnabled
    ? `<section aria-labelledby="local-auth-heading">
        <form class="auth-form" method="post" action="/auth/sign-in">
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

export function renderWorkspacePage(user: CloudSession["user"]): string {
  const displayName = user.name.trim() || user.email;
  const initial = displayName.slice(0, 1).toUpperCase() || "U";
  const avatarUrl = safeImageUrl(user.image);
  const avatarHtml = avatarUrl
    ? `<img src="${escapeHtml(avatarUrl)}" alt="">`
    : `<span>${escapeHtml(initial)}</span>`;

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
  <section class="workspace-card" aria-labelledby="workspace-heading">
    <p class="eyebrow">Cloud workspace</p>
    <h1 id="workspace-heading">Signed in as ${escapeHtml(displayName)}</h1>
    <p class="note">Your cloud session is active. Document uploads, previews, and management will appear here.</p>
    <dl class="account-dl">
      <dt>Name</dt>
      <dd>${escapeHtml(displayName)}</dd>
      <dt>Email</dt>
      <dd>${escapeHtml(user.email)}</dd>
    </dl>
  </section>
</main>`
  );
}
