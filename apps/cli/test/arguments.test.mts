import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect } from "effect";
import { run, UnknownOptionError as PublicUnknownOptionError } from "../dist/index.js";
import { InvalidOptionValueError, parseOptions, UnknownOptionError } from "../dist/arguments.js";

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
