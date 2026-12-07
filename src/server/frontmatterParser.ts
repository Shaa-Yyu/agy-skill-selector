export interface ParsedSkill {
  name?: string;
  description?: string;
  body: string;
}

function parseQuoted(value: string): string | undefined {
  if (value.startsWith("'")) {
    return /^'((?:[^']|'')*)'(?:[ \t]+#.*)?$/.exec(value)?.[1].replace(/''/g, "'");
  }

  const match = /^"((?:[^"\\]|\\.)*)"(?:[ \t]+#.*)?$/.exec(value);
  if (!match) return undefined;

  const escapes: Record<string, string> = {
    '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f',
    r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
    N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
  };
  try {
    return match[1].replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|U([\da-fA-F]{8})|(.))/g,
      (_escape, hex2, hex4, hex8, character) => {
        const hex = hex2 ?? hex4 ?? hex8;
        if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
        if (character in escapes) return escapes[character];
        throw new Error('Invalid YAML escape');
      });
  } catch {
    return undefined;
  }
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
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(remainder);
  if (!closing) return { body: markdown };

  const result: ParsedSkill = { body: remainder.slice(closing.index + closing[0].length) };
  const lines = remainder.slice(0, closing.index).split(/\r?\n/);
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
      parsed = parseQuoted(value);
    } else {
      const plain = value.replace(/[ \t]+#.*$/, '').trimEnd();
      if (!/^[#\[\]{},&*!?@%`]/.test(plain) && !/:([ \t]|$)/.test(plain)) parsed = plain;
    }
    if (parsed?.trim()) result[field] = parsed;
  }
  return result;
}
