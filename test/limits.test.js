import assert from "node:assert/strict";
import { test } from "node:test";
import { nestedPrograms, parseSummary } from "./support/parser.js";

const completionNestingDepth = 2048;
const completionContinuationCount = 32_768;
const incompleteFragmentCount = 1200;
const completionCases = [
  ...Object.entries(nestedPrograms).map(([name, source]) => ({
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
