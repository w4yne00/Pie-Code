import assert from "node:assert/strict";

function callsPypdfConstructor(code, name) {
  if (new RegExp(`\\bpypdf\\.${name}\\s*\\(`).test(code)) return true;
  const imports = [...code.matchAll(/^from pypdf import ([^\r\n#]+)/gm)]
    .flatMap(([, names]) => names.split(",").map((entry) => entry.trim()));
  return imports.includes(name) && new RegExp(`(?<![\\w.])${name}\\s*\\(`).test(code);
}

export function verifyPdfSkillRecipes(content) {
  // Check the loaded examples; only the fixture's reviewed Python runs in Bash.
  const examples = Array.from(content.matchAll(/^```python[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm),
    ([, code]) => code.replace(/^[ \t]*#.*$/gm, ""));
  const readers = examples.filter((code) => callsPypdfConstructor(code, "PdfReader"));
  assert.ok(readers.some((code) => /\.extract_text\s*\(/.test(code)), "PDF Skill is missing its pypdf text extraction recipe.");
  assert.ok(readers.some((code) => callsPypdfConstructor(code, "PdfWriter") &&
    /\.add_page\s*\(/.test(code) && /\.write\s*\(/.test(code)),
  "PDF Skill is missing its pypdf ordered merge recipe.");
}
