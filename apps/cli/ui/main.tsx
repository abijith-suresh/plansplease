import "@plansplease/design/index.css";
import "./style.css";
import "./sidebar.css";
import "./snapshots.css";
import "./settings.css";
import "./feedback.css";
import { type JSX, render } from "@solidjs/web";
import { createSignal, Match, Show, Switch } from "solid-js";
import type { Snapshot, Status } from "../src/protocol";
import { createApi, describe } from "./api";
import { ConfirmDialog } from "./ConfirmDialog";
import { BrandMark } from "./icons";
import { SettingsView } from "./Settings";
import { Sidebar, type View } from "./Sidebar";
import { Snapshots, type Sort } from "./Snapshots";
import { notify, Toasts } from "./Toasts";

type Connection = "connecting" | "connected" | "disconnected" | "signed-out" | "stopped";

function App() {
  const [connection, setConnection] = createSignal<Connection>("connecting");
  const [connectError, setConnectError] = createSignal("");
  const [view, setView] = createSignal<View>("snapshots");
  const [sort, setSort] = createSignal<Sort>({ key: "created", direction: "descending" });
  const [snapshots, setSnapshots] = createSignal<readonly Snapshot[]>();
  const [status, setStatus] = createSignal<Status>();
  const [statusError, setStatusError] = createSignal("");
  const [refreshing, setRefreshing] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  const connected = () => connection() === "connected";
  let main!: HTMLElement;

  function disconnect(message: string) {
    setConnectError(message);
    setConnection("disconnected");
    setStopping(false);
  }
  const api = createApi(() =>
    disconnect("This browser session ended. Run plansplease ui for a new launch link.")
  );

  // An unreadable settings file must not hide the snapshot list.
  async function readStatus() {
    try {
      setStatus(await api.call("status", {}));
      setStatusError("");
    } catch (cause) {
      setStatusError(describe(cause));
    }
  }

  async function refresh() {
    if (refreshing()) return;
    setRefreshing(true);
    try {
      const [list] = await Promise.all([api.call("list", {}), readStatus()]);
      setSnapshots(list.snapshots);
    } catch (cause) {
      if (!connected()) return;
      if (!snapshots()) disconnect(describe(cause));
      else notify(describe(cause), "danger");
    } finally {
      setRefreshing(false);
    }
  }

  async function connect() {
    const code = location.hash.slice(1);
    history.replaceState(null, "", "/");
    if (!code) {
      disconnect(
        "Run plansplease ui again for a new one-use launch link. Reloading this page requires a fresh link."
      );
      return;
    }
    try {
      await api.signIn(code);
      setConnection("connected");
      await refresh();
    } catch (cause) {
      disconnect(describe(cause));
    }
  }
  void connect();

  function show(next: View) {
    if (next === view()) return;
    setView(next);
    main.focus();
    if (next === "settings") void readStatus();
  }

  async function signOut() {
    try {
      await api.end("logout");
      setConnection("signed-out");
    } catch (cause) {
      if (connected()) notify(describe(cause), "danger");
    }
  }
  return (
    <div class="shell">
      <a class="skip-link" href="#main">
        Skip to content
      </a>
      <Sidebar
        view={view()}
        connected={connected()}
        count={snapshots()?.length}
        onShow={show}
        onSignOut={signOut}
        onStop={() => setStopping(true)}
      />
      <main id="main" ref={main} class="workspace" tabindex={-1}>
        <Switch>
          <Match when={connection() === "connecting"}>
            <StateCard title="Connecting…">
              <p>Exchanging the one-use launch code for a browser session.</p>
            </StateCard>
          </Match>
          <Match when={connection() === "disconnected"}>
            <StateCard title="Connect to the local manager">
              <p class="state-error" role="alert">
                {connectError()}
              </p>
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
          <Match when={connected() && view() === "settings"}>
            <SettingsView
              status={status()}
              error={statusError()}
              api={api}
              onSaved={(limits) => setStatus((info) => info && { ...info, ...limits })}
            />
          </Match>
          <Match when={connected()}>
            <Snapshots
              api={api}
              rows={snapshots()}
              expiryDays={status()?.expiryDays}
              sort={sort()}
              onSort={setSort}
              refreshing={refreshing()}
              onRefresh={refresh}
              onDeleted={(id) => setSnapshots((rows) => rows?.filter((row) => row.id !== id))}
            />
          </Match>
        </Switch>
      </main>
      <Show when={stopping()}>
        <ConfirmDialog
          title="Stop the daemon?"
          confirmLabel="Stop daemon"
          busyLabel="Stopping…"
          cancelLabel="Keep running"
          onClose={() => setStopping(false)}
          onConfirm={async () => {
            await api.end("stop");
            setConnection("stopped");
          }}
        >
          <p>
            The manager and every local preview link stop until the daemon starts again. Your
            snapshots stay on disk.
          </p>
        </ConfirmDialog>
      </Show>
      <Show when={connected()}>
        <Toasts />
      </Show>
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

const root = document.getElementById("root");
if (root) {
  let dispose = render(() => <App />, root);
  window.addEventListener("hashchange", () => {
    if (!location.hash || location.hash === "#main") return;
    dispose();
    dispose = render(() => <App />, root);
  });
}
