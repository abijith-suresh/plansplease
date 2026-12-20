import { createSignal, For, onCleanup, onSettled } from "solid-js";
import { CloseIcon } from "./icons";

type Toast = { message: string; tone: "success" | "danger" };
const [toasts, setToasts] = createSignal<Toast[]>([]);

export function notify(message: string, tone: Toast["tone"]) {
  setToasts((all) => [...all.slice(-2), { message, tone }]);
}

function Notice(props: { toast: Toast }) {
  const { toast } = props;
  const [leaving, setLeaving] = createSignal(false);
  const dismiss = () => setLeaving(true);
  onSettled(() => {
    const timer = window.setTimeout(dismiss, toast.tone === "danger" ? 8000 : 4500);
    return () => window.clearTimeout(timer);
  });
  return (
    <li
      class={["toast", { "is-leaving": leaving() }]}
      role={toast.tone === "danger" ? "alert" : "status"}
      onAnimationEnd={(event) => {
        if (event.animationName === "toast-out")
          setToasts((all) => all.filter((item) => item !== toast));
      }}
    >
      <span class="toast-dot" aria-hidden="true" />
      <p>{toast.message}</p>
      <button type="button" class="toast-close" aria-label="Dismiss notification" onClick={dismiss}>
        <CloseIcon size={14} />
      </button>
    </li>
  );
}

export function Toasts() {
  onCleanup(() => setToasts([]));
  return (
    <section class="toasts" aria-label="Notifications" aria-live="polite">
      <ol>
        <For each={toasts()}>{(toast) => <Notice toast={toast} />}</For>
      </ol>
    </section>
  );
}
