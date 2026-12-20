import { createSignal, onSettled, Show } from "solid-js";
import {
  BrandMark,
  CloseIcon,
  GearIcon,
  MenuIcon,
  PowerIcon,
  SignOutIcon,
  StackIcon,
} from "./icons";

export type View = "snapshots" | "settings";

export function Sidebar(props: {
  view: View;
  connected: boolean;
  count: number | undefined;
  onShow: (view: View) => void;
  onSignOut: () => void;
  onStop: () => void;
}) {
  const [menuOpen, setMenuOpen] = createSignal<boolean>();
  let menu!: HTMLButtonElement;
  function close() {
    if (menuOpen()) {
      menu.focus();
      setMenuOpen(false);
    }
  }
  onSettled(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && menuOpen()) close();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  });
  function show(view: View) {
    close();
    props.onShow(view);
  }
  return (
    <>
      <aside
        class={["sidebar", { "menu-open": menuOpen(), "menu-used": menuOpen() !== undefined }]}
        aria-label="Manager"
      >
        <div class="sidebar-head">
          <a class="brand" href="/" onClick={(event) => event.preventDefault()}>
            <BrandMark />
            <span translate="no">plansplease</span>
          </a>
          <button
            type="button"
            ref={menu}
            class="icon-btn menu-button"
            aria-expanded={menuOpen() ? "true" : "false"}
            aria-controls="sidebar-body"
            aria-label={menuOpen() ? "Close menu" : "Open menu"}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Show when={menuOpen()} fallback={<MenuIcon />}>
              <CloseIcon />
            </Show>
          </button>
        </div>
        <div id="sidebar-body" class="sidebar-body">
          <nav aria-label="Sections">
            <button
              type="button"
              aria-current={props.view === "snapshots" ? "page" : undefined}
              onClick={() => show("snapshots")}
            >
              <StackIcon />
              <span>Snapshots</span>
              <Show when={props.connected && props.count !== undefined}>
                <span class="nav-count">{props.count}</span>
              </Show>
            </button>
            <Show when={props.connected}>
              <button
                type="button"
                aria-current={props.view === "settings" ? "page" : undefined}
                onClick={() => show("settings")}
              >
                <GearIcon />
                <span>Settings</span>
              </button>
            </Show>
          </nav>
          <Show when={props.connected}>
            <div class="session-actions">
              <button
                type="button"
                class="side-action"
                onClick={() => {
                  close();
                  props.onSignOut();
                }}
              >
                <SignOutIcon />
                <span>Sign out</span>
              </button>
              <button
                type="button"
                class="side-action is-danger"
                onClick={() => {
                  close();
                  props.onStop();
                }}
              >
                <PowerIcon />
                <span>Stop daemon &amp; previews</span>
              </button>
            </div>
          </Show>
        </div>
      </aside>
      <button type="button" class="menu-scrim" tabindex={-1} aria-hidden="true" onClick={close} />
    </>
  );
}
