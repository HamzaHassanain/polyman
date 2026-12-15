import { describe, expect, it } from 'vitest';
import {
  parseStatement,
  redirectPaths,
  statementPdfFilename,
} from '../../src/authoring/tex';

const statement = (body: string) => String.raw`
\documentclass{article}
% \begin{problem}{fake}{stdin}{stdout}{9 seconds}{9 megabytes}{fake}
\begin{document}
\begin{problem}{\href{url}{Fancy}}{standard input}{standard output}{1.5 seconds}{\textcolor{red}{128 megabytes}}{Real title}
${body}
\end{problem}
\end{document}`;

describe('Overleaf statement parser', () => {
  it('accepts current style wrappers and separates all current headings', () => {
    const source = statement(String.raw`Story.
\InputFile Input.
\OutputFile Output.
\Constraints Limits.
\Scoring
\begin{scoretable}\score{1}{100}{All cases}\end{scoretable}
\begin{limitable}\limit{$C \le 45$}{25}\end{limitable}
\ExamplesEng\exmp{42}{43}
\Interaction Implement solve().
\InteractionExamples Call solve().
\GraderExamples Sample grader.
\CompileCommand Compile it.
\RunCommand Run it.
\Source Attribution.`).replace(
      '{Real title}',
      String.raw`{\textsbf{Real title}}`
    );
    const result = parseStatement(source);
    expect(result.name).toBe('Real title');
    expect(result.sections.output).toBe('Output.\n');
    expect(result.sections.legend).toContain('\\Constraints Limits.');
    expect(result.sections.scoring).toContain('\\begin{limitable}');
    expect(result.sections.interaction).toContain('\\GraderExamples');
    expect(result.sections.interaction).toContain('\\RunCommand');
    expect(result.sections.notes).toBe('\\Source Attribution.\n');
    expect(result.samples).toEqual([{ input: '42\n' }]);
  });

  it('treats cppblock and filecontents as literal, including fake problem endings', () => {
    const result = parseStatement(
      statement(String.raw`
\begin {cppblock}
// \end{problem} \begin{problem}{fake}
\InputFile fake
\exmp{fake}{fake}
\end {cppblock}
\begin{filecontents*}[overwrite]{example.in}
\begin{problem}{fake}
\exmp{fake}{fake}
\end{filecontents*}
\InputFile Real input.
\Examples\exmp{7}{8}`)
    );
    expect(result.sections.input).toBe('Real input.\n');
    expect(result.samples).toEqual([{ input: '7\n' }]);
  });

  it('honors literal scoped NoExamples declarations without executing macro bodies', () => {
    const result = parseStatement(
      statement(String.raw`
\newcommand{\hiddenmacro}{\def\NoExamples{}}
\Examples\exmp{1}{2}
\begingroup\def\NoExamples{}
\begin{example}\exmp{hidden}{hidden}\end{example}
\endgroup
\ExamplesEng\exmp{3}{4}`)
    );
    expect(result.samples).toEqual([{ input: '1\n' }, { input: '3\n' }]);
    expect(
      parseStatement(
        String.raw`\def\NoExamples{}` +
          statement(String.raw`\Examples\exmp{hidden}{hidden}`)
      ).samples
    ).toEqual([]);
  });

  it('reads only literal exmpfile inputs, preserving empty files and input bytes', () => {
    const requested: string[] = [];
    const result = parseStatement(
      statement(
        String.raw`\Examples\exmpfile{one.in}{missing.out}\exmpfile{empty.in}{also-missing.out}`
      ),
      filename => {
        requested.push(filename);
        return filename === 'empty.in' ? '' : ' 1\n2\n';
      }
    );
    expect(requested).toEqual(['one.in', 'empty.in']);
    expect(result.samples).toEqual([{ input: ' 1\n2\n' }, { input: '' }]);
    expect(result.warnings).toEqual([]);
    const unresolved = parseStatement(
      statement(String.raw`\Examples\exmpfile{\jobname.in}{\jobname.out}`)
    );
    expect(unresolved.samples).toEqual([]);
    expect(unresolved.warnings.join(' ')).toMatch(/file-based/i);
  });

  it('handles comments after a double-backslash line break', () => {
    const result = parseStatement(
      statement(String.raw`\Examples
\exmp{1\\% first row
2}{3}
Text\\% \begin{problem}{fake}{fake}
`)
    );
    expect(result.samples).toEqual([{ input: '1\n2\n' }]);
  });
  it('does not execute macro definitions or invent literal data from verbatim commands', () => {
    const result = parseStatement(
      statement(String.raw`\newcommand{\showsample}{\exmp{fake}{fake}}
\Examples
\exmp{\verb|123|}{456}`)
    );
    expect(result.samples).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/unsupported/i);
  });
  it('extracts nested metadata, sections and literal multiline samples', () => {
    const result = parseStatement(
      statement(String.raw`Story {nested}.
\Constraints
Limits.
\InputFile
Input.
\OutputFile
Output.
\Examples
\begin{example}
\exmp{2\\
1 2}{3}% comment
\end{example}
\Scoring
100 points.
\Note
Explanation.`)
    );
    expect(result).toMatchObject({
      name: 'Real title',
      timeLimit: 1500,
      memoryLimit: 128,
      inputFile: 'stdin',
      outputFile: 'stdout',
      samples: [{ input: '2\n1 2\n' }],
    });
    expect(result.sections.legend).toContain('\\Constraints');
    expect(result.sections.input).toBe('Input.\n');
    expect(result.sections.scoring).toBe('100 points.\n');
  });

  it('imports inputs only, including zero-byte empty inputs, and ignores answer markup', () => {
    const result = parseStatement(statement(String.raw`\Examples\exmp{42}{}`));
    expect(result.samples).toEqual([{ input: '42\n' }]);
    expect(result.warnings).toEqual([]);
    expect(
      parseStatement(
        statement(
          String.raw`\Examples\exmp{}{\textbf{Answer}}\exmp{7}{\verb|ignored|}`
        )
      ).samples
    ).toEqual([{ input: '' }, { input: '7\n' }]);
  });

  it('allows function/interactive statements with no standard input or output sections', () => {
    const result = parseStatement(
      statement(String.raw`Function description.
\Interaction
Implement solve().
\GraderExamples
Call solve(42).
\Examples\exmp{}{}
\Scoring
Full score.`)
    );
    expect(result.sections.input).toBeUndefined();
    expect(result.sections.output).toBeUndefined();
    expect(result.sections.interaction).toContain('Implement solve()');
    expect(result.samples).toEqual([{ input: '' }]);
  });

  it('ignores commented and verbatim section commands and samples', () => {
    const result = parseStatement(
      statement(String.raw`Story.
% \InputFile FAKE
\begin{verbatim}
\InputFile
\exmp{fake}{fake}
\end{verbatim}
\InputFile Real input.
\OutputFile Real output.`)
    );
    expect(result.samples).toEqual([]);
    expect(result.sections.input).toBe('Real input.\n');
    expect(result.sections.legend).toContain('\\begin{verbatim}');
  });

  it('rejects missing/unbalanced metadata and ambiguous document roots', () => {
    expect(() => parseStatement('plain text')).toThrow(/problem/);
    expect(() => parseStatement('\\begin{problem}{oops')).toThrow(
      /argument|brace/i
    );
    expect(() => parseStatement(statement('') + statement(''))).toThrow(
      /one problem/i
    );
  });
});

describe('PDF filenames from the English problem name', () => {
  const header = (name: string) =>
    String.raw`\contestheader{}{KMUTNB - POSN1}{}{D101-Yorushika}{Thai (THA)}{${name}}`;
  it('uses the sixth argument, preserving readable spaces and Unicode', () => {
    expect(
      statementPdfFilename(
        header('D101 - Yorushika') + statement(''),
        'fallback'
      )
    ).toBe('Realtitle.pdf');
    expect(statementPdfFilename(header('โจทย์ - หนึ่ง.pdf'), 'fallback')).toBe(
      'โจทย์-หนึ่ง.pdf'
    );
  });
  it('takes the complete sixth problem argument instead of the visible Thai title or contest header', () => {
    const text = String.raw`\contestheader{Set}{}{difficulty}{c0004}{Thai}{Wrong PDF name}
\begin{problem}{\textbf{Numpad พัง!}}
{standard input}{standard output}{1 second}{256 megabytes}{C0004 - Broken Numpad}
\end{problem}`;
    expect(statementPdfFilename(text, 'c0004')).toBe('C0004-BrokenNumpad.pdf');
  });
  it('ignores fake problem environments in comments, macros and verbatim blocks', () => {
    const text = String.raw`% \begin{problem}{fake}
\newcommand{\unused}{\begin{problem}{fake}}
\begin{verbatim}\begin{problem}{fake}\end{verbatim}
\begin{problem}{ชื่อไทย}{stdin}{stdout}{1 second}{256 megabytes}{\textbf{C0004 - Broken Numpad}}
\end{problem}`;
    expect(statementPdfFilename(text)).toBe('C0004-BrokenNumpad.pdf');
  });
  it('rejects an empty or unsafe English problem name instead of substituting the Thai title', () => {
    const text = (name: string) =>
      String.raw`\begin{problem}{ชื่อไทย}{stdin}{stdout}{1 second}{256 megabytes}{${name}}\end{problem}`;
    expect(() => statementPdfFilename(text(''), 'fallback')).toThrow(/empty/i);
    expect(() => statementPdfFilename(text('../escape'), 'fallback')).toThrow(
      /component/i
    );
  });
  it('ignores macro definitions, comments and verbatim examples', () => {
    const text =
      String.raw`\NewDocumentCommand{\contestheader}{m m m m m g}{#1}
% \contestheader{}{fake}{}{fake}{fake}{fake}
\begin{verbatim}\contestheader{}{fake}{}{fake}{fake}{fake}\end{verbatim}
` + header('Real name');
    expect(statementPdfFilename(text, 'fallback')).toBe('Realname.pdf');
  });
  it('falls back for legacy/missing headers and rejects unsafe or empty names', () => {
    expect(statementPdfFilename(statement(''), 'fallback')).toBe(
      'Realtitle.pdf'
    );
    expect(
      statementPdfFilename(
        String.raw`\contestheader{}{Set}{}{Code}{Thai}\begin{document}`,
        'legacy'
      )
    ).toBe('legacy.pdf');
    expect(() => statementPdfFilename(header('../escape'), 'fallback')).toThrow(
      /component/i
    );
    expect(() => statementPdfFilename(header(''), 'fallback')).toThrow(
      /empty/i
    );
  });
});

describe('compilation path redirection', () => {
  it('redirects literal StyleResourcePath definitions and bare style imports', () => {
    const source = String.raw`\newcommand{\StyleResourcePath}{Package-TH/}
\providecommand{\StyleResourcePath}{../../Package-TH/}
\renewcommand\StyleResourcePath{Package-TH/}
\def\StyleResourcePath{Package-TH/}
\usepackage{style,graphicx}
\RequirePackage{style}
\includegraphics{style/logo.png}
\input{style/section.tex}
\setmainfont[Path=\StyleResourcePath]{Sarabun-Regular.ttf}
\includegraphics{\StyleResourcePath kmutnb-logo.jpeg}
% \def\StyleResourcePath{Package-TH/}
\begin{cppblock}\def\StyleResourcePath{Package-TH/}\end{cppblock}`;
    const result = redirectPaths(
      source,
      {
        'Package-TH': 'latex/thai',
        '../../Package-TH': 'latex/thai',
      },
      { style: 'latex/thai/style' }
    );
    expect(result).toContain('\\newcommand{\\StyleResourcePath}{latex/thai/}');
    expect(result).toContain(
      '\\providecommand{\\StyleResourcePath}{latex/thai/}'
    );
    expect(result).toContain('\\renewcommand\\StyleResourcePath{latex/thai/}');
    expect(result).toContain('\\usepackage{latex/thai/style,graphicx}');
    expect(result).toContain('\\RequirePackage{latex/thai/style}');
    expect(result).toContain('\\includegraphics{style/logo.png}');
    expect(result).toContain('\\input{style/section.tex}');
    expect(result).toContain('Path=\\StyleResourcePath');
    expect(result).toContain(
      '\\includegraphics{\\StyleResourcePath kmutnb-logo.jpeg}'
    );
    expect(result).toContain('% \\def\\StyleResourcePath{Package-TH/}');
    expect(result).toContain(
      '\\begin{cppblock}\\def\\StyleResourcePath{Package-TH/}'
    );
  });
  it('redirects mapped package/image/font paths without rewriting prose or comments', () => {
    const text = String.raw`\usepackage[option]{../../Package-TH/style,graphicx}
\includegraphics[width=2cm]{../../Package-TH/logo.png}
\newfontfamily\thaifont[Path=../../Package-TH/]{Sarabun.ttf}
Prose ../../Package-TH/stays
Prose Path=../../Package-TH/fonts should stay.
% \input{../../Package-TH/comment}
\begin{verbatim}\input{../../Package-TH/example}\end{verbatim}`;
    const result = redirectPaths(text, { '../../Package-TH': 'latex/thai' });
    expect(result).toContain('\\usepackage[option]{latex/thai/style,graphicx}');
    expect(result).toContain('{latex/thai/logo.png}');
    expect(result).toContain('Path=latex/thai/');
    expect(result).toContain('Prose ../../Package-TH/stays');
    expect(result).toContain('Prose Path=../../Package-TH/fonts should stay.');
    expect(result).toContain('% \\input{../../Package-TH/comment}');
    expect(result).toContain(
      '\\begin{verbatim}\\input{../../Package-TH/example}'
    );
  });
});
