//! One pass for the whole-file tag, optional snapshot and requested Read window.
use super::store::{Evidence, Version};
use super::{section_header, store::MAX_SINGLE_FILE_BYTES, tag, HashlineContext, ReadWindow};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Read};

const BLOCK: usize = 64 * 1024;

pub struct Anchor {
    pub tag: String,
    pub total: usize,
    version: Version<String>,
}

impl Anchor {
    pub fn record(
        &self,
        ctx: &HashlineContext<'_>,
        path: &str,
        seen: std::collections::BTreeSet<u32>,
    ) {
        ctx.store.record_text(
            ctx.session_id,
            path,
            match &self.version {
                Version::Text(text) => Version::Text(text),
                Version::Large(digest) => Version::Large(*digest),
            },
            &self.tag,
            Evidence::Displayed(Some(seen)),
        );
    }
}

pub struct Window {
    offset: usize,
    limit: usize,
    remaining: usize,
    prefix: String,
    result: ReadWindow,
}

impl Window {
    pub fn new(display: &str, offset: usize, limit: usize) -> Self {
        Self {
            offset,
            limit,
            remaining: super::super::BUDGET_SEARCH
                .max_bytes
                .saturating_sub(section_header(display, "0000").len() + 1),
            prefix: String::new(),
            result: ReadWindow::default(),
        }
    }

    fn push(&mut self, number: usize, part: &str, end: bool) {
        use super::super::MAX_LINE_CHARS;
        let out = &mut self.result;
        if number <= self.offset || out.budget_capped || out.line_count == self.limit {
            return;
        }
        // One extra scalar distinguishes an exact fit from a clipped line.
        let room = (4 * (MAX_LINE_CHARS + 1)).saturating_sub(self.prefix.len());
        let mut take = room.min(part.len());
        while !part.is_char_boundary(take) {
            take -= 1;
        }
        self.prefix.push_str(&part[..take]);
        if !end {
            return;
        }
        let cut = self.prefix.char_indices().nth(MAX_LINE_CHARS);
        if let Some((at, _)) = cut {
            self.prefix.truncate(at);
        }
        let rendered = format!("{number}:{}", self.prefix);
        self.prefix.clear();
        let size = rendered.len() + usize::from(out.line_count > 0);
        if size > self.remaining {
            out.budget_capped = true;
            return;
        }
        self.remaining -= size;
        if cut.is_some() {
            out.clipped_lines += 1;
        } else if let Ok(n) = u32::try_from(number) {
            out.seen_lines.insert(n);
        }
        if out.line_count > 0 {
            out.content.push('\n');
        }
        out.content.push_str(&rendered);
        out.line_count += 1;
    }

    pub fn finish(mut self, display: &str, anchor: &Anchor) -> ReadWindow {
        let out = &mut self.result;
        out.has_more = self.offset.saturating_add(out.line_count) < anchor.total;
        out.content = format!("{}\n{}", section_header(display, &anchor.tag), out.content);
        self.result
    }
}

/// None means binary. Saved selections use the same scanner on verified bytes.
pub fn scan(reader: impl Read, mut window: Option<&mut Window>) -> io::Result<Option<Anchor>> {
    scan_lines(reader, |number, part, end| {
        if let Some(w) = window.as_mut() {
            w.push(number, part, end);
        }
    })
}

// Collection and tagging are separate reads. Compare each displayed line
// against the same normalized stream that produces the tag and version.
// A mismatch stays rejected across blocks, even if a later suffix matches.
pub(super) fn scan_grep(
    reader: impl Read,
    displayed: &BTreeMap<usize, String>,
) -> io::Result<Option<(Anchor, BTreeSet<u32>)>> {
    let mut seen = BTreeSet::new();
    // Both streams are ordered. Advance only at the end of a candidate line.
    let mut candidates = displayed.range(1..);
    let mut next = candidates.next();
    let mut offset = Some(0usize);
    let anchor = scan_lines(reader, |number, part, end| {
        let Some((&target, expected)) = next else {
            return;
        };
        if number != target {
            return;
        }
        offset = offset.and_then(|start| {
            expected
                .get(start..)?
                .starts_with(part)
                .then_some(start + part.len())
        });
        if end {
            if offset == Some(expected.len()) {
                if let Ok(n) = u32::try_from(number) {
                    seen.insert(n);
                }
            }
            next = candidates.next();
            offset = Some(0);
        }
    })?;
    Ok(anchor.map(|anchor| (anchor, seen)))
}

fn scan_lines(
    mut reader: impl Read,
    mut visit: impl FnMut(usize, &str, bool),
) -> io::Result<Option<Anchor>> {
    let mut raw = Vec::with_capacity(BLOCK + 4);
    let mut first = true;
    let mut utf16 = None;
    let mut previous_cr = false;
    let mut hash = tag::LineHash::default();
    let mut text = String::new();
    let mut large_digest: Option<Sha256> = None;
    let mut total = 0;
    let mut partial = false;
    loop {
        let read = reader.by_ref().take(BLOCK as u64).read_to_end(&mut raw)?;
        let eof = read < BLOCK;
        if first {
            first = false;
            if raw.starts_with(tag::UTF16LE_BOM) || raw.starts_with(tag::UTF16BE_BOM) {
                utf16 = Some(raw.starts_with(tag::UTF16LE_BOM));
                raw.drain(..2);
            } else if tag::looks_binary_bytes(&raw) {
                return Ok(None);
            } else if raw.starts_with(tag::UTF8_BOM) {
                raw.drain(..3);
            }
        }

        let Some(decoded) = decode_block(&mut raw, utf16, eof) else {
            return Ok(None);
        };
        let chunk = if previous_cr {
            decoded.strip_prefix('\n').unwrap_or(&decoded)
        } else {
            &decoded
        };
        previous_cr = decoded.ends_with('\r');
        let chunk = tag::to_lf(chunk);
        if let Some(digest) = &mut large_digest {
            digest.update(chunk.as_bytes());
        } else if text.len() + chunk.len() <= MAX_SINGLE_FILE_BYTES {
            text.push_str(&chunk);
        } else {
            let mut digest = Sha256::new();
            digest.update(std::mem::take(&mut text).as_bytes());
            digest.update(chunk.as_bytes());
            large_digest = Some(digest);
        }
        for segment in chunk.split_inclusive('\n') {
            let newline = segment.ends_with('\n');
            let part = segment.strip_suffix('\n').unwrap_or(segment);
            hash.push(part);
            visit(total + 1, part, newline);
            partial = !newline;
            if newline {
                hash.newline();
                total += 1;
            }
        }
        if eof {
            break;
        }
    }
    if partial {
        total += 1;
        visit(total, "", true);
    }
    Ok(Some(Anchor {
        tag: hash.finish(),
        total,
        version: match large_digest {
            None => Version::Text(text),
            Some(digest) => Version::Large(digest.finalize().into()),
        },
    }))
}

// Carry a split UTF-8 sequence or UTF-16 surrogate into the next block.
fn decode_block(raw: &mut Vec<u8>, utf16: Option<bool>, eof: bool) -> Option<String> {
    let mut end = raw.len();
    let decoded = if let Some(little) = utf16 {
        let unit = |pair: &[u8]| {
            let bytes = [pair[0], pair[1]];
            if little {
                u16::from_le_bytes(bytes)
            } else {
                u16::from_be_bytes(bytes)
            }
        };
        if !end.is_multiple_of(2) {
            return None;
        }
        if !eof && (0xd800..=0xdbff).contains(&unit(&raw[end - 2..])) {
            end -= 2;
        }
        let mut decoded = String::new();
        for scalar in char::decode_utf16(raw[..end].chunks_exact(2).map(unit)) {
            match scalar {
                Ok(c) if c != '\0' => decoded.push(c),
                _ => return None,
            }
        }
        decoded
    } else {
        // Defer only an incomplete final sequence. Invalid bytes elsewhere
        // use the same replacement semantics as normalize_file.
        if !eof {
            let start = end.saturating_sub(3);
            for i in start..end {
                if raw[i] >= 0xc2
                    && std::str::from_utf8(&raw[i..])
                        .is_err_and(|e| e.error_len().is_none() && e.valid_up_to() == 0)
                {
                    end = i;
                    break;
                }
            }
        }
        String::from_utf8_lossy(&raw[..end]).into_owned()
    };
    raw.drain(..end);
    Some(decoded)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn grep_checks_exact_lines_across_blocks_without_retaining_replacements() {
        let prefix = "x".repeat(BLOCK - 4);
        let displayed = BTreeMap::from([
            (2, "ab界cd".to_string()),
            (3, "tail".to_string()),
            (4, String::new()),
        ]);
        for (line, expected) in [
            ("ab界cd".to_string(), vec![2, 3]),
            ("aa界cd".to_string(), vec![3]),
            ("ab界cd ".to_string(), vec![3]),
            ("ab界".to_string(), vec![3]),
            ("ab界cd".repeat(MAX_SINGLE_FILE_BYTES / 4), vec![3]),
        ] {
            let body = format!("{prefix}\n{line}\r\ntail");
            let (anchor, seen) = scan_grep(body.as_bytes(), &displayed).unwrap().unwrap();
            assert_eq!(seen.into_iter().collect::<Vec<_>>(), expected);
            if body.len() > MAX_SINGLE_FILE_BYTES {
                assert!(matches!(anchor.version, Version::Large(_)));
            }
        }
    }

    #[test]
    fn block_edges_preserve_text_hash_and_provenance() {
        for input in [
            format!("{}\r\nend", "x".repeat(BLOCK - 1)).into_bytes(),
            format!("{}界 \t\rnext\n", "y".repeat(BLOCK - 1)).into_bytes(),
            format!("z{}a{}\nlast", " ".repeat(BLOCK), "\t".repeat(BLOCK)).into_bytes(),
            tag::encode_bytes(
                &format!("{}😀\nend", "a".repeat(BLOCK / 2 - 2)),
                tag::LineEnding::Lf,
                false,
                Some(true),
            ),
            [tag::UTF8_BOM, b"abc\r\n\xff\n\n"].concat(),
            Vec::new(),
        ] {
            let expected = tag::normalize_file(&input).text;
            let trimmed = expected
                .split('\n')
                .map(|line| line.trim_end_matches([' ', '\t']))
                .collect::<Vec<_>>()
                .join("\n");
            let digest = Sha256::digest(trimmed.as_bytes());
            let mut page = Window::new("file", 0, 5);
            let anchor = scan(input.as_slice(), Some(&mut page)).unwrap().unwrap();
            assert!(matches!(&anchor.version, Version::Text(text) if text == &expected));
            assert_eq!(anchor.tag, hex::encode_upper(&digest[30..]));
            assert_eq!(anchor.total, expected.lines().count());
            let window = page.finish("file", &anchor);
            assert_eq!(window.line_count, anchor.total);
            assert_eq!(
                window.seen_lines.contains(&1),
                !expected.is_empty() && input.len() < BLOCK
            );
        }
    }

    #[test]
    fn huge_single_line_does_not_retain_a_snapshot_or_grant_edit_access() {
        let input = format!("{}\ntail", "x".repeat(MAX_SINGLE_FILE_BYTES + 1));
        let mut page = Window::new("file", 0, 2);
        let anchor = scan(input.as_bytes(), Some(&mut page)).unwrap().unwrap();
        let expected: [u8; 32] = Sha256::digest(input.as_bytes()).into();
        assert!(matches!(anchor.version, Version::Large(digest) if digest == expected));
        let window = page.finish("file", &anchor);
        assert_eq!(window.clipped_lines, 1);
        assert_eq!(window.seen_lines.into_iter().collect::<Vec<_>>(), vec![2]);
        assert!(window.content.ends_with("\n2:tail"));
    }

    #[test]
    fn malformed_utf16_is_binary_even_after_the_window() {
        let mut bytes = tag::UTF16BE_BOM.to_vec();
        bytes.extend([0, b'a'].repeat(BLOCK));
        bytes.extend([0xd8, 0]);
        assert!(scan(bytes.as_slice(), None).unwrap().is_none());
    }
}
