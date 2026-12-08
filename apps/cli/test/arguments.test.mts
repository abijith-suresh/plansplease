import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect } from "effect";
import {
  InvalidOptionValueError as PublicInvalidOptionValueError,
  run,
  UnknownOptionError as PublicUnknownOptionError,
} from "../dist/index.js";
import {
  InvalidOptionValueError,
  parseNameOption,
  parseOptions,
  UnknownOptionError,
} from "../dist/arguments.js";

test("argument parsing preserves option boundaries and cloud URL forms", () => {
  const parsed = Effect.runSync(
    parseOptions(["--json", "--cloud-url=https://example.test", "--", "--report.html"], {
      allowJson: true,
      allowCloudUrl: true,
      helpTopic: "upload",
    })
  );

  assert.deepEqual(parsed, {
    help: false,
    json: true,
    open: false,
    cloudUrl: "https://example.test",
    operands: ["--report.html"],
  });
});

test("argument parsing keeps option failures typed", () => {
  const unknownOption = Effect.runSync(
    Effect.flip(parseOptions(["--unknown"], { helpTopic: "upload" }))
  );
  const removedForceOption = Effect.runSync(
    Effect.flip(parseOptions(["--force"], { helpTopic: "upload" }))
  );
  const missingCloudUrl = Effect.runSync(
    Effect.flip(parseOptions(["--cloud-url"], { allowCloudUrl: true, helpTopic: "login" }))
  );

  assert.ok(unknownOption instanceof UnknownOptionError);
  assert.ok(removedForceOption instanceof UnknownOptionError);
  assert.ok(missingCloudUrl instanceof InvalidOptionValueError);
  const publicUnknownOption = Effect.runSync(
    Effect.flip(
      run(
        ["--unknown"],
        () => undefined,
        () => undefined
      )
    )
  );
  assert.ok(publicUnknownOption instanceof PublicUnknownOptionError);
});

test("--name is validated before any upload or publication work", () => {
  assert.equal(Effect.runSync(parseNameOption(undefined)), undefined);
  assert.equal(Effect.runSync(parseNameOption("  Release   notes ")), "Release notes");
  const invalid = Effect.runSync(Effect.flip(parseNameOption("   ")));
  assert.ok(invalid instanceof InvalidOptionValueError);
  assert.equal(invalid.option, "--name");

  const writes: string[] = [];
  const upload = Effect.runSync(
    Effect.flip(
      run(
        ["upload", "--name", "bell\u0007", "missing.html"],
        () => undefined,
        (message) => {
          writes.push(message);
        }
      )
    )
  );
  assert.ok(upload instanceof PublicInvalidOptionValueError);
  assert.match(
    writes.join(""),
    /Invalid --name: Snapshot name must not contain control characters/
  );
  const unsupported = Effect.runSync(
    Effect.flip(
      run(
        ["list", "--name", "x"],
        () => undefined,
        () => undefined
      )
    )
  );
  assert.ok(unsupported instanceof PublicUnknownOptionError);
});
