import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The Blueprint package is the only source of colour, type, spacing and motion.
// Its CSS and fonts are bundled into the service so pages work under a strict CSP
// with no third-party origins.
const designEntryPath = fileURLToPath(import.meta.resolve("@plansplease/design/index.css"));
const designDir = dirname(designEntryPath);
const tokensCss = readFileSync(join(designDir, "tokens.css"), "utf8");
const fontsCss = readFileSync(join(designDir, "fonts.css"), "utf8");
const indexBaseCss = readFileSync(designEntryPath, "utf8").replace(
  /^@import\s+["']\.\/(?:tokens|fonts)\.css["'];?\s*$/gm,
  ""
);

const fontFiles = new Map<string, Buffer>();
for (const entry of readdirSync(join(designDir, "fonts"), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith(".woff2")) {
    fontFiles.set(entry.name, readFileSync(join(designDir, "fonts", entry.name)));
  }
}

export const CLOUD_CSS = `
*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}

body {
  margin: 0;
  min-height: 100svh;
  font-size: var(--pp-font-size-14);
  line-height: var(--pp-line-height-14);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  -webkit-tap-highlight-color: transparent;
}

button,
input {
  font: inherit;
  color: inherit;
}

a,
button,
summary,
input {
  touch-action: manipulation;
}

a {
  color: inherit;
}

code {
  font-family: var(--pp-font-mono);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
}

h1,
h2,
p,
dl,
dd {
  margin: 0;
}

h1,
h2 {
  text-wrap: balance;
}

p {
  text-wrap: pretty;
}

.icon {
  flex-shrink: 0;
  display: block;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.skip-link {
  position: fixed;
  left: var(--pp-space-3);
  top: var(--pp-space-3);
  z-index: 100;
  padding: var(--pp-space-2) var(--pp-space-3);
  border-radius: var(--pp-radius);
  background-color: var(--pp-accent);
  color: var(--pp-on-accent);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
  text-decoration: none;
  transform: translateY(calc(-100% - var(--pp-space-6)));
  transition: transform var(--pp-duration-normal) var(--pp-ease-standard);
}

.skip-link:focus-visible {
  transform: none;
}

/* Brand */

.brand {
  display: inline-flex;
  align-items: center;
  gap: var(--pp-space-2);
  min-height: var(--pp-space-8);
  padding: 0 var(--pp-space-2);
  border-radius: var(--pp-radius);
  color: var(--pp-text);
  text-decoration: none;
}

.brand-mark-bg {
  fill: var(--pp-accent);
}

.brand-mark-glyph {
  stroke: var(--pp-on-accent);
}

.wordmark {
  font-size: var(--pp-font-size-16);
  line-height: var(--pp-line-height-16);
  font-weight: var(--pp-weight-semibold);
  letter-spacing: -0.01em;
}

/* Buttons */

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--pp-space-2);
  height: var(--pp-space-8);
  padding: 0 var(--pp-space-3);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius);
  background-color: var(--pp-surface);
  color: var(--pp-text);
  box-shadow: var(--pp-shadow-sm);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  user-select: none;
  transition:
    background-color var(--pp-duration-fast) var(--pp-ease-standard),
    border-color var(--pp-duration-fast) var(--pp-ease-standard),
    color var(--pp-duration-fast) var(--pp-ease-standard),
    box-shadow var(--pp-duration-fast) var(--pp-ease-standard),
    transform var(--pp-duration-fast) var(--pp-ease-standard);
}

.btn:hover {
  background-color: var(--pp-surface-raised);
  border-color: var(--pp-border-strong);
}

.btn:active {
  transform: scale(0.98);
  box-shadow: none;
}

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  transform: none;
}

.btn-lg {
  height: var(--pp-space-10);
  padding: 0 var(--pp-space-4);
  font-size: var(--pp-font-size-14);
  line-height: var(--pp-line-height-14);
}

.btn-block {
  width: 100%;
}

.btn-primary {
  border-color: var(--pp-accent);
  background-color: var(--pp-accent);
  color: var(--pp-on-accent);
}

.btn-primary:hover {
  border-color: var(--pp-accent-hover);
  background-color: var(--pp-accent-hover);
  box-shadow: var(--pp-shadow-md);
  transform: translateY(-1px);
}

.btn-primary:active {
  transform: scale(0.98);
  box-shadow: var(--pp-shadow-sm);
}

.btn-danger {
  border-color: var(--pp-danger-solid);
  background-color: var(--pp-danger-solid);
  color: var(--pp-on-danger);
}

.btn-danger:hover {
  border-color: var(--pp-danger-text);
  background-color: var(--pp-danger-text);
  box-shadow: var(--pp-shadow-md);
}

.btn-ghost {
  border-color: transparent;
  background-color: transparent;
  box-shadow: none;
  color: var(--pp-text-muted);
}

.btn-ghost:hover {
  border-color: transparent;
  background-color: var(--pp-surface-raised);
  color: var(--pp-text);
}

.icon-btn {
  position: relative;
  width: 30px;
  height: 30px;
  padding: 0;
  display: inline-grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: var(--pp-radius);
  background-color: transparent;
  color: var(--pp-text-muted);
  cursor: pointer;
  transition:
    background-color var(--pp-duration-fast) var(--pp-ease-standard),
    border-color var(--pp-duration-fast) var(--pp-ease-standard),
    color var(--pp-duration-fast) var(--pp-ease-standard),
    box-shadow var(--pp-duration-fast) var(--pp-ease-standard),
    transform var(--pp-duration-fast) var(--pp-ease-standard);
}

.icon-btn:hover {
  border-color: var(--pp-border);
  background-color: var(--pp-surface);
  color: var(--pp-text);
  box-shadow: var(--pp-shadow-sm);
}

.icon-btn:active {
  transform: scale(0.92);
  box-shadow: none;
}

.icon-btn:disabled {
  opacity: 0.55;
  cursor: progress;
}

.icon-btn-danger:hover {
  border-color: var(--pp-danger-subtle);
  background-color: var(--pp-danger-subtle);
  color: var(--pp-danger-text);
}

.icon-btn .icon-check {
  display: none;
}

.icon-btn[data-copied] {
  color: var(--pp-success-text);
}

.icon-btn[data-copied] .icon-copy {
  display: none;
}

.icon-btn[data-copied] .icon-check {
  display: block;
  animation: pop var(--pp-duration-slow) var(--pp-ease-standard);
}

@keyframes pop {
  from {
    opacity: 0;
    transform: scale(0.6);
  }
}

@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
}

/* App shell */

.app {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  min-height: 100svh;
}

.sidebar {
  position: sticky;
  top: 0;
  height: 100svh;
  display: flex;
  flex-direction: column;
  gap: var(--pp-space-5);
  padding: var(--pp-space-4) var(--pp-space-3);
}

.nav {
  display: grid;
  gap: var(--pp-space-1);
}

.nav-item {
  display: flex;
  align-items: center;
  gap: var(--pp-space-2);
  height: var(--pp-space-8);
  padding: 0 var(--pp-space-2);
  border-radius: var(--pp-radius);
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
  text-decoration: none;
  transition:
    background-color var(--pp-duration-fast) var(--pp-ease-standard),
    color var(--pp-duration-fast) var(--pp-ease-standard);
}

.nav-item:hover {
  background-color: var(--pp-surface-raised);
  color: var(--pp-text);
}

.nav-item[aria-current="page"] {
  background-color: var(--pp-selected);
  color: var(--pp-text);
}

.nav-item[aria-current="page"] .icon {
  color: var(--pp-accent);
}

.nav-count {
  margin-left: auto;
  font-family: var(--pp-font-mono);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  color: var(--pp-text-muted);
  font-variant-numeric: tabular-nums;
}

.sidebar-foot {
  margin-top: auto;
  display: grid;
  gap: var(--pp-space-1);
  padding-top: var(--pp-space-3);
  border-top: 1px solid var(--pp-border);
}

.account {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--pp-space-2);
  padding: var(--pp-space-2);
}

.avatar {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  display: inline-grid;
  place-items: center;
  border-radius: var(--pp-radius-full);
  background-color: var(--pp-selected);
  color: var(--pp-accent);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  font-weight: var(--pp-weight-semibold);
  object-fit: cover;
}

.account-text {
  min-width: 0;
  display: grid;
}

.account-name,
.account-email {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-name {
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
}

.account-email {
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  color: var(--pp-text-muted);
}

.sign-out {
  width: 100%;
  justify-content: flex-start;
  padding: 0 var(--pp-space-2);
}

.content {
  min-width: 0;
  margin: var(--pp-space-2) var(--pp-space-2) var(--pp-space-2) 0;
  padding: var(--pp-space-8) var(--pp-space-10);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-surface);
  box-shadow: var(--pp-shadow-sm);
}

.content > * {
  max-width: 1080px;
}

.page-header {
  display: grid;
  gap: var(--pp-space-1);
  margin-bottom: var(--pp-space-6);
}

.page-header h1 {
  font-size: var(--pp-font-size-24);
  line-height: var(--pp-line-height-24);
  font-weight: var(--pp-weight-semibold);
  letter-spacing: -0.015em;
}

.page-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--pp-space-2);
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-variant-numeric: tabular-nums;
}

/* Document list */

.doc-table {
  width: 100%;
  table-layout: fixed;
  border-collapse: separate;
  border-spacing: 0;
}

.doc-table th {
  height: var(--pp-space-8);
  padding: 0 var(--pp-space-3);
  border-bottom: 1px solid var(--pp-border);
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  font-weight: var(--pp-weight-medium);
  text-align: left;
}

.doc-table td {
  height: 56px;
  padding: 0 var(--pp-space-3);
  border-bottom: 1px solid var(--pp-border);
  transition: background-color var(--pp-duration-fast) var(--pp-ease-standard);
}

.doc-table tbody tr:last-child td {
  border-bottom-color: transparent;
}

.doc-table .cell-size {
  width: 112px;
  text-align: right;
}

.doc-table .cell-created {
  width: 148px;
}

.doc-table .cell-actions {
  width: 92px;
}

.doc-row {
  position: relative;
}

.doc-row:hover td {
  background-color: var(--pp-surface-raised);
}

.doc-row td:first-child {
  border-top-left-radius: var(--pp-radius);
  border-bottom-left-radius: var(--pp-radius);
}

.doc-row td:last-child {
  border-top-right-radius: var(--pp-radius);
  border-bottom-right-radius: var(--pp-radius);
}

.doc-link {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--pp-space-3);
  color: var(--pp-text);
  text-decoration: none;
}

.doc-link::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: var(--pp-radius);
}

.doc-link:focus-visible {
  outline: none;
}

.doc-link:focus-visible::after {
  outline: 2px solid var(--pp-focus-ring);
  outline-offset: -2px;
}

.doc-icon {
  width: var(--pp-space-8);
  height: var(--pp-space-8);
  flex-shrink: 0;
  display: inline-grid;
  place-items: center;
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-surface);
  color: var(--pp-text-muted);
  transition:
    color var(--pp-duration-fast) var(--pp-ease-standard),
    border-color var(--pp-duration-fast) var(--pp-ease-standard);
}

.doc-row:hover .doc-icon {
  border-color: var(--pp-border-strong);
  color: var(--pp-accent);
}

.doc-text {
  min-width: 0;
  display: grid;
}

.doc-title,
.doc-id {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-title {
  font-weight: var(--pp-weight-medium);
}

.doc-id {
  font-family: var(--pp-font-mono);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  color: var(--pp-text-muted);
}

.cell-size {
  font-family: var(--pp-font-mono);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  color: var(--pp-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cell-created {
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.row-actions {
  position: relative;
  z-index: 1;
  display: flex;
  justify-content: flex-end;
  gap: var(--pp-space-1);
}

.delete-form {
  margin: 0;
  display: contents;
}

@media (hover: hover) and (pointer: fine) {
  .row-actions {
    opacity: 0;
    transform: translateX(4px);
    transition:
      opacity var(--pp-duration-fast) var(--pp-ease-standard),
      transform var(--pp-duration-normal) var(--pp-ease-standard);
  }

  .doc-row:hover .row-actions,
  .doc-row:focus-within .row-actions,
  .row-actions:has([data-copied]) {
    opacity: 1;
    transform: none;
  }
}

/* Empty state */

.empty {
  display: grid;
  justify-items: center;
  gap: var(--pp-space-3);
  padding: var(--pp-space-16) var(--pp-space-6);
  border: 1px dashed var(--pp-border-strong);
  border-radius: var(--pp-radius-lg);
  text-align: center;
  animation: rise var(--pp-duration-slow) var(--pp-ease-standard);
}

.empty-icon {
  width: var(--pp-space-12);
  height: var(--pp-space-12);
  display: grid;
  place-items: center;
  margin-bottom: var(--pp-space-1);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-surface-raised);
  color: var(--pp-accent);
}

.empty h2 {
  font-size: var(--pp-font-size-16);
  line-height: var(--pp-line-height-16);
  font-weight: var(--pp-weight-semibold);
}

.empty p {
  max-width: 44ch;
  color: var(--pp-text-muted);
}

.command {
  margin-top: var(--pp-space-2);
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: var(--pp-space-2);
  padding: var(--pp-space-1) var(--pp-space-1) var(--pp-space-1) var(--pp-space-3);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-surface-raised);
}

.command code {
  overflow-x: auto;
  white-space: nowrap;
}

/* Feedback */

.alert {
  display: flex;
  align-items: flex-start;
  gap: var(--pp-space-2);
  margin-bottom: var(--pp-space-4);
  padding: var(--pp-space-3);
  border: 1px solid var(--pp-danger-subtle);
  border-radius: var(--pp-radius);
  background-color: var(--pp-danger-subtle);
  color: var(--pp-danger-text);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  overflow-wrap: anywhere;
  animation: rise var(--pp-duration-normal) var(--pp-ease-standard);
}

.panel .alert {
  margin-bottom: 0;
}

.alert .icon {
  margin-top: 1px;
}

.toast {
  position: fixed;
  left: 50%;
  bottom: calc(var(--pp-space-6) + env(safe-area-inset-bottom));
  z-index: 50;
  margin: 0;
  padding: var(--pp-space-2) var(--pp-space-3);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-text);
  color: var(--pp-bg);
  box-shadow: var(--pp-shadow-md);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transform: translate(-50%, 8px);
  transition:
    opacity var(--pp-duration-normal) var(--pp-ease-standard),
    transform var(--pp-duration-normal) var(--pp-ease-standard);
}

.toast[data-visible] {
  opacity: 1;
  transform: translate(-50%, 0);
}

.dialog {
  width: min(420px, calc(100% - var(--pp-space-8)));
  padding: var(--pp-space-6);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-surface);
  color: var(--pp-text);
  box-shadow: var(--pp-shadow-md);
  overscroll-behavior: contain;
  opacity: 0;
  transform: translateY(6px) scale(0.98);
  transition:
    opacity var(--pp-duration-normal) var(--pp-ease-standard),
    transform var(--pp-duration-normal) var(--pp-ease-standard),
    overlay var(--pp-duration-normal) allow-discrete,
    display var(--pp-duration-normal) allow-discrete;
}

.dialog[open] {
  opacity: 1;
  transform: none;
}

@starting-style {
  .dialog[open] {
    opacity: 0;
    transform: translateY(6px) scale(0.98);
  }
}

.dialog::backdrop {
  background-color: color-mix(in srgb, var(--pp-bg) 72%, transparent);
}

.dialog h2 {
  font-size: var(--pp-font-size-18);
  line-height: var(--pp-line-height-18);
  font-weight: var(--pp-weight-semibold);
}

.dialog p {
  color: var(--pp-text-muted);
  overflow-wrap: anywhere;
}

.dialog strong {
  color: var(--pp-text);
  font-weight: var(--pp-weight-medium);
}

/* Centered pages: sign-in, authorization, errors */

.center-page {
  min-height: 100svh;
  display: grid;
  place-items: center;
  padding:
    calc(var(--pp-space-12) + env(safe-area-inset-top))
    calc(var(--pp-space-4) + env(safe-area-inset-right))
    calc(var(--pp-space-12) + env(safe-area-inset-bottom))
    calc(var(--pp-space-4) + env(safe-area-inset-left));
}

.center-column {
  width: min(100%, 384px);
  display: grid;
  justify-items: center;
  gap: var(--pp-space-6);
  animation: rise var(--pp-duration-slow) var(--pp-ease-standard);
}

.center-column > .panel,
.center-column > .actions {
  width: 100%;
}

.center-heading {
  display: grid;
  gap: var(--pp-space-2);
  text-align: center;
}

.center-heading h1 {
  font-size: var(--pp-font-size-24);
  line-height: var(--pp-line-height-24);
  font-weight: var(--pp-weight-semibold);
  letter-spacing: -0.015em;
}

.center-heading p {
  color: var(--pp-text-muted);
  overflow-wrap: anywhere;
}

.status-code {
  font-family: var(--pp-font-mono);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.panel {
  padding: var(--pp-space-6);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius-lg);
  background-color: var(--pp-surface);
  box-shadow: var(--pp-shadow-sm);
}

.stack {
  display: grid;
  gap: var(--pp-space-4);
}

.actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--pp-space-2);
}

.actions-center {
  justify-content: center;
}

.panel .actions > * {
  flex: 1 1 0;
}

.divider {
  display: flex;
  align-items: center;
  gap: var(--pp-space-3);
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
}

.divider::before,
.divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background-color: var(--pp-border);
}

.section-label {
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
  font-weight: var(--pp-weight-medium);
}

.field {
  display: grid;
  gap: var(--pp-space-1);
}

.field label {
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
}

.field input {
  width: 100%;
  height: var(--pp-space-10);
  padding: 0 var(--pp-space-3);
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius);
  background-color: var(--pp-bg);
  color: var(--pp-text);
  font-size: var(--pp-font-size-14);
  transition:
    border-color var(--pp-duration-fast) var(--pp-ease-standard),
    box-shadow var(--pp-duration-fast) var(--pp-ease-standard),
    background-color var(--pp-duration-fast) var(--pp-ease-standard);
}

.field input::placeholder {
  color: var(--pp-text-muted);
}

.field input:hover {
  border-color: var(--pp-border-strong);
}

.field input:focus-visible {
  outline: none;
  border-color: var(--pp-focus-ring);
  background-color: var(--pp-surface);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--pp-focus-ring) 24%, transparent);
}

.hint {
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
}

.disclosure summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--pp-space-8);
  border-radius: var(--pp-radius);
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
  list-style: none;
  cursor: pointer;
  transition: color var(--pp-duration-fast) var(--pp-ease-standard);
}

.disclosure summary::-webkit-details-marker {
  display: none;
}

.disclosure summary::after {
  content: "";
  width: 6px;
  height: 6px;
  margin-right: var(--pp-space-1);
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--pp-duration-normal) var(--pp-ease-standard);
}

.disclosure[open] summary::after {
  transform: rotate(45deg);
}

.disclosure summary:hover {
  color: var(--pp-text);
}

.disclosure[open] > .stack {
  margin-top: var(--pp-space-3);
  animation: rise var(--pp-duration-normal) var(--pp-ease-standard);
}

.details {
  display: grid;
  border: 1px solid var(--pp-border);
  border-radius: var(--pp-radius);
}

.details > div {
  display: flex;
  justify-content: space-between;
  gap: var(--pp-space-4);
  padding: var(--pp-space-3);
}

.details > div + div {
  border-top: 1px solid var(--pp-border);
}

.details dt {
  flex-shrink: 0;
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
}

.details dd {
  min-width: 0;
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
  font-weight: var(--pp-weight-medium);
  text-align: right;
  overflow-wrap: anywhere;
}

.details code {
  font-size: var(--pp-font-size-12);
  line-height: var(--pp-line-height-12);
}

.note {
  color: var(--pp-text-muted);
  font-size: var(--pp-font-size-13);
  line-height: var(--pp-line-height-13);
}

.note code {
  color: var(--pp-text);
  overflow-wrap: anywhere;
}

/* Touch targets */

@media (pointer: coarse) {
  .btn,
  .btn-lg,
  .field input,
  .nav-item,
  .disclosure summary {
    min-height: 44px;
  }

  .icon-btn {
    width: 44px;
    height: 44px;
  }
}

/* Narrow screens: the sidebar becomes a top bar and rows stack. */

@media (max-width: 760px) {
  .app {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto 1fr;
  }

  .sidebar {
    z-index: 10;
    height: auto;
    flex-direction: row;
    align-items: center;
    gap: var(--pp-space-2);
    padding:
      calc(var(--pp-space-2) + env(safe-area-inset-top))
      calc(var(--pp-space-3) + env(safe-area-inset-right))
      var(--pp-space-2)
      calc(var(--pp-space-3) + env(safe-area-inset-left));
    border-bottom: 1px solid var(--pp-border);
    background-color: var(--pp-bg);
  }

  .brand {
    min-height: 44px;
  }

  .nav {
    display: none;
  }

  .sidebar-foot {
    margin-left: auto;
    display: flex;
    align-items: center;
    padding: 0;
    border: 0;
  }

  .account {
    padding: 0;
  }

  .account-text,
  .sign-out-label {
    display: none;
  }

  .sign-out {
    width: 44px;
    height: 44px;
    padding: 0;
    justify-content: center;
  }

  .content {
    margin: 0;
    padding:
      var(--pp-space-6)
      calc(var(--pp-space-4) + env(safe-area-inset-right))
      calc(var(--pp-space-12) + env(safe-area-inset-bottom))
      calc(var(--pp-space-4) + env(safe-area-inset-left));
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }

  .doc-table,
  .doc-table tbody {
    display: block;
  }

  .doc-table thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  .doc-row {
    display: grid;
    grid-template-columns: auto auto minmax(0, 1fr) auto;
    grid-template-areas:
      "name name name actions"
      "size created . actions";
    align-items: center;
    column-gap: var(--pp-space-3);
    row-gap: var(--pp-space-1);
    padding: var(--pp-space-3) 0;
    border-bottom: 1px solid var(--pp-border);
  }

  .doc-row:last-child {
    border-bottom: 0;
  }

  .doc-table td,
  .doc-table .cell-size,
  .doc-table .cell-created,
  .doc-table .cell-actions {
    width: auto;
    height: auto;
    padding: 0;
    border: 0;
    border-radius: 0;
    text-align: left;
  }

  .doc-row:hover td {
    background-color: transparent;
  }

  .doc-table .cell-name {
    grid-area: name;
    min-width: 0;
  }

  .doc-id {
    display: none;
  }

  .doc-table .cell-size {
    grid-area: size;
    padding-left: calc(var(--pp-space-8) + var(--pp-space-3));
  }

  .doc-table .cell-created {
    grid-area: created;
    font-size: var(--pp-font-size-12);
    line-height: var(--pp-line-height-12);
  }

  .doc-table .cell-actions {
    grid-area: actions;
  }

  .row-actions {
    opacity: 1;
    transform: none;
  }

  .icon-btn {
    width: 44px;
    height: 44px;
  }

  .empty {
    padding: var(--pp-space-10) var(--pp-space-4);
  }

  .panel {
    padding: var(--pp-space-5);
  }
}
`;

export const APP_CSS = `${tokensCss}\n${fontsCss}\n${indexBaseCss}\n${CLOUD_CSS}`;

// Progressive enhancement only: every action still works as a plain link or form POST.
export const WORKSPACE_JS = `(() => {
  const toast = document.getElementById("toast");
  let toastTimer;
  function announce(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.setAttribute("data-visible", "");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.removeAttribute("data-visible"), 1800);
  }

  document.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-copy-path], [data-copy-text]") : null;
    if (!(button instanceof HTMLButtonElement)) return;
    const path = button.dataset.copyPath;
    const text = path ? new URL(path, window.location.origin).href : button.dataset.copyText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      button.setAttribute("data-copied", "");
      window.setTimeout(() => button.removeAttribute("data-copied"), 1500);
      announce(path ? "Link copied" : "Command copied");
    } catch {
      announce("Couldn’t copy. Copy it from the address bar instead.");
    }
  });

  const dialog = document.getElementById("delete-dialog");
  let pending;
  if (dialog instanceof HTMLDialogElement && typeof dialog.showModal === "function") {
    document.addEventListener("submit", (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || !form.classList.contains("delete-form")) return;
      event.preventDefault();
      pending = form;
      const title = dialog.querySelector("[data-dialog-title]");
      if (title) title.textContent = form.dataset.title || "This document";
      dialog.returnValue = "";
      dialog.showModal();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close("cancel");
    });
    dialog.addEventListener("close", () => {
      const form = pending;
      pending = undefined;
      if (!form) return;
      if (dialog.returnValue !== "delete") {
        form.querySelector("button")?.focus();
        return;
      }
      form.querySelector("button")?.setAttribute("disabled", "");
      announce("Deleting…");
      form.submit();
    });
  }

  const sameYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const otherYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
  const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const thisYear = new Date().getFullYear();
  for (const time of document.querySelectorAll(".doc-table time[datetime]")) {
    const date = new Date(time.getAttribute("datetime") || "");
    if (Number.isNaN(date.getTime())) continue;
    time.textContent = (date.getFullYear() === thisYear ? sameYear : otherYear).format(date);
    time.title = full.format(date);
  }
})();
`;

export function getFontAsset(filename: string): Buffer | undefined {
  return fontFiles.get(filename);
}
