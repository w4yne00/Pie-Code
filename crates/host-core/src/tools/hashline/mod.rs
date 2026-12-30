//! Line-anchored Edit contract (ADR 0087).
//!
//! Tags, the session snapshot store, the op parser, and apply live here so
//! `tools::mod` can keep Read/Write/Grep/Edit as thin adapters.

mod apply;
mod parse;
mod scan;
mod store;
mod tag;

pub use apply::{apply_edit, canonical_key, encode_success, record_post_write, ToolError};
#[allow(unused_imports)]
pub use parse::{mv_dest, parse_ops};
pub use scan::{scan, Window};
pub use store::HashlineStore;
pub use tag::{
    looks_binary_bytes, normalize_file, section_header, split_lines, strip_write_markup,
    tag_of_lf_text, NormalizedFile,
};

use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::path::Path;

pub struct HashlineContext<'a> {
    pub session_id: &'a str,
    pub store: &'a HashlineStore,
}

#[derive(Default)]
pub struct ReadWindow {
    pub content: String,
    pub line_count: usize,
    pub clipped_lines: usize,
    pub budget_capped: bool,
    pub has_more: bool,
    pub seen_lines: BTreeSet<u32>,
}

pub fn record_write(
    ctx: Option<&HashlineContext<'_>>,
    canonical_path: &str,
    file: &NormalizedFile,
    tag: &str,
) {
    record_post_write(
        ctx.map(|c| c.store),
        ctx.map(|c| c.session_id),
        canonical_path,
        file,
        tag,
    );
}

pub fn record_grep_file(
    ctx: Option<&HashlineContext<'_>>,
    canonical_path: &Path,
    display_path: &str,
    matched_lines: Option<&[u64]>,
) -> Option<(String, String)> {
    let anchor = scan(std::fs::File::open(canonical_path).ok()?, None).ok()??;
    if let Some(ctx) = ctx {
        let seen = match matched_lines {
            Some(lines) => lines
                .iter()
                .filter_map(|n| u32::try_from(*n).ok())
                .collect(),
            None => BTreeSet::new(),
        };
        anchor.record(ctx, &canonical_key(canonical_path), seen);
    }
    Some((display_path.to_string(), anchor.tag))
}

pub fn attach_tags(mut out: Value, tags: Map<String, Value>) -> Value {
    if !tags.is_empty() {
        out["tags"] = json!(tags);
    }
    out
}

pub fn invalidate_path(ctx: Option<&HashlineContext<'_>>, canonical_path: &str) {
    if let Some(ctx) = ctx {
        ctx.store.invalidate_path(ctx.session_id, canonical_path);
    }
}
