use konomanoasa_tree_sitter_awk as grammar;
use tree_sitter::{Parser, Query, QueryCursor, StreamingIterator};

#[test]
fn parses_source_and_exposes_node_types_and_highlights() {
  let source = "/a/ { print $1 }\n";
  let language = grammar::LANGUAGE.into();
  let mut parser = Parser::new();
  parser.set_language(&language).unwrap();
  assert_eq!(language.name(), Some("awk"));
  let tree = parser.parse(source, None).unwrap();
  let root = tree.root_node();
  assert_eq!(root.kind(), "program");
  assert_eq!(root.byte_range(), 0..source.len());
  assert!(!root.has_error());
  assert!(grammar::NODE_TYPES.contains("\"program\""));
  let query = Query::new(&language, grammar::HIGHLIGHTS_QUERY).unwrap();
  let mut cursor = QueryCursor::new();
  let mut captures = cursor.captures(&query, root, source.as_bytes());
  let mut actual = Vec::new();
  while let Some((matched, index)) = captures.next() {
    let capture = matched.captures()[*index];
    if query.capture_names()[capture.index as usize] == "keyword" {
      actual.push(capture.node.utf8_text(source.as_bytes()).unwrap());
    }
  }
  assert_eq!(actual, ["print"]);
}

#[test]
fn resumed_lists_keep_fields_on_elements_after_reuse() {
  use std::ops::ControlFlow;
  use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
  };
  use tree_sitter::{InputEdit, ParseOptions, Point};

  let elements = ["x"; 25].join(",");
  for (prefix, suffix, owner, field) in [
    ("BEGIN{print ", "}", "output_arguments", "argument"),
    ("BEGIN{printf(", ")}", "output_arguments", "argument"),
    ("BEGIN{f(", ")}", "argument_list", "argument"),
    ("BEGIN{sprintf(", ")}", "argument_list", "argument"),
    ("BEGIN{a[", "]}", "subscript_list", "index"),
    ("BEGIN{(", ") in a}", "index_list", "index"),
  ] {
    let source = format!("{prefix}{elements}{suffix}");
    let bytes = source.as_bytes();
    let mut parser = Parser::new();
    parser.set_language(&grammar::LANGUAGE.into()).unwrap();
    let fresh = parser.parse(bytes, None).unwrap();

    let accepted = Arc::new(AtomicBool::new(false));
    let signal = Arc::clone(&accepted);
    parser.set_logger(Some(Box::new(move |_, message| {
      if message == "accept" {
        signal.store(true, Ordering::Relaxed);
      }
    })));
    let mut interrupt = |_: &tree_sitter::ParseState| {
      if accepted.load(Ordering::Relaxed) {
        ControlFlow::Break(())
      } else {
        ControlFlow::Continue(())
      }
    };
    let options = ParseOptions::new().progress_callback(&mut interrupt);
    assert!(
      parser
        .parse_with_options(
          &mut |offset, _| &bytes[offset..],
          None,
          Some(options)
        )
        .is_none(),
      "{source}"
    );
    parser.set_logger(None);
    let resumed = parser.parse(bytes, None).unwrap();

    let mut old = resumed.clone();
    let end = source.len();
    old.edit(&InputEdit {
      start_byte: end,
      old_end_byte: end,
      new_end_byte: end + 1,
      start_position: Point::new(0, end),
      old_end_position: Point::new(0, end),
      new_end_position: Point::new(1, 0),
    });
    let incremental = parser.parse(format!("{source}\n"), Some(&old)).unwrap();
    for (stage, tree) in [
      ("fresh", fresh),
      ("resumed", resumed),
      ("incremental", incremental),
    ] {
      let root = tree.root_node();
      assert!(!root.has_error(), "{source} {stage}");
      let mut list = root
        .descendant_for_byte_range(prefix.len(), prefix.len() + 1)
        .unwrap();
      while list.kind() != owner {
        list = list.parent().unwrap();
      }
      let mut cursor = list.walk();
      assert!(cursor.goto_first_child());
      let mut count = 0;
      let mut commas = 0;
      loop {
        let child = cursor.node();
        let expected = match child.kind() {
          "identifier" => {
            count += 1;
            Some(field)
          }
          "," => {
            commas += 1;
            None
          }
          "(" | ")" | "[" | "]" => None,
          kind => panic!("unexpected {kind} in {source}"),
        };
        assert_eq!(
          cursor.field_name(),
          expected,
          "{stage} {source} {}",
          child.start_byte()
        );
        if !cursor.goto_next_sibling() {
          break;
        }
      }
      assert_eq!((count, commas), (25, 24));
    }
  }
}
