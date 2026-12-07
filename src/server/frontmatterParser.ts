export interface ParsedSkill {
  name?: string;
  description?: string;
  body: string;
}

export const MAX_FRONTMATTER_CHARS = 32_768;

const DOUBLE_QUOTED_ESCAPES: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f',
  r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
  N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
};

function foldMultilineFlow(rawLines: string[], stripQuotes: 'single' | 'double' | 'plain'): string {
  if (rawLines.length === 1) return rawLines[0];
  let result = '';
  let blankCount = 0;
  let joinedFromEscapedNewline = false;

  for (let i = 0; i < rawLines.length; i++) {
    const isFirst = i === 0;
    const isLast = i === rawLines.length - 1;
    let piece = rawLines[i];
    let hasEscapedNewline = false;

    if (stripQuotes === 'double' && !isLast) {
      let trailingBackslashes = 0;
      for (let j = piece.length - 1; j >= 0 && piece[j] === '\\'; j--) trailingBackslashes++;
      if (trailingBackslashes % 2 === 1) {
        hasEscapedNewline = true;
        piece = piece.slice(0, -1);
      }
    }

    const trimmed = isFirst
      ? (hasEscapedNewline ? piece : piece.replace(/[ \t]+$/, ''))
      : isLast
        ? piece.replace(/^[ \t]+/, '')
        : (hasEscapedNewline ? piece.replace(/^[ \t]+/, '') : piece.trim());

    if (!isFirst && !hasEscapedNewline && trimmed === '') {
      blankCount++;
      continue;
    }

    if (!isFirst) {
      if (joinedFromEscapedNewline) {
        // Escaped newline joins directly without inserting whitespace
      } else if (blankCount > 0) {
        result += '\n'.repeat(blankCount);
      } else if (!result.endsWith('\n')) {
        result += ' ';
      }
    }
    blankCount = 0;
    result += trimmed;
    joinedFromEscapedNewline = hasEscapedNewline;
  }

  return result;
}

function unescapeDoubleQuoted(raw: string): string | undefined {
  try {
    return raw.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|U([\da-fA-F]{8})|(.))/g,
      (_escape, hex2, hex4, hex8, character) => {
        const hex = hex2 ?? hex4 ?? hex8;
        if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
        if (character in DOUBLE_QUOTED_ESCAPES) return DOUBLE_QUOTED_ESCAPES[character];
        throw new Error('Invalid YAML escape');
      });
  } catch {
    return undefined;
  }
}

function findSingleQuoteClose(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === "'") {
      if (text[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}

function findDoubleQuoteClose(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '"') return i;
    i++;
  }
  return -1;
}

function parseQuotedMultiline(
  firstValue: string,
  lines: string[],
  startIndex: number,
  margin: string,
): { parsed: string | undefined; endIndex: number } {
  const quote = firstValue[0] as "'" | '"';
  const collected: string[] = [firstValue.slice(1)];
  let idx = startIndex;

  while (true) {
    const current = collected[collected.length - 1];
    const closePos = quote === "'"
      ? findSingleQuoteClose(current, 0)
      : findDoubleQuoteClose(current, 0);

    if (closePos !== -1) {
      const trailing = current.slice(closePos + 1);
      if (trailing && !/^[ \t]*(?:#.*)?$/.test(trailing)) {
        return { parsed: undefined, endIndex: idx };
      }
      collected[collected.length - 1] = current.slice(0, closePos);
      const folded = foldMultilineFlow(collected, quote === "'" ? 'single' : 'double');
      const parsed = quote === "'"
        ? folded.replace(/''/g, "'")
        : unescapeDoubleQuoted(folded);
      return { parsed, endIndex: idx };
    }

    if (idx + 1 >= lines.length) {
      return { parsed: undefined, endIndex: startIndex };
    }
    const nextLine = lines[idx + 1];
    if (nextLine.trim() && !nextLine.startsWith(margin + ' ') && !nextLine.startsWith(margin + '\t')) {
      return { parsed: undefined, endIndex: startIndex };
    }
    idx++;
    collected.push(nextLine.slice(margin.length));
  }
}

function isPlainScalarAllowed(text: string): boolean {
  if (!text) return false;
  if (/^[#\[\]{},&*!?@%`\-]/.test(text) && (/^-(?:[ \t]|$)/.test(text) || !text.startsWith('-'))) {
    return false;
  }
  if (/:([ \t]|$)/.test(text)) return false;
  return true;
}

function parsePlainMultiline(
  firstValue: string,
  lines: string[],
  startIndex: number,
  margin: string,
): { parsed: string | undefined; endIndex: number } {
  let idx = startIndex;
  let firstClean = firstValue.replace(/[ \t]+#.*$/, '').trimEnd();

  // PARSE-01: Support plain scalars whose value starts on the next indented line(s)
  if (!firstClean) {
    let lookahead = idx + 1;
    while (lookahead < lines.length && !lines[lookahead].trim()) lookahead++;
    if (lookahead >= lines.length) return { parsed: undefined, endIndex: startIndex };
    const candidateLine = lines[lookahead];
    if (!candidateLine.startsWith(margin + ' ') && !candidateLine.startsWith(margin + '\t')) {
      return { parsed: undefined, endIndex: startIndex };
    }
    const candidateClean = candidateLine.slice(margin.length).trim().replace(/[ \t]+#.*$/, '').trimEnd();
    if (!candidateClean || /^\s*#/.test(candidateLine.slice(margin.length))) {
      return { parsed: undefined, endIndex: startIndex };
    }
    // If next indented line starts a quoted scalar, delegate to quoted parser
    if (/^['"]/.test(candidateClean)) {
      return parseQuotedMultiline(candidateClean, lines, lookahead, margin);
    }
    if (!isPlainScalarAllowed(candidateClean)) {
      return { parsed: undefined, endIndex: startIndex };
    }
    firstClean = candidateClean;
    idx = lookahead;
  } else if (!isPlainScalarAllowed(firstClean)) {
    return { parsed: undefined, endIndex: startIndex };
  }

  const collected: string[] = [firstClean];
  while (idx + 1 < lines.length) {
    const nextLine = lines[idx + 1];
    if (!nextLine.trim()) {
      let lookahead = idx + 1;
      while (lookahead < lines.length && !lines[lookahead].trim()) lookahead++;
      if (
        lookahead < lines.length &&
        (lines[lookahead].startsWith(margin + ' ') || lines[lookahead].startsWith(margin + '\t'))
      ) {
        const nextClean = lines[lookahead].slice(margin.length).trim().replace(/[ \t]+#.*$/, '').trimEnd();
        if (nextClean && !/^\s*#/.test(lines[lookahead].slice(margin.length)) && isPlainScalarAllowed(nextClean)) {
          collected.push('');
          idx++;
          continue;
        }
      }
      break;
    }
    if (!nextLine.startsWith(margin + ' ') && !nextLine.startsWith(margin + '\t')) break;
    const rawIndented = nextLine.slice(margin.length);
    if (/^\s*#/.test(rawIndented)) break;
    const stripped = rawIndented.replace(/[ \t]+#.*$/, '').trimEnd();
    if (!isPlainScalarAllowed(stripped.trim())) break;
    collected.push(stripped);
    idx++;
  }

  return { parsed: foldMultilineFlow(collected, 'plain'), endIndex: idx };
}

function parseBlock(value: string, lines: string[]): string | undefined {
  const header = /^([>|])([1-9]?[+-]?|[+-][1-9])(?:[ \t]+#.*)?$/.exec(value);
  if (!header) return undefined;

  const explicitIndent = header[2].match(/[1-9]/)?.[0];
  const indent = explicitIndent ? Number(explicitIndent) : lines.find(line => line.trim())?.match(/^ */)?.[0].length ?? 0;
  if (lines.some(line => line.trim() && !line.startsWith(' '.repeat(indent)))) return undefined;

  const content = lines.map(line => line.slice(indent));
  let end = content.length;
  while (end && !content[end - 1]) end--;

  let result = '';
  let moreIndented = false;
  for (let index = 0; index < end; index++) {
    const line = content[index];
    const indented = /^[ \t]/.test(line);
    if (index) {
      const previous = content[index - 1];
      let next = index;
      if (!line && previous) {
        while (next < end && !content[next]) next++;
      }
      const beforeIndentedBlock = next > index && /^[ \t]/.test(content[next] ?? '');
      if (header[1] === '|' || moreIndented || indented || !previous || beforeIndentedBlock) result += '\n';
      else if (line) result += ' ';
    }
    if (line) moreIndented = indented;
    result += line;
  }

  if (header[2].includes('+')) return result + '\n'.repeat(content.length - end + Number(end > 0));
  if (end && !header[2].includes('-')) return result + '\n';
  return result;
}

/** Read the two top-level string fields used by Skill metadata. */
export function parseFrontmatter(markdown: string): ParsedSkill {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(markdown);
  if (!opening) return { body: markdown };

  const remainder = markdown.slice(opening[0].length);
  const searchWindow = remainder.slice(0, MAX_FRONTMATTER_CHARS);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(searchWindow);
  if (!closing) return { body: markdown };

  const result: ParsedSkill = { body: remainder.slice(closing.index + closing[0].length) };
  const lines = searchWindow.slice(0, closing.index).split(/\r?\n/);
  lines.pop(); // Drop the empty string produced by the final line break.
  const firstField = lines.find(line => !/^\s*(?:#|$)/.test(line));
  const margin = firstField?.match(/^ */)?.[0] ?? '';

  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].startsWith(margin)) continue;
    const match = /^(?:(name|description)|"(name|description)"|'(name|description)'):(?:[ \t]+(.*)|[ \t]*)$/
      .exec(lines[index].slice(margin.length));
    if (!match) continue;

    const field = (match[1] ?? match[2] ?? match[3]) as 'name' | 'description';
    const value = (match[4] ?? '').trim();
    let parsed: string | undefined;
    if (/^[>|]/.test(value)) {
      const start = index + 1;
      while (index + 1 < lines.length &&
        (!lines[index + 1].trim() || lines[index + 1].startsWith(margin + ' '))) index++;
      parsed = parseBlock(value, lines.slice(start, index + 1).map(line => line.slice(margin.length)));
    } else if (/^['"]/.test(value)) {
      const res = parseQuotedMultiline(value, lines, index, margin);
      parsed = res.parsed;
      index = res.endIndex;
    } else {
      const res = parsePlainMultiline(value, lines, index, margin);
      parsed = res.parsed;
      index = res.endIndex;
    }
    if (parsed?.trim()) result[field] = parsed;
  }
  return result;
}
