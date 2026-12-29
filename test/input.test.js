import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, createParser, parse } from "./support/parser.js";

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
  const parser = createParser();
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

test("UTF-16 buffer boundaries preserve one regex character", () => {
  const parser = createParser();
  const source = "/a😀b/ { print }\n";
  const index = source.indexOf("😀");
  for (let bufferSize = 2; bufferSize <= index + 2; bufferSize++) {
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.descendantForIndex(index).text, "😀", source);
  }
});
