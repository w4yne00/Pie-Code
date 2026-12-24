import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Options } from "react-markdown";
import type { Transformer } from "unified";

type RawTree = ReturnType<ReturnType<typeof rehypeRaw>>;
type RawElement = Extract<RawTree["children"][number], { type: "element" }>;

// Only explicitly rendered media elements and the code classes KaTeX needs
// extend the default schema. Raw HTML always passes through this sanitizer.
const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, "math-inline", "math-display"]],
    img: [...(defaultSchema.attributes?.img || []), "src", "alt", "title", "className"],
    audio: ["src", "controls", "preload", "className"],
    video: ["src", "controls", "preload", "className", "poster"],
    source: ["src", "type"],
  },
  tagNames: [
    ...(defaultSchema.tagNames || []),
    "audio",
    "video",
    "source",
  ],
};

const voidTagNames = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

// Standard raw-text and foreign markup also stays on the sanitizer path.
const markupTagNames = new Set([
  ...sanitizeSchema.tagNames,
  ...voidTagNames,
  "iframe", "math", "noembed", "noframes", "noscript", "plaintext",
  "script", "style", "svg", "template", "textarea", "title", "xmp",
]);

function restorePlaceholder(node: RawElement, source: string): void {
  const start = node.position?.start.offset;
  if (start === undefined || source[start] !== "<") return;
  const nameEnd = start + 1 + node.tagName.length;
  if (source.slice(start + 1, nameEnd).toLowerCase() !== node.tagName) return;
  const aliased = source[nameEnd] === "." || source[nameEnd] === "#";
  if (!aliased && markupTagNames.has(node.tagName)) return;
  const opener = /^<([^\s<>/]+)(\/?>)?/.exec(source.slice(start));
  if (!opener || (!aliased && !opener[2])) return;
  if (!aliased) {
    // Keep paired custom markup as a wrapper while retaining bare arguments.
    const end = node.position?.end.offset ?? 0;
    const close = end > nameEnd && source[end - 1] === ">" ? source.lastIndexOf("<", end - 1) : -1;
    if (close > start && source.slice(close + 1, end - 1).trimEnd().toLowerCase() === `/${node.tagName}`) return;
  }
  if (aliased) node.tagName = opener[1].toLowerCase();
  if (opener[2]) node.children.unshift({ type: "text", value: opener[0] });
}

/*
 * Issue #2936: a pseudo-XML reply such as `<input.json>` or `<video#file>` is
 * parsed by `rehype-raw` as a real element with the suffix turned into a
 * class or id. Restore such names and unpaired bare placeholders from their
 * source offsets. Move children of actual HTML void elements to siblings in
 * order. All resulting nodes still pass through the same sanitizer.
 */
function rehypeNormalizeRawElements(): Transformer<RawTree> {
  return (tree, file) => {
    const source = file.toString();
    const parents: (RawTree | RawElement)[] = [tree];
    while (parents.length) {
      const { children } = parents.pop()!;
      for (let index = 0; index < children.length; index++) {
        const node = children[index];
        if (node.type !== "element") continue;
        restorePlaceholder(node, source);
        if (!node.children.length) continue;
        if (voidTagNames.has(node.tagName)) {
          children.splice(index + 1, 0, ...node.children);
          node.children = [];
        } else {
          parents.push(node);
        }
      }
    }
  };
}

export const rehypePlugins = [
  rehypeRaw,
  rehypeNormalizeRawElements,
  [rehypeSanitize, sanitizeSchema],
  rehypeKatex,
] as NonNullable<Options["rehypePlugins"]>;
