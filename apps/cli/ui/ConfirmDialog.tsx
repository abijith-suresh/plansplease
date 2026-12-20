import type { JSX } from "@solidjs/web";
import { createSignal, onSettled } from "solid-js";
import { describe } from "./api";
import { notify } from "./Toasts";

export function ConfirmDialog(props: {
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  busyLabel: string;
  children: JSX.Element;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  let dialog!: HTMLDialogElement;
  onSettled(() => {
    dialog.showModal();
    return () => dialog.close();
  });
  async function confirm() {
    setBusy(true);
    try {
      await props.onConfirm();
    } catch (cause) {
      notify(describe(cause), "danger");
    } finally {
      props.onClose();
    }
  }
  return (
    <dialog
      ref={dialog}
      onPointerUp={(event) => {
        if (event.target === dialog && !busy()) props.onClose();
      }}
      aria-labelledby="dialog-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy()) props.onClose();
      }}
    >
      <div class="dialog-body">
        <h2 id="dialog-heading">{props.title}</h2>
        {props.children}
        <div class="dialog-actions">
          <button type="button" class="btn" disabled={busy()} onClick={props.onClose}>
            {props.cancelLabel}
          </button>
          <button type="button" class="btn btn-danger" disabled={busy()} onClick={confirm}>
            {busy() ? props.busyLabel : props.confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
