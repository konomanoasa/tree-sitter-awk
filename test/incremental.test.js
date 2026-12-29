import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyEdits,
  clean,
  createParser,
  edited,
  nestedPrograms,
  parse,
  parseSummary,
  sourcePreservationCases,
} from "./support/parser.js";

test("awk: keyword parameter repairs preserve simple-name shadowing and qualified reservations", () => {
  for (const name of ["switch", "case", "default", "BEGINFILE", "ENDFILE"]) {
    const prefix = `function f(${name}) {return `;
    const initial = `${prefix}awk::${name}}`;
    edited(initial, `${prefix}${name}}`, [
      { byte: prefix.length, deleteBytes: 5, insert: "" },
    ]);
    edited(initial, `${prefix}lib::${name}}`, [
      { byte: prefix.length, deleteBytes: 3, insert: "lib" },
    ]);
  }
});

test("awk: field-only ownership changes retain the fresh CST after edits", () => {
  edited("axc?d:e", "a?b:c?d:e", [{ byte: 1, deleteBytes: 1, insert: "?b:" }]);
  edited("getline x++ y", "getline;x++ y", [
    { byte: 7, deleteBytes: 1, insert: ";" },
  ]);
});

test("awk: editing a field index reassigns the postfix update to the innermost field", () => {
  edited("$x++", "$$x++", [{ byte: 0, deleteBytes: 0, insert: "$" }]);
  edited("++$1 ++b", "++$$1 ++b", [{ byte: 2, deleteBytes: 0, insert: "$" }]);
  edited("$$x++", "$$x+1", [{ byte: 4, deleteBytes: 1, insert: "1" }]);
});

test("awk: regex literal edits preserve text leaves through composite source changes", () => {
  const initial = String.raw`/\x5c\\./`;
  const final = "/\\x5c\\\\\\\n./";
  edited(initial, final, [{ byte: 7, deleteBytes: 0, insert: "\\\n" }]);
  edited(final, initial, [{ byte: 7, deleteBytes: 2, insert: "" }]);
  for (const { source, withCr, byte } of [
    { source: "/[[.\\.]]/", withCr: "/[[.\\\r.]]/", byte: 5 },
    { source: "/\\x5c\\//", withCr: "/\\x5c\\\r//", byte: 6 },
  ]) {
    edited(source, withCr, [{ byte, deleteBytes: 0, insert: "\r" }]);
    edited(withCr, source, [{ byte, deleteBytes: 1, insert: "" }]);
  }
});

test("awk: repairing directive names restores ordinary and indirect qualified names", () => {
  for (const name of ["include", "load", "namespace", "nsinclude"]) {
    edited(`awk::${name}`, `lib::${name}`, [
      { byte: 0, deleteBytes: 3, insert: "lib" },
    ]);
    edited(`@${name}(1)`, `@${name}_fn(1)`, [
      { byte: name.length + 1, deleteBytes: 0, insert: "_fn" },
    ]);
    edited(`@${name}(1)`, `@${name}::f(1)`, [
      { byte: name.length + 1, deleteBytes: 0, insert: "::f" },
    ]);
  }
});

test("awk: deleting a chained comparison restores the original operands and redirection", () => {
  for (const { source, byte, comparison } of [
    { source: "a < b", byte: 5, comparison: " < c" },
    { source: "a < b | getline x", byte: 17, comparison: " >= c" },
    { source: "BEGIN {print a < b > out}", byte: 18, comparison: " == c" },
  ]) {
    const insert = { byte, deleteBytes: 0, insert: comparison };
    const remove = { byte, deleteBytes: comparison.length, insert: "" };
    const broken = applyEdits(source, [insert]);
    assert.equal(parse(source, [insert]).status, 1);
    edited(broken.toString(), source, [remove]);
    edited(source, source, [insert, remove]);
  }
});

test("awk: namespace edits reclassify later GNU builtins", () => {
  edited(
    '@namespace "awk"\nBEGIN {print systime (3)}',
    '@namespace "lib"\nBEGIN {print systime (3)}',
    [{ byte: 12, deleteBytes: 3, insert: "lib" }],
  );
  edited(
    '@namespace "lib"\nBEGIN {print systime (3)}',
    '@namespace "awk"\nBEGIN {print systime (3)}',
    [{ byte: 12, deleteBytes: 3, insert: "awk" }],
  );
});

test("awk: parameter edits change body classification and keep following functions independent", () => {
  edited(
    "function f(systime) {return systime (3)}\nBEGIN {print systime (3)}",
    "function f(local) {return systime (3)}\nBEGIN {print systime (3)}",
    [{ byte: 11, deleteBytes: 7, insert: "local" }],
  );
  const initial =
    "function f(systime) {return awk::systime (3)} BEGIN {print awk::systime (3)}";
  const final =
    "function f(local) {return awk::systime (3)} BEGIN {print awk::systime (3)}";
  edited(initial, final, [{ byte: 11, deleteBytes: 7, insert: "local" }]);
  edited(final, initial, [{ byte: 11, deleteBytes: 5, insert: "systime" }]);
});

test("awk: parameter and separator edits reclassify the first token after a function", () => {
  const prefix = "function f(systime) {}\n";
  for (const name of ["systime", "awk::systime"]) {
    const pattern = `${name} (3)`;
    const source = prefix + pattern;
    const local = `function f(local) {}\n${pattern}`;
    edited(local, source, [{ byte: 11, deleteBytes: 5, insert: "systime" }]);
    edited(source, local, [{ byte: 11, deleteBytes: 7, insert: "local" }]);
    const separator = "; # comment\n\\\n";
    const separated = prefix + separator + pattern;
    edited(source, separated, [
      { byte: prefix.length, deleteBytes: 0, insert: separator },
    ]);
    const byte = prefix.length + separator.length;
    const intervening = `${prefix}${separator}1 + ${pattern}`;
    edited(separated, intervening, [{ byte, deleteBytes: 0, insert: "1 + " }]);
    edited(intervening, separated, [{ byte, deleteBytes: 4, insert: "" }]);
  }
});

test("awk: top-level repairs retain adjacent definitions and directive namespace changes", () => {
  for (const [initial, final, edit] of [
    [";BEGIN {}", "BEGIN {}", { byte: 0, deleteBytes: 1, insert: "" }],
    ["BEGIN {};;", "BEGIN {};", { byte: 9, deleteBytes: 1, insert: "" }],
    [
      "BEGIN {} BEGIN {}",
      "BEGIN {}; BEGIN {}",
      { byte: 8, deleteBytes: 0, insert: ";" },
    ],
    [
      "BEGIN {} function f() {}",
      "BEGIN {}; function f() {}",
      { byte: 8, deleteBytes: 0, insert: ";" },
    ],
    [
      'BEGIN {} @namespace "include"\nBEGIN {print systime (3)}',
      'BEGIN {} @namespace "library"\nBEGIN {print systime (3)}',
      { byte: 21, deleteBytes: 7, insert: "library" },
    ],
  ])
    edited(initial, final, [edit]);
});

test("awk: repairing subscript adjacency restores nested owners after external extras", () => {
  const source = "BEGIN {print a [1][2][3]}";
  const byte = source.indexOf("][") + 1;
  for (const insert of [" ", "\t", "\r", "\\\n", "# comment\n"]) {
    edited(`${source.slice(0, byte)}${insert}${source.slice(byte)}`, source, [
      { byte, deleteBytes: Buffer.byteLength(insert), insert: "" },
    ]);
  }
  edited("a[1]", "a[1][2]", [{ byte: 4, deleteBytes: 0, insert: "[2]" }]);
  edited("a[1][2]", "a[1]", [{ byte: 4, deleteBytes: 3, insert: "" }]);
});

test("awk: numeric escape edits change regex roles while retaining source ranges", () => {
  edited(String.raw`/a\x2bb/`, String.raw`/a\x2ab/`, [
    { byte: 5, deleteBytes: 1, insert: "a" },
  ]);
  edited(String.raw`/\x28a\x29/`, String.raw`/\x28a\x29b/`, [
    { byte: 10, deleteBytes: 0, insert: "b" },
  ]);
  edited(String.raw`/\x5cw/`, String.raw`/\x5cW/`, [
    { byte: 5, deleteBytes: 1, insert: "W" },
  ]);
  edited(String.raw`/[a\x5d]/`, String.raw`/[a\x5e]/`, [
    { byte: 6, deleteBytes: 1, insert: "e" },
  ]);
  edited(String.raw`/\x5c\./`, String.raw`/\x5c\\./`, [
    { byte: 5, deleteBytes: 0, insert: "\\" },
  ]);
  edited(String.raw`/\x5c\\./`, String.raw`/\x5c\./`, [
    { byte: 5, deleteBytes: 1, insert: "" },
  ]);
});

test("awk: inserting and removing continuation inside an escape preserves the decoded role", () => {
  edited(String.raw`/a\x2b/`, "/a\\x2\\\nb/", [
    { byte: 5, deleteBytes: 0, insert: "\\\n" },
  ]);
  edited("/a\\x2\\\nb/", String.raw`/a\x2b/`, [
    { byte: 5, deleteBytes: 2, insert: "" },
  ]);
});

test("awk: edits after output parentheses reselect the owner of the parentheses", () => {
  for (const tail of ["+b", ",b", " in arr", " > file"]) {
    const initial = "BEGIN {print (a)}";
    const final = `BEGIN {print (a)${tail}}`;
    edited(initial, final, [{ byte: 16, deleteBytes: 0, insert: tail }]);
    edited(final, initial, [
      { byte: 16, deleteBytes: Buffer.byteLength(tail), insert: "" },
    ]);
  }
});

test("awk: for-header edits switch between array iteration and a membership initializer", () => {
  const loop = "BEGIN {for(i in a) {}}";
  const membership = "BEGIN {for((i in a);0;) {}}";
  const edits = [
    { byte: 17, deleteBytes: 0, insert: ");0;" },
    { byte: 11, deleteBytes: 0, insert: "(" },
  ];
  edited(loop, membership, edits);
  edited(membership, loop, [
    { byte: 11, deleteBytes: 1, insert: "" },
    { byte: 17, deleteBytes: 4, insert: "" },
  ]);
});

test("awk: newlines before else are reclassified when the following statement changes", () => {
  const before = "BEGIN {if(x) {}\nprint 1;}";
  const after = "BEGIN {if(x) {}\nelse print 1;}";
  edited(before, after, [{ byte: 16, deleteBytes: 0, insert: "else " }]);
  edited(after, before, [{ byte: 16, deleteBytes: 5, insert: "" }]);
  for (const consequence of ["{}", "a;", "a\n", "{}\n# comment"]) {
    const initial = `BEGIN {\nif (x) ${consequence}\nelsx\na\nb\nd\n}`;
    const far = initial.lastIndexOf("d");
    const byte = initial.indexOf("elsx") + 3;
    edited(
      initial,
      `${initial.slice(0, byte)}e${initial.slice(byte + 1, far)}dd${initial.slice(far + 1)}`,
      [
        { byte: far, deleteBytes: 1, insert: "dd" },
        { byte, deleteBytes: 1, insert: "e" },
      ],
    );
  }
});

test("awk: do completion edits restore statement and else ownership", () => {
  const source = "BEGIN {if(x) do {} while(0) else print 2}";
  const byte = source.indexOf(" else");
  for (const insert of [";", "\n", "\n# comment\n"]) {
    edited(`${source.slice(0, byte)}${insert}${source.slice(byte)}`, source, [
      { byte, deleteBytes: Buffer.byteLength(insert), insert: "" },
    ]);
  }
  const initial = "BEGIN {do {} while(0)}";
  const end = initial.lastIndexOf("}");
  for (const insert of [";", "\n", " print 2"]) {
    const final = `${initial.slice(0, end)}${insert}}`;
    edited(initial, final, [{ byte: end, deleteBytes: 0, insert }]);
    edited(final, initial, [
      { byte: end, deleteBytes: Buffer.byteLength(insert), insert: "" },
    ]);
  }
});

test("awk: escaping a slash restores the host regexp boundary", () => {
  edited("/]x[/]/", String.raw`/]x[\/]/`, [
    { byte: 4, deleteBytes: 0, insert: "\\" },
  ]);
});

test("awk: regexp edits preserve roles across value changes and reclassify delimiters", () => {
  const changes = [
    {
      initial: "/[z-a]/",
      final: "/[z-z]/",
      byte: 4,
      deleteBytes: 1,
      insert: "z",
    },
    {
      initial: "/[[.z.]-[.a.]]/",
      final: "/[[.z.]-[.z.]]/",
      byte: 10,
      deleteBytes: 1,
      insert: "z",
    },
    {
      initial: String.raw`/[\x81-\x80]/`,
      final: String.raw`/[\x80-\x80]/`,
      byte: 5,
      deleteBytes: 1,
      insert: "0",
    },
    {
      initial: String.raw`/[a-\u0100]/`,
      final: String.raw`/[a-\u00ff]/`,
      byte: 7,
      deleteBytes: 3,
      insert: "0ff",
    },
    {
      initial: "/[[:alpha:]-a]/",
      final: "/[[=a=]-a]/",
      byte: 3,
      deleteBytes: 7,
      insert: "=a=",
    },
    {
      initial: "/a{2,3}/",
      final: "/a{2,1}/",
      byte: 5,
      deleteBytes: 1,
      insert: "1",
    },
    {
      initial: "/a{255}/",
      final: "/a{256}/",
      byte: 5,
      deleteBytes: 1,
      insert: "6",
    },
    {
      initial: "/a{,2}/",
      final: "/a{1,2}/",
      byte: 3,
      deleteBytes: 0,
      insert: "1",
    },
    {
      initial: "/[a-c]/",
      final: String.raw`/[a\/c]/`,
      byte: 3,
      deleteBytes: 1,
      insert: String.raw`\/`,
    },
    {
      initial: String.raw`/[[:alpha:]\/]/`,
      final: String.raw`/[[:digit:]\/]/`,
      byte: 4,
      deleteBytes: 5,
      insert: "digit",
    },
    {
      initial: String.raw`/\xc3\xa9/`,
      final: String.raw`/\xc3\xff/`,
      byte: 7,
      deleteBytes: 2,
      insert: "ff",
    },
    {
      initial: String.raw`/\xed\x9f\xbf/`,
      final: String.raw`/\xed\xaf\xbf/`,
      byte: 7,
      deleteBytes: 1,
      insert: "a",
    },
    {
      initial: String.raw`/[\xed\xa0\x80-\xed\xbf\xbf]/`,
      final: "/[\\xed\\xa0\\\n\\x80-\\xed\\xbf\\xbf]/",
      byte: 10,
      deleteBytes: 0,
      insert: "\\\n",
    },
    {
      initial: String.raw`/a\u110000/`,
      final: String.raw`/a\u00003f/`,
      byte: 4,
      deleteBytes: 6,
      insert: "00003f",
    },
    {
      initial: String.raw`/[[:alpha:]\/]/`,
      final: String.raw`/[[:alpha\x3a]\/]/`,
      byte: 9,
      deleteBytes: 1,
      insert: String.raw`\x3a`,
    },
    {
      initial: "/[[.a.]]/",
      final: String.raw`/[[.a.\x5d]/`,
      byte: 6,
      deleteBytes: 1,
      insert: String.raw`\x5d`,
    },
    {
      initial: "/[[=a=]]/",
      final: String.raw`/[[=a=]\x5d/`,
      byte: 7,
      deleteBytes: 1,
      insert: String.raw`\x5d`,
    },
  ];
  for (const { initial, final, byte, deleteBytes, insert } of changes) {
    edited(initial, final, [{ byte, deleteBytes, insert }]);
    edited(final, initial, [
      {
        byte,
        deleteBytes: Buffer.byteLength(insert),
        insert: initial.slice(byte, byte + deleteBytes),
      },
    ]);
  }
});

test("awk: repairs restore names literals and statement ownership across syntax boundaries", () => {
  const sources = [
    '@namespace "lib"\nfunction f(systime) {return systime (3)}\nBEGIN {print systime (3)}',
    "function f(switch) {return switch}\nBEGIN {switch(x) {case @/a{1,2}/: print (a)+b;}}",
    'BEGIN {if(x) {print "é"}\nelse print /[[:alpha:]\\/]/; getline a[i] < file}',
    String.raw`BEGIN {x = @/\x28a\x29+?/; print (x), y > dest}`,
    "BEGIN {for((i in a); i < 3; i++) {print a[i]} }",
  ];
  for (const source of sources) {
    clean(source);
    const bytes = Buffer.from(source);
    for (const mark of ['"', "}", ")", "/", ";", "(", "{"]) {
      const byte = bytes.lastIndexOf(mark);
      if (byte < 0) continue;
      const broken = Buffer.concat([
        bytes.subarray(0, byte),
        bytes.subarray(byte + 1),
      ]).toString();
      const first = parse(broken);
      assert.equal(first.tree, parse(broken).tree);
      edited(broken, source, [{ byte, deleteBytes: 0, insert: mark }]);
      edited(source, source, [
        { byte, deleteBytes: 1, insert: "" },
        { byte, deleteBytes: 0, insert: mark },
      ]);
    }
    const replacement = 'BEGINFILE {print "replacement"}';
    edited(source, replacement, [
      { byte: 0, deleteBytes: bytes.length, insert: replacement },
    ]);
  }
});

test("awk: fixed-seed generated histories restore fresh CSTs after repairs", () => {
  const historiesPerInput = 2;
  const forwardEditCount = 2;
  const maximumDeletionBytes = 2;
  const seeds = [
    '@namespace "lib"\nfunction f(systime) {return systime (3)}\nBEGIN {print systime(3)}',
    "BEGIN {switch(x) {case @/a{1,2}/: print (a)+b; default: break;}}",
    String.raw`/[[:alpha:]\/]\x28a\x29+?\xc3\xa9/`,
    "BEGIN {getline a[i] < file; print (a), b > dest}",
  ];
  const insertions = [
    "",
    "x",
    " ",
    "\n",
    "\\",
    "/",
    "{",
    "}",
    '"',
    "(",
    ")",
    ";",
    "?",
  ];
  const randomSeed = 0x61a9203e;
  let random = randomSeed;
  const next = () => {
    random ^= random << 13;
    random ^= random >>> 17;
    random ^= random << 5;
    return random >>> 0;
  };
  for (let history = 0; history < seeds.length * historiesPerInput; history++) {
    const original = seeds[history % seeds.length];
    let source = Buffer.from(original);
    const edits = [];
    const reversals = [];
    for (let step = 0; step < forwardEditCount * 2; step++) {
      let edit;
      if (step < forwardEditCount) {
        const byte = next() % (source.length + 1);
        const deleteBytes = Math.min(
          next() % (maximumDeletionBytes + 1),
          source.length - byte,
        );
        const insert = insertions[next() % insertions.length];
        edit = { byte, deleteBytes, insert };
        reversals.push({
          byte,
          deleteBytes: Buffer.byteLength(insert),
          insert: source.subarray(byte, byte + deleteBytes).toString(),
        });
      } else {
        edit = reversals.pop();
      }
      edits.push(edit);
      source = applyEdits(source, [edit]);
      const fresh = parse(source);
      const incremental = parse(original, edits);
      if (fresh.status === 0) {
        assert.equal(
          incremental.status,
          0,
          `history ${history}, step ${step}: ${incremental.output}`,
        );
        assert.equal(
          incremental.tree,
          fresh.tree,
          `history ${history}, step ${step}`,
        );
      }
    }
    assert.deepEqual(source, Buffer.from(original));
    edited(original, original, edits);
  }
});

function checkWorkload(name, source, edit, successful = true) {
  const final = applyEdits(source, [edit]);
  assert.equal(parseSummary(final).successful, successful, `${name}: fresh`);
  assert.equal(
    parseSummary(source, [edit]).successful,
    successful,
    `${name}: incremental`,
  );
}
const normalFileBytes = 256 * 1024;
const normalNestingDepths = [16, 32, 64];
const scalingItemCounts = [512, 2048, 8192];
const scalingLiteralBytes = [16 * 1024, 64 * 1024, normalFileBytes];

function replacement(source, target, insert, start = 0) {
  const offset = source.indexOf(target, start);
  assert.ok(offset >= 0, `missing edit target: ${target}`);
  return {
    byte: Buffer.byteLength(source.slice(0, offset)),
    deleteBytes: Buffer.byteLength(target),
    insert,
  };
}

const representativeProgram = `@namespace "bench"
function fold(value) {
  if (value ~ /[a-z]+/) return length(value)
  return 0
}
BEGIN {
  total = 0
  values[1][2] = @/a{1,2}/
  name = "fold"
  result = @name("x")
  switch (result) {case 1: print result; default: break;}
  while ((getline record < file) > 0) total += 1
  while (("cat" | getline record) > 0) print record
  while (("cat" |& getline record) > 0) print record
}
/[a-z]+/ {total += 1; print $1}
END {print total}
`;

const scalingCases = [
  { name: "rules", source: (n) => '{print "x"}\n'.repeat(n) },
  {
    name: "functions",
    source: (n) =>
      Array.from({ length: n }, (_, i) => `function f${i}() {return x}\n`).join(
        "",
      ),
  },
  {
    name: "namespace directives",
    source: (n) =>
      '@namespace "lib"\nBEGIN {print systime (x)}\n@namespace "awk"\nBEGIN {print systime(x)}\n'.repeat(
        n,
      ),
  },
  { name: "include directives", source: (n) => '@include "x.awk"\n'.repeat(n) },
  {
    name: "strings",
    sizes: scalingLiteralBytes,
    source: (n) => `BEGIN {print "x${"a".repeat(n)}"}\n`,
  },
  { name: "regular expressions", source: (n) => `/x${"a".repeat(n)}/\n` },
  { name: "addition", source: (n) => `{x${"+1".repeat(n)}}\n` },
  { name: "assignments", source: (n) => `{${"a=".repeat(n)}x}\n` },
  { name: "conditionals", source: (n) => `{${"a?b:".repeat(n)}x}\n` },
  { name: "arguments", source: (n) => `{f(x${",a".repeat(n)})}\n` },
  {
    name: "getline sources",
    source: (n) => `{getline a < x${"+1".repeat(n)}}\n`,
  },
  {
    name: "unterminated strings",
    sizes: scalingLiteralBytes,
    successful: false,
    source: (n) => `BEGIN {print "x${"a".repeat(n)}`,
  },
];

function* normalWorkloads() {
  for (const { name, copies } of [
    { name: "small", copies: 1 },
    {
      name: "256 KiB",
      copies: Math.ceil(
        normalFileBytes / Buffer.byteLength(representativeProgram),
      ),
    },
  ]) {
    yield {
      name: `${name} GNU programs`,
      run: (check) => {
        const source = representativeProgram.repeat(copies);
        check(
          name,
          source,
          replacement(source, "total = 0", "total = 1"),
          true,
        );
      },
    };
  }

  yield {
    name: "beginning middle and end edits and repairs",
    run: (check) => {
      const line = '{ name = 1; print "value\\n", /a\\x2bb/; }\n';
      const rows = Math.ceil(normalFileBytes / Buffer.byteLength(line));
      const source = line.repeat(rows);
      for (const row of [0, Math.floor(rows / 2), rows - 1]) {
        const start = row * line.length;
        for (const [target, insert] of [
          ["name", "item"],
          ["1", "2"],
          ["value", "other"],
          ["\\x2b", "\\x2a"],
        ]) {
          check(
            `row ${row}, ${target}`,
            source,
            replacement(source, target, insert, start),
            true,
          );
        }
        const remove = replacement(source, "}", "", start);
        check(`row ${row}, deletion`, source, remove, false);
        const broken = applyEdits(source, [remove]);
        check(
          `row ${row}, repair`,
          broken,
          { byte: remove.byte, deleteBytes: 0, insert: "}" },
          true,
        );
      }
    },
  };

  yield {
    name: "namespace and parameter edits",
    run: (check) => {
      const body = "BEGIN {print systime (3)}\n";
      const copies = Math.ceil(normalFileBytes / Buffer.byteLength(body));
      const namespaced = `@namespace "awk"\n${body.repeat(copies)}`;
      check(
        "namespace",
        namespaced,
        replacement(namespaced, '"awk"', '"lib"'),
        true,
      );
      const functionBody = "print systime (3);\n";
      const parameter = `function f(systime) {\n${functionBody.repeat(Math.ceil(normalFileBytes / functionBody.length))}}\n${body}`;
      check(
        "parameter",
        parameter,
        replacement(parameter, "systime", "local"),
        true,
      );
    },
  };

  for (const [name, createSource] of Object.entries(nestedPrograms)) {
    yield {
      name: `${name} at 16 32 and 64 levels`,
      run: (check) => {
        for (const depth of normalNestingDepths) {
          const source = createSource(depth);
          check(
            `${name}/${depth}`,
            source,
            replacement(source, "x", "y"),
            true,
          );
        }
      },
    };
  }
}

for (const { name, run } of normalWorkloads()) {
  test(`awk: ${name} complete after editing`, () => run(checkWorkload));
}
for (const {
  name,
  sizes = scalingItemCounts,
  source,
  successful = true,
} of scalingCases) {
  for (const size of sizes) {
    test(`awk: ${name}/${size} complete after editing`, () => {
      const contents = source(size);
      checkWorkload(
        `${name}/${size}`,
        contents,
        replacement(contents, "x", "y"),
        successful,
      );
    });
  }
}

for (const { name, source } of sourcePreservationCases()) {
  test(`awk: ${name} retain the fresh CST after an EOF edit`, () => {
    edited(source, `${source}\n`, [
      { byte: Buffer.byteLength(source), deleteBytes: 0, insert: "\n" },
    ]);
  });
}

test("awk: field and getline edits reclassify the complete number", () => {
  for (const prefix of ["{print $", "{getline x < "]) {
    for (const { before, after, offset, remove, insert } of [
      { before: "1p", after: "1p5", offset: 2, remove: "", insert: "5" },
      {
        before: "0x1.8p",
        after: "0x1.8p2",
        offset: 6,
        remove: "",
        insert: "2",
      },
      { before: "077", after: "078", offset: 2, remove: "7", insert: "8" },
      {
        before: "0755",
        after: "0755e2",
        offset: 4,
        remove: "",
        insert: "e2",
      },
      { before: "0x12", after: "012", offset: 1, remove: "x", insert: "" },
      {
        before: "0x1p2",
        after: "0x1.fp2",
        offset: 3,
        remove: "",
        insert: ".f",
      },
      { before: "1E2", after: "1E-2", offset: 2, remove: "", insert: "-" },
    ]) {
      const initial = `${prefix}${before}}`;
      const final = `${prefix}${after}}`;
      const byte = prefix.length + offset;
      edited(initial, final, [{ byte, deleteBytes: remove.length, insert }]);
      edited(final, initial, [
        { byte, deleteBytes: insert.length, insert: remove },
      ]);
    }
  }
});

for (const [prefix, suffix, owner, field] of [
  ["BEGIN{print ", "}", "output_arguments", "argument"],
  ["BEGIN{printf(", ")}", "output_arguments", "argument"],
  ["BEGIN{f(", ")}", "argument_list", "argument"],
  ["BEGIN{sprintf(", ")}", "argument_list", "argument"],
  ["BEGIN{a[", "]}", "subscript_list", "index"],
  ["BEGIN{(", ") in a}", "index_list", "index"],
]) {
  test(`resuming and reusing ${prefix}…${suffix} preserves ${owner} fields`, () => {
    const elementCount = 25;
    const source = prefix + Array(elementCount).fill("x").join(",") + suffix;
    const parser = createParser();

    function checkList(tree, stage) {
      const root = tree.rootNode;
      assert.equal(root.hasError, false, stage);
      const [list] = root.descendantsOfType(owner);
      let elements = 0;
      let commas = 0;
      for (const [i, child] of list.children.entries()) {
        const name = list.fieldNameForChild(i);
        if (child.type === "identifier") {
          assert.equal(name, field, stage);
          elements++;
        } else {
          assert.ok([",", "(", ")", "[", "]"].includes(child.type), stage);
          assert.equal(name, undefined, stage);
          if (child.type === ",") commas++;
        }
      }
      assert.deepEqual(
        [elements, commas],
        [elementCount, elementCount - 1],
        stage,
      );
    }

    checkList(parser.parse(source), "fresh");
    let accepted = false;
    parser.setLogger((event) => {
      if (event === "accept") accepted = true;
    });
    assert.equal(
      parser.parse(source, null, { progressCallback: () => accepted }),
      null,
    );
    parser.setLogger(false);
    const resumed = parser.parse(source);
    checkList(resumed, "resumed");
    const end = source.length;
    resumed.edit({
      startIndex: end,
      oldEndIndex: end,
      newEndIndex: end + 1,
      startPosition: { row: 0, column: end },
      oldEndPosition: { row: 0, column: end },
      newEndPosition: { row: 1, column: 0 },
    });
    const next = `${source}\n`;
    checkList(parser.parse(next, resumed), "reused");
    checkList(parser.parse(next), "fresh after edit");
  });
}

test("awk: an empty comment keeps the newline separate through edits", () => {
  edited("#text\nBEGIN {}", "#\nBEGIN {}", [
    { byte: 1, deleteBytes: 4, insert: "" },
  ]);
  edited("#\nBEGIN {}", "#text\nBEGIN {}", [
    { byte: 1, deleteBytes: 0, insert: "text" },
  ]);
});
