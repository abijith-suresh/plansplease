#!/usr/bin/env node
import { PlanspleaseError } from "../protocol.ts";
import { execute, Usage } from "./commands.ts";

for (const stream of [process.stdout, process.stderr])
  stream.on("error", (error: NodeJS.ErrnoException) =>
    process.exit(error.code === "EPIPE" ? process.exitCode : 1)
  );
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

const args = process.argv.slice(2);
try {
  const output = await execute(args);
  process.stdout.write(typeof output === "string" ? `${output}\n` : output);
} catch (error) {
  process.exitCode = error instanceof Usage ? 2 : 1;
  const { code, message } =
    error instanceof PlanspleaseError ? error : new PlanspleaseError("InternalError");
  process.stderr.write(
    args.includes("--json")
      ? `${JSON.stringify({ error: { code, message } })}\n`
      : `${message.replace(/[\r\n]+/g, " ")}\n`
  );
}
