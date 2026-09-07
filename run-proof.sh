#!/bin/sh
set -eu
cd "$(dirname "$0")"
NODE=/workspace/bin/node-v22.23.2-linux-x64/bin/node
"$NODE" --version
"$NODE" --experimental-strip-types --test test/harness.test.ts
"$NODE" --experimental-strip-types src/cli.ts allow
"$NODE" --experimental-strip-types - <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const transcript = readFileSync("transcripts/allow.jsonl", "utf8").trim().split("\n").map(JSON.parse);
assert.deepEqual(readFileSync("workspace/hello.txt"), Buffer.from("ok"));
assert.equal(transcript.at(-1).event, "stop");
assert.equal(transcript.find((event) => event.event === "proof")?.exactBytes, true);
console.log("independent verify: path=workspace/hello.txt bytes=6f6b final=stop");
NODE

if [ -n "${OPENAI_API_KEY:-}${OPENROUTER_API_KEY:-}" ]; then
  "$NODE" --experimental-strip-types src/cli.ts live
  "$NODE" --experimental-strip-types - <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const transcript = readFileSync("transcripts/live-allow.jsonl", "utf8").trim().split("\n").map(JSON.parse);
assert.deepEqual(readFileSync("workspace/hello.txt"), Buffer.from("ok"));
assert.equal(transcript.at(-1).event, "stop");
assert.equal(transcript.find((event) => event.event === "proof")?.exactBytes, true);
console.log("live verify: path=workspace/hello.txt bytes=6f6b final=stop");
NODE
else
  echo "live skipped: OPENAI_API_KEY (or OPENROUTER_API_KEY) not set"
fi
