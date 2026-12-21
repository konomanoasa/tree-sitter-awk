import tokens from "./src/tokens.json" with { type: "json" };

export const regexRoles = [
  "character",
  "wildcard",
  "anchor",
  "anchor_start",
  "anchor_end",
  "class",
  "group_open",
  "group_close",
  "bracket_open",
  "bracket_close",
  "negation",
  "alternation",
  "star",
  "plus",
  "question",
  "modifier",
  "interval_open",
  "interval_close",
  "comma",
  "count",
  "range",
  "class_open",
  "class_close",
  "collating_open",
  "collating_close",
  "equivalence_open",
  "equivalence_close",
  "payload",
  "class_marker",
  "collating_marker",
  "equivalence_marker",
  "form_end",
];
const externalTokens = [
  "identifier",
  "call_identifier",
  "indirect_identifier",
  "qualifier",
  "call_qualifier",
  "qualified_separator",
  "qualified_identifier",
  "builtin",
  "qualified_builtin",
  "length",
  "parameter",
  "function_start",
  "func_start",
  "function_end",
  "translation_marker",
  "typed_regexp_marker",
  "divide",
  "divide_assign",
  "number_boundary",
  "number_prefix",
  "number_integer",
  "number_point",
  "number_fraction",
  "number_marker",
  "number_sign",
  "number_exponent",
  "number_suffix",
  "field_postfix",
  "field_increment",
  "field_decrement",
  "variable_increment",
  "variable_decrement",
  "after_directive",
  "else_mark",
  "if_end",
  "subscript_link",
  ...tokens.extensionKeywords.map((word) => `keyword_${word}`),
  "string_start",
  "string_end",
  "string_content",
  "directive_start",
  "empty_directive_start",
  "namespace_start",
  "directive_end",
  "directive_text",
  "regexp_start",
  "regexp_end",
  "regex_raw",
  "regex_text",
  "escape_prepare",
  "escape",
  "escape_start",
  "escape_fragment",
  "escape_end",
  "line_continuation",
  "operator_continuation",
  "literal_break",
  "comment_text",
  "comment_end",
  "end_of_input",
  ...regexRoles.map((role) => `rx_${role}`),
  "error_sentinel",
];

const commaTail = (item) => seq(",", repeat("\n"), item);
const commaList = (item, tail = commaTail(item)) => seq(item, repeat(tail));
const indexItem = ($) => field("index", $._expression);
const callArgument = ($) =>
  field("argument", choice($._expression, $.typed_regexp));
const outputArgument = ($) => field("argument", $._output_expression);
const parenthesizedArgument = ($) => field("argument", $._expression);
const operatorLayout = ($) =>
  seq(
    repeat(choice("\n", $._operator_space)),
    optional(alias($._operator_continuation, $.line_continuation)),
  );

const directive = (name, operand) => ($) =>
  seq("@", name, operand($), choice(";", "\n", $._end_of_input));
const path = ($) => field("path", $.directive_string);
const emptyPath = ($) =>
  field("path", alias($._empty_directive_string, $.directive_string));

const quoted = ($, start, content, end) =>
  seq(
    field("opening", alias(start, '"')),
    repeat(choice(content, $._escape_sequence, $.line_continuation)),
    field("closing", alias(end, '"')),
  );

const directiveString = (start) => ($) =>
  seq(
    optional(alias($._translation_marker, "_")),
    quoted(
      $,
      start($),
      alias($._directive_text, $.directive_text),
      $._directive_end,
    ),
  );

const outputStatement = (keyword) => ($) =>
  seq(
    keyword,
    optional(field("arguments", $.output_arguments)),
    optional(field("redirect", $.output_redirection)),
  );

const simpleStatements = {
  expression: ($) => field("expression", $._expression),
  print: outputStatement("print"),
  printf: outputStatement("printf"),
  delete: ($) => seq("delete", field("target", $._expr_array_reference)),
  return: ($) =>
    seq(
      "return",
      optional(field("value", choice($._expression, $.typed_regexp))),
    ),
  exit: ($) => seq("exit", optional(field("value", $._expression))),
  break: () => "break",
  continue: () => "continue",
  next: () => "next",
  nextfile: () => "nextfile",
};

const condition = ($, keyword) =>
  seq(keyword, "(", field("condition", $._expression), ")");

const statementHeaders = {
  if: ($) => condition($, "if"),
  while: ($) => condition($, "while"),
  for: ($) =>
    seq(
      $._for_initializer,
      optional(field("condition", $._expression)),
      ";",
      repeat("\n"),
      optional(field("update", $._for_part)),
      ")",
    ),
  for_in: ($) => $._for_in_header,
};
const statementHeader = ($, kind) =>
  seq(statementHeaders[kind]($), repeat("\n"));
const elseBranch = ($, alternative) =>
  seq(
    $._else_mark,
    repeat("\n"),
    "else",
    repeat("\n"),
    field("alternative", alternative),
  );

const statementRules = {
  _if_terminated: ($) =>
    seq(
      statementHeader($, "if"),
      field("consequence", $._terminated_statement),
      choice(elseBranch($, $._terminated_statement), $._if_end),
    ),
  _if_last: ($) =>
    seq(
      statementHeader($, "if"),
      choice(
        field("consequence", $._last_statement),
        seq(
          field("consequence", $._terminated_statement),
          elseBranch($, $._last_statement),
        ),
      ),
    ),
};
for (const [name, form] of Object.entries(simpleStatements)) {
  statementRules[`_${name}_terminated`] = ($) =>
    seq(form($), choice(";", "\n"));
  statementRules[`_${name}_last`] = ($) => form($);
}
const loopKinds = ["while", "for", "for_in"];
for (const kind of loopKinds) {
  statementRules[`_${kind}_terminated`] = ($) =>
    seq(statementHeader($, kind), field("body", $._terminated_statement));
  statementRules[`_${kind}_last`] = ($) =>
    seq(statementHeader($, kind), field("body", $._last_statement));
}

const statementKinds = [...Object.keys(simpleStatements), "if", ...loopKinds];
const statementAliases = ($, names, ending) =>
  names.map((name) => alias($[`_${name}_${ending}`], $[`${name}_statement`]));

const caseValue = ($) =>
  choice(
    $.number,
    alias($._signed_number, $.unary_expression),
    $.string,
    $.localized_string,
    $.regexp,
    $.typed_regexp,
  );
const clauseHeads = {
  case: ($) =>
    seq(alias($._keyword_case, "case"), field("value", caseValue($))),
  default: ($) => alias($._keyword_default, "default"),
};
const clause = (kind, body) => ($) => seq(clauseHeads[kind]($), ":", body($));
const completeClauseBody = ($) =>
  optional(field("body", alias($._clause_body_complete, $.statement_list)));
const lastClauseBody = ($) =>
  field("body", alias($._clause_body_last, $.statement_list));

const plainPrimaries = ($) => [
  $.number,
  $.string,
  $.regexp,
  $.function_call,
  $.indirect_function_call,
  $.parenthesized_expression,
];

const qualified = (namespace, name) => ($) =>
  seq(
    field("namespace", alias(namespace($), $.identifier)),
    alias($._qualified_separator, "::"),
    field("name", name($)),
  );

const hiddenRules = (prefix, rules) =>
  Object.fromEntries(
    Object.entries(rules).map(([name, rule]) => [`_${prefix}${name}`, rule]),
  );
const level = (ref, name, next, type) => ($) =>
  choice(ref($, next), alias(ref($, `${name}_operation`), $[type]));
const binaryLevels = (ref, levels) =>
  Object.fromEntries(
    levels.flatMap(
      ({ name, next, operator, precedence, newline, alternative }) => [
        [name, level(ref, name, next, "binary_expression")],
        [
          `${name}_operation`,
          ($) =>
            prec.left(
              precedence,
              seq(
                field("left", ref($, name)),
                field("operator", operator($)),
                ...(newline ? [operatorLayout($)] : []),
                field(
                  "right",
                  alternative
                    ? choice(ref($, next), alternative($))
                    : ref($, next),
                ),
              ),
            ),
        ],
      ],
    ),
  );

function contextRules(context, output) {
  const ref = ($, name) => $[`_${context}_${name}`];
  const named = ($, name, type) => alias(ref($, name), $[type]);
  const fieldRef = ($) => named($, "field", "field_reference");
  const updatedField = ($) => named($, "field_update", "update_expression");
  const array = ($) => ref($, "array_reference");
  const lvalue = ($) => ref($, "lvalue");
  const subscript = (list) => ($) =>
    seq(
      field(
        "array",
        choice($._name, named($, "subscript_prefix", "subscript_expression")),
      ),
      field("subscript", named($, list, "subscript_list")),
    );
  const index = ($) =>
    field("index", output ? $._output_expression : $._expression);
  const subscriptList = ($, closing) =>
    seq("[", commaList(index($), ref($, "index_tail")), closing);
  const assignment = ($) =>
    choice(
      named($, "assignment_operation", "assignment_expression"),
      ref($, "updated_field_assignment"),
    );
  const typedAssignment = ($) =>
    named($, "typed_assignment", "assignment_expression");
  const membership = ($) =>
    named($, "membership_operation", "membership_expression");
  const typedMatch = ($) =>
    named($, "typed_match_operation", "binary_expression");
  const matchOperation = ($, right) =>
    prec(
      1,
      seq(
        field("left", ref($, "match_left")),
        field("operator", choice("~", "!~")),
        field("right", right),
      ),
    );
  return hiddenRules(`${context}_`, {
    array_reference: ($) =>
      choice($._name, named($, "subscript", "subscript_expression")),
    subscript: subscript("subscript_list"),
    subscript_prefix: subscript("linked_subscript"),
    subscript_list: ($) => subscriptList($, "]"),
    linked_subscript: ($) => subscriptList($, alias($._subscript_link, "]")),
    index_tail: ($) => commaTail(index($)),
    lvalue: ($) => choice(array($), ref($, "bare_field")),
    bare_field: ($) =>
      prec.right(14, seq(fieldRef($), optional($._field_postfix))),
    field: ($) =>
      seq(field("operator", "$"), field("index", ref($, "field_index"))),
    field_index: ($) =>
      choice(
        array($),
        ref($, "bare_field"),
        updatedField($),
        ...plainPrimaries($),
        named($, "unary_operation", "unary_expression"),
        named($, "prefix_update", "update_expression"),
      ),
    field_update: ($) =>
      seq(
        field("operand", fieldRef($)),
        $._field_postfix,
        field(
          "operator",
          choice(
            alias($._field_increment, "++"),
            alias($._field_decrement, "--"),
          ),
        ),
      ),
    prefix_update: ($) =>
      seq(field("operator", choice("++", "--")), field("operand", lvalue($))),
    postfix_update: ($) =>
      prec.left(
        13,
        seq(
          field("operand", array($)),
          field(
            "operator",
            choice(
              alias($._variable_increment, "++"),
              alias($._variable_decrement, "--"),
            ),
          ),
        ),
      ),
    primary: ($) =>
      choice(
        lvalue($),
        ...plainPrimaries($),
        $.localized_string,
        named($, "prefix_update", "update_expression"),
        named($, "postfix_update", "update_expression"),
        prec.right(14, seq(updatedField($), optional($._field_postfix))),
        named($, "getline", "getline_expression"),
        named($, "tuple_membership", "membership_expression"),
        ...(output ? [] : [named($, "pipe", "getline_expression")]),
      ),
    getline_head: ($) =>
      prec.right(18, seq("getline", optional(field("target", lvalue($))))),
    getline: ($) =>
      prec.right(
        9,
        seq(
          ref($, "getline_head"),
          optional(seq(field("operator", "<"), field("source", ref($, "add")))),
        ),
      ),
    tuple_membership: ($) =>
      seq(field("index", $.index_list), "in", field("array", array($))),
    concat: level(ref, "concat", "add", "concatenation_expression"),
    concat_operation: ($) =>
      prec.left(
        8,
        seq(field("left", ref($, "concat")), field("right", ref($, "add"))),
      ),
    ...binaryLevels(ref, [
      {
        name: "add",
        next: "multiply",
        operator: () => choice("+", "-"),
        precedence: 9,
      },
      {
        name: "multiply",
        next: "unary",
        operator: ($) => choice("*", alias($._divide, "/"), "%"),
        precedence: 10,
      },
    ]),
    unary: level(ref, "unary", "power", "unary_expression"),
    unary_operation: ($) =>
      prec.right(
        11,
        seq(
          field("operator", choice("+", "-", "!")),
          field("operand", ref($, "unary")),
        ),
      ),
    power: level(ref, "power", "primary", "binary_expression"),
    power_operation: ($) =>
      prec.right(
        12,
        seq(
          field("left", ref($, "primary")),
          field("operator", choice("^", "**")),
          field("right", ref($, "unary")),
        ),
      ),
    assignment: ($) => choice(ref($, "conditional"), assignment($)),
    assignment_operation: ($) =>
      prec.right(
        1,
        seq(
          field("left", lvalue($)),
          field(
            "operator",
            choice(
              "=",
              "+=",
              "-=",
              "*=",
              alias($._divide_assign, "/="),
              "%=",
              "^=",
              "**=",
            ),
          ),
          field("right", ref($, "assignment")),
        ),
      ),
    updated_field_assignment: ($) =>
      seq(updatedField($), $._divide_assign, $._field_increment),
    typed_assignment: ($) =>
      seq(
        field("left", lvalue($)),
        field("operator", "="),
        field("right", $.typed_regexp),
      ),
    conditional: level(ref, "conditional", "or", "conditional_expression"),
    conditional_operation: ($) =>
      prec.right(
        2,
        seq(
          field("condition", ref($, "or")),
          "?",
          operatorLayout($),
          field("consequence", ref($, "assignment")),
          ":",
          operatorLayout($),
          field("alternative", ref($, "assignment")),
        ),
      ),
    ...binaryLevels(ref, [
      {
        name: "or",
        next: "and",
        alternative: assignment,
        operator: () => "||",
        precedence: 3,
        newline: true,
      },
      {
        name: "and",
        next: "membership",
        alternative: assignment,
        operator: () => "&&",
        precedence: 4,
        newline: true,
      },
    ]),
    membership: level(ref, "membership", "match", "membership_expression"),
    membership_operation: ($) =>
      prec.left(
        5,
        seq(
          field("index", ref($, "membership")),
          "in",
          field("array", array($)),
        ),
      ),
    match_left: ($) => prec(6, choice(ref($, "match"), membership($))),
    match: ($) =>
      choice(
        ref($, "compare"),
        named($, "match_operation", "binary_expression"),
        typedMatch($),
      ),
    match_operation: ($) =>
      matchOperation($, choice(ref($, "compare"), assignment($))),
    typed_match_operation: ($) => matchOperation($, $.typed_regexp),
    compare: ($) =>
      choice(
        ref($, "concat"),
        typedAssignment($),
        named($, "compare_operation", "binary_expression"),
      ),
    compare_left: ($) =>
      prec(
        7,
        choice(
          ref($, "concat"),
          typedAssignment($),
          membership($),
          typedMatch($),
        ),
      ),
    compare_operation: ($) =>
      seq(
        field("left", ref($, "compare_left")),
        field(
          "operator",
          choice("<", "<=", "==", "!=", ">=", ...(output ? [] : [">"])),
        ),
        field(
          "right",
          choice(ref($, "concat"), assignment($), typedAssignment($)),
        ),
      ),
    ...(output
      ? {}
      : {
          pipe: ($) =>
            prec.left(
              7,
              seq(
                field("source", ref($, "concat")),
                field("operator", choice("|", "|&")),
                ref($, "getline_head"),
              ),
            ),
        }),
  });
}

const regexSymbol = ($, role, owner) => alias($[`_symbol_${role}`], owner);
const regexToken = (role, raw) => ($) =>
  seq($[`_rx_${role}`], choice(alias($._regex_raw, raw($)), $._regex_sources));
const regexUnit = (role, text) => ($) =>
  seq(
    $[`_rx_${role}`],
    repeat1(
      choice(
        alias($._regex_raw, text($)),
        alias($._regex_text, text($)),
        field("escape", $._escape_sequence),
        $.line_continuation,
      ),
    ),
  );
const regexSymbols = {
  alternation: "|",
  group_open: "(",
  group_close: ")",
  bracket_open: "[",
  bracket_close: "]",
  negation: "^",
  star: "*",
  plus: "+",
  question: "?",
  interval_open: "{",
  interval_close: "}",
  comma: ",",
  range: "-",
  anchor_start: "^",
  anchor_end: "$",
  modifier: "?",
  class_open: "[",
  class_marker: ":",
  class_close: ":",
  collating_open: "[",
  collating_marker: ".",
  collating_close: ".",
  equivalence_open: "[",
  equivalence_marker: "=",
  equivalence_close: "=",
  form_end: "]",
};
const regexForms = {
  class: ["regex_posix_class", "regex_class_name"],
  collating: ["regex_collating_symbol", "regex_collating_element"],
  equivalence: ["regex_equivalence_class", "regex_collating_element"],
};

const definition = {
  name: "awk",
  externals: ($) =>
    externalTokens.map(
      (name) => $[name === "line_continuation" ? name : `_${name}`],
    ),
  extras: ($) => [/[ \t\r]+/, $.comment, $.line_continuation, $._literal_break],
  word: ($) => $._word,
  conflicts: ($) => [
    [$._output_parenthesized, $.parenthesized_expression],
    [$._parenthesized_argument_tail, $._expr_index_tail],
  ],
  rules: {
    program: ($) =>
      seq(
        repeat("\n"),
        repeat(
          choice(
            seq(
              choice(alias($._action_rule, $.rule), $.function_definition),
              repeat("\n"),
              optional(seq(";", repeat("\n"))),
            ),
            seq(
              alias($._pattern_rule, $.rule),
              choice(";", "\n"),
              repeat("\n"),
            ),
            seq(
              choice($.include_directive, $.nsinclude_directive),
              repeat("\n"),
            ),
            seq(
              choice(
                $.load_directive,
                $.namespace_directive,
                alias($._empty_include_directive, $.include_directive),
                alias($._empty_nsinclude_directive, $.nsinclude_directive),
              ),
              repeat("\n"),
              $._after_directive,
            ),
          ),
        ),
        optional(alias($._pattern_rule, $.rule)),
      ),
    _operator_space: () => token(/[\f\v]+/),
    _action_rule: ($) =>
      seq(
        optional(
          field(
            "pattern",
            choice($.special_pattern, $._expression, $.range_pattern),
          ),
        ),
        field("action", $.block),
      ),
    _pattern_rule: ($) =>
      field("pattern", choice($._expression, $.range_pattern)),
    range_pattern: ($) =>
      seq(
        field("start", $._expression),
        ",",
        repeat("\n"),
        field("end", $._expression),
      ),
    special_pattern: ($) =>
      choice(
        "BEGIN",
        "END",
        alias($._keyword_BEGINFILE, "BEGINFILE"),
        alias($._keyword_ENDFILE, "ENDFILE"),
      ),
    function_definition: ($) =>
      seq(
        choice(
          alias($._function_start, "function"),
          alias($._func_start, "func"),
        ),
        field(
          "name",
          choice(
            $._name,
            alias($._call_identifier, $.identifier),
            alias($._qualified_definition, $.qualified_name),
          ),
        ),
        field("parameters", $.parameter_list),
        repeat("\n"),
        field("body", $.block),
        $._function_end,
      ),
    parameter_list: ($) =>
      seq("(", optional(commaList(alias($._parameter, $.identifier))), ")"),
    include_directive: directive("include", path),
    nsinclude_directive: directive("nsinclude", path),
    _empty_include_directive: directive("include", emptyPath),
    _empty_nsinclude_directive: directive("nsinclude", emptyPath),
    load_directive: directive("load", ($) => choice(path($), emptyPath($))),
    directive_string: directiveString(($) => $._directive_start),
    _empty_directive_string: directiveString(($) => $._empty_directive_start),
    namespace_directive: directive("namespace", ($) =>
      field("name", alias($._namespace_string, $.directive_string)),
    ),
    _namespace_string: directiveString(($) => $._namespace_start),
    ...statementRules,
    _for_initializer: ($) =>
      seq(
        "for",
        "(",
        optional(field("initializer", $._for_part)),
        ";",
        repeat("\n"),
      ),
    _for_in_header: ($) =>
      prec(
        1,
        seq(
          "for",
          "(",
          field("index", $._name),
          "in",
          field("array", $._expr_array_reference),
          ")",
        ),
      ),
    block: ($) =>
      seq(
        field("opening", "{"),
        optional(field("body", $.statement_list)),
        field("closing", "}"),
      ),
    statement_list: ($) =>
      choice(
        seq(
          repeat1(choice($._terminated_statement, "\n")),
          optional($._last_statement),
        ),
        $._last_statement,
      ),
    _terminated_statement: ($) =>
      choice(
        ...statementAliases($, statementKinds, "terminated"),
        $.empty_statement,
        $.block,
        $.do_statement,
        $.switch_statement,
      ),
    _last_statement: ($) =>
      choice(...statementAliases($, statementKinds, "last")),
    empty_statement: () => ";",
    _for_part: ($) =>
      choice(
        $._expression,
        ...statementAliases($, ["print", "printf", "delete"], "last"),
      ),
    do_statement: ($) =>
      seq(
        "do",
        repeat("\n"),
        field("body", $._terminated_statement),
        repeat("\n"),
        condition($, "while"),
      ),
    switch_statement: ($) =>
      seq(
        alias($._keyword_switch, "switch"),
        "(",
        field("value", $._expression),
        ")",
        repeat("\n"),
        "{",
        repeat("\n"),
        repeat(
          choice(
            alias($._case_complete, $.case_clause),
            alias($._default_complete, $.default_clause),
          ),
        ),
        optional(choice($.case_clause, $.default_clause)),
        "}",
      ),
    _clause_body_complete: ($) =>
      repeat1(choice($._terminated_statement, "\n")),
    _clause_body_last: ($) =>
      seq(optional($._clause_body_complete), $._last_statement),
    _case_complete: clause("case", completeClauseBody),
    _default_complete: clause("default", completeClauseBody),
    case_clause: clause("case", lastClauseBody),
    default_clause: clause("default", lastClauseBody),
    _signed_number: ($) =>
      seq(field("operator", "-"), field("operand", $.number)),
    ...contextRules("expr", false),
    ...contextRules("output", true),
    _expression: ($) => $._expr_assignment,
    _output_expression: ($) => $._output_assignment,
    parenthesized_expression: ($) => seq("(", $._expression, ")"),
    index_list: ($) => seq("(", indexItem($), repeat1($._expr_index_tail), ")"),
    function_call: ($) =>
      prec.right(
        17,
        choice(
          seq(
            field(
              "name",
              choice(
                alias($._call_identifier, $.identifier),
                alias($._builtin, $.builtin_function),
                alias($._length, $.builtin_function),
                alias($._qualified_call, $.qualified_name),
              ),
            ),
            field("arguments", $.argument_list),
          ),
          field("name", alias($._length, $.builtin_function)),
        ),
      ),
    indirect_function_call: ($) =>
      seq(
        "@",
        field(
          "name",
          choice(
            alias($._indirect_identifier, $.identifier),
            alias($._qualified_definition, $.qualified_name),
          ),
        ),
        field("arguments", $.argument_list),
      ),
    _call_argument_tail: ($) => commaTail(callArgument($)),
    argument_list: ($) =>
      seq(
        "(",
        optional(commaList(callArgument($), $._call_argument_tail)),
        ")",
      ),
    typed_regexp: ($) => seq(alias($._typed_regexp_marker, "@"), $.regexp),
    output_arguments: ($) => choice($._output_plain, $._output_parenthesized),
    _output_argument_tail: ($) => commaTail(outputArgument($)),
    _parenthesized_argument_tail: ($) => commaTail(parenthesizedArgument($)),
    _output_plain: ($) => commaList(outputArgument($), $._output_argument_tail),
    _output_parenthesized: ($) =>
      prec.dynamic(
        1,
        seq(
          "(",
          commaList(parenthesizedArgument($), $._parenthesized_argument_tail),
          ")",
        ),
      ),
    output_redirection: ($) =>
      seq(
        field("operator", choice(">", ">>", "|", "|&")),
        field("destination", $._expr_concat),
      ),
    _name: ($) => choice(alias($._identifier, $.identifier), $.qualified_name),
    qualified_name: qualified(
      ($) => $._qualifier,
      ($) => alias($._qualified_identifier, $.identifier),
    ),
    _qualified_call: qualified(
      ($) => $._call_qualifier,
      ($) =>
        choice(
          alias($._qualified_identifier, $.identifier),
          alias($._qualified_builtin, $.builtin_function),
        ),
    ),
    _qualified_definition: qualified(
      ($) => $._call_qualifier,
      ($) => alias($._qualified_identifier, $.identifier),
    ),
    // Block keyword prefixes on scanner rejection.
    _word: () => /[A-Za-z_][A-Za-z0-9_]*/,
    number: ($) => {
      const point = alias($._number_point, $.decimal_point);
      const fraction = field(
        "fraction",
        alias($._number_fraction, $.number_digits),
      );
      return seq(
        $._number_boundary,
        choice(
          seq(
            optional(alias($._number_prefix, $.base_prefix)),
            field("integer", alias($._number_integer, $.number_digits)),
            optional(seq(point, optional(fraction))),
          ),
          seq(point, fraction),
        ),
        optional(
          seq(
            alias($._number_marker, $.exponent_marker),
            optional(alias($._number_sign, $.exponent_sign)),
            field(
              "exponent_digits",
              alias($._number_exponent, $.number_digits),
            ),
          ),
        ),
        optional(alias($._number_suffix, $.literal_suffix)),
      );
    },
    string: ($) =>
      quoted(
        $,
        $._string_start,
        alias($._string_content, $.string_content),
        $._string_end,
      ),
    localized_string: ($) => seq(alias($._translation_marker, "_"), $.string),
    _escape_sequence: ($) =>
      seq(
        $._escape_prepare,
        choice(
          alias($._escape, $.escape_sequence),
          alias($._split_escape, $.escape_sequence),
        ),
      ),
    _split_escape: ($) => {
      const fragment = field(
        "fragment",
        alias($._escape_fragment, $.escape_fragment),
      );
      return seq(
        field("introducer", alias($._escape_start, $.escape_introducer)),
        choice(
          field("digits", alias($._escape_fragment, $.escape_digits)),
          seq(
            optional(fragment),
            repeat1(seq(repeat1($.line_continuation), fragment)),
          ),
        ),
        $._escape_end,
      );
    },
    comment: ($) =>
      seq(
        "#",
        optional(alias($._comment_text, $.comment_text)),
        $._comment_end,
      ),
    regexp: ($) =>
      seq(
        field("opening", alias($._regexp_start, "/")),
        optional(field("pattern", $.regular_expression)),
        field("closing", alias($._regexp_end, "/")),
      ),
    regular_expression: ($) =>
      choice(
        $.regex_branch,
        seq(
          optional($.regex_branch),
          repeat1(
            seq(
              regexSymbol($, "alternation", $.regex_operator),
              optional($.regex_branch),
            ),
          ),
        ),
      ),
    regex_branch: ($) => repeat1(choice($._regex_atom, $.regex_repetition)),
    _regex_atom: ($) =>
      choice(
        $.regex_character,
        $.regex_wildcard,
        $.regex_anchor,
        $.regex_character_class,
        $.regex_group,
        $.regex_bracket_expression,
      ),
    regex_character: regexToken("character", ($) => $.regex_text),
    _regex_sources: ($) =>
      repeat1(
        choice(
          field("escape", $._escape_sequence),
          alias($._regex_text, $.regex_text),
          $.line_continuation,
        ),
      ),
    regex_wildcard: regexToken("wildcard", () => "."),
    regex_anchor: ($) =>
      choice(
        $._symbol_anchor_start,
        $._symbol_anchor_end,
        seq($._rx_anchor, $._regex_sources),
      ),
    regex_character_class: ($) => seq($._rx_class, $._regex_sources),
    regex_group: ($) =>
      seq(
        field("opening", regexSymbol($, "group_open", $.regex_delimiter)),
        optional(field("body", $.regular_expression)),
        field("closing", regexSymbol($, "group_close", $.regex_delimiter)),
      ),
    regex_bracket_expression: ($) =>
      seq(
        field("opening", regexSymbol($, "bracket_open", $.regex_delimiter)),
        optional($._symbol_negation),
        repeat1(
          choice(
            $._regex_endpoint,
            $.regex_range,
            $.regex_posix_class,
            $.regex_equivalence_class,
          ),
        ),
        field("closing", regexSymbol($, "bracket_close", $.regex_delimiter)),
      ),
    _regex_endpoint: ($) => choice($.regex_character, $.regex_collating_symbol),
    regex_range: ($) =>
      seq(
        field("start", choice($._regex_endpoint, $.regex_equivalence_class)),
        field("operator", regexSymbol($, "range", $.regex_operator)),
        field("end", $._regex_endpoint),
      ),
    regex_repetition: ($) =>
      seq(
        field("operand", $._regex_atom),
        repeat1(field("quantifier", $.regex_quantifier)),
      ),
    regex_quantifier: ($) =>
      seq(
        choice(
          field(
            "operator",
            choice(
              regexSymbol($, "star", $.regex_operator),
              regexSymbol($, "plus", $.regex_operator),
              regexSymbol($, "question", $.regex_operator),
            ),
          ),
          field("interval", $.regex_interval),
        ),
        optional(field("modifier", $.regex_repetition_modifier)),
      ),
    regex_repetition_modifier: ($) => $._symbol_modifier,
    regex_interval: ($) =>
      seq(
        field("opening", regexSymbol($, "interval_open", $.regex_delimiter)),
        choice(
          field("count", $.regex_count),
          seq(
            field("minimum", $.regex_count),
            $._symbol_comma,
            optional(field("maximum", $.regex_count)),
          ),
        ),
        field("closing", regexSymbol($, "interval_close", $.regex_delimiter)),
      ),
    regex_count: regexUnit("count", ($) => $.regex_digits),
    _regex_payload: regexUnit("payload", ($) => $.regex_text),
    regex_class_name: ($) => $._regex_payload,
    regex_collating_element: ($) => $._regex_payload,
    ...Object.fromEntries(
      Object.entries(regexSymbols).map(([role, spelling]) => [
        `_symbol_${role}`,
        regexToken(role, () => spelling),
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(regexForms).flatMap(([form, [node, payload]]) => [
        [
          node,
          ($) =>
            seq(
              field(
                "opening",
                alias($[`_form_${form}_open`], $.regex_delimiter),
              ),
              field(form === "class" ? "name" : "element", $[payload]),
              field(
                "closing",
                alias($[`_form_${form}_close`], $.regex_delimiter),
              ),
            ),
        ],
        [
          `_form_${form}_open`,
          ($) => seq($[`_symbol_${form}_open`], $[`_symbol_${form}_marker`]),
        ],
        [
          `_form_${form}_close`,
          ($) => seq($[`_symbol_${form}_close`], $._symbol_form_end),
        ],
      ]),
    ),
  },
};

export default globalThis.grammar?.(definition);
