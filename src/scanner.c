#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"

#include <stdint.h>
#include <string.h>

enum Literal { NONE, STRING, DIRECTIVE, REGEXP };

enum FormPhase { FORM_NONE, FORM_MARKER, FORM_PAYLOAD, FORM_CLOSE, FORM_END };

typedef struct {
  uint32_t left;
  uint32_t introducer;
  bool open;
  bool started;
} Escape;

typedef struct {
  uint32_t unit_left;
  bool unit_raw;
  unsigned char paired_width;
  bool bare_replacement;
  bool host_escaped;
  int32_t host_depth;
  bool host_first;
  bool host_negated;
  bool host_pending;
  uint32_t group_depth;
  bool bracket;
  bool bracket_first;
  bool bracket_negated;
  bool after_class;
  bool range_pending;
  bool after_quantifier;
  bool interval;
  unsigned char form;
  enum FormPhase form_phase;
} Regexp;

typedef struct {
  uint32_t shadows;
  enum Literal literal;
  bool non_awk;
  bool qualified_awk;
  bool after_function;
  unsigned number;
  uint32_t number_suffix_length;
  bool typed_slash;
  bool field_postfix;
  Escape escape;
  Regexp regexp;
} Scanner;

typedef struct {
  TSLexer *lexer;
  int32_t queue[3];
  unsigned size;
  uint32_t offset;
} Reader;

typedef struct {
  int32_t value;
  uint32_t length;
  uint32_t introducer;
  bool escaped;
  bool quoted;
  unsigned char paired_width;
  bool bare_replacement;
} Character;

enum { DECODE_FAILURE = -1, SOURCE_END = -2 };

static int32_t take_scalar(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  lexer->advance(lexer, false);
  if (first < 0xd800 || first > 0xdfff) return first;
  int32_t low = lexer->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return DECODE_FAILURE;
  lexer->advance(lexer, false);
  return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
}

static int32_t peek(Reader *reader, unsigned index) {
  while (reader->size <= index) {
    int32_t value = reader->lexer->eof(reader->lexer)
      ? SOURCE_END
      : take_scalar(reader->lexer);
    reader->queue[reader->size++] = value;
  }
  return reader->queue[index];
}

static int32_t take(Reader *reader) {
  int32_t result = peek(reader, 0);
  --reader->size;
  for (unsigned i = 0; i < reader->size; ++i)
    reader->queue[i] = reader->queue[i + 1];
  if (result != SOURCE_END) ++reader->offset;
  return result;
}

static unsigned escape_code_index(Reader *reader) {
  return peek(reader, 1) == '\r' ? 2 : 1;
}

static unsigned continuation(Reader *reader) {
  if (peek(reader, 0) != '\\') return 0;
  unsigned index = escape_code_index(reader);
  return peek(reader, index) == '\n' ? index + 1 : 0;
}

static void skip_continuations(Reader *reader) {
  for (unsigned length; (length = continuation(reader));)
    while (length--) take(reader);
}

static bool ascii_in(int32_t value, const char *set) {
  return value > 0 && value < 128 && strchr(set, value);
}

static int digit(int32_t value, unsigned base) {
  int result = value >= '0' && value <= '9' ? value - '0'
    : value >= 'a' && value <= 'f'          ? value - 'a' + 10
    : value >= 'A' && value <= 'F'          ? value - 'A' + 10
                                            : -1;
  return result >= 0 && (unsigned)result < base ? result : -1;
}

static bool rejected_control(int32_t value) {
  return (value > 0 && value < 0x07) ||
    (value >= 0x0e && value <= 0x1f) ||
    value == 0x7f;
}

static bool name_start(int32_t value) {
  return (value >= 'a' && value <= 'z') ||
    (value >= 'A' && value <= 'Z') ||
    value == '_';
}

static bool name_part(int32_t value) {
  return name_start(value) || (value >= '0' && value <= '9');
}

static bool comment_part(int32_t value) {
  return value != '\n' && (value > 0 || value == DECODE_FAILURE);
}

static bool emit(TSLexer *lexer, const bool *valid, enum Token token) {
  if (!valid[token]) return false;
  lexer->result_symbol = token;
  return true;
}

static bool mark(TSLexer *lexer, const bool *valid, enum Token token) {
  lexer->mark_end(lexer);
  return emit(lexer, valid, token);
}

static void advance_by(TSLexer *lexer, uint32_t length) {
  while (length--) take_scalar(lexer);
}

static bool end_literal(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  enum Token token
) {
  scanner->literal = NONE;
  scanner->escape = (Escape){0};
  scanner->regexp = (Regexp){0};
  return mark(lexer, valid, token);
}

static void numeric_escape(
  Reader *reader,
  Character *result,
  int32_t code,
  uint32_t start
) {
  bool octal = code >= '0' && code <= '7';
  unsigned base = octal ? 8 : 16;
  unsigned limit = octal ? 3 : code == 'x' ? 2 : 8;
  unsigned count = octal;
  uint32_t value = octal ? (uint32_t)(code - '0') : 0;
  const uint32_t introducer = result->length - (octal ? 1u : 0u);
  while (count < limit) {
    skip_continuations(reader);
    int next = digit(peek(reader, 0), base);
    if (next < 0) break;
    take(reader);
    value = value * base + (unsigned)next;
    ++count;
    result->length = reader->offset - start;
  }
  if (!count) return;
  result->introducer = introducer;
  if (code == 'u' && value > UINT8_MAX) {
    result->value = '?';
    result->quoted = true;
  } else {
    result->value = (int32_t)(value & UINT8_MAX);
  }
}

static Character decode(Reader *reader) {
  static const char controls[] = "abfnrtv";
  uint32_t start = reader->offset;
  Character result = {.value = take(reader)};
  result.length = reader->offset - start;
  if (result.value != '\\') return result;
  result.escaped = true;
  bool cr = peek(reader, 0) == '\r';
  if (cr) take(reader);
  int32_t code = take(reader);
  result.value = code;
  result.length = reader->offset - start;
  if (code <= 0 || (cr && rejected_control(code))) {
    result.value = -1;
  } else if (ascii_in(code, "01234567xu")) {
    numeric_escape(reader, &result, code, start);
  } else if (ascii_in(code, controls)) {
    result.value = "\a\b\f\n\r\t\v"[strchr(controls, code) - controls];
  } else if (!ascii_in(code, "89")) {
    result.quoted = true;
  }
  return result;
}

static void
open_escape(Scanner *scanner, uint32_t length, uint32_t introducer) {
  scanner->escape = (Escape){
    .left = length,
    .introducer = introducer,
    .open = true,
  };
}

static void advance_escape(Scanner *scanner, uint32_t length) {
  scanner->escape.left -= length;
  if (scanner->literal == REGEXP) scanner->regexp.unit_left -= length;
}

static void host_escape(Regexp *regexp) {
  regexp->host_negated = false;
  regexp->host_first = false;
  regexp->host_pending = false;
}

static bool host_bracket(const Regexp *regexp) {
  return regexp->host_depth > 0;
}

static bool escape_start(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  Escape *escape = &scanner->escape;
  bool split = escape->introducer != 0;
  uint32_t length = split ? escape->introducer : escape->left;
  advance_by(lexer, length);
  advance_escape(scanner, length);
  host_escape(&scanner->regexp);
  escape->started = true;
  if (!split) scanner->escape = (Escape){0};
  return mark(lexer, valid, split ? ESCAPE_START : ESCAPE);
}

static bool
escape_fragment(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  uint32_t length = 0;
  while (
    length < scanner->escape.left &&
    lexer->lookahead != '\\' &&
    !lexer->eof(lexer)
  ) {
    lexer->advance(lexer, false);
    ++length;
  }
  advance_escape(scanner, length);
  return mark(lexer, valid, ESCAPE_FRAGMENT);
}

enum { NAME_SIZE = 32 };

typedef struct {
  char text[NAME_SIZE];
  uint32_t length;
  Word word;
} Name;

static void append_name(Name *name, int32_t value) {
  if (name->length < NAME_SIZE - 1) name->text[name->length] = (char)value;
  ++name->length;
}

static Word word_kind(const Name *name) {
  if (name->length < NAME_SIZE) {
    for (unsigned i = 0; i < sizeof(WORDS) / sizeof(WORDS[0]); ++i) {
      const char *text = WORDS[i].text;
      if (text[0] == name->text[0] && strcmp(name->text, text) == 0)
        return WORDS[i];
    }
  }
  return (Word){NULL, ORDINARY, 0};
}

static Name read_name(TSLexer *lexer) {
  Name name = {0};
  while (name_part(lexer->lookahead)) {
    append_name(&name, lexer->lookahead);
    lexer->advance(lexer, false);
  }
  name.word = word_kind(&name);
  return name;
}

static bool awk_namespace(const Name *name) {
  return strcmp(name->text, "awk") == 0;
}

static bool shadowed(const Scanner *scanner, Word word) {
  return scanner->shadows & (UINT32_C(1) << word.bit);
}

static enum Token name_token(
  const Scanner *scanner,
  Name name,
  bool qualified,
  bool qualified_awk
) {
  enum WordKind kind = name.word.kind;
  enum Token identifier = qualified ? QUALIFIED_IDENTIFIER : IDENTIFIER;
  if (
    kind == STANDARD_KEYWORD ||
    (qualified &&
      qualified_awk &&
      (kind == EXTENSION_KEYWORD || kind == DIRECTIVE_NAME))
  )
    return ERROR_SENTINEL;
  if (kind == STANDARD_BUILTIN) {
    if (qualified) return ERROR_SENTINEL;
    return strcmp(name.text, "length") == 0 ? LENGTH : BUILTIN;
  }
  if (kind == ORDINARY || kind == DIRECTIVE_NAME) return identifier;
  if ((!qualified || qualified_awk) && shadowed(scanner, name.word))
    return identifier;
  if (kind == EXTENSION_KEYWORD)
    return qualified ? identifier
                     : (enum Token)(KEYWORD_BEGINFILE + name.word.bit);
  if (qualified) return qualified_awk ? QUALIFIED_BUILTIN : identifier;
  return scanner->non_awk ? identifier : BUILTIN;
}

static bool scan_qualifier(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  const Name *name
) {
  bool awk = awk_namespace(name);
  lexer->advance(lexer, false);
  enum Token token = name_token(scanner, read_name(lexer), true, awk);
  bool call = token == QUALIFIED_BUILTIN ||
    (token == QUALIFIED_IDENTIFIER && lexer->lookahead == '(');
  scanner->qualified_awk = awk;
  return emit(lexer, valid, call ? CALL_QUALIFIER : QUALIFIER);
}

static bool scan_name(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  Name name = read_name(lexer);
  lexer->mark_end(lexer);
  bool qualified_awk = scanner->qualified_awk;
  scanner->qualified_awk = false;
  bool call = lexer->lookahead == '(';
  bool qualified = valid[QUALIFIED_IDENTIFIER];
  bool reserved =
    name.word.kind == STANDARD_KEYWORD || name.word.kind == STANDARD_BUILTIN;
  bool field_index = valid[STRING_START] && !valid[TRANSLATION_MARKER];
  if (
    !field_index &&
    !qualified &&
    name.length == 1 &&
    name.text[0] == '_' &&
    lexer->lookahead == '"'
  )
    return emit(lexer, valid, TRANSLATION_MARKER);
  if (!qualified && lexer->lookahead == ':') {
    lexer->advance(lexer, false);
    if (lexer->lookahead == ':' && !reserved)
      return scan_qualifier(scanner, lexer, valid, &name);
  }
  if (valid[PARAMETER]) {
    if (reserved) return false;
    if (name.word.kind != ORDINARY)
      scanner->shadows |= UINT32_C(1) << name.word.bit;
    return emit(lexer, valid, PARAMETER);
  }
  if (name.word.kind == STANDARD_KEYWORD) {
    if (strcmp(name.text, "function") != 0 && strcmp(name.text, "func") != 0)
      return false;
    scanner->shadows = 0;
    scanner->after_function = false;
    return emit(lexer, valid, name.text[4] ? FUNCTION_START : FUNC_START);
  }
  enum Token token = name_token(scanner, name, qualified, qualified_awk);
  if (scanner->after_function) {
    scanner->shadows = 0;
    scanner->after_function = false;
  }
  if (token == IDENTIFIER && call) {
    if (valid[INDIRECT_IDENTIFIER]) {
      if (name.word.kind == DIRECTIVE_NAME && !shadowed(scanner, name.word))
        return false;
      token = INDIRECT_IDENTIFIER;
    } else token = CALL_IDENTIFIER;
  }
  return token != ERROR_SENTINEL && emit(lexer, valid, token);
}

static bool namespace_name(Scanner *scanner, TSLexer *lexer) {
  Reader reader = {.lexer = lexer};
  Name name = {0};
  for (;;) {
    skip_continuations(&reader);
    int32_t value = peek(&reader, 0);
    if (value == '"') break;
    if (!(name.length ? name_part(value) : name_start(value))) return false;
    append_name(&name, value);
    take(&reader);
  }
  enum WordKind kind = word_kind(&name).kind;
  if (!name.length || kind != ORDINARY) return false;
  scanner->non_awk = !awk_namespace(&name);
  return true;
}

static bool quoted_text(const TSLexer *lexer) {
  int32_t next = lexer->lookahead;
  return next && next != '\n' && next != '"';
}

static bool
directive_content(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  bool content = false;
  while (quoted_text(lexer)) {
    if (lexer->lookahead == '\\') {
      lexer->advance(lexer, false);
      bool cr = lexer->lookahead == '\r';
      if (cr) lexer->advance(lexer, false);
      if (rejected_control(lexer->lookahead))
        return content && emit(lexer, valid, DIRECTIVE_TEXT);
      if (lexer->lookahead == '"' || lexer->lookahead == '\n') {
        if (content) return emit(lexer, valid, DIRECTIVE_TEXT);
        if (lexer->lookahead == '"') {
          open_escape(scanner, cr ? 3 : 2, 0);
          return emit(lexer, valid, ESCAPE_PREPARE);
        }
        lexer->advance(lexer, false);
        return mark(lexer, valid, LINE_CONTINUATION);
      }
    }
    if (lexer->lookahead) lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    content = true;
  }
  return emit(lexer, valid, DIRECTIVE_TEXT);
}

enum NumberParts {
  HAS_PREFIX = 1u << 0,
  HAS_INTEGER = 1u << 1,
  HAS_POINT = 1u << 2,
  HAS_FRACTION = 1u << 3,
  HAS_MARKER = 1u << 4,
  HAS_SIGN = 1u << 5,
  HAS_EXPONENT = 1u << 6,
  HAS_SUFFIX = 1u << 7,
  HEX_NUMBER = 1u << 8,
};

static bool exponent(Reader *reader, bool *sign) {
  *sign = ascii_in(peek(reader, 1), "+-");
  if (digit(peek(reader, *sign ? 2 : 1), 10) < 0) return false;
  take(reader);
  if (*sign) take(reader);
  do {
    take(reader);
  } while (digit(peek(reader, 0), 10) >= 0);
  return true;
}

static unsigned number_shape(TSLexer *lexer, uint32_t *suffix_length) {
  Reader reader = {.lexer = lexer};
  unsigned shape = 0;
  bool leading_digit = digit(peek(&reader, 0), 10) >= 0;
  bool octal = peek(&reader, 0) == '0';
  bool hex = leading_digit && ascii_in(peek(&reader, 1), "xX");
  uint32_t suffix_start = 0;
  if (hex) {
    if (digit(peek(&reader, 2), 16) < 0) return HAS_INTEGER;
    take(&reader);
    if (octal) shape = HEX_NUMBER | HAS_PREFIX;
    else suffix_start = reader.offset;
    take(&reader);
  }
  unsigned base = hex ? 16 : 10;
  while (digit(peek(&reader, 0), base) >= 0) {
    shape |= HAS_INTEGER;
    if (digit(take(&reader), 8) < 0) octal = false;
  }
  if (peek(&reader, 0) == '.') {
    shape |= HAS_POINT;
    take(&reader);
    while (digit(peek(&reader, 0), base) >= 0) {
      shape |= HAS_FRACTION;
      take(&reader);
    }
  }
  if (!(shape & (HAS_INTEGER | HAS_FRACTION))) return 0;
  const char *markers = hex ? "pP" : "eE";
  bool seen_marker = ascii_in(peek(&reader, 0), markers);
  bool sign = false;
  if (seen_marker) {
    octal = false;
    if (exponent(&reader, &sign)) {
      shape |= HAS_MARKER | HAS_EXPONENT;
      if (sign) shape |= HAS_SIGN;
    }
  }
  bool point = shape & HAS_POINT;
  if (!suffix_start) suffix_start = reader.offset;
  for (;;) {
    int32_t ch = peek(&reader, 0);
    if (
      ascii_in(ch, "xX") || (!hex && ascii_in(ch, "pP")) || digit(ch, base) >= 0
    ) {
      take(&reader);
    } else if (ch == '.' && !point && !seen_marker) {
      point = true;
      take(&reader);
    } else if (ascii_in(ch, markers) && !seen_marker) {
      seen_marker = true;
      if (!exponent(&reader, &sign)) break;
    } else break;
  }
  if ((shape & HEX_NUMBER) && (shape & HAS_POINT) && !seen_marker) return 0;
  if (hex && !(shape & HEX_NUMBER)) shape = HAS_INTEGER;
  if (octal && shape == HAS_INTEGER && suffix_start > 1) shape |= HAS_PREFIX;
  *suffix_length = reader.offset - suffix_start;
  return *suffix_length ? shape | HAS_SUFFIX : shape;
}

static bool number_part(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  unsigned *shape = &scanner->number;
  unsigned part = *shape & (0u - *shape);
  enum Token token;
  switch (part) {
    case HAS_SUFFIX:
      advance_by(lexer, scanner->number_suffix_length);
      scanner->number_suffix_length = 0;
      *shape = 0;
      return mark(lexer, valid, NUMBER_SUFFIX);
    case HAS_PREFIX:
      token = NUMBER_PREFIX;
      break;
    case HAS_INTEGER:
      token = NUMBER_INTEGER;
      break;
    case HAS_POINT:
      token = NUMBER_POINT;
      break;
    case HAS_FRACTION:
      token = NUMBER_FRACTION;
      break;
    case HAS_MARKER:
      token = NUMBER_MARKER;
      break;
    case HAS_SIGN:
      token = NUMBER_SIGN;
      break;
    case HAS_EXPONENT:
      token = NUMBER_EXPONENT;
      break;
    default:
      return false;
  }
  unsigned base = (*shape & HEX_NUMBER) && part != HAS_EXPONENT ? 16 : 10;
  if (part == HAS_INTEGER || part == HAS_FRACTION || part == HAS_EXPONENT) {
    if (digit(lexer->lookahead, base) < 0) return false;
    do {
      lexer->advance(lexer, false);
    } while (digit(lexer->lookahead, base) >= 0);
  } else {
    lexer->advance(lexer, false);
    if (part == HAS_PREFIX && (*shape & HEX_NUMBER))
      lexer->advance(lexer, false);
  }
  *shape &= ~part;
  if (*shape == HEX_NUMBER) *shape = 0;
  return mark(lexer, valid, token);
}

static void skip_layout(Reader *reader) {
  for (int32_t value;;) {
    skip_continuations(reader);
    value = peek(reader, 0);
    if (ascii_in(value, " \t\r\n")) {
      take(reader);
    } else if (value == '#') {
      while (comment_part(peek(reader, 0))) take(reader);
    } else {
      return;
    }
  }
}

static bool else_follows(TSLexer *lexer) {
  Reader reader = {.lexer = lexer};
  skip_layout(&reader);
  for (const char *word = "else"; *word; ++word)
    if (take(&reader) != *word) return false;
  return !name_part(peek(&reader, 0));
}

static bool shadow_follows(const Scanner *scanner, TSLexer *lexer) {
  Reader reader = {.lexer = lexer};
  skip_layout(&reader);
  if (peek(&reader, 0) == ';') {
    take(&reader);
    skip_layout(&reader);
  }
  if (!name_start(peek(&reader, 0))) return false;
  Name name = {0};
  while (name_part(peek(&reader, 0))) {
    append_name(&name, take(&reader));
    if (name.length == NAME_SIZE) return false;
  }
  if (peek(&reader, 0) == ':' && peek(&reader, 1) == ':')
    return awk_namespace(&name);
  Word word = word_kind(&name);
  return (word.kind == EXTENSION_KEYWORD || word.kind == EXTENSION_BUILTIN) &&
    shadowed(scanner, word);
}

static unsigned char take_kept_backslash(Reader *reader) {
  if (peek(reader, 0) != '\\') return 0;
  unsigned char width = (unsigned char)escape_code_index(reader);
  int32_t code = peek(reader, width);
  if (
    code <= 0 ||
    ascii_in(code, "0123456789xuabfnrtv") ||
    (width > 1 && rejected_control(code))
  )
    return 0;
  for (unsigned i = 0; i < width; ++i) take(reader);
  return width;
}

static Character pattern_character(Reader *reader, uint32_t start) {
  skip_continuations(reader);
  uint32_t character_start = reader->offset;
  Character character = decode(reader);
  character.length += character_start - start;
  return character;
}

static Character
regex_character(Reader *reader, const Regexp *regexp, bool after_pair) {
  uint32_t start = reader->offset;
  Character character = {.value = '\\', .length = 1, .escaped = true};
  if (after_pair && peek(reader, 0) == '\\') take(reader);
  else character = pattern_character(reader, start);
  if ((character.quoted || after_pair) && character.value == 'y')
    character.value = 'b';
  if (character.value != '\\' || character.quoted) return character;
  character.quoted = true;
  skip_continuations(reader);
  character.paired_width = take_kept_backslash(reader);
  if (character.paired_width) {
    character.length = reader->offset - start;
  } else if (peek(reader, 0) == '/' && !host_bracket(regexp)) {
    character.value = -1;
  } else {
    Character next = pattern_character(reader, start);
    if (next.quoted) {
      character.bare_replacement = true;
      return character;
    }
    character.value = next.value;
    character.length = next.length;
  }
  return character;
}

static Character form_character(Reader *reader) {
  uint32_t start = reader->offset;
  skip_continuations(reader);
  unsigned char width = take_kept_backslash(reader);
  if (!width) return pattern_character(reader, start);
  return (Character){
    .value = '\\',
    .length = reader->offset - start,
    .escaped = true,
    .paired_width = width,
  };
}

static void host_character(Regexp *regexp, int32_t value) {
  if (value == '[' && !regexp->host_depth) {
    regexp->host_depth = 1;
    regexp->host_first = true;
    regexp->host_negated = false;
    regexp->host_pending = false;
    return;
  }
  if (regexp->host_pending && value == ':') {
    ++regexp->host_depth;
  } else if (value == ']' && !regexp->host_first) {
    // Increments require two bytes and cannot overflow.
    if (regexp->host_depth > INT32_MIN) --regexp->host_depth;
  } else if (value == '^' && regexp->host_first && !regexp->host_negated) {
    regexp->host_negated = true;
    return;
  }
  regexp->host_pending = value == '[';
  regexp->host_first = false;
  regexp->host_negated = false;
}

static bool
class_payload(Reader *reader, Character character, uint32_t *length) {
  static const char *const names[] = {
    "alnum",
    "alpha",
    "blank",
    "cntrl",
    "digit",
    "graph",
    "lower",
    "print",
    "punct",
    "space",
    "upper",
    "xdigit"
  };
  char name[7] = {0};
  unsigned size = 0;
  for (Character next = character;;) {
    if (next.value < 'a' || next.value > 'z' || size == sizeof(name) - 1)
      return false;
    name[size++] = (char)next.value;
    uint32_t start = reader->offset;
    next = form_character(reader);
    if (next.value == ':' && !next.quoted) break;
    *length = start + next.length;
  }
  for (unsigned i = 0; i < sizeof(names) / sizeof(names[0]); ++i)
    if (strcmp(name, names[i]) == 0) return true;
  return false;
}

static enum Token form_role(unsigned char form, unsigned index) {
  static const enum Token roles[][3] = {
    {RX_CLASS_OPEN, RX_CLASS_MARKER, RX_CLASS_CLOSE},
    {RX_COLLATING_OPEN, RX_COLLATING_MARKER, RX_COLLATING_CLOSE},
    {RX_EQUIVALENCE_OPEN, RX_EQUIVALENCE_MARKER, RX_EQUIVALENCE_CLOSE}
  };
  return roles[form == ':' ? 0 : form == '.' ? 1 : 2][index];
}

static enum Token form_unit(
  Regexp *regexp,
  Reader *reader,
  Character character,
  uint32_t *length
) {
  if (character.quoted) return ERROR_SENTINEL;
  if (regexp->form_phase == FORM_PAYLOAD) {
    if (regexp->form == ':' && !class_payload(reader, character, length))
      return ERROR_SENTINEL;
    regexp->form_phase = FORM_CLOSE;
    return RX_PAYLOAD;
  }
  if (regexp->form_phase == FORM_END) {
    if (character.value != ']') return ERROR_SENTINEL;
    regexp->form_phase = FORM_NONE;
    return RX_FORM_END;
  }
  if (character.value != regexp->form) return ERROR_SENTINEL;
  bool opening = regexp->form_phase == FORM_MARKER;
  regexp->form_phase = opening ? FORM_PAYLOAD : FORM_END;
  return form_role(regexp->form, opening ? 1 : 2);
}

static enum Token interval_unit(
  Regexp *regexp,
  Reader *reader,
  Character character,
  uint32_t *length
) {
  int32_t value = character.value;
  if (character.quoted) return ERROR_SENTINEL;
  if (value == ',') return RX_COMMA;
  if (value == '}') {
    regexp->interval = false;
    return RX_INTERVAL_CLOSE;
  }
  if (value < '0' || value > '9') return ERROR_SENTINEL;
  for (;;) {
    uint32_t start = reader->offset;
    Character next = regex_character(reader, regexp, false);
    if (next.value < '0' || next.value > '9' || next.quoted) break;
    *length = start + next.length;
  }
  return RX_COUNT;
}

static enum Token bracket_unit(Regexp *regexp, Reader *reader, int32_t value) {
  if (value == ']' && !regexp->bracket_first) return RX_BRACKET_CLOSE;
  if (value == '^' && regexp->bracket_first && !regexp->bracket_negated)
    return RX_NEGATION;
  if (value == '[') {
    Character next = regex_character(reader, regexp, false);
    if (next.quoted || !ascii_in(next.value, ":.=")) return RX_CHARACTER;
    regexp->form = (unsigned char)next.value;
    regexp->form_phase = FORM_MARKER;
    return form_role(regexp->form, 0);
  }
  if (
    value == '-' &&
    !regexp->bracket_first &&
    !regexp->after_class &&
    !regexp->range_pending
  ) {
    Character next = regex_character(reader, regexp, false);
    if (next.value != ']' || next.quoted) return RX_RANGE;
  }
  return RX_CHARACTER;
}

static enum Token operator_unit(Regexp *regexp, Reader *reader, int32_t value) {
  switch (value) {
    case '.':
      return RX_WILDCARD;
    case '^':
      return RX_ANCHOR_START;
    case '$':
      return RX_ANCHOR_END;
    case '|':
      return RX_ALTERNATION;
    case '(':
      return RX_GROUP_OPEN;
    case ')':
      return regexp->group_depth ? RX_GROUP_CLOSE : RX_CHARACTER;
    case '[':
      return RX_BRACKET_OPEN;
    case '*':
      return RX_STAR;
    case '+':
      return RX_PLUS;
    case '?':
      return regexp->after_quantifier ? RX_MODIFIER : RX_QUESTION;
    case '{': {
      Character next = regex_character(reader, regexp, false);
      if (next.value < '0' || next.value > '9' || next.quoted)
        return RX_CHARACTER;
      regexp->interval = true;
      return RX_INTERVAL_OPEN;
    }
    default:
      return RX_CHARACTER;
  }
}

static enum Token unit_role(
  Regexp *regexp,
  Reader *reader,
  Character character,
  uint32_t *length
) {
  if (regexp->form_phase != FORM_NONE)
    return form_unit(regexp, reader, character, length);
  if (regexp->interval) return interval_unit(regexp, reader, character, length);
  if (character.quoted) {
    if (regexp->bracket || !ascii_in(character.value, "wWsSbB<>`'"))
      return RX_CHARACTER;
    return ascii_in(character.value, "wWsS") ? RX_CLASS : RX_ANCHOR;
  }
  return regexp->bracket ? bracket_unit(regexp, reader, character.value)
                         : operator_unit(regexp, reader, character.value);
}

static void enter_role(Regexp *regexp, enum Token role) {
  if (role == RX_GROUP_OPEN) ++regexp->group_depth;
  if (role == RX_GROUP_CLOSE) --regexp->group_depth;
  regexp->range_pending = role == RX_RANGE;
  regexp->after_class = role == RX_FORM_END && regexp->form == ':';
  if (role == RX_FORM_END) regexp->form = 0;
  if (role == RX_BRACKET_OPEN) {
    regexp->bracket = true;
    regexp->bracket_first = true;
  } else if (role == RX_BRACKET_CLOSE) {
    regexp->bracket = false;
  } else if (role == RX_NEGATION) {
    regexp->bracket_negated = true;
  } else {
    regexp->bracket_first = false;
    regexp->bracket_negated = false;
  }
  regexp->after_quantifier = role == RX_STAR ||
    role == RX_PLUS ||
    role == RX_QUESTION ||
    role == RX_INTERVAL_CLOSE;
}

static bool regex_role(Scanner *scanner, Reader reader, const bool *valid) {
  Regexp *regexp = &scanner->regexp;
  TSLexer *lexer = reader.lexer;
  Character character = regexp->form_phase == FORM_PAYLOAD
    ? form_character(&reader)
    : regex_character(&reader, regexp, regexp->host_escaped);
  if (character.value < 0) return false;
  if (regexp->bare_replacement) character.quoted = false;
  uint32_t length = character.length;
  Regexp next = *regexp;
  enum Token role = unit_role(&next, &reader, character, &length);
  if (role != ERROR_SENTINEL && valid[role]) {
    enter_role(&next, role);
    *regexp = next;
  } else {
    role = ERROR_SENTINEL;
  }
  regexp->unit_left = length;
  regexp->unit_raw = !character.escaped;
  regexp->paired_width = character.paired_width;
  regexp->bare_replacement = character.bare_replacement;
  lexer->result_symbol = role;
  return true;
}

static bool regex_unit(Regexp *regexp, TSLexer *lexer, const bool *valid) {
  uint32_t length = 0;
  while (
    length < regexp->unit_left && lexer->lookahead != '\\' && !lexer->eof(lexer)
  ) {
    if (regexp->host_escaped) host_escape(regexp);
    else host_character(regexp, lexer->lookahead);
    regexp->host_escaped = false;
    take_scalar(lexer);
    ++length;
  }
  regexp->unit_left -= length;
  return mark(lexer, valid, regexp->unit_raw ? REGEX_RAW : REGEX_TEXT);
}

static bool backslash(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  Regexp *regexp = &scanner->regexp;
  bool in_regexp = scanner->literal == REGEXP;
  if (scanner->escape.open && !scanner->escape.started)
    return escape_start(scanner, lexer, valid);
  Reader reader = {.lexer = lexer};
  bool paired =
    regexp->paired_width && regexp->unit_left == regexp->paired_width;
  if (in_regexp && (paired || regexp->host_escaped)) {
    if (!regexp->unit_left) return regex_role(scanner, reader, valid);
    unsigned width = paired ? regexp->paired_width : 1;
    advance_by(lexer, width);
    regexp->unit_left -= width;
    if (paired) regexp->paired_width = 0;
    regexp->host_escaped = paired;
    host_escape(regexp);
    return mark(lexer, valid, REGEX_TEXT);
  }
  unsigned length = continuation(&reader);
  if (length) {
    if (scanner->escape.open) scanner->escape.left -= length;
    if (in_regexp && regexp->unit_left) regexp->unit_left -= length;
    regexp->host_pending = false;
    return mark(
      lexer,
      valid,
      scanner->literal == NONE && valid[OPERATOR_CONTINUATION]
        ? OPERATOR_CONTINUATION
        : LINE_CONTINUATION
    );
  }
  if (valid[ESCAPE_PREPARE] && (!in_regexp || regexp->unit_left)) {
    if (scanner->literal == STRING && rejected_control(peek(&reader, 1)))
      return false;
    Character escape = decode(&reader);
    if (escape.value < 0) return false;
    open_escape(scanner, escape.length, escape.introducer);
    return emit(lexer, valid, ESCAPE_PREPARE);
  }
  return in_regexp && !regexp->unit_left && regex_role(scanner, reader, valid);
}

static bool regexp_source(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  Regexp *regexp = &scanner->regexp;
  if (regexp->unit_left) return regex_unit(regexp, lexer, valid);
  if (
    lexer->lookahead == '/' && !host_bracket(regexp) && !regexp->host_escaped
  ) {
    lexer->advance(lexer, false);
    return end_literal(scanner, lexer, valid, REGEXP_END);
  }
  return regex_role(scanner, (Reader){.lexer = lexer}, valid);
}

static bool open_regexp(Scanner *scanner, TSLexer *lexer) {
  scanner->literal = REGEXP;
  scanner->regexp = (Regexp){0};
  lexer->result_symbol = REGEXP_START;
  return true;
}

static bool typed_marker(Scanner *scanner, TSLexer *lexer) {
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  lexer->result_symbol = TYPED_REGEXP_MARKER;
  scanner->typed_slash = lexer->lookahead == '/';
  return scanner->typed_slash;
}

static bool slash(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  if (lexer->lookahead == '=') {
    if (valid[DIVIDE_ASSIGN]) {
      lexer->advance(lexer, false);
      return mark(lexer, valid, DIVIDE_ASSIGN);
    }
  } else if (valid[DIVIDE]) {
    return emit(lexer, valid, DIVIDE);
  }
  return valid[REGEXP_START] && open_regexp(scanner, lexer);
}

static bool quote(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  enum Token symbol = valid[NAMESPACE_START] ? NAMESPACE_START
    : valid[DIRECTIVE_START]                 ? DIRECTIVE_START
                                             : STRING_START;
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  if (symbol == NAMESPACE_START && !namespace_name(scanner, lexer))
    return false;
  if (symbol == DIRECTIVE_START) {
    Reader reader = {.lexer = lexer};
    skip_continuations(&reader);
    if (peek(&reader, 0) == '"') symbol = EMPTY_DIRECTIVE_START;
  }
  scanner->literal = symbol == STRING_START ? STRING : DIRECTIVE;
  return emit(lexer, valid, symbol);
}

static bool layout_token(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  int32_t next = lexer->lookahead;
  if (valid[NUMBER_BOUNDARY] && (digit(next, 10) >= 0 || next == '.'))
    return (scanner->number =
               number_shape(lexer, &scanner->number_suffix_length)) &&
      emit(lexer, valid, NUMBER_BOUNDARY);
  if (valid[AFTER_DIRECTIVE] && !ascii_in(next, "#\\")) {
    if (next == '"') return false;
    if (next == '_') {
      lexer->advance(lexer, false);
      if (lexer->lookahead == '"') return false;
    }
    return emit(lexer, valid, AFTER_DIRECTIVE);
  }
  switch (next) {
    case '+':
    case '-': {
      enum Token update = next == '+' ? VARIABLE_INCREMENT : VARIABLE_DECREMENT;
      lexer->advance(lexer, false);
      if (lexer->lookahead != next) return false;
      if (!valid[update] && valid[FIELD_POSTFIX]) {
        scanner->field_postfix = true;
        return emit(lexer, valid, FIELD_POSTFIX);
      }
      lexer->advance(lexer, false);
      return mark(lexer, valid, update);
    }
    case ']':
      if (!valid[SUBSCRIPT_LINK]) return false;
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);
      return lexer->lookahead == '[' && emit(lexer, valid, SUBSCRIPT_LINK);
    case ':':
      if (!valid[QUALIFIED_SEPARATOR]) return false;
      lexer->advance(lexer, false);
      if (lexer->lookahead != ':') return false;
      lexer->advance(lexer, false);
      lexer->mark_end(lexer);
      return name_start(lexer->lookahead) &&
        emit(lexer, valid, QUALIFIED_SEPARATOR);
    case '@':
      return typed_marker(scanner, lexer);
    case '\\':
      return backslash(scanner, lexer, valid);
    case '"':
      return quote(scanner, lexer, valid);
    case '/':
      return slash(scanner, lexer, valid);
    default:
      return name_start(next) && scan_name(scanner, lexer, valid);
  }
}

static bool quoted_token(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  bool string = scanner->literal == STRING;
  if (lexer->lookahead == '"') {
    lexer->advance(lexer, false);
    return end_literal(
      scanner,
      lexer,
      valid,
      string ? STRING_END : DIRECTIVE_END
    );
  }
  if (!string && !scanner->escape.open)
    return directive_content(scanner, lexer, valid);
  if (lexer->lookahead == '\\') return backslash(scanner, lexer, valid);
  while (quoted_text(lexer) && lexer->lookahead != '\\')
    lexer->advance(lexer, false);
  return mark(lexer, valid, STRING_CONTENT);
}

static bool
recovery_source(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  if (lexer->lookahead == '@') return typed_marker(scanner, lexer);
  if (lexer->lookahead == '"') {
    lexer->advance(lexer, false);
    scanner->literal = STRING;
    return mark(lexer, valid, STRING_START);
  }
  Reader reader = {.lexer = lexer};
  return continuation(&reader) && mark(lexer, valid, LINE_CONTINUATION);
}

static bool
recovery_regexp(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  Regexp *regexp = &scanner->regexp;
  int32_t next = lexer->lookahead;
  scanner->escape = (Escape){0};
  regexp->unit_left = 0;
  regexp->paired_width = 0;
  regexp->bare_replacement = false;
  if (regexp->host_escaped) {
    host_escape(regexp);
    regexp->host_escaped = false;
    lexer->advance(lexer, false);
  } else if (next == '\\') {
    lexer->advance(lexer, false);
    if (lexer->lookahead == '\r') lexer->advance(lexer, false);
    if (lexer->lookahead == '\n') {
      lexer->advance(lexer, false);
      regexp->host_pending = false;
      return mark(lexer, valid, LINE_CONTINUATION);
    }
    host_escape(regexp);
    if (lexer->lookahead) lexer->advance(lexer, false);
  } else if (next == '/' && !host_bracket(regexp)) {
    lexer->advance(lexer, false);
    return end_literal(scanner, lexer, valid, REGEXP_END);
  } else {
    do {
      host_character(regexp, lexer->lookahead);
      lexer->advance(lexer, false);
    } while (
      lexer->lookahead &&
      !ascii_in(lexer->lookahead, "\\\n") &&
      !(lexer->lookahead == '/' && !host_bracket(regexp))
    );
  }
  // Recovery may probe before the error.
  return mark(lexer, valid, ERROR_SENTINEL);
}

static bool scan(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  bool recovering = valid[ERROR_SENTINEL];
  if (!recovering && (valid[COMMENT_TEXT] || valid[COMMENT_END])) {
    if (!comment_part(lexer->lookahead)) return mark(lexer, valid, COMMENT_END);
    do {
      lexer->advance(lexer, false);
    } while (comment_part(lexer->lookahead));
    return mark(lexer, valid, COMMENT_TEXT);
  }
  if (scanner->number && !recovering) return number_part(scanner, lexer, valid);
  scanner->number = 0;
  scanner->number_suffix_length = 0;
  if (scanner->field_postfix) {
    int32_t ch = lexer->lookahead;
    if (!ascii_in(ch, "+-")) return false;
    scanner->field_postfix = false;
    enum Token token = ch == '+' ? FIELD_INCREMENT : FIELD_DECREMENT;
    lexer->result_symbol = valid[token] ? token : ERROR_SENTINEL;
    lexer->advance(lexer, false);
    if (lexer->lookahead != ch) return false;
    lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    return true;
  }
  if (scanner->typed_slash) {
    scanner->typed_slash = false;
    lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    return open_regexp(scanner, lexer);
  }
  if (scanner->escape.open && !scanner->escape.left) {
    scanner->escape = (Escape){0};
    return mark(lexer, valid, ESCAPE_END);
  }
  if (scanner->literal != NONE && lexer->lookahead == '\n')
    return end_literal(scanner, lexer, valid, LITERAL_BREAK);
  if (!recovering && valid[FUNCTION_END]) {
    lexer->mark_end(lexer);
    scanner->after_function =
      scanner->shadows && shadow_follows(scanner, lexer);
    if (!scanner->after_function) scanner->shadows = 0;
    return emit(lexer, valid, FUNCTION_END);
  }
  if (!recovering && valid[ELSE_MARK]) {
    lexer->mark_end(lexer);
    return emit(lexer, valid, else_follows(lexer) ? ELSE_MARK : IF_END);
  }
  if (scanner->literal == NONE) {
    while (ascii_in(lexer->lookahead, " \t\r")) lexer->advance(lexer, true);
  }
  lexer->mark_end(lexer);
  int32_t next = lexer->lookahead;
  if (lexer->eof(lexer))
    return !recovering &&
      emit(
        lexer,
        valid,
        valid[AFTER_DIRECTIVE] ? AFTER_DIRECTIVE : END_OF_INPUT
      );
  if (!next || next == '\n') return false;
  if (recovering && scanner->literal == NONE)
    return recovery_source(scanner, lexer, valid);
  if (recovering && scanner->literal == REGEXP)
    return recovery_regexp(scanner, lexer, valid);
  if (scanner->escape.open && next != '\\')
    return escape_fragment(scanner, lexer, valid);
  switch (scanner->literal) {
    case NONE:
      return layout_token(scanner, lexer, valid);
    case REGEXP:
      return next == '\\' ? backslash(scanner, lexer, valid)
                          : regexp_source(scanner, lexer, valid);
    default:
      return quoted_token(scanner, lexer, valid);
  }
}

enum { FLAG_COUNT = 20 };

typedef struct {
  bool *flag[FLAG_COUNT];
} Flags;

static Flags flags(Scanner *scanner) {
  Regexp *regexp = &scanner->regexp;
  return (Flags){{
    &scanner->non_awk,
    &scanner->qualified_awk,
    &scanner->after_function,
    &scanner->typed_slash,
    &scanner->field_postfix,
    &scanner->escape.open,
    &scanner->escape.started,
    &regexp->unit_raw,
    &regexp->bare_replacement,
    &regexp->host_escaped,
    &regexp->host_first,
    &regexp->host_negated,
    &regexp->host_pending,
    &regexp->bracket,
    &regexp->bracket_first,
    &regexp->bracket_negated,
    &regexp->after_class,
    &regexp->range_pending,
    &regexp->after_quantifier,
    &regexp->interval,
  }};
}

static unsigned put(char *buffer, unsigned length, uint32_t value) {
  do {
    unsigned char byte = value & 0x7f;
    value >>= 7;
    buffer[length++] = (char)(value ? byte | 0x80 : byte);
  } while (value);
  return length;
}

static uint32_t get(const char *buffer, unsigned length, unsigned *position) {
  uint32_t value = 0;
  for (unsigned shift = 0; *position < length && shift < 32; shift += 7) {
    unsigned char byte = (unsigned char)buffer[(*position)++];
    value |= (uint32_t)(byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
  }
  return value;
}

static unsigned put_signed(char *buffer, unsigned length, int32_t value) {
  uint32_t bits = (uint32_t)value << 1;
  return put(buffer, length, value < 0 ? ~bits : bits);
}

static int32_t
get_signed(const char *buffer, unsigned length, unsigned *position) {
  uint32_t bits = get(buffer, length, position);
  return bits & 1 ? -(int32_t)(bits >> 1) - 1 : (int32_t)(bits >> 1);
}

void *tree_sitter_awk_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_awk_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned
tree_sitter_awk_external_scanner_serialize(void *payload, char *buffer) {
  if (!payload) return 0;
  Scanner *scanner = payload;
  Regexp *regexp = &scanner->regexp;
  Flags list = flags(scanner);
  uint32_t bits = (uint32_t)scanner->literal;
  for (unsigned i = 0; i < FLAG_COUNT; ++i)
    if (*list.flag[i]) bits |= UINT32_C(1) << (i + 2);
  bits |= scanner->number << (FLAG_COUNT + 2);
  unsigned length = put(buffer, 0, bits);
  length = put(buffer, length, scanner->shadows);
  if (scanner->number & HAS_SUFFIX)
    length = put(buffer, length, scanner->number_suffix_length);
  if (scanner->escape.open) {
    length = put(buffer, length, scanner->escape.left);
    length = put(buffer, length, scanner->escape.introducer);
  }
  if (scanner->literal == REGEXP) {
    length = put(buffer, length, regexp->unit_left);
    if (regexp->unit_left) length = put(buffer, length, regexp->paired_width);
    length = put_signed(buffer, length, regexp->host_depth);
    length = put(buffer, length, regexp->group_depth);
    length = put(buffer, length, regexp->form);
    length = put(buffer, length, regexp->form_phase);
  }
  return length;
}

void tree_sitter_awk_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  if (!payload) return;
  Scanner *scanner = payload;
  Regexp *regexp = &scanner->regexp;
  memset(scanner, 0, sizeof(*scanner));
  if (!length) return;
  unsigned position = 0;
  uint32_t bits = get(buffer, length, &position);
  scanner->number = bits >> (FLAG_COUNT + 2);
  scanner->literal = (enum Literal)(bits & 3);
  Flags list = flags(scanner);
  for (unsigned i = 0; i < FLAG_COUNT; ++i) *list.flag[i] = bits >> (i + 2) & 1;
  scanner->shadows = get(buffer, length, &position);
  if (scanner->number & HAS_SUFFIX)
    scanner->number_suffix_length = get(buffer, length, &position);
  if (scanner->escape.open) {
    scanner->escape.left = get(buffer, length, &position);
    scanner->escape.introducer = get(buffer, length, &position);
  }
  if (scanner->literal == REGEXP) {
    regexp->unit_left = get(buffer, length, &position);
    if (regexp->unit_left)
      regexp->paired_width = (unsigned char)get(buffer, length, &position);
    regexp->host_depth = get_signed(buffer, length, &position);
    regexp->group_depth = get(buffer, length, &position);
    regexp->form = (unsigned char)get(buffer, length, &position);
    regexp->form_phase = (enum FormPhase)get(buffer, length, &position);
  }
}

bool tree_sitter_awk_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  if (!payload) return false;
  Scanner next = *(Scanner *)payload;
  if (!scan(&next, lexer, valid)) return false;
  *(Scanner *)payload = next;
  return true;
}
