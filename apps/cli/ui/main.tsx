import "@plansplease/design/index.css";
import "./style.css";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";

type Snapshot = {
  id: string;
  /** Null for snapshots published before names existed. */
  name: string | null;
  size: number;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
};
type Page = { snapshots: Snapshot[]; nextAfter?: string };
type Usage = {
  bytes: number;
  documentCount: number;
  quotaBytes: number;
  retentionMilliseconds: number;
};
type Status = {
  previewOrigin: string;
};
type Deletion = { status: string; recovery: string; message?: string };

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;

const date = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

const formatLastOpened = (timestamp: number) => {
  const value = new Date(timestamp);
  const now = new Date();
  if (value.getFullYear() === now.getFullYear()) {
    return value.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return date(timestamp);
};

const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : "The operation could not finish.";

function CopyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="5.5"
        y="5.5"
        width="8"
        height="8"
        rx="1.5"
        stroke="currentColor"
        stroke-width="1.4"
      />
      <path
        d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5H9A1.5 1.5 0 0 1 10.5 3v.5"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
      />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5L6.5 11.5L12.5 4.5"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

function Manager() {
  let token: string | undefined;
  let launchCode = location.hash.slice(1);
  let copyTimer: number | undefined;
  // Remove the one-use code before any requests or navigation. Session authority
  // stays in this closure, never in cookies, storage, DOM, or the URL.
  history.replaceState(null, "", "/");

  const [connected, setConnected] = createSignal(false);
  const [stopped, setStopped] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [error, setError] = createSignal("");
  const [status, setStatus] = createSignal<Status>();
  const [usage, setUsage] = createSignal<Usage>();
  const [page, setPage] = createSignal<Page>({ snapshots: [] });
  const [cursor, setCursor] = createSignal<string>();
  const [selected, setSelected] = createSignal<Snapshot>();
  const [copiedId, setCopiedId] = createSignal<string>();

  const preview = (id: string) => `${status()?.previewOrigin}/${id}`;

  const request = async <T,>(path: string, payload: unknown = {}): Promise<T> => {
    const res = await fetch(`/api/${path}`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const value = await res.json();
    if (!res.ok) {
      if (res.status === 401) {
        token = undefined;
        setConnected(false);
      }
      throw new Error(
        typeof value.message === "string" ? value.message : "The local operation was refused."
      );
    }
    return value as T;
  };

  const load = async (after?: string) => {
    const [info, space, snapshots] = await Promise.all([
      request<Status>("status"),
      request<Usage>("usage"),
      request<Page>("list", { limit: 50, ...(after ? { after } : {}) }),
    ]);
    setStatus(info);
    setUsage(space);
    setPage(snapshots);
    setCursor(after);
  };

  const work = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  onMount(() => {
    const connect = () =>
      void work(async () => {
        const code = launchCode || location.hash.slice(1);
        launchCode = "";
        history.replaceState(null, "", "/");
        if (!code)
          throw new Error(
            "Run plansplease ui again for a new one-use launch link. Reloading this page requires a fresh link."
          );
        const session = await request<{ token: string }>("session", { code });
        token = session.token;
        setConnected(true);
        await load();
      });
    window.addEventListener("hashchange", connect);
    onCleanup(() => {
      window.removeEventListener("hashchange", connect);
      if (copyTimer !== undefined) window.clearTimeout(copyTimer);
    });
    connect();
  });

  const remove = () =>
    work(async () => {
      const snapshot = selected();
      if (!snapshot) return;
      const result = await request<Deletion>("delete", {
        id: snapshot.id,
      });
      setSelected(undefined);
      await load();
      if (result.status === "deleted" || result.status === "not_found")
        setNotice("Local snapshot deleted. Cloud copies are independent.");
      else
        setError(
          `${result.status}: ${result.message ?? "The selected snapshot changed or is still being read."} Recovery: ${result.recovery}. ${result.recovery === "clean" ? "Run plansplease clean for recovery." : "Refresh the snapshot list before retrying."}`
        );
    });

  return (
    <div class="shell">
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href="/" onClick={(event) => event.preventDefault()}>
            <span class="brand-mark" aria-hidden="true" />
            <span>plansplease</span>
          </a>
          <nav class="topbar-nav" aria-label="Manager">
            <a
              class="nav-link is-active"
              href="/"
              aria-current="page"
              onClick={(event) => event.preventDefault()}
            >
              Snapshots
            </a>
          </nav>
        </div>
      </header>
      <main class="workspace">
        <Show when={error()}>
          <p class="message error" role="alert">
            {error()}
          </p>
        </Show>
        <Show when={notice()}>
          <p class="message notice" role="status">
            {notice()}
          </p>
        </Show>
        <Show when={stopped()}>
          <section class="state-card">
            <h1>Manager and previews stopped.</h1>
            <p>
              Your snapshots remain on disk. Run <code>plansplease ui</code> to return.
            </p>
          </section>
        </Show>
        <Show
          when={connected() && !stopped()}
          fallback={
            <Show when={!stopped()}>
              <section class="state-card">
                <h1>{busy() ? "Connecting…" : "Connect to the local manager"}</h1>
                <Show when={!busy()}>
                  <p>
                    Run <code>plansplease ui</code> in your terminal. Add <code>--open</code> to
                    open it in your browser.
                  </p>
                  <p>Browser access lasts up to 8 hours. Reloading requires a new link.</p>
                </Show>
              </section>
            </Show>
          }
        >
          <section class="snapshot-section" aria-labelledby="snapshots-heading">
            <div class="page-header">
              <div class="page-title-group">
                <h1 id="snapshots-heading">
                  Snapshots{" "}
                  <span class="count">{usage()?.documentCount ?? page().snapshots.length}</span>
                </h1>
                <p class="caption">Snapshots expire 30 days after last access.</p>
              </div>
              <div class="page-actions">
                <button
                  type="button"
                  class="btn"
                  disabled={busy()}
                  onClick={() => void work(() => load(cursor()))}
                >
                  Refresh
                </button>
                <button
                  type="button"
                  class="btn"
                  disabled={busy()}
                  onClick={() =>
                    void work(async () => {
                      await request("logout");
                      token = undefined;
                      setConnected(false);
                      setNotice("Signed out of this browser session. Previews are still running.");
                    })
                  }
                >
                  Sign out
                </button>
                <button
                  type="button"
                  class="btn btn-danger-quiet"
                  disabled={busy()}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Stop the local daemon? Both the manager and all local preview links stop until the daemon starts again."
                      )
                    )
                      void work(async () => {
                        await request("stop");
                        token = undefined;
                        setConnected(false);
                        setStopped(true);
                      });
                  }}
                >
                  Stop daemon &amp; previews
                </button>
              </div>
            </div>
            <Show
              when={page().snapshots.length > 0}
              fallback={
                <div class="state-card">
                  <h2>No snapshots yet.</h2>
                  <p>Publish an HTML file or folder from your terminal.</p>
                  <code>plansplease publish ./report.html</code>
                </div>
              }
            >
              <div class="snapshot-card">
                <ol class="snapshot-list">
                  <For each={page().snapshots}>
                    {(snapshot) => (
                      <li classList={{ "is-selected": selected()?.id === snapshot.id }}>
                        <div class="snapshot-main">
                          <a
                            class="snapshot-title"
                            href={preview(snapshot.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${snapshot.id}`}
                          >
                            {snapshot.name ?? snapshot.id}
                          </a>
                          <div class="snapshot-meta">
                            <Show when={snapshot.name !== null}>
                              <code class="snapshot-id">{snapshot.id}</code>
                              <span aria-hidden="true">·</span>
                            </Show>
                            <span>{size(snapshot.size)}</span>
                            <span aria-hidden="true">·</span>
                            <time
                              datetime={new Date(snapshot.lastAccessedAt).toISOString()}
                              title={`Last opened ${new Date(snapshot.lastAccessedAt).toLocaleString()} · Expires ${date(snapshot.expiresAt)}`}
                            >
                              Opened {formatLastOpened(snapshot.lastAccessedAt)}
                            </time>
                          </div>
                        </div>
                        <div class="row-actions">
                          <button
                            type="button"
                            class="icon-btn"
                            disabled={busy()}
                            aria-label={`Copy link ${snapshot.id}`}
                            title="Copy link"
                            onClick={() =>
                              void work(async () => {
                                await navigator.clipboard.writeText(preview(snapshot.id));
                                setCopiedId(snapshot.id);
                                if (copyTimer !== undefined) window.clearTimeout(copyTimer);
                                copyTimer = window.setTimeout(() => setCopiedId(undefined), 1500);
                                setNotice("Preview link copied.");
                              })
                            }
                          >
                            <Show when={copiedId() === snapshot.id} fallback={<CopyIcon />}>
                              <CheckIcon />
                            </Show>
                          </button>
                          <button
                            type="button"
                            class="btn-text-danger"
                            disabled={busy()}
                            aria-label={`Delete ${snapshot.id}`}
                            onClick={() => setSelected(snapshot)}
                          >
                            Delete
                          </button>
                        </div>
                      </li>
                    )}
                  </For>
                </ol>
              </div>
            </Show>
            <Show when={cursor() !== undefined || page().nextAfter}>
              <div class="pagination">
                <Show when={cursor() !== undefined}>
                  <button
                    type="button"
                    class="btn"
                    disabled={busy()}
                    onClick={() => void work(() => load(undefined))}
                  >
                    Back to first page
                  </button>
                </Show>
                <span>Up to 50 per page</span>
                <Show when={page().nextAfter}>
                  <button
                    type="button"
                    class="btn"
                    disabled={busy()}
                    onClick={() => void work(() => load(page().nextAfter))}
                  >
                    Next page →
                  </button>
                </Show>
              </div>
            </Show>
          </section>
        </Show>
      </main>
      <Show when={selected()}>
        {(snapshot) => (
          <DeleteDialog
            snapshot={snapshot()}
            busy={busy()}
            onCancel={() => setSelected(undefined)}
            onConfirm={() => void remove()}
          />
        )}
      </Show>
    </div>
  );
}

function DeleteDialog(props: {
  snapshot: Snapshot;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  let dialog!: HTMLDialogElement;
  onMount(() => dialog.showModal());
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.busy) props.onCancel();
      }}
      aria-labelledby="delete-heading"
    >
      <h2 id="delete-heading">Delete local snapshot?</h2>
      <Show when={props.snapshot.name}>{(name) => <p class="dialog-name">{name()}</p>}</Show>
      <code class="dialog-id">{props.snapshot.id}</code>
      <p>
        This removes one immutable local snapshot. Its preview link stops working. Any cloud copy is
        kept separately.
      </p>
      <div class="dialog-actions">
        <button type="button" class="btn" disabled={props.busy} onClick={props.onCancel}>
          Keep snapshot
        </button>
        <button type="button" class="btn-danger" disabled={props.busy} onClick={props.onConfirm}>
          {props.busy ? "Deleting…" : "Delete local snapshot"}
        </button>
      </div>
    </dialog>
  );
}

const root = document.getElementById("root");
if (root) render(() => <Manager />, root);
