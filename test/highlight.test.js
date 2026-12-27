import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { grammars, root } from "../scripts/tree-sitter.js";
import {
  clean,
  nativeLibrary,
  runtime,
  writeSource,
} from "./support/parser.js";

const commandTimeoutMs = 60_000;
const grammar = grammars[0];

function highlights(source) {
  const path = writeSource(source);
  const result = runtime.run(
    [
      "query",
      "--captures",
      "--lib-path",
      nativeLibrary,
      "--lang-name",
      grammar.name,
      join(root, "queries/highlights.scm"),
      path,
    ],
    {
      timeout: commandTimeoutMs,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const lines = source.split("\n");
  const offset = (row, column) =>
    Buffer.byteLength(lines.slice(0, Number(row)).join("\n")) +
    (Number(row) ? 1 : 0) +
    Number(column);
  const captures = [];
  for (const match of result.stdout.matchAll(
    /pattern: +([0-9]+), capture: +[0-9]+ - ([a-z_.]+), start: \(([0-9]+), ([0-9]+)\), end: \(([0-9]+), ([0-9]+)\)/g,
  )) {
    captures.push({
      pattern: Number(match[1]),
      name: match[2],
      start: offset(match[3], match[4]),
      end: offset(match[5], match[6]),
    });
  }
  const final = Array(Buffer.byteLength(source)).fill("");
  for (const capture of captures.sort((a, b) => a.pattern - b.pattern))
    final.fill(capture.name, capture.start, capture.end);
  return final;
}

function check(segments) {
  const source = segments.map(([text]) => text).join("");
  clean(source);
  const expected = segments.flatMap(([text, capture = ""]) =>
    Array(Buffer.byteLength(text)).fill(capture),
  );
  assert.deepEqual(highlights(source), expected, source);
}

test("awk: a lone at sign gains its operator role in an indirect call", () => {
  assert.deepEqual(highlights("@"), [""]);
  check([
    ["@", "operator"],
    ["f", "variable"],
    ["(", "punctuation.bracket"],
    ["x", "variable"],
    [")", "punctuation.bracket"],
  ]);
});

test("awk: highlight uses lexical namespace and parameter classifications", () => {
  check([
    ["@namespace", "keyword.directive"],
    [" "],
    ['"', "punctuation.delimiter"],
    ["lib", "string"],
    ['"', "punctuation.delimiter"],
    ["\n"],
    ["function", "keyword.function"],
    [" "],
    ["lib", "module"],
    ["::", "punctuation.delimiter"],
    ["f", "function"],
    ["(", "punctuation.bracket"],
    ["systime", "variable.parameter"],
    [")", "punctuation.bracket"],
    [" "],
    ["{", "punctuation.bracket"],
    ["return", "keyword.return"],
    [" "],
    ["systime", "variable"],
    [" "],
    ["(", "punctuation.bracket"],
    ["3", "number"],
    [")}", "punctuation.bracket"],
    ["\n"],
    ["BEGIN", "keyword"],
    [" "],
    ["{", "punctuation.bracket"],
    ["lib", "module"],
    ["::", "punctuation.delimiter"],
    ["f", "function.call"],
    ["(", "punctuation.bracket"],
    ["awk", "module"],
    ["::", "punctuation.delimiter"],
    ["systime", "function.builtin"],
    ["())}", "punctuation.bracket"],
  ]);
});

test("awk: continuations in split escapes, counts, class names and composite regexp literals keep their own capture", () => {
  check([
    ["/", "punctuation.delimiter"],
    ["a", "string.regexp"],
    ["\\x", "string.escape"],
    ["2", "string.escape"],
    ["\\\n", "punctuation.special"],
    ["b", "string.escape"],
    ["?", "operator"],
    ["/", "punctuation.delimiter"],
  ]);
  check([
    ["/", "punctuation.delimiter"],
    ["a", "string.regexp"],
    ["{", "punctuation.bracket"],
    ["1", "number"],
    ["\\\n", "punctuation.special"],
    ["2", "number"],
    ["}[[", "punctuation.bracket"],
    [":", "punctuation.delimiter"],
    ["al", "character.special"],
    ["\\\n", "punctuation.special"],
    ["pha", "character.special"],
    [":", "punctuation.delimiter"],
    ["]]", "punctuation.bracket"],
    ["/", "punctuation.delimiter"],
  ]);
  check([
    ["/", "punctuation.delimiter"],
    ["\\x5c", "string.escape"],
    ["\\\\", "string.regexp"],
    ["\\\n", "punctuation.special"],
    [".", "string.regexp"],
    ["/", "punctuation.delimiter"],
  ]);
});

test("awk: numeric suffixes and adjacent identifiers have separate captures", () => {
  check([
    ["08X", "number"],
    [" "],
    ["1p5", "number"],
    ["foo", "variable"],
    [" "],
    ["0x1.8", "number"],
    ["p", "variable"],
  ]);
});

test("awk: numeric regex symbols remain escapes and composite tails retain their roles", () => {
  check([
    ["/", "punctuation.delimiter"],
    ["\\x28", "string.escape"],
    ["é", "string.regexp"],
    ["\\x29", "string.escape"],
    ["+?", "operator"],
    ["\\x5c", "string.escape"],
    ["w", "character.special"],
    ["\\xc3\\xa9", "string.escape"],
    ["/", "punctuation.delimiter"],
  ]);
});

test("awk: bracket forms counts and raw regex punctuation have specific captures", () => {
  check([
    ["/", "punctuation.delimiter"],
    ["^", "operator"],
    ["[[", "punctuation.bracket"],
    [":", "punctuation.delimiter"],
    ["alpha", "character.special"],
    [":", "punctuation.delimiter"],
    ["]", "punctuation.bracket"],
    ["a", "string.regexp"],
    ["-", "operator"],
    ["c", "string.regexp"],
    ["]{", "punctuation.bracket"],
    ["1", "number"],
    [",", "punctuation.delimiter"],
    ["2", "number"],
    ["}", "punctuation.bracket"],
    ["$", "operator"],
    ["/", "punctuation.delimiter"],
  ]);
});

test("awk: directive quotes translation marker and escapes keep their own captures", () => {
  check([
    ["@include", "keyword.directive"],
    [" "],
    ["_", "keyword.directive"],
    ['"', "punctuation.delimiter"],
    ["a\\x41", "string"],
    ['\\"', "string.escape"],
    ["b", "string"],
    ['"', "punctuation.delimiter"],
    [";", "punctuation.delimiter"],
    [" "],
    ["# comment", "comment"],
  ]);
});

test("the CLI validates capture names and renders the action keywords and braces", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "awk-highlight-"));
  const captures = join(scratch.path, "captures.txt");
  const config = join(scratch.path, "config.json");
  const { valid_captures } = JSON.parse(
    readFileSync(join(root, ".tsqueryrc.json"), "utf8"),
  );
  const names = Object.keys(valid_captures.highlights);
  writeFileSync(captures, `${names.join("\n")}\n`);
  const firstThemeColor = 17;
  writeFileSync(
    config,
    JSON.stringify({
      "parser-directories": [scratch.path],
      theme: Object.fromEntries(
        names.map((name, index) => [name, index + firstThemeColor]),
      ),
    }),
  );
  const result = runtime.run(
    [
      "highlight",
      "--check",
      "--grammar-path",
      ".",
      "--captures-path",
      captures,
      "--config-path",
      config,
      "--html",
      "--layout",
      "fragment",
      "--style",
      "classes",
    ],
    {
      input: "BEGIN { print 1 }\n",
      timeout: commandTimeoutMs,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const code = result.stdout.match(/<pre><code>(.*?)<[/]code><[/]pre>/s);
  assert.ok(code, result.stdout);
  const spans = code[1].matchAll(
    /<span class='([^']+)'>([^<]+)<[/]span>|([^<]+)/g,
  );
  assert.deepEqual(
    Array.from(spans, ([, classes = "", text, plain]) => [
      classes.replaceAll(" ", "."),
      (text ?? plain)
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
    ]),
    [
      ["keyword", "BEGIN"],
      ["", " "],
      ["punctuation.bracket", "{"],
      ["", " "],
      ["keyword", "print"],
      ["", " "],
      ["number", "1"],
      ["", " "],
      ["punctuation.bracket", "}"],
    ],
  );
});
