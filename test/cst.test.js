import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-awk";
import Parser from "tree-sitter";
import nodeTypes from "../src/node-types.json" with { type: "json" };
import { clean, parse, parseSummary } from "./support/parser.js";
import { nestedCases, sourcePreservationCases } from "./support/workloads.js";

test("awk: normal public nodes have source ranges and remain within their parents", () => {
  for (const source of [
    "",
    "BEGIN {print 1}",
    "function f(switch) {return switch (3)}",
    '@namespace "lib"\nBEGIN {print systime (3)}',
    String.raw`/a\x2bb/`,
    String.raw`/\x28a\x29/`,
    String.raw`/\x5cw/`,
    String.raw`/[a\x5d]/`,
    "/a\\x2\\\nb/",
    'BEGIN {print "日本語"}',
  ]) {
    const tree = clean(source);
    const lines = source.split("\n");
    const offset = (row, column) =>
      Buffer.byteLength(lines.slice(0, row).join("\n")) +
      (row ? 1 : 0) +
      column;
    const stack = [];
    for (const line of tree.split("\n")) {
      const match = /^([0-9]+):([0-9]+) +- +([0-9]+):([0-9]+) +(.*)$/.exec(
        line,
      );
      assert.ok(match, line);
      const [, row, column, endRow, endColumn, label] = match;
      const indent = line.length - label.length;
      const start = offset(Number(row), Number(column));
      const end = offset(Number(endRow), Number(endColumn));
      assert.ok(
        start >= 0 && end <= Buffer.byteLength(source) && start <= end,
        line,
      );
      if (label !== "program") assert.ok(start < end, line);
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      if (stack.length) {
        assert.ok(start >= stack.at(-1).start && end <= stack.at(-1).end, line);
      }
      stack.push({ start, end, indent: indent });
    }
  }
});

test("awk: field lookups return the first direct child with the field and ignore the fields of a child", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const fields = new Set(
    nodeTypes.flatMap(({ fields = {} }) => Object.keys(fields)),
  );
  for (const source of [
    "x",
    "$x++",
    "a[1][2]",
    "lib::f(1)",
    "@lib::f(1)",
    "function lib::f(x) {}",
    '@include ""\n@nsinclude ""\n@load ""\n',
    '@namespace "lib"\n',
    "BEGIN {switch (x) {case -1: y}}",
    String.raw`/\x28a\x29|b\x2b/`,
    String.raw`/a\x7b1\x2c2\x7d/`,
    String.raw`/[a\x2db\x5d]/`,
    String.raw`/[[\x3aalpha:][.a.\x5d[\x3da=]]/`,
  ]) {
    const nodes = [parser.parse(source).rootNode];
    assert.equal(nodes[0].hasError, false, source);
    for (const node of nodes) {
      nodes.push(...node.children);
      for (const field of fields) {
        const direct = node.children.find(
          (_, index) => node.fieldNameForChild(index) === field,
        );
        assert.equal(
          node.childForFieldName(field)?.id,
          direct?.id,
          `${node.type}.${field} in ${JSON.stringify(source)}`,
        );
      }
    }
  }
});

test("awk: C locale parsing conditions are independent of the process locale", () => {
  const previous = process.env.LC_ALL;
  const sources = [
    String.raw`/\xc3\xa9+[a-\xff][[=\u00ff=]]/`,
    String.raw`/a\u0100[\u0100-\u00ff]/`,
    "/é+[é-ê][[.é.]]/",
  ];
  try {
    process.env.LC_ALL = "C";
    const expected = sources.map(clean);
    process.env.LC_ALL = "C.UTF-8";
    assert.deepEqual(sources.map(clean), expected);
  } finally {
    if (previous === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = previous;
  }
});

test("awk: actual NUL is rejected in source, comments, and literals while escaped NUL remains valid", () => {
  for (const source of [
    "\0",
    "#a\0b\nBEGIN {}",
    'BEGIN {print "a\0b"}',
    "/a\0b/",
  ]) {
    const result = parse(source);
    assert.equal(result.status, 1, result.output);
  }
  clean(String.raw`BEGIN {print "a\0b"}`);
  const source =
    '@namespace "lib"\nBEGIN {x=0x1.2p3; print "x", /x/; f(a[1]); #note\n}\n';
  clean(source);
  for (let position = 0; position <= source.length; position++) {
    const result = parse(
      `${source.slice(0, position)}\0${source.slice(position)}`,
    );
    assert.equal(result.status, 1, `NUL at ${position}: ${result.output}`);
  }
});

const withUndecodableByte = (before, after) =>
  Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]);

test("awk: UTF-16 lone surrogates are decode failures like undecodable UTF-8", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  for (const [before, after] of [
    ["BEGIN {if (x) y\n# ", "\nelse z}\n"],
    ["function f(systime) {}\n# ", "\nsystime = 3\n"],
    ['@include "a', 'b"\n'],
    ['BEGIN {print "', '"}\n'],
    ['BEGIN {print "\\', '"}\n'],
    ["/a", "b/\n"],
    ["/[", "]/\n"],
  ]) {
    assert.equal(parse(withUndecodableByte(before, after)).status, 1);
    clean(`${before}\uFFFD${after}`);
    for (const surrogate of ["\uD800", "\uDC00"])
      assert.equal(
        parser.parse(`${before}${surrogate}${after}`).rootNode.hasError,
        true,
        JSON.stringify(`${before}${surrogate}${after}`),
      );
  }
});

test("awk: only the source-leading BOM is removed by the input layer", () => {
  assert.match(clean("\uFEFFBEGIN {}"), /0:3/);
  assert.equal(parse(" \uFEFFBEGIN {}").status, 1);
  clean('BEGIN {print "\uFEFF"}');
});

test("awk: CR is layout outside literals and remains string and comment content", () => {
  clean("BEGIN {\rprint 1}\r\n");
  assert.match(clean('BEGIN {print "a\rb"}'), /string_content/);
  clean("#a\rb\nBEGIN {}");
  for (const blank of ["\f", "\v"])
    assert.equal(parse(`BEGIN {${blank}print 1}`).status, 1);
});

for (const { name, source } of sourcePreservationCases) {
  test(`awk: ${name} are not truncated and parse deterministically`, () => {
    assert.equal(clean(source), clean(source));
  });
}

const completionNestingDepth = 2048;
const completionContinuationCount = 32_768;
const incompleteFragmentCount = 1200;
const completionCases = [
  ...nestedCases.map(({ name, source }) => ({
    name,
    source: source(completionNestingDepth),
    successful: true,
  })),
  {
    name: "split regexp escape",
    source: `/a\\x2${"\\\n".repeat(completionContinuationCount)}b/\n`,
    successful: true,
  },
  {
    name: "incomplete directives",
    source: '@namespace "\n'.repeat(incompleteFragmentCount),
    successful: false,
  },
  {
    name: "incomplete getline expressions",
    source: ") getline < \n".repeat(incompleteFragmentCount),
    successful: false,
  },
  {
    name: "incomplete operators and delimiters",
    source: "$ ) , \n".repeat(incompleteFragmentCount),
    successful: false,
  },
];

for (const { name, source, successful } of completionCases) {
  test(`awk: large ${name} finish through EOF`, () => {
    assert.equal(
      parseSummary(source, [], { completionOnly: true }).successful,
      successful,
      name,
    );
  });
}

test("UTF-16 buffer boundaries preserve one regex character", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  const source = "/a😀b/ { print }\n";
  const index = source.indexOf("😀");
  for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.descendantForIndex(index).text, "😀", source);
  }
});
