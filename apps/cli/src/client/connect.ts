import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { join, parse } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Data,
  ERRORS,
  type Input,
  LIMITS,
  type OperationName,
  PlanspleaseError,
  type Reply,
} from "../protocol.ts";
import { readFrame } from "../shared/frame.ts";
import { alive, build, readRecord, runtime, serverFile } from "../shared/runtime.ts";

const windows = process.platform === "win32";

/** Windows looks for a bare program name in the current directory first, so name system tools fully. */
export function system32(...path: string[]) {
  const { SystemRoot = "C:\\Windows" } = process.env;
  return join(SystemRoot, "System32", ...path);
}

// A command run from PowerShell gets a spare copy of the caller's output pipe, and Node passes such
// handles on to its children. A server holding one keeps the caller waiting after the command ends.
// Start-Process without redirection passes no handles. The launcher reports an early server exit;
// call() ends the launcher as soon as it has its answer. Commands carry their module name because
// PowerShell otherwise searches every installed module, which can take over ten seconds. Only
// cmdlets are used, since locked-down machines refuse .NET method calls.
const WINDOWS_START = [
  "$server = Microsoft.PowerShell.Management\\Start-Process -PassThru -WindowStyle Hidden -FilePath $env:PLANSPLEASE_NODE -ArgumentList $env:PLANSPLEASE_SERVER",
  "$null = $server.Handle", // Without this, ExitCode stays empty.
  "Microsoft.PowerShell.Management\\Wait-Process -InputObject $server -Timeout 15",
  "exit $server.ExitCode",
].join("; ");

async function start(home: string) {
  const { spawn } = await import("node:child_process");
  const env: NodeJS.ProcessEnv = {
    PLANSPLEASE_HOME: home,
    PLANSPLEASE_CLIENT: String(process.pid),
  };
  const allowed = new Set([
    "PATH",
    "HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "WINDIR",
    "SYSTEMDRIVE",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
    "USERNAME",
    "HOMEDRIVE",
    "HOMEPATH",
    "PATHEXT",
    "COMSPEC",
  ]);
  for (const [key, value] of Object.entries(process.env))
    if (allowed.has(key.toUpperCase())) env[key] = value;
  const args = ["--optimize-for-size", "--max-semi-space-size=1", serverFile];
  // The server outlives this command. It must not keep the caller's directory in use.
  const cwd = parse(process.execPath).root;
  const options = { cwd, stdio: "ignore", windowsHide: true } as const;
  const child = windows
    ? spawn(
        system32("WindowsPowerShell", "v1.0", "powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_START],
        {
          ...options,
          env: {
            ...env,
            PLANSPLEASE_NODE: process.execPath,
            PLANSPLEASE_SERVER: args.map((arg) => `"${arg}"`).join(" "),
          },
        }
      )
    : spawn(process.execPath, args, { ...options, env, detached: true });
  child.once("error", () => {});
  child.unref();
  return child;
}

type Daemon = NonNullable<ReturnType<typeof readRecord>>;
async function exchange(state: Daemon, operation: OperationName, input: unknown) {
  const frame = JSON.stringify({ token: state.token, operation, input });
  if (Buffer.byteLength(frame) > LIMITS.requestBytes) throw new PlanspleaseError("InputInvalid");
  const socket = createConnection(state.endpoint);
  let sent = false;
  socket.setTimeout(2000, () => socket.destroy());
  socket.once("connect", () => {
    socket.setTimeout(15000);
    sent = true;
    socket.write(`${frame}\n`);
  });
  try {
    return await readFrame<Reply<unknown>>(socket, LIMITS.replyBytes);
  } catch {
    // A write may already have happened, even if no reply bytes came back.
    if (sent) throw new PlanspleaseError("OutcomeUnknown");
    return undefined;
  } finally {
    socket.destroy();
  }
}

export async function call<K extends OperationName>(
  operation: K,
  input: Input<K>,
  startIfStopped?: true
): Promise<Data<K>>;
export async function call(
  operation: "stop" | "status",
  input: Input<"status">,
  startIfStopped: false
): Promise<Data<"status" | "stop"> | { running: false; home: string }>;
export async function call(
  operation: OperationName,
  input: unknown,
  startIfStopped = true
): Promise<unknown> {
  const paths = runtime();
  const deadline = Date.now() + 15000;
  let child: ChildProcess | undefined;
  try {
    do {
      const record = readRecord(paths);
      if (record) {
        const upgrade = startIfStopped && record.build !== build;
        // Losing a stop reply is safe. The user's request has not been sent.
        const reply = upgrade
          ? await exchange(record, "stop", {}).catch(() => undefined)
          : await exchange(record, operation, input);
        if (reply) {
          if (!upgrade) {
            if (reply.ok) return reply.data;
            if (reply.error.code !== "DaemonStopping" && reply.error.code !== "Unauthorized")
              throw new PlanspleaseError(reply.error.code, reply.error.message);
          }
          // Until it ends, it could cut off the next request halfway. The wait is short because a
          // container without an init process lists ended processes as if they still ran.
          for (let i = 0; i < 40 && (!i || alive(record.pid)); i++) await delay(25);
          continue;
        }
      }
      if (!startIfStopped) return { running: false, home: paths.home };
      if (child?.exitCode === 2)
        throw new PlanspleaseError("StoreUnsupported", `${ERRORS.StoreUnsupported} ${paths.home}`);
      if (child?.exitCode || child?.signalCode) break;
      if (!child || child.exitCode === 0) child = await start(paths.home);
      await delay(20);
    } while (Date.now() < deadline);
  } finally {
    if (windows) child?.kill();
  }
  const code = child?.exitCode === 3 ? "StoreUnavailable" : "DaemonUnavailable";
  throw new PlanspleaseError(
    code,
    `${ERRORS[code]} See ${existsSync(paths.log) ? paths.log : paths.home}`
  );
}
