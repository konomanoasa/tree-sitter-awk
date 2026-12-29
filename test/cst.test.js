import assert from "node:assert/strict";
import { test } from "node:test";
import nodeTypes from "../src/node-types.json" with { type: "json" };
import {
  clean,
  createParser,
  sourcePreservationCases,
} from "./support/parser.js";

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
  const parser = createParser();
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

for (const { name, source } of sourcePreservationCases()) {
  test(`awk: ${name} are not truncated and parse deterministically`, () => {
    assert.equal(clean(source), clean(source));
  });
}
