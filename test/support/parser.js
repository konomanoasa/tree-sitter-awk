import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before } from "node:test";
import Parser from "tree-sitter";
import language from "../../bindings/node/index.js";
import { buildParser, createTreeSitter } from "../../scripts/tree-sitter.js";
import { parseCst, sourceEndPoint } from "./cst.js";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

export function applyEdits(source, edits) {
  let bytes = Buffer.from(source);
  for (const edit of edits) {
    const { byte, deleteBytes, insert } = edit;
    const description = JSON.stringify(edit);
    assert.ok(
      Number.isSafeInteger(byte) && byte >= 0,
      `invalid byte offset: ${description}`,
    );
    assert.ok(
      Number.isSafeInteger(deleteBytes) && deleteBytes >= 0,
      `invalid deletion length: ${description}`,
    );
    assert.equal(typeof insert, "string", `invalid insertion: ${description}`);
    assert.ok(
      byte <= bytes.length && deleteBytes <= bytes.length - byte,
      `edit exceeds ${bytes.length} source bytes: ${description}`,
    );
    bytes = Buffer.concat([
      bytes.subarray(0, byte),
      Buffer.from(insert),
      bytes.subarray(byte + deleteBytes),
    ]);
  }
  return bytes;
}

function formatEdit({ byte, deleteBytes, insert }) {
  return `${byte} ${deleteBytes} ${insert}`;
}

let runner;
let library;

before(() => {
  runner = createTreeSitter();
  library = buildParser(runner);
});
after(() => runner?.close());

export { library as nativeLibrary, runner as runtime };

const commandTimeoutMs = 60_000;
const cstOutputLimitBytes = 16 * 1024 * 1024;

function runParserCommand(args, options = {}) {
  const result = runner.run(args, {
    timeout: commandTimeoutMs,
    ...options,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.ok(
    result.status === 0 || result.status === 1,
    (result.stdout ?? "") + result.stderr,
  );
  return result;
}

let sourceSequence = 0;

export function writeSource(source) {
  const path = join(runner.directory, `${sourceSequence++}.awk`);
  writeFileSync(path, source);
  return path;
}

export const nestedPrograms = {
  blocks: (n) => `BEGIN ${"{".repeat(n)}print x;${"}".repeat(n)}\n`,
  parentheses: (n) => `BEGIN {print ${"(".repeat(n)}x${")".repeat(n)}}\n`,
  calls: (n) => `BEGIN {print ${"f(".repeat(n)}x${")".repeat(n)}}\n`,
  subscripts: (n) => `BEGIN {print ${"a[".repeat(n)}x${"]".repeat(n)}}\n`,
  fields: (n) => `BEGIN {print ${"$(".repeat(n)}x${")".repeat(n)}}\n`,
  "regexp groups": (n) => `/${"(".repeat(n)}x${")".repeat(n)}/\n`,
  "getline targets": (n) => `{${"getline $(".repeat(n)}x${")".repeat(n)}}\n`,
  "getline sources": (n) => `{${"getline x < (".repeat(n)}x${")".repeat(n)}}\n`,
  "multidimensional arrays": (n) => `BEGIN {print a${"[1]".repeat(n)}[x]}\n`,
};

export function sourcePreservationCases() {
  const depth = 160;
  const name = `n${"a".repeat(4096)}`;
  const parameters = Array.from({ length: 1025 }, (_, i) => `p${i}`).join(",");
  return [
    {
      name: "nested expressions",
      source: `BEGIN {print ${"(".repeat(depth)}1${")".repeat(depth)}}`,
    },
    {
      name: "nested regexp groups",
      source: `/${"(".repeat(depth)}a${")".repeat(depth)}/`,
    },
    {
      name: "long namespace function and parameter names",
      source: `@namespace "${name}"\nfunction ${name}(${parameters},systime) {return systime}`,
    },
    {
      name: "continued regexp escapes",
      source: `/a\\x2${"\\\n".repeat(2048)}b/`,
    },
  ];
}

const summaryTimeoutMicros = 10_000_000;

function runParse(source, edits, flags, options = {}) {
  const path = writeSource(source);
  const args = ["parse", "--lib-path", library, "--lang-name", "awk", ...flags];
  if (edits.length) args.push("--edits", ...edits.map(formatEdit), "--");
  args.push(path);
  return runParserCommand(args, options);
}

export function parse(source, edits = []) {
  const bytes = applyEdits(source, edits);
  const result = runParse(source, edits, ["--cst"], {
    maxBuffer: cstOutputLimitBytes,
  });
  const tree = parseCst(result.stdout, bytes, result.status);
  return { ...result, tree, output: result.stdout + result.stderr };
}

export function parseSummary(
  source,
  edits = [],
  { timeoutMicros = summaryTimeoutMicros, completionOnly = false } = {},
) {
  const result = runParse(source, edits, [
    "--quiet",
    "--json-summary",
    ...(completionOnly ? [] : ["--timeout", String(timeoutMicros)]),
  ]);
  const start = result.stdout.indexOf("{\n");
  assert.notEqual(start, -1, result.stdout + result.stderr);
  const { parse_summaries: summaries } = JSON.parse(result.stdout.slice(start));
  assert.equal(summaries?.length, 1, "parser produced no complete root");
  const summary = summaries[0];
  const final = applyEdits(source, edits);
  assert.equal(
    `${summary.end.row}:${summary.end.column}`,
    sourceEndPoint(final),
    "root must reach the edited source end",
  );
  assert.equal(summary.bytes, final.length, "parser omitted source bytes");
  assert.equal(summary.successful, result.status === 0);
  return summary;
}

export function clean(source) {
  const result = parse(source);
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.tree, /^[0-9: \t-]+•/m, result.tree);
  return result.tree;
}

export function edited(initial, final, edits) {
  assert.deepEqual(applyEdits(initial, edits), Buffer.from(final));
  const result = parse(initial, edits);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.tree, clean(final));
}
