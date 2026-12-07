import { expect, it } from 'vitest';
import { parseFrontmatter } from '../../src/server/frontmatterParser.js';

it.each(['\n', '\r\n'])('reads plain and quoted values with line separator %j', newline => {
  const source = [
    '\uFEFF---',
    "name: 'Editor''s Toolkit' # name comment",
    'description: "Use \\"quotes\\" and unicode \\u2603 # kept" # removed',
    'metadata:',
    '  name: nested',
    '---',
    '# Heading',
    'Instructions',
  ].join(newline);
  expect(parseFrontmatter(source)).toEqual({
    name: "Editor's Toolkit",
    description: 'Use "quotes" and unicode ☃ # kept',
    body: ['# Heading', 'Instructions'].join(newline),
  });
  expect(parseFrontmatter('---\nname: name#key # comment: with punctuation\n---').name).toBe('name#key');
});

it.each(['\n', '\r\n'])('parses multiline quoted, plain, and next-line indented plain YAML scalars with %j', newline => {
  const doubleQuoted = [
    '---',
    'name: "Multi-line',
    '  Name"',
    'description: "First line',
    '  second line\\',
    '  joined"',
    '---',
    'Body',
  ].join(newline);
  expect(parseFrontmatter(doubleQuoted)).toEqual({
    name: 'Multi-line Name',
    description: 'First line second linejoined',
    body: 'Body',
  });

  const singleQuoted = [
    '---',
    "name: 'Single''s",
    "  Line'",
    "description: 'Line one",
    '',
    "  Line two'",
    '---',
    'Body',
  ].join(newline);
  expect(parseFrontmatter(singleQuoted)).toEqual({
    name: "Single's Line",
    description: 'Line one\nLine two',
    body: 'Body',
  });

  const plainMultiline = [
    '---',
    'name: Plain',
    '  Skill',
    'description: First plain line',
    '  second plain line',
    '---',
    'Body',
  ].join(newline);
  expect(parseFrontmatter(plainMultiline)).toEqual({
    name: 'Plain Skill',
    description: 'First plain line second plain line',
    body: 'Body',
  });

  // PARSE-01: Plain scalar starting on the next indented line
  const nextLinePlain = [
    '---',
    'name:',
    '  Indented Skill',
    'description:',
    '  First indented line',
    '  second indented line',
    '---',
    'Body',
  ].join(newline);
  expect(parseFrontmatter(nextLinePlain)).toEqual({
    name: 'Indented Skill',
    description: 'First indented line second indented line',
    body: 'Body',
  });
});

it.each([
  ['>', 'First second\nThird\n'],
  ['>-', 'First second\nThird'],
  ['|', 'First\nsecond\n\nThird\n'],
  ['|-', 'First\nsecond\n\nThird'],
  ['|+2', 'First\nsecond\n\nThird\n\n'],
])('applies %s scalar folding and chomping', (indicator, expected) => {
  const source = ['---', `description: ${indicator} # help`, '  First', '  second', '', '  Third', '', '---', 'Body'].join('\r\n');
  expect(parseFrontmatter(source)).toEqual({ description: expected, body: 'Body' });
});

it('preserves line breaks beside more-indented folded content', () => {
  const input = '---\ndescription: >-\n  Before\n\n    indented\n  After\n---\n';
  expect(parseFrontmatter(input).description).toBe('Before\n\n  indented\nAfter');
});

it('accepts indented top-level mappings with quoted keys', () => {
  const input = '---\n# Metadata\n  "name": Example\n  \'description\': >-2\n    First\n    second\n  metadata:\n    name: nested\n---\nBody';
  expect(parseFrontmatter(input)).toEqual({ name: 'Example', description: 'First second', body: 'Body' });
});

it('handles missing, unfinished and malformed frontmatter without losing the body', () => {
  for (const body of ['# Markdown\n---\n', '---\nname: unfinished', '']) {
    expect(parseFrontmatter(body)).toEqual({ body });
  }
  expect(parseFrontmatter('---\nname: "bad\\q"\ndescription: [unclosed\n---\nBody')).toEqual({ body: 'Body' });
  expect(parseFrontmatter('---\nname: "bad\\U00110000"\ndescription: valid\n---\nBody'))
    .toEqual({ description: 'valid', body: 'Body' });
});
