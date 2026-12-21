(comment
  [
    "#"
    (comment_text)
  ] @comment)

(identifier) @variable

(builtin_function) @function.builtin

[
  (base_prefix)
  (literal_suffix)
  (number_digits)
  (decimal_point)
  (exponent_marker)
  (exponent_sign)
] @number

[
  (string_content)
  (directive_text)
] @string

(line_continuation) @punctuation.special

[
  "BEGIN"
  "END"
  "BEGINFILE"
  "ENDFILE"
  "break"
  "continue"
  "next"
  "nextfile"
  "exit"
  "delete"
  "print"
  "printf"
  "getline"
] @keyword

[
  "function"
  "func"
] @keyword.function

[
  "if"
  "else"
  "switch"
  "case"
  "default"
] @keyword.conditional

[
  "while"
  "do"
  "for"
] @keyword.repeat

"return" @keyword.return

[
  (assignment_expression
    operator: _ @operator)
  (binary_expression
    operator: _ @operator)
  (unary_expression
    operator: _ @operator)
  (update_expression
    operator: _ @operator)
  (field_reference
    operator: _ @operator)
  (conditional_expression
    [
      "?"
      ":"
    ] @operator)
  (getline_expression
    operator: _ @operator)
  (output_redirection
    operator: _ @operator)
]

[
  (block
    [
      "{"
      "}"
    ] @punctuation.bracket)
  (switch_statement
    [
      "("
      ")"
      "{"
      "}"
    ] @punctuation.bracket)
  (if_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (while_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (do_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (for_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (for_in_statement
    [
      "("
      ")"
    ] @punctuation.bracket)
  (parenthesized_expression
    [
      "("
      ")"
    ] @punctuation.bracket)
  (parameter_list
    [
      "("
      ")"
    ] @punctuation.bracket)
  (argument_list
    [
      "("
      ")"
    ] @punctuation.bracket)
  (output_arguments
    [
      "("
      ")"
    ] @punctuation.bracket)
  (index_list
    [
      "("
      ")"
    ] @punctuation.bracket)
  (subscript_list
    [
      "["
      "]"
    ] @punctuation.bracket)
  (regex_delimiter
    [
      "("
      ")"
      "["
      "]"
      "{"
      "}"
    ] @punctuation.bracket)
]

[
  ","
  ";"
  "::"
] @punctuation.delimiter

(case_clause
  ":" @punctuation.delimiter)

(default_clause
  ":" @punctuation.delimiter)

(membership_expression
  "in" @keyword.operator)

(for_in_statement
  "in" @keyword.repeat)

(string
  "\"" @punctuation.delimiter)

(directive_string
  "\"" @punctuation.delimiter)

[
  (namespace_directive
    [
      "@"
      "namespace"
    ] @keyword.directive)
  (include_directive
    [
      "@"
      "include"
    ] @keyword.directive)
  (nsinclude_directive
    [
      "@"
      "nsinclude"
    ] @keyword.directive)
  (load_directive
    [
      "@"
      "load"
    ] @keyword.directive)
  (localized_string
    "_" @keyword.directive)
  (directive_string
    "_" @keyword.directive)
]

(indirect_function_call
  "@" @operator)

(typed_regexp
  "@" @keyword)

(function_definition
  name: [
    (identifier) @function
    (qualified_name
      name: (identifier) @function)
  ])

(function_call
  name: [
    (identifier) @function.call
    (qualified_name
      name: (identifier) @function.call)
  ])

(parameter_list
  (identifier) @variable.parameter)

(qualified_name
  namespace: (identifier) @module)

(regexp
  "/" @punctuation.delimiter)

(regex_character
  (regex_text) @string.regexp)

(regex_operator
  [
    "|"
    "*"
    "+"
    "?"
    "-"
    (regex_text)
  ] @operator)

(regex_anchor
  [
    "^"
    "$"
    (regex_text)
  ] @operator)

(regex_bracket_expression
  "^" @operator)

(regex_repetition_modifier
  "?" @operator)

(regex_wildcard
  [
    "."
    (regex_text)
  ] @character.special)

(regex_character_class
  (regex_text) @character.special)

(regex_delimiter
  [
    ":"
    "."
    "="
  ] @punctuation.delimiter)

(regex_class_name
  (regex_text) @character.special)

(regex_collating_element
  (regex_text) @character.special)

(regex_digits) @number

[
  (escape_sequence
    !introducer)
  (escape_introducer)
  (escape_digits)
  (escape_fragment)
] @string.escape
