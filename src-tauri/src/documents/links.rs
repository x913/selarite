use std::{
    ops::Range,
    path::{Path, PathBuf},
};

use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, CONTROLS};
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};

const UNSAFE_PATH: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'#')
    .add(b'%')
    .add(b'?')
    .add(b'(')
    .add(b')')
    .add(b'<')
    .add(b'>')
    .add(b'\\')
    .add(b'&')
    .add(b'"')
    .add(b'\'');

fn resolve(parent: &Path, href: &str) -> Option<PathBuf> {
    let mut path = parent.to_owned();
    for part in href.split('/') {
        let part = percent_decode_str(part).decode_utf8().ok()?;
        match part.as_ref() {
            "." | "" => {}
            ".." => {
                if !path.pop() {
                    return None;
                }
            }
            name if !name.contains(['/', '\\', '\0']) => path.push(name),
            _ => return None,
        }
    }
    Some(path)
}

fn relative_url(parent: &Path, target: &Path) -> Option<String> {
    let common = parent
        .iter()
        .zip(target.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec!["..".to_string(); parent.iter().count() - common];
    for part in target.iter().skip(common) {
        parts.push(utf8_percent_encode(part.to_str()?, UNSAFE_PATH).to_string());
    }
    Some(if parts.is_empty() {
        ".".to_string()
    } else {
        parts.join("/")
    })
}

fn rebase(href: &str, document: &Path, source: &Path, target: &Path) -> Option<String> {
    let end = href.find(['#', '?']).unwrap_or(href.len());
    let path = &href[..end];
    if path.is_empty() || path.starts_with('/') || path.split('/').next()?.contains(':') {
        return None;
    }
    let before = document.parent()?;
    let after = if document == source {
        target.parent()?
    } else {
        before
    };
    let resolved = resolve(before, path)?;
    let destination = if resolved == source {
        target
    } else {
        &resolved
    };
    if resolve(after, path).as_deref() == Some(destination) {
        return None;
    }
    let mut result = relative_url(after, destination)?;
    if path.ends_with('/') {
        result.push('/');
    }
    result.push_str(&href[end..]);
    Some(result)
}

// CommonMark supplies the semantic URL and the source range of the entire
// construct. Locate the raw destination inside it so labels, titles and
// surrounding whitespace remain byte-for-byte intact.
fn destination_range(text: &str, start: usize, limit: usize) -> Option<Range<usize>> {
    let rest = text.get(start..limit)?;
    let rest = rest.trim_start_matches([' ', '\t', '\n', '\r']);
    let offset = limit - rest.len();
    let angle = rest.starts_with('<');
    let start = offset + usize::from(angle);
    let mut depth = 0;
    let mut escaped = false;
    for (i, ch) in text[start..limit].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if angle {
            if ch == '>' {
                return Some(start..start + i);
            }
        } else {
            match ch {
                '(' => depth += 1,
                ')' if depth > 0 => depth -= 1,
                ')' | ' ' | '\t' | '\r' | '\n' => return Some(start..start + i),
                _ => {}
            }
        }
    }
    (!angle).then_some(start..limit)
}

pub(super) fn rewrite(text: &str, document: &Path, source: &Path, target: &Path) -> String {
    let mut options = Options::empty();
    options.insert(
        Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
            | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS
            | Options::ENABLE_TABLES
            | Options::ENABLE_STRIKETHROUGH,
    );
    let parser = Parser::new_ext(text, options);
    let mut edits = Vec::new();
    for (_, definition) in parser.reference_definitions().iter() {
        let Some(updated) = rebase(&definition.dest, document, source, target) else {
            continue;
        };
        let fragment = &text[definition.span.clone()];
        let delimiter = fragment.match_indices("]:").find(|(i, _)| {
            fragment.as_bytes()[..*i]
                .iter()
                .rev()
                .take_while(|c| **c == b'\\')
                .count()
                % 2
                == 0
        });
        if let Some((i, _)) = delimiter {
            if let Some(range) =
                destination_range(text, definition.span.start + i + 2, definition.span.end)
            {
                edits.push((range, updated));
            }
        }
    }
    let mut links = Vec::new();
    for (event, range) in parser.into_offset_iter() {
        match event {
            Event::Start(
                Tag::Link {
                    link_type,
                    dest_url,
                    ..
                }
                | Tag::Image {
                    link_type,
                    dest_url,
                    ..
                },
            ) => {
                links.push((link_type, dest_url, range.start));
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                let Some((kind, url, label_end)) = links.pop() else {
                    continue;
                };
                if let Some((_, _, last)) = links.last_mut() {
                    *last = range.end;
                }
                if kind != LinkType::Inline {
                    continue;
                }
                let Some(updated) = rebase(&url, document, source, target) else {
                    continue;
                };
                if let Some(i) = text[label_end..range.end].find("](") {
                    if let Some(dest) = destination_range(text, label_end + i + 2, range.end) {
                        edits.push((dest, updated));
                    }
                }
            }
            _ => {
                if let Some((_, _, label_end)) = links.last_mut() {
                    *label_end = range.end;
                }
            }
        }
    }
    edits.sort_by_key(|(range, _)| range.start);
    let mut result = text.to_string();
    for (range, replacement) in edits.into_iter().rev() {
        result.replace_range(range, &replacement);
    }
    result
}
