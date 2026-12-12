import assert from "node:assert/strict";
import test from "node:test";
import {
  mdxVoidHtmlPlugin,
  normalizeMdxVoidHtml,
} from "../src/utils/mdx-void-html.js";

test("normalizes bare HTML void tags into self-closing tags", () => {
  const input = [
    "Line one<br>Line two",
    "<hr>",
    '<img src="/a.png" alt="x">',
    '<meta name="viewport" content="width > 320">',
    "<colgroup><col></colgroup>",
  ].join("\n");

  const expected = [
    "Line one<br />Line two",
    "<hr />",
    '<img src="/a.png" alt="x" />',
    '<meta name="viewport" content="width > 320" />',
    "<colgroup><col /></colgroup>",
  ].join("\n");

  assert.equal(normalizeMdxVoidHtml(input), expected);
});

test("keeps already self-closed void tags unchanged", () => {
  const input = [
    "<br />",
    "<br/>",
    '<img src="a" />',
    '<img src="a"/>',
    "<branch>not a void tag</branch>",
  ].join("\n");

  assert.equal(normalizeMdxVoidHtml(input), input);
});

test("preserves JSX arrow functions and comparison expressions in void tag attributes", () => {
  const selfClosedArrow = "<input onChange={(e) => setVal(e.target.value)} />";
  assert.equal(normalizeMdxVoidHtml(selfClosedArrow), selfClosedArrow);

  const unclosedArrow = "<input onChange={(e) => setVal(e.target.value)}>";
  assert.equal(
    normalizeMdxVoidHtml(unclosedArrow),
    "<input onChange={(e) => setVal(e.target.value)} />",
  );

  const nestedBlockArrow =
    "<input onChange={(e) => { if (e.target.value.length > 0) { setVal(e.target.value); } }}>";
  assert.equal(
    normalizeMdxVoidHtml(nestedBlockArrow),
    "<input onChange={(e) => { if (e.target.value.length > 0) { setVal(e.target.value); } }} />",
  );

  const selfClosedComparison = '<img src={a > b ? "big.png" : "small.png"} />';
  assert.equal(
    normalizeMdxVoidHtml(selfClosedComparison),
    selfClosedComparison,
  );

  const unclosedComparison = '<img src={a > b ? "big.png" : "small.png"}>';
  assert.equal(
    normalizeMdxVoidHtml(unclosedComparison),
    '<img src={a > b ? "big.png" : "small.png"} />',
  );

  const multilineInput = [
    "<input",
    '  type="text"',
    "  onChange={(e) => setVal(e.target.value)}",
    ">",
  ].join("\n");
  const multilineExpected = [
    "<input",
    '  type="text"',
    "  onChange={(e) => setVal(e.target.value)}",
    "/>",
  ].join("\n");
  assert.equal(normalizeMdxVoidHtml(multilineInput), multilineExpected);
});

test("handles escaped quotes and template literals inside JSX brace expressions", () => {
  const input = [
    `<input placeholder={"quote \\"}\\" > arrow =>"} defaultValue={'single \\'}\\' > test'}>`,
    "<img src={`/images/${width > 640 ? `hd-${size > 1 ? '2x' : '1x'}` : 'sd'}.png`}>",
  ].join("\n");

  const expected = [
    `<input placeholder={"quote \\"}\\" > arrow =>"} defaultValue={'single \\'}\\' > test'} />`,
    "<img src={`/images/${width > 640 ? `hd-${size > 1 ? '2x' : '1x'}` : 'sd'}.png`} />",
  ].join("\n");

  assert.equal(normalizeMdxVoidHtml(input), expected);
});

test("leaves void tags untouched in frontmatter, fenced code blocks, and single/multi-line inline code", () => {
  const input = [
    "---",
    'title: "Heading <br> in frontmatter"',
    'summary: "<img src=\\"cover.png\\">"',
    "---",
    "",
    'Inline `<br>` and ``<img src="a.png">`` stay literal, while <br> closes.',
    "",
    "Multi-line inline ``line1",
    "<br> line2`` followed by <hr>",
    "",
    "```<br>``` followed by <hr>",
    "",
    "```html",
    "<br>",
    "<input onChange={(e) => setVal(e.target.value)}>",
    "```js",
    "<hr>",
    "```",
    "",
    "~~~mdx",
    '<img src="/inside-tilde.png">',
    "~~~",
  ].join("\n");

  const expected = [
    "---",
    'title: "Heading <br> in frontmatter"',
    'summary: "<img src=\\"cover.png\\">"',
    "---",
    "",
    'Inline `<br>` and ``<img src="a.png">`` stay literal, while <br /> closes.',
    "",
    "Multi-line inline ``line1",
    "<br> line2`` followed by <hr />",
    "",
    "```<br>``` followed by <hr />",
    "",
    "```html",
    "<br>",
    "<input onChange={(e) => setVal(e.target.value)}>",
    "```js",
    "<hr>",
    "```",
    "",
    "~~~mdx",
    '<img src="/inside-tilde.png">',
    "~~~",
  ].join("\n");

  assert.equal(normalizeMdxVoidHtml(input), expected);
});

test("does not let an unclosed backtick in one paragraph disable normalization in later paragraphs", () => {
  const input = [
    "Paragraph with a lone ` backtick.",
    "",
    'Next paragraph still normalizes <br> and <img src="/ok.png">.',
  ].join("\n");

  const expected = [
    "Paragraph with a lone ` backtick.",
    "",
    'Next paragraph still normalizes <br /> and <img src="/ok.png" />.',
  ].join("\n");

  assert.equal(normalizeMdxVoidHtml(input), expected);
});

test("mdxVoidHtmlPlugin transforms only changed .mdx modules", () => {
  const plugin = mdxVoidHtmlPlugin();
  const transform =
    typeof plugin.transform === "function"
      ? plugin.transform
      : plugin.transform?.handler;

  assert.equal(typeof transform, "function");
  assert.equal(transform.call({}, "<br>", "/posts/demo.md"), null);
  assert.equal(
    transform.call(
      {},
      "<input onChange={(e) => setVal(e.target.value)} />",
      "/posts/demo.mdx",
    ),
    null,
  );
  assert.deepEqual(
    transform.call({}, "Hello<br>", "/posts/demo.mdx?astroPropagatedAssets"),
    {
      code: "Hello<br />",
      map: null,
    },
  );
});
