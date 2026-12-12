const VOID_HTML_TAGS = new Set([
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

/**
 * @param {string} text
 * @param {number} index
 * @returns {boolean}
 */
function isEscapedAt(text, index) {
  let backslashCount = 0;
  let cursor = index - 1;

  while (cursor >= 0 && text[cursor] === "\\") {
    backslashCount += 1;
    cursor -= 1;
  }

  return backslashCount % 2 === 1;
}

/**
 * @param {string} source
 * @param {number} openTickIndex
 * @returns {number}
 */
function scanTemplateLiteral(source, openTickIndex) {
  let cursor = openTickIndex + 1;

  while (cursor < source.length) {
    const char = source[cursor];

    if (char === "\\") {
      cursor += 2;
      continue;
    }

    if (char === "`") {
      return cursor + 1;
    }

    if (char === "$" && source[cursor + 1] === "{") {
      cursor = scanJsxExpression(source, cursor + 1);

      if (cursor === -1) {
        return -1;
      }

      continue;
    }

    cursor += 1;
  }

  return -1;
}

/**
 * @param {string} source
 * @param {number} openBraceIndex
 * @returns {number}
 */
function scanJsxExpression(source, openBraceIndex) {
  let braceDepth = 1;
  let cursor = openBraceIndex + 1;

  while (cursor < source.length) {
    const char = source[cursor];

    if (char === '"' || char === "'") {
      const quote = char;
      let closed = false;
      cursor += 1;

      while (cursor < source.length) {
        if (source[cursor] === "\\") {
          cursor += 2;
          continue;
        }

        if (source[cursor] === quote) {
          cursor += 1;
          closed = true;
          break;
        }

        cursor += 1;
      }

      if (!closed) {
        return -1;
      }

      continue;
    }

    if (char === "`") {
      cursor = scanTemplateLiteral(source, cursor);

      if (cursor === -1) {
        return -1;
      }

      continue;
    }

    if (char === "/" && source[cursor + 1] === "/") {
      cursor += 2;

      while (cursor < source.length && source[cursor] !== "\n") {
        cursor += 1;
      }

      continue;
    }

    if (char === "/" && source[cursor + 1] === "*") {
      const commentEnd = source.indexOf("*/", cursor + 2);

      if (commentEnd === -1) {
        return -1;
      }

      cursor = commentEnd + 2;
      continue;
    }

    if (char === "{") {
      braceDepth += 1;
      cursor += 1;
      continue;
    }

    if (char === "}") {
      braceDepth -= 1;
      cursor += 1;

      if (braceDepth === 0) {
        return cursor;
      }

      continue;
    }

    cursor += 1;
  }

  return -1;
}

/**
 * @param {string} source
 * @param {number} startIndex
 * @returns {{ endIndex: number; replacement: string } | null}
 */
function scanVoidHtmlTag(source, startIndex) {
  if (source[startIndex] !== "<") {
    return null;
  }

  let cursor = startIndex + 1;

  while (cursor < source.length && /[A-Za-z]/.test(source[cursor])) {
    cursor += 1;
  }

  const tagName = source.slice(startIndex + 1, cursor).toLowerCase();

  if (!tagName || !VOID_HTML_TAGS.has(tagName)) {
    return null;
  }

  const boundary = source[cursor];
  const hasValidBoundary =
    boundary === ">" ||
    (boundary === "/" && source[cursor + 1] === ">") ||
    (boundary !== undefined && /\s/.test(boundary));

  if (!hasValidBoundary) {
    return null;
  }

  let attrQuote = "";

  while (cursor < source.length) {
    const char = source[cursor];

    if (attrQuote) {
      if (char === attrQuote) {
        attrQuote = "";
      }

      cursor += 1;
      continue;
    }

    if (char === '"' || char === "'") {
      attrQuote = char;
      cursor += 1;
      continue;
    }

    if (char === "{") {
      cursor = scanJsxExpression(source, cursor);

      if (cursor === -1) {
        return null;
      }

      continue;
    }

    if (char === "<") {
      return null;
    }

    if (char === ">") {
      const endIndex = cursor + 1;
      const rawTag = source.slice(startIndex, endIndex);

      if (rawTag.endsWith("/>")) {
        return { endIndex, replacement: rawTag };
      }

      const beforeClose = rawTag.slice(0, -1);
      const replacement = /\s$/.test(beforeClose)
        ? `${beforeClose}/>`
        : `${beforeClose} />`;

      return { endIndex, replacement };
    }

    cursor += 1;
  }

  return null;
}

/**
 * @param {string} text
 * @param {number} fromIndex
 * @param {number} fenceLength
 * @returns {number}
 */
function findClosingInlineCodeFence(text, fromIndex, fenceLength) {
  let cursor = fromIndex;

  while (cursor < text.length) {
    const tickIndex = text.indexOf("`", cursor);

    if (tickIndex === -1) {
      return -1;
    }

    let tickEnd = tickIndex;

    while (text[tickEnd] === "`") {
      tickEnd += 1;
    }

    if (tickEnd - tickIndex === fenceLength) {
      return tickEnd;
    }

    cursor = tickEnd;
  }

  return -1;
}

/**
 * @param {string} blockText
 * @returns {string}
 */
function normalizeProseBlock(blockText) {
  let output = "";
  let cursor = 0;

  while (cursor < blockText.length) {
    const char = blockText[cursor];

    if (char === "`" && !isEscapedAt(blockText, cursor)) {
      let fenceEnd = cursor;

      while (blockText[fenceEnd] === "`") {
        fenceEnd += 1;
      }

      const closingEnd = findClosingInlineCodeFence(
        blockText,
        fenceEnd,
        fenceEnd - cursor,
      );

      if (closingEnd !== -1) {
        output += blockText.slice(cursor, closingEnd);
        cursor = closingEnd;
        continue;
      }

      output += blockText.slice(cursor, fenceEnd);
      cursor = fenceEnd;
      continue;
    }

    if (char === "<" && !isEscapedAt(blockText, cursor)) {
      const match = scanVoidHtmlTag(blockText, cursor);

      if (match) {
        output += match.replacement;
        cursor = match.endIndex;
        continue;
      }
    }

    output += char;
    cursor += 1;
  }

  return output;
}

/**
 * @param {string} source
 * @returns {string}
 */
export function normalizeMdxVoidHtml(source) {
  const entries = [];
  let lineStart = 0;

  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") {
      const hasCarriageReturn = index > lineStart && source[index - 1] === "\r";
      const lineEnd = hasCarriageReturn ? index - 1 : index;
      entries.push({
        line: source.slice(lineStart, lineEnd),
        eol: hasCarriageReturn ? "\r\n" : "\n",
      });
      lineStart = index + 1;
    }
  }

  entries.push({
    line: source.slice(lineStart),
    eol: "",
  });

  let output = "";
  let proseBuffer = "";
  let inFrontmatter = false;
  let frontmatterResolved = false;
  let fencedCodeMarker = "";

  const flushProseBuffer = () => {
    if (!proseBuffer) {
      return;
    }

    output += normalizeProseBlock(proseBuffer);
    proseBuffer = "";
  };

  for (let index = 0; index < entries.length; index += 1) {
    const { line, eol } = entries[index];
    const rawLine = line + eol;
    const trimmedLine = line.trim();

    if (!frontmatterResolved && index === 0 && trimmedLine === "---") {
      inFrontmatter = true;
      output += rawLine;
      continue;
    }

    if (inFrontmatter) {
      output += rawLine;

      if (trimmedLine === "---") {
        inFrontmatter = false;
        frontmatterResolved = true;
      }

      continue;
    }

    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);

    if (fencedCodeMarker) {
      output += rawLine;

      if (
        fenceMatch &&
        fenceMatch[2][0] === fencedCodeMarker[0] &&
        fenceMatch[2].length >= fencedCodeMarker.length &&
        fenceMatch[3].trim() === ""
      ) {
        // A closing fence cannot carry an info string (CommonMark), so a
        // line like ```js inside an open block is content, not a closer.
        fencedCodeMarker = "";
      }

      continue;
    }

    if (
      fenceMatch &&
      (fenceMatch[2][0] === "~" || !fenceMatch[3].includes("`"))
    ) {
      flushProseBuffer();
      fencedCodeMarker = fenceMatch[2];
      output += rawLine;
      continue;
    }

    if (trimmedLine === "") {
      flushProseBuffer();
      output += rawLine;
      continue;
    }

    proseBuffer += rawLine;
  }

  flushProseBuffer();

  return output;
}

/** @returns {import("vite").Plugin} */
export function mdxVoidHtmlPlugin() {
  return /** @type {import("vite").Plugin} */ ({
    name: "mdx-void-html-plugin",
    enforce: "pre",
    transform(code, id) {
      const filename = id.split("?", 1)[0];

      if (!filename || !/\.mdx$/i.test(filename)) {
        return null;
      }

      const normalizedCode = normalizeMdxVoidHtml(code);

      if (normalizedCode === code) {
        return null;
      }

      return {
        code: normalizedCode,
        map: null,
      };
    },
  });
}
