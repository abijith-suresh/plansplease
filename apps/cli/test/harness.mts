import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const { PLANSPLEASE_TEST_CLI } = process.env;
export const cli =
  PLANSPLEASE_TEST_CLI ?? fileURLToPath(new URL("../dist/cli.js", import.meta.url));

export function harness(t: TestContext, name = "home") {
  const dir = mkdtempSync(join(tmpdir(), "plansplease-"));
  const home = join(dir, name);
  const db = join(home, "plansplease.db");
  const file = (path: string, body: string | Buffer) => writeFileSync(join(dir, path), body);
  async function run(...args: string[]) {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: dir,
      env: { ...process.env, PLANSPLEASE_HOME: home },
      timeout: 20000,
    });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (s) => {
      stderr += s;
    });
    const [code] = await once(child, "close");
    return { code, stdout: Buffer.concat(chunks), stderr };
  }
  async function ok(...args: string[]) {
    const result = await run(...args);
    assert.equal(result.code, 0, result.stderr || args.join(" "));
    assert.equal(result.stderr, "");
    return result.stdout;
  }
  async function json(...args: string[]) {
    return JSON.parse((await ok(...args, "--json")).toString());
  }
  async function error(code: string, ...args: string[]) {
    const result = await run(...args, "--json");
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.stdout.length, 0);
    const { error } = JSON.parse(result.stderr);
    assert.equal(error.code, code);
    return error.message as string;
  }
  t.after(async () => {
    await run("stop");
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  });
  return { dir, home, db, file, run, ok, json, error };
}

export async function http(
  origin: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown
) {
  const req = request(origin, { path, method: body === undefined ? "GET" : "POST", headers });
  req.end(body === undefined ? undefined : JSON.stringify(body));
  const [res] = await once(req, "response");
  let text = "";
  for await (const chunk of res) text += chunk;
  return { status: res.statusCode, text };
}
