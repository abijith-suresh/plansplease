import {
  type Accessor,
  createMemo,
  createSignal,
  For,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import type { Snapshot } from "../src/protocol";
import { type Api, describe } from "./api";
import { ConfirmDialog } from "./ConfirmDialog";
import { formatCreated, formatSize, fullDate } from "./format";
import { CheckIcon, CopyIcon, RefreshIcon, SortIcon, TrashIcon } from "./icons";
import { notify } from "./Toasts";

type SortKey = "name" | "created";
type SortDirection = "ascending" | "descending";
export type Sort = { key: SortKey; direction: SortDirection };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compare(sort: Sort) {
  const byName = (a: Snapshot, b: Snapshot) => collator.compare(a.name, b.name);
  const byDate = (a: Snapshot, b: Snapshot) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
  return (a: Snapshot, b: Snapshot) => {
    const order = sort.key === "name" ? byName(a, b) || byDate(a, b) : byDate(a, b) || byName(a, b);
    return (sort.direction === "ascending" ? order : -order) || (a.id < b.id ? -1 : 1);
  };
}

function dateTitle(snapshot: Snapshot, days: number | null | undefined) {
  const created = `Created ${fullDate.format(Date.parse(snapshot.createdAt))}`;
  if (!days) return created;
  const expires = Date.parse(snapshot.openedAt) + days * 86_400_000;
  return `${created} · Expires ${fullDate.format(expires)}`;
}

const command = "plansplease publish ./report.html";

async function copy(snapshot?: Snapshot) {
  try {
    await navigator.clipboard.writeText(snapshot?.url ?? command);
    notify(snapshot ? `Link to “${snapshot.name}” copied.` : "Command copied.", "success");
    return true;
  } catch (cause) {
    notify(`Could not copy the ${snapshot ? "link" : "command"}: ${describe(cause)}`, "danger");
    return false;
  }
}

function focusLink(row: Element | null) {
  row?.querySelector<HTMLElement>(".snapshot-link")?.focus();
}

export function Snapshots(props: {
  rows: readonly Snapshot[] | undefined;
  expiryDays: number | null | undefined;
  api: Api;
  sort: Sort;
  onSort: (sort: Sort) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onDeleted: (id: string) => void;
}) {
  const [now, setNow] = createSignal(Date.now());
  const [deleting, setDeleting] = createSignal<{ snapshot: Snapshot; row: HTMLTableRowElement }>();
  const [copiedId, setCopiedId] = createSignal<string>();
  let copyTimer: number;
  const sorted = createMemo(() => props.rows?.toSorted(compare(props.sort)));

  onSettled(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(copyTimer);
    };
  });

  async function copyLink(snapshot: Snapshot) {
    if (await copy(snapshot)) {
      setCopiedId(snapshot.id);
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => setCopiedId(undefined), 1600);
    }
  }

  async function remove(snapshot: Snapshot, row: HTMLTableRowElement) {
    await props.api.call("delete", { id: snapshot.id });
    notify(`Local snapshot deleted: “${snapshot.name}”.`, "success");
    row.classList.add("is-leaving");
    window.setTimeout(() => {
      // Leave focus alone if the user has moved on during the exit animation.
      if (row.contains(document.activeElement) || document.activeElement === document.body) {
        const next = row.nextElementSibling ?? row.previousElementSibling;
        if (next) focusLink(next);
        else document.getElementById("main")?.focus();
      }
      props.onDeleted(snapshot.id);
    }, 160);
  }

  function rowKey(event: KeyboardEvent, row: HTMLTableRowElement, snapshot: Snapshot) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (row.classList.contains("is-leaving")) return;
    switch (event.key) {
      case "ArrowDown":
        focusLink(row.nextElementSibling);
        break;
      case "ArrowUp":
        focusLink(row.previousElementSibling);
        break;
      case "Home":
        focusLink(row.parentElement?.firstElementChild ?? null);
        break;
      case "End":
        focusLink(row.parentElement?.lastElementChild ?? null);
        break;
      case "c":
      case "C":
        void copyLink(snapshot);
        break;
      case "Delete":
      case "Backspace":
        setDeleting({ snapshot, row });
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function toggleSort(key: SortKey) {
    const ascending =
      props.sort.key === key ? props.sort.direction === "descending" : key === "name";
    props.onSort({ key, direction: ascending ? "ascending" : "descending" });
  }

  function SortHeader(header: { column: SortKey; children: string }) {
    return (
      <th
        scope="col"
        class={header.column === "created" ? "col-created" : undefined}
        aria-sort={props.sort.key === header.column ? props.sort.direction : "none"}
      >
        <button type="button" class="sort-button" onClick={() => toggleSort(header.column)}>
          {header.children}
          <SortIcon />
        </button>
      </th>
    );
  }

  function renderRow(snapshot: Accessor<Snapshot>) {
    let row!: HTMLTableRowElement;
    const size = createMemo(() => formatSize(snapshot().bytes));
    const copied = createMemo(() => copiedId() === snapshot().id);
    return (
      <tr ref={row} onKeyDown={(event) => rowKey(event, row, snapshot())}>
        <td>
          <div class="name-cell">
            <a
              class="snapshot-link"
              href={snapshot().url}
              target="_blank"
              rel="noopener noreferrer"
              title={snapshot().name}
            >
              {snapshot().name}
            </a>
            <code class="snapshot-id" translate="no">
              {snapshot().id}
            </code>
          </div>
          <span class="cell-sub">{size()}</span>
        </td>
        <td class="col-size">{size()}</td>
        <td class="col-created">
          <time datetime={snapshot().createdAt} title={dateTitle(snapshot(), props.expiryDays)}>
            {formatCreated(Date.parse(snapshot().createdAt), now())}
          </time>
        </td>
        <td class="col-actions">
          <div class={["row-actions", { "is-copied": copied() }]}>
            <button
              type="button"
              class="icon-btn"
              aria-label={`Copy link to ${snapshot().name}`}
              title="Copy link (C)"
              onClick={() => void copyLink(snapshot())}
            >
              <Show when={copied()} fallback={<CopyIcon />}>
                <span class="pop">
                  <CheckIcon />
                </span>
              </Show>
            </button>
            <button
              type="button"
              class="icon-btn is-danger"
              aria-label={`Delete ${snapshot().name}`}
              title="Delete (Del)"
              onClick={() => setDeleting({ snapshot: snapshot(), row })}
            >
              <TrashIcon />
            </button>
          </div>
        </td>
      </tr>
    );
  }

  return (
    <section class="snapshots" aria-labelledby="snapshots-heading">
      <header class="page-header">
        <div class="page-title">
          <h1 id="snapshots-heading" class="page-heading">
            Snapshots
            <Show when={props.rows !== undefined}>
              <span class="count">{props.rows?.length}</span>
            </Show>
          </h1>
        </div>
        <button
          type="button"
          class="btn"
          aria-busy={props.rows && props.refreshing ? "true" : "false"}
          onClick={props.onRefresh}
        >
          <span class="refresh-icon">
            <RefreshIcon />
          </span>
          <span class="btn-label">Refresh</span>
        </button>
      </header>
      <Switch>
        <Match when={!props.rows}>
          <div class="table-card" aria-busy="true">
            <p class="visually-hidden">Loading snapshots…</p>
            <For each={[0, 1, 2, 3]}>
              {() => (
                <div class="skeleton-row" aria-hidden="true">
                  <span class="skeleton is-name" />
                  <span class="skeleton" />
                  <span class="skeleton" />
                </div>
              )}
            </For>
          </div>
        </Match>

        <Match when={props.rows?.length === 0}>
          <EmptyState />
        </Match>
        <Match when={props.rows}>
          <div class="table-card">
            <table class="snapshot-table">
              <caption class="visually-hidden">
                Local snapshots, sorted by {props.sort.key === "name" ? "name" : "created date"},{" "}
                {props.sort.direction}
              </caption>
              <thead>
                <tr>
                  <SortHeader column="name">Name</SortHeader>
                  <th scope="col" class="col-size">
                    Size
                  </th>
                  <SortHeader column="created">Created</SortHeader>
                  <th scope="col" class="col-actions">
                    <span class="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <For each={sorted()} keyed={(snapshot) => snapshot.id}>
                  {renderRow}
                </For>
              </tbody>
            </table>
          </div>
          <p class="table-hint">
            <kbd>↑</kbd>
            <kbd>↓</kbd> move <span aria-hidden="true">·</span> <kbd>C</kbd> copy link{" "}
            <span aria-hidden="true">·</span> <kbd>Del</kbd> delete
          </p>
        </Match>
      </Switch>

      <Show when={deleting()} keyed>
        {({ snapshot, row }) => (
          <ConfirmDialog
            title="Delete local snapshot?"
            confirmLabel="Delete local snapshot"
            busyLabel="Deleting…"
            cancelLabel="Keep snapshot"
            onClose={() => setDeleting(undefined)}
            onConfirm={() => remove(snapshot, row)}
          >
            <div class="dialog-subject">
              <p class="dialog-name">{snapshot.name}</p>
              <code class="dialog-id" translate="no">
                {snapshot.id}
              </code>
            </div>
            <p>This removes one immutable local snapshot and its preview link stops working.</p>
          </ConfirmDialog>
        )}
      </Show>
    </section>
  );
}

function EmptyState() {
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
          onClick={() => void copy()}
        >
          <CopyIcon />
        </button>
      </div>
    </div>
  );
}
