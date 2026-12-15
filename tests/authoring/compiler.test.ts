import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { compileTarget } from '../../src/authoring/compiler';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'latex-build-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'statements/source/latex/thai'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(root, 'statements/source/main.tex'),
    '\\usepackage{../../Package-TH/style}'
  );
  fs.writeFileSync(
    path.join(root, 'statements/source/latex/thai/style.sty'),
    '\\newfontfamily\\thaifont[Path=../../Package-TH/]{Font.ttf}'
  );
  fs.writeFileSync(
    path.join(root, 'Latex.json'),
    JSON.stringify({
      version: 1,
      kind: 'problem',
      name: 'Thai',
      entry: 'statements/source/main.tex',
      engine: 'xelatex',
      aliases: { '../../Package-TH': 'latex/thai' },
    })
  );
  return root;
}

describe('explicit PDF compilation', () => {
  it('stages the current style macro without modifying source definitions', async () => {
    const root = fixture();
    const bundle = path.join(root, 'statements/source');
    const source = String.raw`\newcommand{\StyleResourcePath}{Package-TH/}
\usepackage{style}
\includegraphics{style/logo.png}
\input{style/section.tex}
\contestheader{}{Set}{}{Code}{Thai}`;
    const style = String.raw`\providecommand{\StyleResourcePath}{../../Package-TH/}
\newfontfamily\thaifont[Path=\StyleResourcePath]{Sarabun-Regular.ttf}`;
    fs.writeFileSync(path.join(bundle, 'main.tex'), source);
    fs.writeFileSync(path.join(bundle, 'latex/thai/style.sty'), style);
    fs.writeFileSync(
      path.join(bundle, 'latex/thai/Sarabun-Regular.ttf'),
      'font'
    );
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'Latex.json'), 'utf8')
    ) as {
      aliases: Record<string, string>;
      packageAliases: Record<string, string>;
    };
    Object.assign(manifest.aliases, {
      'Package-TH': 'latex/thai',
    });
    manifest.packageAliases = { style: 'latex/thai/style' };
    fs.writeFileSync(path.join(root, 'Latex.json'), JSON.stringify(manifest));
    const result = await compileTarget(root, {}, job => {
      expect(fs.readFileSync(path.join(job.cwd, 'main.tex'), 'utf8')).toContain(
        '{latex/thai/}'
      );
      expect(fs.readFileSync(path.join(job.cwd, 'main.tex'), 'utf8')).toContain(
        '{latex/thai/style}'
      );
      expect(fs.readFileSync(path.join(job.cwd, 'main.tex'), 'utf8')).toContain(
        '\\includegraphics{style/logo.png}'
      );
      expect(fs.readFileSync(path.join(job.cwd, 'main.tex'), 'utf8')).toContain(
        '\\input{style/section.tex}'
      );
      expect(
        fs.readFileSync(path.join(job.cwd, 'latex/thai/style.sty'), 'utf8')
      ).toContain('{latex/thai/}');
      fs.writeFileSync(job.pdf, '%PDF-style');
      return Promise.resolve('ok');
    });
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(bundle, 'main.tex'), 'utf8')).toBe(source);
    expect(
      fs.readFileSync(path.join(bundle, 'latex/thai/style.sty'), 'utf8')
    ).toBe(style);
  });

  it('uses collection IDs for legacy statements in equal-named folders', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'latex-custom-ids-'));
    roots.push(root);
    for (const relative of ['first/a', 'second/a'])
      fs.cpSync(fixture(), path.join(root, relative), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'Problemset.json'),
      JSON.stringify({
        version: 1,
        kind: 'problemset',
        entries: [
          { id: 'alpha', path: 'first/a' },
          { id: 'beta', path: 'second/a' },
        ],
      })
    );
    const result = await compileTarget(root, {}, job => {
      fs.writeFileSync(job.pdf, '%PDF-legacy');
      return Promise.resolve('ok');
    });
    expect(result.ok).toBe(true);
    expect(fs.existsSync(path.join(root, 'output/pdfs/alpha.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'output/pdfs/beta.pdf'))).toBe(true);
  });
  it('records the sixth header argument as the user-facing PDF filename', async () => {
    const root = fixture();
    fs.appendFileSync(
      path.join(root, 'statements/source/main.tex'),
      '\n\\contestheader{}{Set}{}{Code}{Thai}{D101 - Yorushika}'
    );
    const result = await compileTarget(root, {}, job => {
      fs.writeFileSync(job.pdf, '%PDF-header');
      return Promise.resolve('ok');
    });
    expect(result.results[0]?.pdfName).toBe('D101-Yorushika.pdf');
  });
  it.each([false, true])(
    'rejects %s dangling output symlinks without touching their targets',
    async dangling => {
      const root = fixture();
      fs.mkdirSync(path.join(root, 'build'));
      const external = path.join(
        path.dirname(root),
        path.basename(root) + '-external.txt'
      );
      if (!dangling) fs.writeFileSync(external, 'handwritten');
      fs.symlinkSync(external, path.join(root, 'build/latex.log'));
      try {
        const result = await compileTarget(root, {}, () =>
          Promise.reject(new Error('not called'))
        );
        expect(result.ok).toBe(false);
        expect(result.results[0]?.error).toMatch(/symlink/i);
        expect(fs.existsSync(external)).toBe(!dangling);
        if (!dangling)
          expect(fs.readFileSync(external, 'utf8')).toBe('handwritten');
      } finally {
        fs.rmSync(external, { force: true });
      }
    }
  );
  it('retains resources above a nested document entry within its source bundle', async () => {
    const root = fixture();
    const bundle = path.join(root, 'statements/source');
    fs.mkdirSync(path.join(bundle, 'nested'));
    fs.writeFileSync(
      path.join(bundle, 'nested/main.tex'),
      '\\usepackage{../../Package-TH/style}'
    );
    fs.writeFileSync(
      path.join(root, 'Latex.json'),
      JSON.stringify({
        version: 1,
        kind: 'problem',
        name: 'Nested',
        sourceRoot: 'statements/source',
        entry: 'statements/source/nested/main.tex',
        engine: 'xelatex',
        aliases: { '../../Package-TH': '../latex/thai' },
      })
    );
    const result = await compileTarget(root, {}, job => {
      expect(fs.existsSync(path.join(job.cwd, '../latex/thai/style.sty'))).toBe(
        true
      );
      fs.writeFileSync(job.pdf, '%PDF-nested');
      return Promise.resolve('ok');
    });
    expect(result.ok).toBe(true);
  });
  it('stages source and nested styles, redirects paths and retains originals', async () => {
    const root = fixture();
    let calls = 0;
    const result = await compileTarget(root, {}, job => {
      calls++;
      expect(fs.readFileSync(path.join(job.cwd, 'main.tex'), 'utf8')).toContain(
        'latex/thai/style'
      );
      expect(
        fs.readFileSync(path.join(job.cwd, 'latex/thai/style.sty'), 'utf8')
      ).toBe('\\newfontfamily\\thaifont[Path=latex/thai/]{Font.ttf}');
      fs.writeFileSync(job.pdf, '%PDF-test');
      return Promise.resolve('compiled');
    });
    expect(calls).toBe(2);
    expect(result.ok).toBe(true);
    expect(
      fs.readFileSync(path.join(root, 'build/statement.pdf'), 'utf8')
    ).toBe('%PDF-test');
    expect(
      fs.readFileSync(path.join(root, 'statements/source/main.tex'), 'utf8')
    ).toContain('../../Package-TH/style');
  });

  it('fails when the engine is absent and marks a stale output as failed', async () => {
    const root = fixture();
    fs.mkdirSync(path.join(root, 'build'));
    fs.writeFileSync(path.join(root, 'build/statement.pdf'), '%PDF-old');
    const result = await compileTarget(root, {}, () =>
      Promise.reject(
        Object.assign(new Error('spawn xelatex ENOENT'), { code: 'ENOENT' })
      )
    );
    expect(result.ok).toBe(false);
    expect(result.results[0]).toMatchObject({ ok: false, exitCode: 3 });
    expect(result.results[0]?.error).toMatch(/XeLaTeX.*PATH/i);
    expect(fs.existsSync(path.join(root, 'build/statement.pdf'))).toBe(false);
    expect(
      fs.readFileSync(path.join(root, 'build/latex.log'), 'utf8')
    ).toContain('ENOENT');
  });

  it('rejects missing/corrupt PDFs even after a successful engine exit', async () => {
    const root = fixture();
    const result = await compileTarget(root, {}, () =>
      Promise.resolve('success without PDF')
    );
    expect(result.ok).toBe(false);
    expect(result.results[0]?.error).toMatch(/PDF/);
  });

  it('rejects malformed/escaping manifests before reading outside the problem', async () => {
    const root = fixture();
    fs.writeFileSync(
      path.join(root, 'Latex.json'),
      JSON.stringify({
        version: 1,
        kind: 'problem',
        entry: '../outside.tex',
        aliases: {},
        engine: 'xelatex',
      })
    );
    const result = await compileTarget(root);
    expect(result.ok).toBe(false);
    expect(result.results[0]?.error).toMatch(/escapes/);
  });

  it('continues a batch while preserving individual failure statuses', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'latex-batch-'));
    roots.push(root);
    const first = fixture(),
      second = fixture();
    fs.cpSync(first, path.join(root, 'first'), { recursive: true });
    fs.cpSync(second, path.join(root, 'second'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'Problemset.json'),
      JSON.stringify({
        version: 1,
        kind: 'problemset',
        name: 'Set',
        entries: [
          { id: 'first', path: 'first' },
          { id: 'second', path: 'second' },
        ],
      })
    );
    let calls = 0;
    const result = await compileTarget(root, {}, job => {
      if (++calls > 2) return Promise.reject(new Error('Bad font'));
      fs.writeFileSync(job.pdf, '%PDF-test');
      return Promise.resolve('ok');
    });
    expect(result.ok).toBe(false);
    expect(result.results.map(item => item.ok)).toEqual([true, false]);
    expect(result.collections[0]?.pdfs).toHaveLength(1);
    expect(fs.existsSync(path.join(root, 'output/pdfs/first.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'output/pdfs/second.pdf'))).toBe(
      false
    );
  });

  it('reports a blocked build directory and continues the rest of a batch', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'latex-blocked-'));
    roots.push(root);
    const first = fixture(),
      second = fixture();
    fs.cpSync(first, path.join(root, 'first'), { recursive: true });
    fs.cpSync(second, path.join(root, 'second'), { recursive: true });
    fs.writeFileSync(path.join(root, 'first/build'), 'handwritten file');
    fs.writeFileSync(
      path.join(root, 'Problemset.json'),
      JSON.stringify({
        version: 1,
        kind: 'problemset',
        entries: [
          { id: 'first', path: 'first' },
          { id: 'second', path: 'second' },
        ],
      })
    );
    const result = await compileTarget(root, {}, job => {
      fs.writeFileSync(job.pdf, '%PDF-good');
      return Promise.resolve('ok');
    });
    expect(result.results.map(item => item.ok)).toEqual([false, true]);
    expect(fs.readFileSync(path.join(root, 'first/build'), 'utf8')).toBe(
      'handwritten file'
    );
  });
});
