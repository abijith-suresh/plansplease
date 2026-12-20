import { resolve } from "node:path";
import { LIMITS, PlanspleaseError, type Settings } from "../protocol.ts";
import { reference } from "../shared/reference.ts";
import { version } from "../shared/runtime.ts";
import { call, system32 } from "./connect.ts";

const help = {
  publish: `publish <file|folder> [--name <text>] [--open] [--json]
  Save an immutable copy and print its localhost URL. Pass an .html or .htm file
  or a folder with a root index.html. Include all local assets in that folder.
  Up to 512 files and 10 MiB total, with no links inside the folder. The name
  defaults to the file or folder name. --open launches the browser after saving.`,
  get: `get <id|url>
  Write the original bytes to stdout. A folder returns index.html. Append a file
  path to its preview URL to read an asset. Example: plansplease get <id> > copy.html`,
  list: `list [--limit <n>] [--json]
  Show the newest snapshots first. JSON includes snapshots and the total count.`,
  delete: `delete <id|url> [--json]
  Permanently delete a snapshot and all its assets. Source files stay in place.`,
  ui: `ui [--open] [--json]
  Print a private one-use manager link valid for 60 seconds. --open launches it.`,
  config: `config [get|set <key> <value>|unset <key>] [--json]
  Both limits default to off. Set storage-cap to bytes, 500MiB or 2GiB to refuse
  new snapshots above that total. Set expiry-days to 1–3650 to delete snapshots
  after that many days unopened. Unset a key to turn its limit off.`,
  status: `status [--json]
  Show the daemon, home folder and storage used. Does not start a stopped daemon.`,
  start: `start [--json]
  Start the local daemon or show its status if already running.`,
  stop: `stop [--json]
  Stop serving links until the next start. Saved snapshots stay on disk.`,
  help: `help [command]
  Show usage. Every command also takes --help. --version prints the version.`,
};
type Command = keyof typeof help;
const overview = `plansplease <command> [options]

${Object.values(help)
  .map((text) => `  ${text.split("\n")[0]}`)
  .join("\n")}

Run plansplease help <command> for details. Example: plansplease publish report.html
Commands start a persistent local daemon as needed. Only publish trusted pages.
All previews share one localhost origin. Nothing is uploaded.
Use --json for data on stdout or {error:{code,message}} on stderr.
Exit codes are 0 for success, 1 for failure and 2 for usage errors.
Set PLANSPLEASE_HOME to an absolute path to use a separate store.`;

export class Usage extends PlanspleaseError {
  constructor(message: string) {
    super("InputInvalid", message);
  }
}

function parseConfig(args: string[]): Partial<Settings> | undefined {
  const [action = "get", key, value] = args;
  if (action === "get" && args.length <= 1) return;
  if ((action === "unset" && args.length === 2) || (action === "set" && args.length === 3)) {
    if (key === "expiry-days") {
      if (value === undefined) return { expiryDays: null };
      const expiryDays = Number(/^\s*(\d+)\s*d?\s*$/i.exec(value)?.[1]);
      if (expiryDays >= 1 && expiryDays <= LIMITS.expiryDays) return { expiryDays };
    }
    if (key === "storage-cap") {
      if (value === undefined) return { capBytes: null };
      const match = /^\s*(\d+(?:\.\d+)?)\s*(?:([kmgt]i)?b)?\s*$/i.exec(value);
      const power = ["", "ki", "mi", "gi", "ti"].indexOf(match?.[2]?.toLowerCase() ?? "");
      const capBytes = Number(match?.[1]) * 1024 ** power;
      if (Number.isSafeInteger(capBytes) && capBytes > 0) return { capBytes };
    }
  }
  throw new Usage(
    "Set storage-cap to a size such as 500MiB, or expiry-days to 1-3650. See plansplease help config."
  );
}

function size(bytes: number) {
  const power = bytes && Math.min(4, Math.floor(Math.log2(bytes) / 10));
  const amount = Math.round((bytes / 1024 ** power) * 10) / 10;
  return `${amount} ${["B", "KiB", "MiB", "GiB", "TiB"][power]}`;
}

async function openBrowser(url: string) {
  const { spawn } = await import("node:child_process");
  const windows = process.platform === "win32";
  const { WSL_DISTRO_NAME, WSL_INTEROP } = process.env;
  const wsl = WSL_DISTRO_NAME || WSL_INTEROP;
  const command = windows
    ? system32("rundll32.exe")
    : process.platform === "darwin"
      ? "open"
      : wsl
        ? "/mnt/c/Windows/System32/rundll32.exe"
        : "xdg-open";
  const child = spawn(command, windows || wsl ? ["url.dll,FileProtocolHandler", url] : [url], {
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
  child.once("error", () =>
    process.stderr.write("Cannot open the browser. Use the printed link.\n")
  );
  child.unref();
}

function target(value: string) {
  const url = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::(\d+))?\/([^?#]*)(?:[?#].*)?$/i.exec(value);
  if (Number(url?.[1]) > 65535) throw new Usage("Expected a snapshot ID or localhost preview URL.");
  try {
    return reference(url?.[2] ?? value);
  } catch {
    throw new Usage("Expected a snapshot ID or localhost preview URL with a valid path.");
  }
}

const unknown = "Unknown command. Run plansplease help.";
function helpFor(topic: string) {
  if (!Object.hasOwn(help, topic)) throw new Usage(unknown);
  return `plansplease ${help[topic as Command]}`;
}

export async function execute(argv: string[]) {
  const [command = "help", ...args] = argv;
  if (["--version", "-v"].includes(command)) return `plansplease ${version}`;
  if (["help", "--help", "-h"].includes(command)) {
    const topic = args.find((arg) => !arg.startsWith("-"));
    return topic === undefined ? overview : helpFor(topic);
  }
  if (!Object.hasOwn(help, command)) throw new Usage(unknown);
  function usage(): never {
    throw new Usage(`Usage: plansplease ${help[command as Command].split("\n")[0]}`);
  }
  let json = false,
    open = false,
    name: string | undefined,
    limit: number | undefined;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const raw = args[i] as string;
    const [, arg = raw, inline] = /^(--\w+)=(.*)$/s.exec(raw) ?? [];
    if (arg === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") return helpFor(command);
    if (inline !== undefined && arg !== "--name" && arg !== "--limit") usage();
    if (arg === "--json" && !json && command !== "get") json = true;
    else if (arg === "--open" && !open && (command === "publish" || command === "ui")) open = true;
    else if (arg === "--name" && command === "publish" && name === undefined) {
      name = inline ?? args[++i];
      if (name === undefined || (inline === undefined && name.startsWith("--"))) usage();
    } else if (arg === "--limit" && command === "list" && limit === undefined) {
      const value = inline ?? args[++i];
      if (
        !value ||
        !/^\d+$/.test(value) ||
        !Number.isSafeInteger(Number(value)) ||
        Number(value) < 1
      )
        usage();
      limit = Number(value);
    } else if (
      arg.startsWith("-") &&
      !((command === "get" || command === "delete") && /^[\w-]{21}(?:\/|$)/.test(arg))
    )
      usage();
    else operands.push(arg);
  }
  const [first] = operands;
  if (
    command !== "config" &&
    operands.length !== (["publish", "get", "delete"].includes(command) ? 1 : 0)
  )
    usage();
  const print = (data: unknown, text: string) => (json ? JSON.stringify(data) : text);
  switch (command) {
    case "publish":
    case "ui": {
      const data =
        command === "ui"
          ? await call("ui", {})
          : await call("publish", {
              path: resolve(first || usage()),
              ...(name === undefined ? {} : { name }),
            });
      if (open) await openBrowser(data.url);
      return print(data, data.url);
    }
    case "get": {
      const data = await call("get", target(first || usage()));
      return Buffer.from(data.base64, "base64");
    }
    case "delete": {
      const { id } = target(first || usage());
      return print(await call("delete", { id }), `Deleted ${id}`);
    }
    case "list": {
      const data = await call("list", {});
      const snapshots = data.snapshots.slice(0, limit);
      return print(
        { snapshots, total: data.snapshots.length },
        snapshots.map((s) => `${s.url}  ${s.name}`).join("\n") || "No snapshots."
      );
    }
    case "config": {
      const change = parseConfig(operands);
      const data = change ? await call("settings set", change) : await call("settings get", {});
      return print(
        data,
        `storage-cap  ${data.capBytes === null ? "off" : size(data.capBytes)}\nexpiry-days  ${data.expiryDays ?? "off"}`
      );
    }
    case "start":
    case "stop":
    case "status": {
      const data = command === "start" ? await call("status", {}) : await call(command, {}, false);
      return print(
        data,
        "running" in data && data.running
          ? `Running at ${data.origin} (pid ${data.pid})\n${data.snapshots} snapshot${data.snapshots === 1 ? "" : "s"}, ${size(data.bytes)} in ${data.home}`
          : command === "status" && "home" in data
            ? `Stopped\nSnapshots are in ${data.home}`
            : "Stopped"
      );
    }
    default:
      usage();
  }
}
