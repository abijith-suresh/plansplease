import "@plansplease/design/index.css";
import "./style.css";
import {
  createMemo,
  createSignal,
  For,
  type JSX,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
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
type Status = { previewOrigin: string };
type Deletion = { status: string; recovery: string; message?: string };

type SortKey = "name" | "created";
type SortDirection = "ascending" | "descending";
type Sort = { key: SortKey; direction: SortDirection };

type ToastTone = "neutral" | "success" | "danger";
type Toast = { id: number; tone: ToastTone; message: string; leaving: boolean };

type Confirmation = { kind: "delete"; snapshot: Snapshot } | { kind: "stop" };

type Connection = "connecting" | "connected" | "disconnected" | "signed-out" | "stopped";

/** The daemon pages by id. The manager sorts client side, so it reads every page up to this bound. */
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const LEAVE_MS = 160;

const label = (snapshot: Snapshot) => snapshot.name ?? snapshot.id;

const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const formatSize = (bytes: number) =>
  bytes < 1024
    ? `${sizeFormat.format(bytes)} B`
    : bytes < 1024 ** 2
      ? `${sizeFormat.format(bytes / 1024)} KiB`
      : bytes < 1024 ** 3
        ? `${sizeFormat.format(bytes / 1024 ** 2)} MiB`
        : `${sizeFormat.format(bytes / 1024 ** 3)} GiB`;

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "always", style: "narrow" });
const sameYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const otherYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const formatCreated = (timestamp: number, now: number) => {
  const elapsed = now - timestamp;
  if (elapsed < 60_000) return "Just now";
  if (elapsed < 3_600_000) return relative.format(-Math.floor(elapsed / 60_000), "minute");
  if (elapsed < 86_400_000) return relative.format(-Math.floor(elapsed / 3_600_000), "hour");
  return new Date(timestamp).getFullYear() === new Date(now).getFullYear()
    ? sameYear.format(timestamp)
    : otherYear.format(timestamp);
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const compare = (sort: Sort) => (left: Snapshot, right: Snapshot) => {
  const order =
    sort.key === "name"
      ? collator.compare(label(left), label(right)) || left.createdAt - right.createdAt
      : left.createdAt - right.createdAt || collator.compare(label(left), label(right));
  return (sort.direction === "ascending" ? order : -order) || (left.id < right.id ? -1 : 1);
};

const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : "The operation could not finish.";

const isTyping = (event: KeyboardEvent) =>
  event.altKey || event.ctrlKey || event.metaKey || event.isComposing;

function Icon(props: { children: JSX.Element; size?: number }) {
  return (
    <svg
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

const CopyIcon = () => (
  <Icon>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
  </Icon>
);
const CheckIcon = () => (
  <Icon>
    <path d="M3.5 8.5l3 3 6-7" />
  </Icon>
);
const TrashIcon = () => (
  <Icon>
    <path d="M2.5 4.5h11M6.5 2.5h3M4 4.5l.6 8.1a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.1" />
  </Icon>
);
const RefreshIcon = () => (
  <Icon>
    <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
  </Icon>
);
const StackIcon = () => (
  <Icon>
    <path d="M8 1.75l6 3.25-6 3.25L2 5l6-3.25z" />
    <path d="M2 8l6 3.25L14 8M2 11l6 3.25L14 11" />
  </Icon>
);
const SignOutIcon = () => (
  <Icon>
    <path d="M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 11l3-3-3-3M13.5 8h-7" />
  </Icon>
);
const PowerIcon = () => (
  <Icon>
    <path d="M8 1.75v5.5M4.6 3.9a5.25 5.25 0 1 0 6.8 0" />
  </Icon>
);
const MenuIcon = () => (
  <Icon size={18}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </Icon>
);
const CloseIcon = (props: { size?: number }) => (
  <Icon size={props.size ?? 18}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);
const SortIcon = (props: { direction: SortDirection | undefined }) => (
  <svg
    class="sort-icon"
    classList={{
      "is-active": props.direction !== undefined,
      "is-descending": props.direction === "descending",
    }}
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M3 7.5L6 4.5l3 3" />
  </svg>
);

/** The plansplease "P" glyph, drawn in theme tokens instead of the fixed brand colors. */
const BrandMark = () => (
  <svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="14" />
    <path d="M14.904 54V10H33.513Q41.304 10 45.2 13.239Q49.096 16.478 49.096 22.772Q49.096 28.975 45.047 32.26Q40.999 35.544 32.779 35.544H22.818V54ZM22.818 29.311H33.146Q37.057 29.311 39.104 27.585Q41.151 25.858 41.151 22.833Q41.151 20.053 39.257 18.143Q37.363 16.233 33.054 16.233H22.818Z" />
  </svg>
);

function Manager() {
  let token: string | undefined;
  let launchCode = location.hash.slice(1);
  let nextToastId = 0;
  const timers = new Set<number>();
  // Remove the one-use code before any requests or navigation. Session authority
  // stays in this closure, never in cookies, storage, DOM, or the URL.
  history.replaceState(null, "", "/");

  const [connection, setConnection] = createSignal<Connection>("connecting");
  const [connectError, setConnectError] = createSignal("");
  const [status, setStatus] = createSignal<Status>();
  const [usage, setUsage] = createSignal<Usage>();
  const [snapshots, setSnapshots] = createSignal<Snapshot[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const [truncated, setTruncated] = createSignal(false);
  const [refreshing, setRefreshing] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [leaving, setLeaving] = createSignal<ReadonlySet<string>>(new Set());
  const [copiedId, setCopiedId] = createSignal<string>();
  const [confirmation, setConfirmation] = createSignal<Confirmation>();
  const [toasts, setToasts] = createSignal<Toast[]>([]);
  const [menuOpen, setMenuOpen] = createSignal(false);
  // Set on the first menu toggle; the phone sheet animates only after that.
  const [menuUsed, setMenuUsed] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  // Kept in memory: it lasts for this browser session, and a reload needs a new link anyway.
  const [sort, setSort] = createSignal<Sort>({ key: "created", direction: "descending" });

  const sorted = createMemo(() => [...snapshots()].sort(compare(sort())));
  const preview = (id: string) => `${status()?.previewOrigin}/${id}`;

  const later = (callback: () => void, delay: number) => {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      callback();
    }, delay);
    timers.add(timer);
  };

  const dismiss = (id: number) => {
    setToasts((all) => all.map((toast) => (toast.id === id ? { ...toast, leaving: true } : toast)));
    later(() => setToasts((all) => all.filter((toast) => toast.id !== id)), LEAVE_MS);
  };

  const notify = (message: string, tone: ToastTone = "neutral") => {
    const id = ++nextToastId;
    // Keep the stack short; the oldest notice leaves first.
    setToasts((all) => [
      ...all.filter((toast) => !toast.leaving).slice(-2),
      { id, tone, message, leaving: false },
    ]);
    later(() => dismiss(id), tone === "danger" ? 8000 : 4500);
  };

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
      if (res.status === 401 && token !== undefined) {
        token = undefined;
        setConnectError("This browser session ended. Run plansplease ui for a new launch link.");
        setConnection("disconnected");
      }
      throw new Error(
        typeof value.message === "string" ? value.message : "The local operation was refused."
      );
    }
    return value as T;
  };

  /** Reuses unchanged rows so a refresh does not rebuild or re-animate them. */
  const merge = (incoming: Snapshot[]) => {
    const previous = new Map(snapshots().map((snapshot) => [snapshot.id, snapshot]));
    return incoming.map((next) => {
      const current = previous.get(next.id);
      return current &&
        current.name === next.name &&
        current.size === next.size &&
        current.lastAccessedAt === next.lastAccessedAt &&
        current.expiresAt === next.expiresAt
        ? current
        : next;
    });
  };

  const load = async () => {
    const [info, space] = await Promise.all([request<Status>("status"), request<Usage>("usage")]);
    const rows: Snapshot[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await request<Page>("list", { limit: PAGE_SIZE, ...(after ? { after } : {}) });
      rows.push(...page.snapshots);
      after = page.nextAfter;
      pages += 1;
    } while (after !== undefined && pages < MAX_PAGES);
    setStatus(info);
    setUsage(space);
    setSnapshots(merge(rows));
    setTruncated(after !== undefined);
    setNow(Date.now());
    setLoaded(true);
  };

  const refresh = async () => {
    if (refreshing()) return;
    setRefreshing(true);
    try {
      await load();
    } catch (cause) {
      if (connection() === "connected") notify(describe(cause), "danger");
    } finally {
      setRefreshing(false);
    }
  };

  const connect = async () => {
    const code = launchCode || location.hash.slice(1);
    launchCode = "";
    history.replaceState(null, "", "/");
    setConnectError("");
    if (!code) {
      setConnectError(
        "Run plansplease ui again for a new one-use launch link. Reloading this page requires a fresh link."
      );
      setConnection("disconnected");
      return;
    }
    setConnection("connecting");
    setLoaded(false);
    try {
      const session = await request<{ token: string }>("session", { code });
      token = session.token;
      setConnection("connected");
      await load();
    } catch (cause) {
      token = undefined;
      setConnectError(describe(cause));
      setConnection("disconnected");
    }
  };

  onMount(() => {
    const onHashChange = () => void connect();
    window.addEventListener("hashchange", onHashChange);
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && menuOpen()) {
        setMenuOpen(false);
        document.querySelector<HTMLElement>(".menu-button")?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => {
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("keydown", onKeyDown);
      window.clearInterval(clock);
      for (const timer of timers) window.clearTimeout(timer);
    });
    void connect();
  });

  const toggleSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? {
            key,
            direction: current.direction === "ascending" ? "descending" : "ascending",
          }
        : { key, direction: key === "name" ? "ascending" : "descending" }
    );

  const copy = async (snapshot: Snapshot) => {
    try {
      await navigator.clipboard.writeText(preview(snapshot.id));
      setCopiedId(snapshot.id);
      later(() => {
        if (copiedId() === snapshot.id) setCopiedId(undefined);
      }, 1600);
      notify(`Link to “${label(snapshot)}” copied.`, "success");
    } catch (cause) {
      notify(`Could not copy the link: ${describe(cause)}`, "danger");
    }
  };

  const remove = async (snapshot: Snapshot) => {
    setPending(true);
    try {
      const result = await request<Deletion>("delete", { id: snapshot.id });
      setConfirmation(undefined);
      if (result.status === "deleted" || result.status === "not_found") {
        // Keep keyboard users in the list: focus moves to the neighbouring row.
        const row = document.querySelector<HTMLTableRowElement>(
          `tr[data-id="${CSS.escape(snapshot.id)}"]`
        );
        const neighbour = (row?.nextElementSibling ?? row?.previousElementSibling)?.getAttribute(
          "data-id"
        );
        setLeaving((ids) => new Set(ids).add(snapshot.id));
        later(() => {
          setSnapshots((rows) => rows.filter((row) => row.id !== snapshot.id));
          if (document.activeElement === document.body || !document.activeElement?.isConnected) {
            const target = neighbour
              ? document.querySelector<HTMLElement>(
                  `tr[data-id="${CSS.escape(neighbour)}"] .snapshot-link`
                )
              : document.querySelector<HTMLElement>("#main");
            target?.focus();
          }
          setLeaving((ids) => {
            const next = new Set(ids);
            next.delete(snapshot.id);
            return next;
          });
        }, LEAVE_MS);
        notify(
          `Local snapshot deleted: “${label(snapshot)}”. Cloud copies are independent.`,
          "success"
        );
        request<Usage>("usage").then(setUsage, () => undefined);
      } else {
        notify(
          `${result.status}: ${result.message ?? "The snapshot changed or is still being read."} ${
            result.recovery === "clean"
              ? "Run plansplease clean to recover."
              : "Refresh the list before retrying."
          }`,
          "danger"
        );
        await refresh();
      }
    } catch (cause) {
      setConfirmation(undefined);
      if (connection() === "connected") notify(describe(cause), "danger");
    } finally {
      setPending(false);
    }
  };

  const signOut = async () => {
    setMenuOpen(false);
    try {
      await request("logout");
    } catch (cause) {
      notify(describe(cause), "danger");
      return;
    }
    token = undefined;
    setConnection("signed-out");
  };

  const stop = async () => {
    setPending(true);
    try {
      await request("stop");
      token = undefined;
      setConfirmation(undefined);
      setConnection("stopped");
    } catch (cause) {
      setConfirmation(undefined);
      notify(describe(cause), "danger");
    } finally {
      setPending(false);
    }
  };

  const onRowKeyDown = (event: KeyboardEvent) => {
    if (isTyping(event)) return;
    const row = (event.target as HTMLElement).closest<HTMLTableRowElement>("tr[data-id]");
    if (!row) return;
    const rows = [
      ...(row.parentElement?.querySelectorAll<HTMLTableRowElement>("tr[data-id]") ?? []),
    ];
    const index = rows.indexOf(row);
    const focusRow = (target: HTMLTableRowElement | undefined) => {
      if (!target) return;
      event.preventDefault();
      target.querySelector<HTMLElement>(".snapshot-link")?.focus();
    };
    const snapshot = snapshots().find((candidate) => candidate.id === row.getAttribute("data-id"));
    switch (event.key) {
      case "ArrowDown":
        return focusRow(rows[index + 1]);
      case "ArrowUp":
        return focusRow(rows[index - 1]);
      case "Home":
        return focusRow(rows[0]);
      case "End":
        return focusRow(rows.at(-1));
      case "c":
      case "C":
        if (snapshot) {
          event.preventDefault();
          void copy(snapshot);
        }
        return;
      case "Delete":
      case "Backspace":
        if (snapshot) {
          event.preventDefault();
          setConfirmation({ kind: "delete", snapshot });
        }
        return;
    }
  };

  const usagePercent = () => {
    const space = usage();
    return space ? Math.min(100, (space.bytes / space.quotaBytes) * 100) : 0;
  };

  const SortHeader = (props: { key: SortKey; children: string; class: string }) => {
    const direction = () => (sort().key === props.key ? sort().direction : undefined);
    return (
      <th scope="col" class={props.class} aria-sort={direction() ?? "none"}>
        <button type="button" class="sort-button" onClick={() => toggleSort(props.key)}>
          {props.children}
          <SortIcon direction={direction()} />
        </button>
      </th>
    );
  };

  return (
    <div class="shell" classList={{ "menu-open": menuOpen(), "menu-used": menuUsed() }}>
      <a class="skip-link" href="#main">
        Skip to snapshots
      </a>
      <aside class="sidebar" aria-label="Manager">
        <div class="sidebar-head">
          <a class="brand" href="/" onClick={(event) => event.preventDefault()}>
            <BrandMark />
            <span translate="no">plansplease</span>
          </a>
          <button
            type="button"
            class="icon-btn menu-button"
            aria-expanded={menuOpen()}
            aria-controls="sidebar-body"
            aria-label={menuOpen() ? "Close menu" : "Open menu"}
            onClick={() => {
              setMenuUsed(true);
              setMenuOpen((open) => !open);
            }}
          >
            <Show when={menuOpen()} fallback={<MenuIcon />}>
              <CloseIcon />
            </Show>
          </button>
        </div>
        <div id="sidebar-body" class="sidebar-body">
          <nav aria-label="Sections">
            <a
              class="nav-item is-active"
              href="/"
              aria-current="page"
              onClick={(event) => {
                event.preventDefault();
                setMenuOpen(false);
              }}
            >
              <StackIcon />
              <span>Snapshots</span>
              <Show when={connection() === "connected" && loaded()}>
                <span class="nav-count">{usage()?.documentCount ?? snapshots().length}</span>
              </Show>
            </a>
          </nav>
          <div class="sidebar-foot">
            <Show when={connection() === "connected" && usage()}>
              {(space) => (
                <div class="usage">
                  <div class="usage-label">
                    <span>Storage</span>
                    <span class="usage-value">
                      {formatSize(space().bytes)} of {formatSize(space().quotaBytes)}
                    </span>
                  </div>
                  <div class="usage-track" aria-hidden="true">
                    <div
                      class="usage-fill"
                      style={{ transform: `scaleX(${usagePercent() / 100})` }}
                    />
                  </div>
                </div>
              )}
            </Show>
            <Show when={connection() === "connected"}>
              <div class="session-actions">
                <button type="button" class="side-action" onClick={() => void signOut()}>
                  <SignOutIcon />
                  <span>Sign out</span>
                </button>
                <button
                  type="button"
                  class="side-action is-danger"
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmation({ kind: "stop" });
                  }}
                >
                  <PowerIcon />
                  <span>Stop daemon &amp; previews</span>
                </button>
              </div>
            </Show>
          </div>
        </div>
      </aside>
      <button
        type="button"
        class="menu-scrim"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => setMenuOpen(false)}
      />
      <main id="main" class="workspace" tabIndex={-1}>
        <Switch>
          <Match when={connection() === "connecting"}>
            <StateCard title="Connecting…">
              <p>Exchanging the one-use launch code for a browser session.</p>
            </StateCard>
          </Match>
          <Match when={connection() === "disconnected"}>
            <StateCard title="Connect to the local manager">
              <Show when={connectError()}>
                <p class="state-error" role="alert">
                  {connectError()}
                </p>
              </Show>
              <p>
                Run <code>plansplease ui</code> in your terminal. Add <code>--open</code> to open it
                in your browser.
              </p>
              <p>Browser access lasts up to 8 hours. Reloading requires a new link.</p>
            </StateCard>
          </Match>
          <Match when={connection() === "signed-out"}>
            <StateCard title="Signed out">
              <p role="status">Signed out of this browser session. Previews are still running.</p>
              <p>
                Run <code>plansplease ui</code> for a new launch link.
              </p>
            </StateCard>
          </Match>
          <Match when={connection() === "stopped"}>
            <StateCard title="Manager and previews stopped">
              <p>
                Your snapshots remain on disk. Run <code>plansplease ui</code> to return.
              </p>
            </StateCard>
          </Match>
          <Match when={connection() === "connected"}>
            <section class="snapshots" aria-labelledby="snapshots-heading">
              <header class="page-header">
                <div class="page-title">
                  <h1 id="snapshots-heading">
                    Snapshots
                    <Show when={loaded()}>
                      <span class="count">{snapshots().length}</span>
                    </Show>
                  </h1>
                  <p class="caption">Snapshots expire 30 days after last access.</p>
                </div>
                <button
                  type="button"
                  class="btn"
                  aria-busy={refreshing()}
                  onClick={() => void refresh()}
                >
                  <span class="refresh-icon" classList={{ "is-spinning": refreshing() }}>
                    <RefreshIcon />
                  </span>
                  <span class="btn-label">Refresh</span>
                </button>
              </header>
              <Switch>
                <Match when={!loaded()}>
                  <div class="table-card" aria-busy="true">
                    <p class="visually-hidden">Loading snapshots…</p>
                    <For each={[0, 1, 2, 3]}>
                      {() => (
                        <div class="skeleton-row" aria-hidden="true">
                          <span class="skeleton is-name" />
                          <span class="skeleton is-meta" />
                          <span class="skeleton is-meta" />
                        </div>
                      )}
                    </For>
                  </div>
                </Match>
                <Match when={snapshots().length === 0}>
                  <EmptyState
                    onCopy={async (command) => {
                      try {
                        await navigator.clipboard.writeText(command);
                        notify("Command copied.", "success");
                      } catch (cause) {
                        notify(`Could not copy the command: ${describe(cause)}`, "danger");
                      }
                    }}
                  />
                </Match>
                <Match when={snapshots().length > 0}>
                  <div class="table-card">
                    <table class="snapshot-table" onKeyDown={onRowKeyDown}>
                      <caption class="visually-hidden">
                        Local snapshots, sorted by {sort().key === "name" ? "name" : "created date"}
                        , {sort().direction}
                      </caption>
                      <thead>
                        <tr>
                          <SortHeader key="name" class="col-name">
                            Name
                          </SortHeader>
                          <th scope="col" class="col-size">
                            Size
                          </th>
                          <SortHeader key="created" class="col-created">
                            Created
                          </SortHeader>
                          <th scope="col" class="col-actions">
                            <span class="visually-hidden">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={sorted()}>
                          {(snapshot) => (
                            <tr
                              data-id={snapshot.id}
                              classList={{
                                "is-leaving": leaving().has(snapshot.id),
                                "is-copied": copiedId() === snapshot.id,
                              }}
                            >
                              <td class="col-name">
                                <div class="name-cell">
                                  <a
                                    class="snapshot-link"
                                    classList={{ "is-id": snapshot.name === null }}
                                    href={preview(snapshot.id)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={label(snapshot)}
                                  >
                                    {label(snapshot)}
                                  </a>
                                  <Show when={snapshot.name !== null}>
                                    <code class="snapshot-id" translate="no">
                                      {snapshot.id}
                                    </code>
                                  </Show>
                                </div>
                                <span class="cell-sub">{formatSize(snapshot.size)}</span>
                              </td>
                              <td class="col-size">{formatSize(snapshot.size)}</td>
                              <td class="col-created">
                                <time
                                  datetime={new Date(snapshot.createdAt).toISOString()}
                                  title={`Created ${fullDate.format(snapshot.createdAt)} · Expires ${fullDate.format(snapshot.expiresAt)}`}
                                >
                                  {formatCreated(snapshot.createdAt, now())}
                                </time>
                              </td>
                              <td class="col-actions">
                                <div class="row-actions">
                                  <button
                                    type="button"
                                    class="icon-btn"
                                    aria-label={`Copy link to ${label(snapshot)}`}
                                    title="Copy link (C)"
                                    onClick={() => void copy(snapshot)}
                                  >
                                    <Show when={copiedId() === snapshot.id} fallback={<CopyIcon />}>
                                      <span class="pop">
                                        <CheckIcon />
                                      </span>
                                    </Show>
                                  </button>
                                  <button
                                    type="button"
                                    class="icon-btn is-danger"
                                    aria-label={`Delete ${label(snapshot)}`}
                                    title="Delete (Del)"
                                    onClick={() => setConfirmation({ kind: "delete", snapshot })}
                                  >
                                    <TrashIcon />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                  <Show when={truncated()}>
                    <p class="table-note">
                      Showing the first {PAGE_SIZE * MAX_PAGES} snapshots. Use{" "}
                      <code>plansplease list</code> for the rest.
                    </p>
                  </Show>
                  <p class="table-hint">
                    <kbd>↑</kbd>
                    <kbd>↓</kbd> move <span aria-hidden="true">·</span> <kbd>C</kbd> copy link{" "}
                    <span aria-hidden="true">·</span> <kbd>Del</kbd> delete
                  </p>
                </Match>
              </Switch>
            </section>
          </Match>
        </Switch>
      </main>
      <Show when={confirmation()}>
        {(current) => {
          const value = current();
          return value.kind === "delete" ? (
            <ConfirmDialog
              title="Delete local snapshot?"
              confirmLabel={pending() ? "Deleting…" : "Delete local snapshot"}
              cancelLabel="Keep snapshot"
              busy={pending()}
              onCancel={() => setConfirmation(undefined)}
              onConfirm={() => void remove(value.snapshot)}
            >
              <div class="dialog-subject">
                <Show when={value.snapshot.name}>
                  {(name) => <p class="dialog-name">{name()}</p>}
                </Show>
                <code class="dialog-id" translate="no">
                  {value.snapshot.id}
                </code>
              </div>
              <p>
                This removes one immutable local snapshot and its preview link stops working. Any
                cloud copy is kept separately.
              </p>
            </ConfirmDialog>
          ) : (
            <ConfirmDialog
              title="Stop the daemon?"
              confirmLabel={pending() ? "Stopping…" : "Stop daemon"}
              cancelLabel="Keep running"
              busy={pending()}
              onCancel={() => setConfirmation(undefined)}
              onConfirm={() => void stop()}
            >
              <p>
                The manager and every local preview link stop until the daemon starts again. Your
                snapshots stay on disk.
              </p>
            </ConfirmDialog>
          );
        }}
      </Show>
      <section class="toasts" aria-label="Notifications" aria-live="polite">
        <ol>
          <For each={toasts()}>
            {(toast) => (
              <li
                class={`toast is-${toast.tone}`}
                classList={{ "is-leaving": toast.leaving }}
                role={toast.tone === "danger" ? "alert" : "status"}
              >
                <span class="toast-dot" aria-hidden="true" />
                <p>{toast.message}</p>
                <button
                  type="button"
                  class="toast-close"
                  aria-label="Dismiss notification"
                  onClick={() => dismiss(toast.id)}
                >
                  <CloseIcon size={14} />
                </button>
              </li>
            )}
          </For>
        </ol>
      </section>
    </div>
  );
}

function StateCard(props: { title: string; children: JSX.Element }) {
  return (
    <section class="state-card">
      <BrandMark />
      <h1>{props.title}</h1>
      {props.children}
    </section>
  );
}

function EmptyState(props: { onCopy: (command: string) => void }) {
  const command = "plansplease publish ./report.html";
  return (
    <div class="empty">
      <div class="empty-art" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <h2>No snapshots yet</h2>
      <p>
        Publish an HTML file or folder from your terminal. It shows up here, named after its file.
      </p>
      <div class="command">
        <code translate="no">{command}</code>
        <button
          type="button"
          class="icon-btn"
          aria-label="Copy command"
          title="Copy command"
          onClick={() => props.onCopy(command)}
        >
          <CopyIcon />
        </button>
      </div>
    </div>
  );
}

function ConfirmDialog(props: {
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  busy: boolean;
  children: JSX.Element;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  let dialog!: HTMLDialogElement;
  const opener = document.activeElement as HTMLElement | null;
  onMount(() => {
    dialog.showModal();
    // A click on the backdrop lands on the dialog element itself. Escape is the
    // keyboard equivalent and arrives as the cancel event below.
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog && !props.busy) props.onCancel();
    });
  });
  onCleanup(() => {
    if (opener?.isConnected) opener.focus();
  });
  return (
    <dialog
      ref={dialog}
      aria-labelledby="dialog-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!props.busy) props.onCancel();
      }}
    >
      <div class="dialog-body">
        <h2 id="dialog-heading">{props.title}</h2>
        {props.children}
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={props.busy} onClick={props.onCancel}>
            {props.cancelLabel}
          </button>
          <button
            type="button"
            class="btn btn-danger"
            disabled={props.busy}
            onClick={props.onConfirm}
          >
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}

const root = document.getElementById("root");
if (root) render(() => <Manager />, root);
