import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { importOverleaf as rawImportOverleaf } from '../../src/authoring/importer';
const importOverleaf = (
  ...[kind, source, options]: Parameters<typeof rawImportOverleaf>
) => rawImportOverleaf(kind, source, { ...options, statementContent: true });

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overleaf-import-'));
  temporary.push(root);
  const source = path.join(root, 'Source project');
  const target = path.join(root, 'Moved group');
  fs.mkdirSync(path.join(source, 'Day 1/Problem A'), { recursive: true });
  fs.mkdirSync(path.join(source, 'Package-TH'));
  fs.writeFileSync(path.join(source, 'Package-TH/style.sty'), 'style');
  fs.writeFileSync(
    path.join(source, 'Day 1/Problem A/odd-name.tex'),
    String.raw`\documentclass{article}
\usepackage{../../Package-TH/style}
\begin{document}\begin{problem}{Title}{standard input}{standard output}{1 second}{256 megabytes}{Title}
Story.\InputFile Input.\OutputFile Output.\Examples\exmp{1}{2}\exmp{3}{}
\end{problem}\end{document}`
  );
  fs.writeFileSync(path.join(source, 'Day 1/Problem A/pic.png'), 'image');
  const config = path.join(source, 'polyman-import.json');
  fs.writeFileSync(
    config,
    JSON.stringify({
      version: 1,
      group: { name: 'KMUTNB' },
      latex: {
        defaultProfile: 'thai',
        profiles: {
          thai: {
            directory: 'Package-TH',
            entry: 'style.sty',
            engine: 'xelatex',
          },
        },
        pathAliases: { '../../Package-TH': 'thai' },
      },
      problemsets: [
        { id: 'day1', name: 'Basics', source: 'Day 1', language: 'thai' },
      ],
    })
  );
  return {
    root,
    source,
    target,
    config,
    problem: path.join(target, 'Day 1/problems/Problem A'),
  };
}

describe('portable Overleaf imports', () => {
  it('keeps the source problemset directory name instead of its manifest ID', () => {
    const f = fixture();
    const result = rawImportOverleaf('group', f.source, {
      target: f.target,
      set: 'day1',
    });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(f.target, 'Group.json'), 'utf8')
    ) as { entries: { id: string; name: string; path: string }[] };
    expect(manifest.entries).toEqual([
      { id: 'day1', name: 'Basics', path: 'Day 1' },
    ]);
    expect(result.problems).toEqual(['Day 1/problems/Problem A']);
    expect(fs.existsSync(path.join(f.target, 'Day 1/Problemset.json'))).toBe(
      true
    );
    expect(fs.existsSync(path.join(f.target, 'day1'))).toBe(false);
  });

  it('keeps the source problem directory name while retaining its configured ID', () => {
    const f = fixture();
    const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
      problemsets: {
        problems?: { id: string; source: string }[];
      }[];
    };
    config.problemsets[0].problems = [
      { id: 'c0001', source: 'Day 1/Problem A' },
    ];
    fs.writeFileSync(f.config, JSON.stringify(config));
    rawImportOverleaf('group', f.source, { target: f.target });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(f.target, 'Day 1/Problemset.json'), 'utf8')
    ) as { entries: { id: string; path: string }[] };
    expect(manifest.entries[0]).toMatchObject({
      id: 'c0001',
      path: 'problems/Problem A',
    });
    expect(
      fs.existsSync(path.join(f.target, 'Day 1/problems/Problem A/Config.json'))
    ).toBe(true);
    expect(fs.existsSync(path.join(f.target, 'Day 1/problems/c0001'))).toBe(
      false
    );
  });

  it.each(['Day 1', 'day 1'])(
    'rejects colliding source folder names (%s) before creating a group',
    folder => {
      const f = fixture();
      const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
        problemsets: { id: string; name: string; source: string }[];
      };
      fs.cpSync(
        path.join(f.source, 'Day 1'),
        path.join(f.source, 'Archive', folder),
        { recursive: true }
      );
      config.problemsets.push({
        id: 'another-day',
        name: 'Another display name',
        source: `Archive/${folder}`,
      });
      fs.writeFileSync(f.config, JSON.stringify(config));
      expect(() =>
        rawImportOverleaf('group', f.source, { target: f.target })
      ).toThrow(/duplicate problemset directory/i);
      expect(fs.existsSync(f.target)).toBe(false);
    }
  );

  it.each(['Problem A', 'problem a'])(
    'rejects colliding problem folders (%s) even with different IDs',
    folder => {
      const f = fixture();
      fs.cpSync(
        path.join(f.source, 'Day 1/Problem A'),
        path.join(f.source, 'Archive', folder),
        { recursive: true }
      );
      const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
        problemsets: {
          problems?: { id: string; source: string }[];
        }[];
      };
      config.problemsets[0].problems = [
        { id: 'first', source: 'Day 1/Problem A' },
        { id: 'second', source: `Archive/${folder}` },
      ];
      fs.writeFileSync(f.config, JSON.stringify(config));
      expect(() =>
        rawImportOverleaf('group', f.source, { target: f.target })
      ).toThrow(/duplicate problem directory/i);
      expect(fs.existsSync(f.target)).toBe(false);
    }
  );

  it('snapshots a replacement style and infers the current resource macro paths', () => {
    const f = fixture();
    const replacement = String.raw`\providecommand{\StyleResourcePath}{../../Package-TH/}
\setmainfont[Path=\StyleResourcePath]{Sarabun-Regular.ttf}`;
    fs.writeFileSync(path.join(f.source, 'style.sty'), replacement);
    fs.writeFileSync(
      path.join(f.source, 'Package-TH/Sarabun-Regular.ttf'),
      'font'
    );
    const entry = path.join(f.source, 'Day 1/Problem A/odd-name.tex');
    fs.writeFileSync(
      entry,
      fs
        .readFileSync(entry, 'utf8')
        .replace(
          String.raw`\usepackage{../../Package-TH/style}`,
          String.raw`\newcommand{\StyleResourcePath}{Package-TH/}\usepackage{style}`
        )
    );
    const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
      latex: {
        profiles: Record<string, { stylesheet?: string }>;
        pathAliases: Record<string, string>;
      };
    };
    config.latex.profiles['thai'].stylesheet = 'style.sty';
    config.latex.pathAliases = {};
    fs.writeFileSync(f.config, JSON.stringify(config));
    importOverleaf('group', f.source, { target: f.target });
    const bundle = path.join(f.problem, 'statements/thai/source');
    expect(
      fs.readFileSync(path.join(bundle, 'latex/thai/style.sty'), 'utf8')
    ).toBe(replacement);
    expect(
      fs.readFileSync(
        path.join(bundle, 'latex/thai/Sarabun-Regular.ttf'),
        'utf8'
      )
    ).toBe('font');
    expect(
      fs.readFileSync(path.join(f.source, 'Package-TH/style.sty'), 'utf8')
    ).toBe('style');
    const manifest = JSON.parse(
      fs.readFileSync(path.join(f.problem, 'Latex.json'), 'utf8')
    ) as {
      aliases: Record<string, string>;
      packageAliases: Record<string, string>;
    };
    expect(manifest.packageAliases['style']).toBe('latex/thai/style');
    expect(manifest.aliases['style']).toBeUndefined();
    expect(manifest.aliases['Package-TH']).toBe('latex/thai');
    expect(manifest.aliases['../../Package-TH']).toBe('latex/thai');
    expect(
      fs.readFileSync(path.join(bundle, 'odd-name.tex'), 'utf8')
    ).toContain('{Package-TH/}');
  });

  it('imports exmpfile inputs only and rejects paths escaping the problem', () => {
    const f = fixture();
    const entry = path.join(f.source, 'Day 1/Problem A/odd-name.tex');
    const document = fs
      .readFileSync(entry, 'utf8')
      .replace(
        String.raw`\exmp{1}{2}\exmp{3}{}`,
        String.raw`\exmpfile{sample.in}{missing-answer.out}`
      );
    fs.writeFileSync(entry, document);
    fs.writeFileSync(
      path.join(f.source, 'Day 1/Problem A/sample.in'),
      ' 2\n3 4\n'
    );
    importOverleaf('group', f.source, { target: f.target });
    expect(
      fs.readFileSync(path.join(f.problem, 'manual/tests/sample-1.in'), 'utf8')
    ).toBe(' 2\n3 4\n');
    expect(fs.readdirSync(path.join(f.problem, 'manual/tests'))).toEqual([
      'sample-1.in',
    ]);
    fs.writeFileSync(
      entry,
      document.replace('{sample.in}', '{../../../outside.in}')
    );
    expect(() =>
      importOverleaf('group', f.source, {
        target: path.join(f.root, 'Escaping input'),
      })
    ).toThrow(/escapes/i);
  });

  it('rejects a missing stylesheet override before creating the target', () => {
    const f = fixture();
    const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
      latex: { profiles: Record<string, { stylesheet?: string }> };
    };
    config.latex.profiles['thai'].stylesheet = 'missing.sty';
    fs.writeFileSync(f.config, JSON.stringify(config));
    expect(() =>
      importOverleaf('group', f.source, { target: f.target })
    ).toThrow(/package entry/i);
    expect(fs.existsSync(f.target)).toBe(false);
  });

  it('imports no .out files and writes an empty sample input as zero bytes', () => {
    const f = fixture();
    const entry = path.join(f.source, 'Day 1/Problem A/odd-name.tex');
    fs.writeFileSync(
      entry,
      fs.readFileSync(entry, 'utf8').replace('\\exmp{1}{2}', '\\exmp{}{2}')
    );
    importOverleaf('group', f.source, { target: f.target });
    const manual = path.join(f.problem, 'manual/tests');
    expect(fs.statSync(path.join(manual, 'sample-1.in')).size).toBe(0);
    expect(fs.readdirSync(manual).some(name => name.endsWith('.out'))).toBe(
      false
    );
    const config = JSON.parse(
      fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
    ) as { testsets: { manualTests: Record<string, unknown>[] }[] };
    expect(
      config.testsets[0].manualTests.every(
        test => !Object.hasOwn(test, 'output')
      )
    ).toBe(true);
    expect(
      (
        JSON.parse(
          fs.readFileSync(path.join(f.target, 'Day 1/Problemset.json'), 'utf8')
        ) as { pdfOutput: string }
      ).pdfOutput
    ).toBe('output/pdfs');
  });

  it('keeps optional statement sections absent and task mode explicit', () => {
    const f = fixture();
    const entry = path.join(f.source, 'Day 1/Problem A/odd-name.tex');
    fs.writeFileSync(
      entry,
      fs
        .readFileSync(entry, 'utf8')
        .replace(
          '\\InputFile Input.\\OutputFile Output.',
          '\\Interaction Implement solve().'
        )
    );
    importOverleaf('group', f.source, { target: f.target });
    const config = JSON.parse(
      fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
    ) as {
      interactive: boolean;
      statements: { thai: Record<string, unknown> };
    };
    expect(config.statements.thai['input']).toBeUndefined();
    expect(config.statements.thai['output']).toBeUndefined();
    expect(config.interactive).toBe(false);
  });
  it('does not treat a source asset named Problemset.json as editable configuration', () => {
    const f = fixture();
    fs.writeFileSync(
      path.join(f.source, 'Day 1/Problem A/Problemset.json'),
      '{"pdfOutput":"original"}'
    );
    importOverleaf('group', f.source, { target: f.target });
    fs.writeFileSync(
      path.join(f.problem, 'statements/thai/source/Problemset.json'),
      '{"pdfOutput":"edited"}'
    );
    expect(() =>
      importOverleaf('group', f.source, { target: f.target, update: true })
    ).toThrow(/modified/i);
  });
  it('preserves an edited problemset PDF output path during reimport', () => {
    const f = fixture();
    importOverleaf('group', f.source, { target: f.target });
    const file = path.join(f.target, 'Day 1/Problemset.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    manifest['pdfOutput'] = 'release/pdfs';
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
    expect(() =>
      importOverleaf('group', f.source, { target: f.target, update: true })
    ).not.toThrow();
    expect(
      (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)[
        'pdfOutput'
      ]
    ).toBe('release/pdfs');
  });
  it('retains PDF figure assets but excludes an already compiled statement PDF', () => {
    const f = fixture();
    fs.writeFileSync(
      path.join(f.source, 'Day 1/Problem A/figure.pdf'),
      '%PDF-figure'
    );
    fs.writeFileSync(
      path.join(f.source, 'Day 1/Problem A/odd-name.pdf'),
      '%PDF-old-statement'
    );
    importOverleaf('group', f.source, { target: f.target });
    expect(
      fs.readFileSync(
        path.join(f.problem, 'statements/thai/source/figure.pdf'),
        'utf8'
      )
    ).toBe('%PDF-figure');
    expect(
      fs.existsSync(path.join(f.problem, 'statements/thai/source/odd-name.pdf'))
    ).toBe(false);
  });
  it('uses a problemset profile override for the default package aliases', () => {
    const f = fixture();
    fs.mkdirSync(path.join(f.source, 'Replacement'));
    fs.writeFileSync(
      path.join(f.source, 'Replacement/custom.sty'),
      'replacement'
    );
    const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
      latex: { profiles: Record<string, unknown> };
      problemsets: { latexProfile?: string }[];
    };
    config.latex.profiles['replacement'] = {
      directory: 'Replacement',
      entry: 'custom.sty',
    };
    config.problemsets[0].latexProfile = 'replacement';
    fs.writeFileSync(f.config, JSON.stringify(config));
    importOverleaf('group', f.source, { target: f.target });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(f.problem, 'Latex.json'), 'utf8')
    ) as { packageAliases: Record<string, string> };
    expect(manifest.packageAliases['../../Package-TH/style']).toBe(
      'latex/replacement/custom'
    );
  });

  it('rejects duplicate IDs and unmanaged collisions without replacing the destination', () => {
    const f = fixture();
    importOverleaf('group', f.source, { target: f.target });
    fs.writeFileSync(
      path.join(f.problem, 'statements/thai/source/new.png'),
      'local'
    );
    fs.writeFileSync(
      path.join(f.source, 'Day 1/Problem A/new.png'),
      'incoming'
    );
    expect(() =>
      importOverleaf('group', f.source, { target: f.target, update: true })
    ).toThrow(/unmanaged/);
    expect(
      fs.readFileSync(
        path.join(f.problem, 'statements/thai/source/new.png'),
        'utf8'
      )
    ).toBe('local');
    const config = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
      problemsets: unknown[];
    };
    config.problemsets.push(config.problemsets[0]);
    fs.writeFileSync(f.config, JSON.stringify(config));
    expect(() =>
      importOverleaf('group', f.source, { target: f.target })
    ).toThrow(/duplicate/i);
  });
  it('imports a group without compilation, retains resources and incomplete samples', () => {
    const f = fixture();
    const report = importOverleaf('group', f.source, { target: f.target });
    expect(report.problems).toHaveLength(1);
    expect(report.warnings.join(' ')).not.toMatch(/no answer/);
    expect(fs.existsSync(path.join(f.target, 'Group.json'))).toBe(true);
    expect(
      fs.readFileSync(
        path.join(f.problem, 'statements/thai/source/latex/thai/style.sty'),
        'utf8'
      )
    ).toBe('style');
    const config = JSON.parse(
      fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
    ) as {
      solutions: unknown[];
      timeLimit: number;
      statements: { thai: { legend: string } };
    };
    expect(config.timeLimit).toBe(1000);
    expect(config.solutions).toEqual([]);
    expect(config.statements.thai.legend).toBe('./statements/thai/legend.tex');
    expect(
      fs.existsSync(path.join(f.problem, 'manual/tests/sample-2.out'))
    ).toBe(false);
    expect(
      [...fs.readdirSync(path.join(f.problem, 'build'))].some(x =>
        x.endsWith('.pdf')
      )
    ).toBe(false);
    fs.rmSync(f.source, { recursive: true });
    expect(fs.existsSync(path.join(f.problem, 'Latex.json'))).toBe(true);
  });

  it('dry-run writes nothing and reports the same plan', () => {
    const f = fixture();
    expect(
      importOverleaf('group', f.source, { target: f.target, dryRun: true })
        .problems
    ).toHaveLength(1);
    expect(fs.existsSync(f.target)).toBe(false);
  });

  it('supports standalone problemset and problem imports from the root config', () => {
    const f = fixture();
    importOverleaf('problemset', path.join(f.source, 'Day 1'), {
      config: f.config,
      target: f.target,
    });
    expect(fs.existsSync(path.join(f.target, 'Problemset.json'))).toBe(true);
    const destination = path.join(f.root, 'Standalone');
    importOverleaf('problem', path.join(f.source, 'Day 1/Problem A'), {
      config: f.config,
      target: destination,
    });
    expect(fs.existsSync(path.join(destination, 'Config.json'))).toBe(true);
  });

  it('protects handwritten edits and preserves unmanaged solutions on update', () => {
    const f = fixture();
    importOverleaf('group', f.source, { target: f.target });
    const solution = path.join(f.problem, 'solutions/main.cpp');
    fs.writeFileSync(solution, 'handwritten');
    importOverleaf('group', f.source, { target: f.target, update: true });
    expect(fs.readFileSync(solution, 'utf8')).toBe('handwritten');
    fs.appendFileSync(path.join(f.problem, 'Config.json'), '\n ');
    expect(() =>
      importOverleaf('group', f.source, {
        target: f.target,
        update: true,
        dryRun: true,
      })
    ).toThrow(/modified/i);
    expect(() =>
      importOverleaf('group', f.source, { target: f.target, update: true })
    ).toThrow(/modified/i);
  });

  it('rejects overlapping roots, source symlinks and invalid configs before writing', () => {
    const f = fixture();
    expect(() =>
      importOverleaf('group', f.source, {
        target: path.join(f.source, 'generated'),
      })
    ).toThrow(/overlap/i);
    fs.symlinkSync(
      path.join(f.source, 'Package-TH/style.sty'),
      path.join(f.source, 'Day 1/Problem A/link.sty')
    );
    expect(() =>
      importOverleaf('group', f.source, { target: f.target })
    ).toThrow(/symlink/i);
    expect(fs.existsSync(f.target)).toBe(false);
    fs.writeFileSync(f.config, '{"version": 99}');
    expect(() =>
      importOverleaf('group', f.source, { target: f.target })
    ).toThrow(/version/i);
  });
});

it('imports explicit task modes without inferring them from statement prose', () => {
  const f = fixture();
  const settings = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
    problemsets: { problems?: { source: string; taskType: string }[] }[];
  };
  settings.problemsets[0].problems = [
    { source: 'Day 1/Problem A', taskType: 'communication' },
  ];
  fs.writeFileSync(f.config, JSON.stringify(settings));
  importOverleaf('group', f.source, { target: f.target });
  const imported = JSON.parse(
    fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
  ) as { taskType: string; interactive: boolean };
  expect(imported.taskType).toBe('communication');
  expect(imported.interactive).toBe(false);
  settings.problemsets[0].problems[0].taskType = 'unknown';
  fs.writeFileSync(f.config, JSON.stringify(settings));
  expect(() =>
    importOverleaf('group', f.source, { target: path.join(f.root, 'invalid') })
  ).toThrow(/taskType/);
});

it('defaults to the entire coded English name without generating body sections or examples', () => {
  const f = fixture();
  const entry = path.join(f.source, 'Day 1/Problem A/odd-name.tex');
  fs.writeFileSync(
    entry,
    fs
      .readFileSync(entry, 'utf8')
      .replace(
        '{256 megabytes}{Title}',
        '{256 megabytes}{C001 - Entire English Name}'
      )
  );
  rawImportOverleaf('group', f.source, { target: f.target });
  const config = JSON.parse(
    fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
  ) as { statements: unknown; testsets: { manualTests: unknown[] }[] };
  expect(config.statements).toEqual({
    thai: { name: 'C001 - Entire English Name', encoding: 'UTF-8' },
  });
  expect(config.testsets[0].manualTests).toEqual([]);
  expect(fs.readdirSync(path.join(f.problem, 'manual/tests'))).toEqual([]);
  expect(
    fs.existsSync(path.join(f.problem, 'statements/thai/legend.tex'))
  ).toBe(false);
});

it('uses the coded TeX English name despite display overrides and ignores unrequested examples', () => {
  const f = fixture();
  const entry = path.join(f.source, 'Day 1/Problem A/odd-name.tex');
  fs.writeFileSync(
    entry,
    fs
      .readFileSync(entry, 'utf8')
      .replace('{256 megabytes}{Title}', '{256 megabytes}{C001 - Exact Name}')
      .replace(
        String.raw`\exmp{1}{2}\exmp{3}{}`,
        String.raw`\exmp\InputMacro\OutputMacro`
      )
  );
  const settings = JSON.parse(fs.readFileSync(f.config, 'utf8')) as {
    problemsets: { problems?: { source: string; name: string }[] }[];
  };
  settings.problemsets[0].problems = [
    { source: 'Day 1/Problem A', name: 'Display override' },
  ];
  fs.writeFileSync(f.config, JSON.stringify(settings));
  rawImportOverleaf('group', f.source, { target: f.target });
  const c = JSON.parse(
    fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
  ) as { statements: unknown };
  expect(c.statements).toEqual({
    thai: { name: 'C001 - Exact Name', encoding: 'UTF-8' },
  });
});
it('retains the exact English name when Thai statement content is explicitly requested', () => {
  const f = fixture();
  rawImportOverleaf('group', f.source, {
    target: f.target,
    statementContent: true,
  });
  const c = JSON.parse(
    fs.readFileSync(path.join(f.problem, 'Config.json'), 'utf8')
  ) as {
    statements: { english?: { name: string }; thai?: { legend: string } };
  };
  expect(c.statements.english).toBeUndefined();
  expect(c.statements.thai).toMatchObject({ name: 'Title' });
  expect(c.statements.thai?.legend).toBe('./statements/thai/legend.tex');
});
