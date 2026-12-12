const FRONTMATTER_PATTERN = /^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/u;

const CODE_FENCE_OR_INLINE_SPAN_PATTERN =
  /^[ \t]{0,3}(?:(`{3,})[^\r\n`]*\r?\n[\s\S]*?(?:^[ \t]{0,3}\1`*[ \t]*(?=\r?\n|$)|(?![\s\S]))|(~{3,})[^\r\n]*\r?\n[\s\S]*?(?:^[ \t]{0,3}\2~*[ \t]*(?=\r?\n|$)|(?![\s\S])))|(`+)(?!`)(?:(?!\r?\n[ \t]*\r?\n)[\s\S])*?[^`]\3(?!`)/gm;

const MATH_SYNTAX_PATTERN =
  /\$\$|\\\[|\\\(|\\begin\{|(?:^|[^$\\])(?:\\\\)*\$(?:\\.|[^$\r\n\\])+\$(?!\$)/m;

export function stripNonMathContent(source: string) {
  return source
    .replace(FRONTMATTER_PATTERN, "\n")
    .replace(
      CODE_FENCE_OR_INLINE_SPAN_PATTERN,
      (_match, backtickFence, tildeFence) =>
        backtickFence || tildeFence ? "\n" : " ",
    );
}

export function hasMathSyntax(source: string) {
  return MATH_SYNTAX_PATTERN.test(stripNonMathContent(source));
}
