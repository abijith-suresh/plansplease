import { createMemo, createSignal, Show } from "solid-js";
import { LIMITS, type Settings, type Status } from "../src/protocol";
import { type Api, describe } from "./api";
import { formatDays, formatSize } from "./format";
import { notify } from "./Toasts";

const unitBytes = { MiB: 1024 ** 2, GiB: 1024 ** 3 };
type Unit = keyof typeof unitBytes;

/** The shortest amount that saves as exactly these bytes, since the CLI accepts any size. */
function capFields(bytes: number): { unit: Unit; amount: string } {
  for (const unit of ["GiB", "MiB"] as const) {
    const amount = String(Math.round((bytes / unitBytes[unit]) * 100) / 100);
    if (parseCap(amount, unit) === bytes) return { unit, amount };
  }
  const exact = (bytes / unitBytes.MiB).toFixed(20).replace(/\.?0+$/, "");
  return { unit: "MiB", amount: exact };
}

function parseCap(text: string, unit: Unit) {
  if (!/^\d+(\.\d+)?$/.test(text)) return;
  const bytes = Math.round(Number(text) * unitBytes[unit]);
  if (Number.isSafeInteger(bytes) && bytes > 0) return bytes;
}

function parseDays(text: string) {
  const days = Number(text);
  if (/^\d+$/.test(text) && days >= 1 && days <= LIMITS.expiryDays) return days;
}

function savedMessage(key: keyof Settings, settings: Settings) {
  if (key === "capBytes")
    return settings.capBytes === null
      ? "Size cap off. Snapshots can use any amount of space."
      : `Size cap set to ${formatSize(settings.capBytes)}.`;
  return settings.expiryDays === null
    ? "Snapshots now stay until you delete them."
    : `Snapshots not opened for ${formatDays(settings.expiryDays)} are deleted automatically.`;
}

export function SettingsView(props: {
  status: Status | undefined;
  api: Api;
  onSaved: (settings: Settings) => void;
}) {
  const [saving, setSaving] = createSignal(false);
  const locked = () => saving() || !props.status;
  async function save(key: keyof Settings, value: number | null) {
    if (locked()) return;
    setSaving(true);
    try {
      const saved = await props.api.call("settings set", { [key]: value });
      props.onSaved(saved);
      notify(savedMessage(key, saved), "success");
    } catch (cause) {
      notify(describe(cause), "danger");
    } finally {
      setSaving(false);
    }
  }
  return (
    <section class="settings" aria-labelledby="settings-heading">
      <header class="page-header">
        <div class="page-title">
          <h1 id="settings-heading" class="page-heading">
            Settings
          </h1>
          <p class="caption">Limits for snapshots on this computer. Both are off by default.</p>
        </div>
      </header>
      <div class="settings-card">
        <Storage status={props.status} />
        <Limit
          name="cap"
          title="Size cap"
          description="Publishing stops once snapshots reach this size."
          saved={props.status?.capBytes}
          locked={locked()}
          onSave={(value) => save("capBytes", value)}
        />
        <Limit
          name="expiry"
          title="Delete unopened snapshots"
          description="Removes snapshots you haven’t opened for a set number of days."
          saved={props.status?.expiryDays}
          locked={locked()}
          onSave={(value) => save("expiryDays", value)}
        />
      </div>
      <p class="table-note">
        You can also change these with <code>plansplease config</code>.
      </p>
    </section>
  );
}

function Storage(props: { status: Status | undefined }) {
  const bytes = () => props.status?.bytes ?? 0;
  return (
    <div class="setting">
      <div class="setting-text">
        <p class="setting-label">Storage used</p>
        <p class="setting-desc">
          <Show when={props.status} fallback="Counting snapshots…">
            {(info) => <>{`${info().snapshots} snapshot${info().snapshots === 1 ? "" : "s"}`}</>}
          </Show>
        </p>
      </div>
      <p class="storage-total">
        <Show when={props.status} fallback={<span class="skeleton is-value" />}>
          {formatSize(bytes())}
        </Show>
      </p>
      <Show when={props.status?.capBytes}>
        {(cap) => (
          <div class="storage-meter">
            <svg class="meter" aria-hidden="true" width="100%" height="4">
              <rect
                height="4"
                width={`${Math.min(1, bytes() / cap()) * 100}%`}
                class={{ "is-full": bytes() >= cap() }}
              />
            </svg>
            <p class="meter-caption">
              {formatSize(bytes())} of {formatSize(cap())}
            </p>
          </div>
        )}
      </Show>
    </div>
  );
}

function Limit(props: {
  name: "cap" | "expiry";
  title: string;
  description: string;
  saved: number | null | undefined;
  locked: boolean;
  onSave: (value: number | null) => void;
}) {
  const cap = props.name === "cap";
  const suggestion = cap ? unitBytes.GiB : 30;
  const fields = (value: number) =>
    cap ? capFields(value) : { amount: String(value), unit: "MiB" as const };
  const saved = createMemo(() => props.saved);
  // Nothing is saved until Save, because a limit that starts early could delete snapshots.
  const [editing, setEditing] = createSignal(false);
  const enabled = () => saved() != null || editing();
  // Remember the last draft while the switch is off.
  const [draft, setDraft] = createSignal((prev?: ReturnType<typeof fields>) => {
    const value = saved();
    return value == null ? (prev ?? fields(suggestion)) : fields(value);
  });
  const value = () => {
    const { amount, unit } = draft();
    return cap ? parseCap(amount.trim(), unit) : parseDays(amount.trim());
  };
  const changed = () => {
    const current = saved();
    if (current == null) return true;
    const initial = fields(current);
    return draft().amount.trim() !== initial.amount || draft().unit !== initial.unit;
  };
  const hint = cap ? "Enter a size above 0." : `Enter 1 to ${LIMITS.expiryDays} days.`;
  return (
    <div class="setting">
      <div class="setting-text">
        <p class="setting-label" id={`${props.name}-label`}>
          {props.title}
        </p>
        <p class="setting-desc" id={`${props.name}-desc`}>
          {props.description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        class="switch"
        aria-checked={enabled() ? "true" : "false"}
        aria-labelledby={`${props.name}-label`}
        aria-describedby={`${props.name}-desc`}
        disabled={props.locked}
        onClick={() => {
          setEditing(!enabled());
          if (saved() != null) props.onSave(null);
        }}
      >
        <span class="switch-thumb" />
      </button>
      <Show when={enabled()}>
        <form
          class="setting-editor"
          onSubmit={(event) => {
            event.preventDefault();
            const next = value();
            if (next !== undefined && changed()) props.onSave(next);
          }}
        >
          <label class={["field", { "is-inline": !cap }]}>
            {cap ? <span class="visually-hidden">Size cap amount</span> : <span>After</span>}
            <input
              class="input is-amount"
              inputmode={cap ? "decimal" : "numeric"}
              autocomplete="off"
              value={draft().amount}
              aria-invalid={value() === undefined ? "true" : "false"}
              aria-describedby={`${props.name}-hint`}
              onInput={(event) => setDraft({ ...draft(), amount: event.currentTarget.value })}
            />
            {!cap && <span>days</span>}
          </label>
          {cap && (
            <label class="field">
              <span class="visually-hidden">Size cap unit</span>
              <select
                class="input is-unit"
                value={draft().unit}
                onChange={(event) =>
                  setDraft({ ...draft(), unit: event.currentTarget.value as Unit })
                }
              >
                <option>MiB</option>
                <option>GiB</option>
              </select>
            </label>
          )}
          <Show when={changed()}>
            <button
              type="submit"
              class="btn btn-primary"
              disabled={props.locked || value() === undefined}
            >
              Save
            </button>
          </Show>
          <p class="field-hint" id={`${props.name}-hint`}>
            {value() === undefined ? hint : ""}
          </p>
        </form>
      </Show>
    </div>
  );
}
