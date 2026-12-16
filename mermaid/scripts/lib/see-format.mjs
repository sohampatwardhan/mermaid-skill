// Formatting of see's FAIL lines, kept apart from the CLI so it can be unit-tested.

// Rewrites explicit "line N" references (also "on line N", "at line N", "line N, column M") by
// `offset`; every other number is left alone.
export const shiftLineRefs = (text, offset) =>
  offset === 0 ? text : text.replace(/\bline (\d+)/gi, (m, n) => `${m.slice(0, -n.length)}${Number(n) + offset}`);

// Pads `^` under the error column, spanning to the end of the token; one `^` when unknown.
export function caret(excerpt, column) {
  if (!column) return "  ^";
  const token = /^[^\s,;:)\]}]+/.exec(excerpt.slice(column - 1))?.[0].length || 1;
  return `  ${" ".repeat(column - 1)}${"^".repeat(token)}`;
}

// The v13 and v12 parts of a FAIL line. `offset` maps diagram lines to file lines (startLine - 1 for
// Markdown, 0 otherwise). Returns { at, v13Part, v12Part, detail }: `at` is the reported line in file
// terms (or null), detail the excerpt and caret lines that follow.
export function failParts({ r, v12, offset = 0, pngError = null }) {
  const v12Part = !v12
    ? null
    : v12.ok
      ? "v12 ok"
      : v12.line === null
        ? `v12 ${shiftLineRefs(v12.message, offset)}`
        : `v12 line ${v12.line + offset}: ${shiftLineRefs(v12.message, offset)}`;
  let at = null;
  let v13Part;
  const detail = [];
  if (r.ok) {
    v13Part = pngError ? `png ${pngError}` : "v13 ok";
    if (v12 && !v12.ok && v12.line !== null) at = v12.line + offset;
  } else {
    const { line, column, message, excerpt } = r.error;
    const text = shiftLineRefs(message, offset);
    if (excerpt === null) v13Part = `v13 ${text}`;
    else {
      at = line + offset;
      v13Part = `v13 ${column ? `${at}:${column}` : at} ${text}`;
      detail.push(`  ${excerpt}`, caret(excerpt, column));
    }
  }
  return { at, v13Part, v12Part, detail };
}
