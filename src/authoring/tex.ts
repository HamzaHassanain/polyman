import { component, invalid } from './files';
import type { ParsedStatement, Section } from './types';

/** Supported Overleaf statement entry extension. */
export function isLatexEntry(filename: string): boolean {
  return /\.tex$/i.test(filename);
}

/** Mask non-code while preserving offsets into the untouched original source. */
function codeOnly(text: string, maskVerbatim = true): string {
  const output = text.split('');
  const mask = (start: number, end: number) => {
    for (let i = start; i < end; i++) if (output[i] !== '\n') output[i] = ' ';
  };
  for (let i = 0; i < text.length;) {
    if (text[i] === '%') {
      const end = text.indexOf('\n', i);
      const until = end < 0 ? text.length : end;
      mask(i, until);
      i = until;
    } else if (text[i] === '\\') {
      const environment =
        /^\\begin\s*\{(verbatim\*?|lstlisting|minted|cppblock|filecontents\*?)\}/.exec(
          text.slice(i)
        );
      const verb = /^\\verb\*?([^\w\s])/.exec(text.slice(i));
      if (environment) {
        const remaining = text.slice(i + environment[0].length);
        const terminator = new RegExp(
          String.raw`\\end\s*\{${environment[1].replace(/\*/g, '\\*')}\}`
        ).exec(remaining);
        const until =
          terminator === null
            ? text.length
            : i +
              environment[0].length +
              terminator.index +
              terminator[0].length;
        if (maskVerbatim) mask(i, until);
        i = until;
      } else if (verb) {
        const end = text.indexOf(verb[1], i + verb[0].length);
        const until = end < 0 ? text.length : end + 1;
        if (maskVerbatim) mask(i, until);
        i = until;
      } else {
        // Consume control symbols in pairs: \\% is escaped, \\\\% starts a comment.
        const command = /^\\[A-Za-z@]+/.exec(text.slice(i));
        i += command?.[0].length ?? 2;
      }
    } else i++;
  }
  return output.join('');
}

export function readGroup(
  text: string,
  position: number
): { value: string; start: number; end: number } {
  while (/\s/.test(text[position] ?? '') && position < text.length) position++;
  if (text[position] !== '{') return invalid('Expected braced TeX argument');
  const start = ++position;
  let depth = 1;
  for (; position < text.length; position++) {
    if (text[position] === '\\') {
      position++;
      continue;
    }
    if (text[position] === '{') depth++;
    if (text[position] === '}' && --depth === 0)
      return { value: text.slice(start, position), start, end: position + 1 };
  }
  return invalid('Unclosed brace in TeX argument');
}

function plain(text: string): string {
  let previous: string;
  do {
    previous = text;
    text = text
      .replace(/\\(?:href|textcolor)\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1')
      .replace(
        /\\(?:textbf|textsbf|textit|texttt|tcode|emph|underline)\s*\{([^{}]*)\}/g,
        '$1'
      );
  } while (previous !== text);
  return text.trim();
}

function literal(text: string): string | undefined {
  text = codeOnly(text, false)
    .replace(/\\\\(?:\[[^\]]*\])?\s*/g, '\n')
    .replace(/\\([%_#$&{}])/g, '$1');
  if (/\\[A-Za-z]/.test(text)) return undefined;
  const value = text.trim();
  return value ? value + '\n' : '';
}

/** Complete coded source name, with spaces retained for public folders. */
export function statementReleaseName(text: string, fallback: string): string;
export function statementReleaseName(text: string): string | undefined;
export function statementReleaseName(
  text: string,
  fallback?: string
): string | undefined {
  const name = problemStarts(codeOnly(text)).length
    ? statementHeader(text).args[5].replace(/\s+/g, ' ').normalize('NFC')
    : contestHeaderArguments(text)?.[5];
  const basename = name ?? fallback;
  return basename === undefined
    ? undefined
    : component(basename.replace(/\.pdf$/i, ''));
}

/** Use the complete sixth problem argument; legacy contest-only sources retain their fallback. */
export function statementPdfFilename(text: string, fallback: string): string;
export function statementPdfFilename(text: string): string | undefined;
export function statementPdfFilename(
  text: string,
  fallback?: string
): string | undefined {
  const name =
    fallback === undefined
      ? statementReleaseName(text)
      : statementReleaseName(text, fallback);
  return name === undefined
    ? undefined
    : component(name.replace(/\s+/g, '')) + '.pdf';
}

/** Literal contest metadata shared by PDF filenames and Polygon slugs. */
function contestHeaderArguments(text: string, count = 6): string[] | undefined {
  const code = codeOnly(text);
  let args: string[] | undefined;
  let headers = 0,
    depth = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '\\') {
      const command = /^\\([A-Za-z@]+)/.exec(code.slice(i));
      if (!command) {
        i++;
        continue;
      }
      if (command[1] === 'contestheader' && depth === 0) {
        if (++headers > 1) return invalid('Expected at most one contestheader');
        args = [];
        let position = i + command[0].length;
        for (let argument = 0; argument < count; argument++) {
          while (position < code.length && /\s/.test(code[position]))
            position++;
          if (argument === 5 && code[position] !== '{') break;
          const group = readGroup(code, position);
          args.push(plain(group.value).replace(/\s+/g, ' ').normalize('NFC'));
          position = group.end;
        }
        i = position - 1;
      } else i += command[0].length - 1;
    } else if (code[i] === '{') depth++;
    else if (code[i] === '}') depth--;
  }
  return args;
}

/** Compact code-title slugs; existing full coded slugs remain authoritative. */
export function polygonNameFromEnglish(
  english?: string,
  fallback?: string
): string | undefined {
  if (fallback && /^[a-z]+\d+-[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(fallback))
    return fallback.toLowerCase();
  const match = /^([a-z]+\d+)\s*[-–—]\s*(.+)$/i.exec(english ?? '');
  if (!match) return fallback;
  const code = fallback && /^[a-z]+\d+$/i.test(fallback) ? fallback : match[1];
  const title = match[2].toLowerCase().replace(/[^a-z0-9]/g, '');
  return title ? code.toLowerCase() + '-' + title : fallback;
}

export function statementPolygonName(text: string, fallback: string): string {
  const declared = contestHeaderArguments(text, 4)?.[3]
    ?.replace(/\s+/g, '')
    .toLowerCase();
  if (declared && /^[a-z]+\d+-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(declared))
    return declared;
  return (
    polygonNameFromEnglish(
      statementEnglishName(text),
      declared && /^[a-z]+\d+$/.test(declared) ? declared : fallback
    ) ?? fallback
  );
}

/** Find real top-level problem declarations, excluding braced macro bodies. */
function problemStarts(code: string): { index: number; length: number }[] {
  const starts: { index: number; length: number }[] = [];
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '\\') {
      const start = /^\\begin\s*\{problem\}/.exec(code.slice(i));
      if (start && depth === 0) {
        starts.push({ index: i, length: start[0].length });
        i += start[0].length - 1;
      } else {
        const command = /^\\[A-Za-z@]+/.exec(code.slice(i));
        i += (command?.[0].length ?? 2) - 1;
      }
    } else if (code[i] === '{') depth++;
    else if (code[i] === '}') depth--;
  }
  return starts;
}

function statementHeader(text: string): {
  code: string;
  args: string[];
  position: number;
} {
  const code = codeOnly(text);
  const starts = problemStarts(code);
  if (starts.length !== 1)
    return invalid('Expected exactly one problem environment in statement');
  const start = starts[0];
  let position = start.index + start.length;
  const args: string[] = [];
  for (let i = 0; i < 6; i++) {
    const arg = readGroup(code, position);
    args.push(plain(arg.value));
    position = arg.end;
  }
  return { code, args, position };
}

/** Read the complete sixth problem argument without parsing body, examples or limits. */
export function statementEnglishName(text: string): string {
  const { args } = statementHeader(text);
  return args[5] || args[0];
}

export function parseStatement(
  text: string,
  readSampleInput?: (filename: string) => string | undefined,
  options: { content?: boolean } = {}
): ParsedStatement {
  const { code, args, position } = statementHeader(text);
  const seconds = /^(\d+(?:\.\d+)?)\s*(?:seconds?|s)$/i.exec(args[3]);
  const memory = /^(\d+(?:\.\d+)?)\s*(?:megabytes?|MB)$/i.exec(args[4]);
  if (!seconds || !memory)
    return invalid(
      'Cannot parse time/memory limit; use numeric seconds and megabytes in problem arguments'
    );
  if (options.content === false)
    return {
      name: args[5] || args[0],
      timeLimit: Number(seconds[1]) * 1000,
      memoryLimit: Number(memory[1]),
      inputFile: /^(standard input|stdin)$/i.test(args[1]) ? 'stdin' : args[1],
      outputFile: /^(standard output|stdout)$/i.test(args[2])
        ? 'stdout'
        : args[2],
      sections: {},
      samples: [],
      warnings: [],
    };
  const end = code.indexOf('\\end{problem}', position);
  if (end < 0) return invalid('Missing end of problem environment');
  const sections: ParsedStatement['sections'] = {};
  const markers: Record<string, Section | 'examples'> = {
    InputFile: 'input',
    InputFileEng: 'input',
    OutputFile: 'output',
    OutputFileEng: 'output',
    Scoring: 'scoring',
    Subtasks: 'scoring',
    Constraints: 'legend',
    Interaction: 'interaction',
    ImplementationDetails: 'interaction',
    InteractionDetails: 'interaction',
    CommunicationDetails: 'interaction',
    InteractionExamples: 'interaction',
    FunctionExamples: 'interaction',
    GraderExamples: 'interaction',
    SampleGrader: 'interaction',
    CompileCommand: 'interaction',
    RunCommand: 'interaction',
    Examples: 'examples',
    ExamplesEng: 'examples',
    Note: 'notes',
    Source: 'notes',
    Tutorial: 'tutorial',
  };
  // Keep these headings when several authoring sections share a Polygon field.
  const keepHeading = new Set([
    'Constraints',
    'Subtasks',
    'InteractionExamples',
    'FunctionExamples',
    'GraderExamples',
    'SampleGrader',
    'CompileCommand',
    'RunCommand',
    'Source',
  ]);
  const samplePositions: { position: number; file: boolean }[] = [];
  const points: {
    start: number;
    end: number;
    section: Section | 'examples';
    keepHeading: boolean;
  }[] = [];
  let depth = 0;
  let examplesHidden = false;
  const exampleScopes: boolean[] = [];
  // Include the preamble when tracking literal NoExamples declarations.
  for (let i = 0; i < end; i++) {
    if (code[i] === '\\') {
      const command = /^\\([A-Za-z]+)/.exec(code.slice(i));
      if (command) {
        if (depth === 0) {
          if (command[1] === 'begingroup') exampleScopes.push(examplesHidden);
          if (command[1] === 'endgroup')
            examplesHidden = exampleScopes.pop() ?? false;
          if (
            /^\\(?:def\s*\\NoExamples\b|(?:newcommand|renewcommand|providecommand)\*?\s*(?:\{\s*\\NoExamples\s*\}|\\NoExamples\b))/.test(
              code.slice(i)
            )
          )
            examplesHidden = true;
        }
        if (
          i >= position &&
          !examplesHidden &&
          ['exmp', 'exmpfile'].includes(command[1]) &&
          depth === 0
        )
          samplePositions.push({
            position: i + command[0].length,
            file: command[1] === 'exmpfile',
          });
        const section = markers[command[1]];
        if (i >= position && section && depth === 0)
          points.push({
            start: i,
            end: i + command[0].length,
            section,
            keepHeading: keepHeading.has(command[1]),
          });
        i += command[0].length - 1;
      } else i++;
    } else if (code[i] === '{') depth++;
    else if (code[i] === '}') depth--;
  }
  sections.legend = text.slice(position, points[0]?.start ?? end).trim() + '\n';
  points.forEach((point, index) => {
    if (point.section !== 'examples') {
      const value =
        text
          .slice(
            point.keepHeading ? point.start : point.end,
            points[index + 1]?.start ?? end
          )
          .trim() + '\n';
      sections[point.section] = (sections[point.section] ?? '') + value;
    }
  });
  const samples: ParsedStatement['samples'] = [];
  const warnings: string[] = [];
  for (const samplePosition of samplePositions) {
    const input = readGroup(code, samplePosition.position);
    if (samplePosition.file) {
      const filename = input.value.trim();
      const value = /[\\{}]/.test(filename)
        ? undefined
        : readSampleInput?.(filename);
      if (value === undefined)
        warnings.push(
          'File-based sample input could not be resolved literally; retained in statement'
        );
      else samples.push({ input: value });
      continue;
    }
    const inputText = literal(text.slice(input.start, input.end - 1));
    if (inputText === undefined) {
      warnings.push(
        'Sample uses unsupported TeX commands; retained in statement only'
      );
      continue;
    }
    samples.push({ input: inputText });
  }
  return {
    name: args[5] || args[0],
    timeLimit: Number(seconds[1]) * 1000,
    memoryLimit: Number(memory[1]),
    inputFile: /^(standard input|stdin)$/i.test(args[1]) ? 'stdin' : args[1],
    outputFile: /^(standard output|stdout)$/i.test(args[2])
      ? 'stdout'
      : args[2],
    sections,
    samples,
    warnings,
  };
}

/** Rewrite literal file arguments only, never prose, comments or verbatim examples. */
export function redirectPaths(
  text: string,
  aliases: Record<string, string>,
  packageAliases: Record<string, string> = {}
): string {
  const code = codeOnly(text);
  const changes: { start: number; end: number; value: string }[] = [];
  const redirect = (value: string) => {
    const prefix = Object.keys(aliases)
      .sort((a, b) => b.length - a.length)
      .find(key => value === key || value.startsWith(key + '/'));
    return prefix === undefined
      ? value
      : aliases[prefix] + value.slice(prefix.length);
  };
  // The current style uses one macro for both font and image resource paths.
  // Redirect its literal definitions rather than expanding arbitrary TeX.
  const resources =
    /\\(?:(?:newcommand|renewcommand|providecommand)\*?\s*(?:\{\s*\\StyleResourcePath\s*\}|\\StyleResourcePath\b)|(?:def|edef|gdef|xdef)\s*\\StyleResourcePath\b)\s*(?:\[0\]\s*)?\{([^{}]*)\}/g;
  for (const match of code.matchAll(resources)) {
    const value = match[1];
    if (!value) continue;
    const start = match.index + match[0].lastIndexOf(value);
    changes.push({ start, end: start + value.length, value: redirect(value) });
  }
  const pattern =
    /\\(usepackage|RequirePackage|input|include|includegraphics|bibliography|addbibresource)(?:\s*\[[^\]]*\])?\s*\{([^{}]*)\}/g;
  for (const match of code.matchAll(pattern)) {
    const value = match[2];
    const packageCommand = ['usepackage', 'RequirePackage'].includes(match[1]);
    const offset = match[0].length - value.length - 1;
    changes.push({
      start: match.index + offset,
      end: match.index + offset + value.length,
      value: value
        .split(',')
        .map(part =>
          part.replace(/\S(?:[\s\S]*\S)?/, trimmed =>
            packageCommand && Object.hasOwn(packageAliases, trimmed)
              ? packageAliases[trimmed]
              : redirect(trimmed)
          )
        )
        .join(','),
    });
  }
  const fonts =
    /\\(?:newfontfamily|newCJKfontfamily|setmainfont|setsansfont|setmonofont|setCJKmainfont|fontspec|defaultfontfeatures)\s*(?:\\[A-Za-z@]+|\{[^{}]*\})?\s*\[([^\]]*)\]/g;
  for (const font of code.matchAll(fonts)) {
    const options = font[1];
    const base = font.index + font[0].indexOf('[') + 1;
    for (const match of options.matchAll(
      /\bPath\s*=\s*(?:\{([^{}]*)\}|([^,\]\s]+))/g
    )) {
      const value = match[1] ?? match[2];
      const start = base + match.index + match[0].indexOf(value);
      changes.push({
        start,
        end: start + value.length,
        value: redirect(value),
      });
    }
  }
  for (const change of changes.sort((a, b) => b.start - a.start))
    text = text.slice(0, change.start) + change.value + text.slice(change.end);
  return text;
}
