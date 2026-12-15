import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  gatherPdfs,
  zipProblemsetAttachments,
} from '../../src/authoring/gather';
import type { BuildResult } from '../../src/authoring/compiler';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-gather-'));
  roots.push(root);
  const results: BuildResult[] = [];
  for (const id of ['a', 'b']) {
    const problem = path.join(root, 'problems', id);
    fs.mkdirSync(path.join(problem, 'build'), { recursive: true });
    fs.writeFileSync(
      path.join(problem, 'Latex.json'),
      JSON.stringify({ version: 1, kind: 'problem', name: 'Same title' })
    );
    const pdf = path.join(problem, 'build/statement.pdf');
    fs.writeFileSync(pdf, '%PDF-' + id);
    results.push({ problem, pdf, ok: true, exitCode: 0 });
  }
  fs.writeFileSync(
    path.join(root, 'Problemset.json'),
    JSON.stringify({
      version: 1,
      kind: 'problemset',
      name: 'Set',
      entries: ['a', 'b'].map(id => ({
        id,
        name: 'Same title',
        path: 'problems/' + id,
      })),
    })
  );
  return { root, results };
}

function zipMembers(file: string): Record<string, string> {
  const data = fs.readFileSync(file);
  const members: Record<string, string> = {};
  let offset = 0;
  while (data.readUInt32LE(offset) === 0x04034b50) {
    const length = data.readUInt32LE(offset + 18);
    const nameLength = data.readUInt16LE(offset + 26);
    const extraLength = data.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLength + extraLength;
    const name = data
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString();
    members[name] = data.subarray(start, start + length).toString();
    offset = start + length;
  }
  expect(data.readUInt32LE(offset)).toBe(0x02014b50);
  return members;
}

describe('problemset PDF collection', () => {
  it('creates separate problem ZIPs with public files at each archive root', () => {
    const { root, results } = fixture();
    for (const result of results) {
      fs.mkdirSync(path.join(result.problem, 'attachments/nested'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(result.problem, 'attachments/nested/solution.cpp'),
        'public stub'
      );
      fs.writeFileSync(
        path.join(result.problem, 'attachments/sample.in'),
        'sample'
      );
      fs.mkdirSync(path.join(result.problem, 'solutions'));
      fs.writeFileSync(
        path.join(result.problem, 'solutions/main.cpp'),
        'private model'
      );
      fs.writeFileSync(
        path.join(result.problem, 'attachments.zip'),
        'old archive'
      );
    }
    const report = gatherPdfs(root, results)[0];
    expect(report?.ok).toBe(true);
    for (const id of ['a', 'b'])
      expect(
        zipMembers(
          path.join(root, 'output/attachements', id + '-Attachments.zip')
        )
      ).toEqual({
        'nested/solution.cpp': 'public stub',
        'sample.in': 'sample',
      });
    expect(report?.attachments?.archives.map(a => a.id)).toEqual(['a', 'b']);
    expect(fs.existsSync(path.join(root, 'output/attachment.zip'))).toBe(false);
  });

  it('rejects symlinked public files before producing a release', () => {
    const { root, results } = fixture();
    fs.mkdirSync(path.join(results[0].problem, 'attachments'));
    fs.symlinkSync(
      '../Latex.json',
      path.join(results[0].problem, 'attachments/leak')
    );
    expect(gatherPdfs(root, results)[0]?.error).toMatch(/symlink/i);
    expect(fs.existsSync(path.join(root, 'output/attachements'))).toBe(false);
  });

  it('preserves executable permissions and UTF-8 attachment names in the ZIP directory', () => {
    const { root, results } = fixture();
    const attachments = path.join(results[0].problem, 'attachments');
    fs.mkdirSync(attachments);
    fs.writeFileSync(path.join(attachments, 'รัน.sh'), '#!/bin/sh\n', {
      mode: 0o755,
    });
    expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
    const zip = fs.readFileSync(
      path.join(root, 'output/attachements/a-Attachments.zip')
    );
    expect(
      zipMembers(path.join(root, 'output/attachements/a-Attachments.zip'))
    ).toEqual({
      'รัน.sh': '#!/bin/sh\n',
    });
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(zip.readUInt16LE(central + 8) & 0x800).toBe(0x800);
    expect((zip.readUInt32LE(central + 38) >>> 16) & 0o777).toBe(0o755);
  });

  it('skips empty problem archives and preserves custom PDF destinations', () => {
    const { root, results } = fixture();
    const file = path.join(root, 'Problemset.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    manifest['pdfOutput'] = 'release/statements';
    fs.writeFileSync(file, JSON.stringify(manifest));
    const report = gatherPdfs(root, results)[0];
    expect(report?.ok).toBe(true);
    expect(report?.attachments?.archives).toEqual([]);
    expect(
      fs
        .readdirSync(path.join(root, 'output/attachements'))
        .filter(f => f.endsWith('.zip'))
    ).toEqual([]);
    expect(fs.existsSync(path.join(root, 'release/statements/a.pdf'))).toBe(
      true
    );
  });

  it('packages required tasks, supports explicit opt-in/out, and removes stale owned ZIPs', () => {
    const { root, results } = fixture();
    for (const [i, result] of results.entries()) {
      fs.mkdirSync(path.join(result.problem, 'attachments'));
      fs.writeFileSync(
        path.join(result.problem, 'attachments/sample.in'),
        'public'
      );
      fs.writeFileSync(
        path.join(result.problem, 'Config.json'),
        JSON.stringify({
          name: i ? 'function' : 'standard',
          taskType: i ? 'function' : 'standard',
        })
      );
    }
    expect(
      gatherPdfs(root, results)[0]?.attachments?.archives.map(a => a.id)
    ).toEqual(['b']);
    fs.writeFileSync(
      path.join(results[0].problem, 'Config.json'),
      JSON.stringify({ name: 'standard', attachmentsRequired: true })
    );
    expect(
      gatherPdfs(root, results)[0]?.attachments?.archives.map(a => a.id)
    ).toEqual(['a', 'b']);
    fs.writeFileSync(
      path.join(results[1].problem, 'Config.json'),
      JSON.stringify({
        name: 'function',
        taskType: 'function',
        attachmentsRequired: false,
      })
    );
    expect(
      gatherPdfs(root, results)[0]?.attachments?.archives.map(a => a.id)
    ).toEqual(['a']);
    expect(
      fs.existsSync(path.join(root, 'output/attachements/b-Attachments.zip'))
    ).toBe(false);
  });

  it('refuses to overwrite modified or unmanaged problem ZIPs before replacing PDFs', () => {
    for (const managed of [true, false]) {
      const { root, results } = fixture();
      const zip = path.join(root, 'output/attachements/a-Attachments.zip');
      fs.mkdirSync(path.join(results[0].problem, 'attachments'));
      fs.writeFileSync(
        path.join(results[0].problem, 'attachments/sample.in'),
        'public'
      );
      if (managed) expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
      fs.mkdirSync(path.dirname(zip), { recursive: true });
      fs.writeFileSync(zip, 'user edit');
      fs.writeFileSync(results[0].pdf!, '%PDF-new');
      const report = gatherPdfs(root, results)[0];
      expect(report?.ok).toBe(false);
      expect(report?.error).toMatch(/modified|unmanaged/i);
      expect(fs.readFileSync(zip, 'utf8')).toBe('user edit');
      if (managed)
        expect(
          fs.readFileSync(path.join(root, 'output/pdfs/a.pdf'), 'utf8')
        ).toBe('%PDF-a');
    }
  });

  it('uses the filename captured during compilation without rereading the source', () => {
    const { root, results } = fixture();
    for (const [index, result] of results.entries()) {
      result.pdfName = `Compiled ${index}.pdf`;
      fs.writeFileSync(
        path.join(result.problem, 'Latex.json'),
        JSON.stringify({ version: 1, kind: 'problem', entry: 'removed.tex' })
      );
    }
    expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
    expect(fs.existsSync(path.join(root, 'output/pdfs/Compiled0.pdf'))).toBe(
      true
    );
  });
  it('migrates managed short PDF filenames to the sixth problem argument without changing bytes', () => {
    const { root, results } = fixture();
    expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
    for (const [index, result] of results.entries()) {
      fs.writeFileSync(
        path.join(result.problem, 'main.tex'),
        String.raw`\begin{problem}{หัวข้อไทย}{stdin}{stdout}{1 second}{256 megabytes}{C000${index + 1} - English Name}\end{problem}`
      );
      fs.writeFileSync(
        path.join(result.problem, 'Latex.json'),
        JSON.stringify({ version: 1, kind: 'problem', entry: 'main.tex' })
      );
    }
    expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
    expect(fs.existsSync(path.join(root, 'output/pdfs/a.pdf'))).toBe(false);
    expect(
      fs.readFileSync(
        path.join(root, 'output/pdfs/C0001-EnglishName.pdf'),
        'utf8'
      )
    ).toBe('%PDF-a');
  });
  it('names already compiled PDFs from the sixth header argument and rejects collisions', () => {
    const { root, results } = fixture();
    const header = (name: string) =>
      `\\contestheader{}{Set}{}{Code}{Thai}{${name}}`;
    for (const [index, result] of results.entries()) {
      fs.writeFileSync(
        path.join(result.problem, 'main.tex'),
        header(`D10${index + 1} - Name`)
      );
      fs.writeFileSync(
        path.join(result.problem, 'Latex.json'),
        JSON.stringify({ version: 1, kind: 'problem', entry: 'main.tex' })
      );
    }
    expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
    expect(
      fs.readFileSync(path.join(root, 'output/pdfs/D101-Name.pdf'), 'utf8')
    ).toBe('%PDF-a');
    for (const result of results)
      fs.writeFileSync(
        path.join(result.problem, 'main.tex'),
        header('Same name')
      );
    expect(gatherPdfs(root, results)[0]?.error).toMatch(
      /duplicate PDF filename/i
    );
    expect(fs.existsSync(path.join(root, 'output/pdfs/Samename.pdf'))).toBe(
      false
    );
  });
  it('rejects shared output directories across nested problemsets before copying', () => {
    const outer = fixture(),
      nested = fixture();
    const group = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-nested-group-'));
    roots.push(group);
    fs.cpSync(outer.root, path.join(group, 'outer'), { recursive: true });
    fs.cpSync(nested.root, path.join(group, 'outer/nested'), {
      recursive: true,
    });
    const file = path.join(group, 'outer/Problemset.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    manifest['pdfOutput'] = 'nested/output/pdfs';
    fs.writeFileSync(file, JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(group, 'Group.json'),
      JSON.stringify({
        version: 1,
        kind: 'group',
        entries: [
          { id: 'outer', path: 'outer' },
          { id: 'nested', path: 'outer/nested' },
        ],
      })
    );
    const results = [
      ...outer.results.map(r => ({
        ...r,
        problem: r.problem.replace(outer.root, path.join(group, 'outer')),
        pdf: r.pdf!.replace(outer.root, path.join(group, 'outer')),
      })),
      ...nested.results.map(r => ({
        ...r,
        problem: r.problem.replace(
          nested.root,
          path.join(group, 'outer/nested')
        ),
        pdf: r.pdf!.replace(nested.root, path.join(group, 'outer/nested')),
      })),
    ];
    const report = gatherPdfs(group, results);
    expect(report.every(r => !r.ok)).toBe(true);
    expect(report[0]?.error).toMatch(/overlap/i);
    expect(fs.existsSync(path.join(group, 'outer/nested/output/pdfs'))).toBe(
      false
    );
  });
  it('preflights another set attachment archive against PDF output directories', () => {
    const { root, results } = fixture();
    const nested = fixture();
    fs.cpSync(nested.root, path.join(root, 'nested'), { recursive: true });
    const manifestFile = path.join(root, 'Problemset.json');
    const manifest = JSON.parse(
      fs.readFileSync(manifestFile, 'utf8')
    ) as Record<string, unknown>;
    manifest['pdfOutput'] = 'nested/output/attachements';
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const group = fs.mkdtempSync(path.join(os.tmpdir(), 'release-group-'));
    roots.push(group);
    fs.cpSync(root, path.join(group, 'outer'), { recursive: true });
    fs.writeFileSync(
      path.join(group, 'Group.json'),
      JSON.stringify({
        version: 1,
        kind: 'group',
        entries: [
          { id: 'outer', path: 'outer' },
          { id: 'inner', path: 'outer/nested' },
        ],
      })
    );
    const remap = (r: BuildResult, source: string, destination: string) => ({
      ...r,
      problem: r.problem.replace(source, destination),
      pdf: r.pdf!.replace(source, destination),
    });
    const report = gatherPdfs(group, [
      ...results.map(r => remap(r, root, path.join(group, 'outer'))),
      ...nested.results.map(r =>
        remap(r, nested.root, path.join(group, 'outer/nested'))
      ),
    ]);
    expect(report.every(r => !r.ok)).toBe(true);
    expect(report[0]?.error).toMatch(/overlap/i);
    expect(fs.existsSync(path.join(group, 'outer/output'))).toBe(false);
    expect(fs.existsSync(path.join(group, 'outer/nested/output'))).toBe(false);
  });

  it('honors a problemset-relative pdfOutput and rejects escaping paths', () => {
    const { root, results } = fixture();
    const file = path.join(root, 'Problemset.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    manifest['pdfOutput'] = 'release/statements';
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(gatherPdfs(root, results)[0]?.directory).toBe(
      path.join(root, 'release/statements')
    );
    expect(fs.existsSync(path.join(root, 'release/statements/a.pdf'))).toBe(
      true
    );
    expect(fs.existsSync(path.join(root, 'output/pdfs'))).toBe(false);
    manifest['pdfOutput'] = '../outside';
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(gatherPdfs(root, results)[0]?.error).toMatch(/escapes/i);
  });
  it('collects distinct problem IDs and preserves unrelated files', () => {
    const { root, results } = fixture();
    fs.mkdirSync(path.join(root, 'output/pdfs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output/pdfs/handwritten.pdf'), 'keep');
    const report = gatherPdfs(root, results);
    expect(report[0]?.ok).toBe(true);
    expect(report[0]?.pdfs).toHaveLength(2);
    expect(fs.readFileSync(path.join(root, 'output/pdfs/a.pdf'), 'utf8')).toBe(
      '%PDF-a'
    );
    expect(fs.readFileSync(path.join(root, 'output/pdfs/b.pdf'), 'utf8')).toBe(
      '%PDF-b'
    );
    expect(
      fs.readFileSync(path.join(root, 'output/pdfs/handwritten.pdf'), 'utf8')
    ).toBe('keep');
  });

  it('removes only unchanged generated copies for failed rebuilds', () => {
    const { root, results } = fixture();
    gatherPdfs(root, results);
    results[1] = {
      problem: results[1].problem,
      ok: false,
      exitCode: 1,
      error: 'Bad TeX',
    };
    const report = gatherPdfs(root, results);
    expect(report[0]?.pdfs).toHaveLength(1);
    expect(report[0]?.skipped).toEqual([results[1].problem]);
    expect(fs.existsSync(path.join(root, 'output/pdfs/b.pdf'))).toBe(false);
    expect(fs.existsSync(results[1].problem + '/build/statement.pdf')).toBe(
      true
    );
  });

  it('rejects modified generated files, collisions and symlinked output directories', () => {
    const { root, results } = fixture();
    gatherPdfs(root, results);
    fs.writeFileSync(path.join(root, 'output/pdfs/a.pdf'), 'edited');
    expect(gatherPdfs(root, results)[0]?.error).toMatch(/modified/i);
    expect(fs.readFileSync(path.join(root, 'output/pdfs/a.pdf'), 'utf8')).toBe(
      'edited'
    );
    fs.rmSync(path.join(root, 'output/pdfs'), { recursive: true });
    fs.mkdirSync(path.join(root, 'output/pdfs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output/pdfs/a.pdf'), 'unmanaged');
    expect(gatherPdfs(root, results)[0]?.error).toMatch(/unmanaged/i);
    fs.rmSync(path.join(root, 'output/pdfs'), { recursive: true });
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-external-'));
    roots.push(external);
    fs.symlinkSync(external, path.join(root, 'output/pdfs'));
    expect(gatherPdfs(root, results)[0]?.error).toMatch(/symlink/i);
    expect(fs.readdirSync(external)).toEqual([]);
  });

  it('gathers separately for each problemset in a group, but not a single problem', () => {
    const first = fixture(),
      second = fixture();
    const group = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-group-'));
    roots.push(group);
    fs.cpSync(first.root, path.join(group, 'first'), { recursive: true });
    fs.cpSync(second.root, path.join(group, 'second'), { recursive: true });
    fs.writeFileSync(
      path.join(group, 'Group.json'),
      JSON.stringify({
        version: 1,
        kind: 'group',
        name: 'Group',
        entries: ['first', 'second'].map(id => ({ id, name: id, path: id })),
      })
    );
    const results = [
      ...first.results.map(r => ({
        ...r,
        problem: r.problem.replace(first.root, path.join(group, 'first')),
        pdf: r.pdf!.replace(first.root, path.join(group, 'first')),
      })),
      ...second.results.map(r => ({
        ...r,
        problem: r.problem.replace(second.root, path.join(group, 'second')),
        pdf: r.pdf!.replace(second.root, path.join(group, 'second')),
      })),
    ];
    expect(gatherPdfs(group, results).map(r => r.pdfs.length)).toEqual([2, 2]);
    expect(gatherPdfs(results[0].problem, results)).toEqual([]);
  });
});

describe('standalone problemset attachment ZIPs', () => {
  it('uses the TeX English name without spaces for both standalone ZIPs and PDFs', () => {
    const { root, results } = fixture();
    const problem = results[0].problem;
    fs.writeFileSync(
      path.join(problem, 'main.tex'),
      String.raw`\begin{problem}{ชื่อไทย}{stdin}{stdout}{1 second}{256 megabytes}{C0002 - AxB}\end{problem}`
    );
    fs.writeFileSync(
      path.join(problem, 'Latex.json'),
      JSON.stringify({ version: 1, kind: 'problem', entry: 'main.tex' })
    );
    fs.mkdirSync(path.join(problem, 'attachments'));
    fs.writeFileSync(path.join(problem, 'attachments/solution.cpp'), 'public');
    const report = zipProblemsetAttachments(root);
    expect(path.basename(report.archives[0].archive)).toBe(
      'C0002-AxB-Attachments.zip'
    );
    expect(gatherPdfs(root, results)[0]?.ok).toBe(true);
    expect(fs.existsSync(path.join(root, 'output/pdfs/C0002-AxB.pdf'))).toBe(
      true
    );
  });
  it('rejects colliding English ZIP names before publishing', () => {
    const { root, results } = fixture();
    for (const result of results) {
      fs.writeFileSync(
        path.join(result.problem, 'main.tex'),
        String.raw`\begin{problem}{ไทย}{stdin}{stdout}{1 second}{256 megabytes}{C0002 - AxB}\end{problem}`
      );
      fs.writeFileSync(
        path.join(result.problem, 'Latex.json'),
        JSON.stringify({ version: 1, kind: 'problem', entry: 'main.tex' })
      );
      fs.mkdirSync(path.join(result.problem, 'attachments'));
      fs.writeFileSync(
        path.join(result.problem, 'attachments/solution.cpp'),
        'public'
      );
    }
    expect(() => zipProblemsetAttachments(root)).toThrow(
      /duplicate attachment archive/i
    );
    expect(fs.existsSync(path.join(root, 'output/attachements'))).toBe(false);
  });

  it('packages public files for all enabled problems without any PDF or LaTeX manifest', () => {
    const { root, results } = fixture();
    for (const result of results) {
      fs.rmSync(path.join(result.problem, 'Latex.json'));
      fs.rmSync(path.join(result.problem, 'build'), { recursive: true });
      fs.writeFileSync(
        path.join(result.problem, 'Config.json'),
        JSON.stringify({ taskType: 'function' })
      );
      fs.mkdirSync(path.join(result.problem, 'attachments'));
      fs.writeFileSync(
        path.join(result.problem, 'attachments/solution.cpp'),
        'public stub'
      );
      fs.writeFileSync(
        path.join(result.problem, 'private-grader.cpp'),
        'private'
      );
    }
    const report = zipProblemsetAttachments(root);
    expect(report.ok).toBe(true);
    expect(report.archives.map(a => a.id)).toEqual(['a', 'b']);
    for (const archive of report.archives)
      expect(zipMembers(archive.archive)).toEqual({
        'solution.cpp': 'public stub',
      });
    expect(fs.existsSync(path.join(root, 'output/pdfs'))).toBe(false);
  });
  it('preserves PDFs, supports opt-out and removes only stale managed ZIPs', () => {
    const { root, results } = fixture();
    const pdf = path.join(root, 'output/pdfs/English Name.pdf');
    fs.mkdirSync(path.dirname(pdf), { recursive: true });
    fs.writeFileSync(pdf, '%PDF-unchanged');
    for (const result of results) {
      fs.writeFileSync(
        path.join(result.problem, 'Config.json'),
        JSON.stringify({ attachmentsRequired: true })
      );
      fs.mkdirSync(path.join(result.problem, 'attachments'));
      fs.writeFileSync(
        path.join(result.problem, 'attachments/readme.md'),
        'public'
      );
    }
    expect(zipProblemsetAttachments(root).archives).toHaveLength(2);
    fs.writeFileSync(
      path.join(results[1].problem, 'Config.json'),
      JSON.stringify({ attachmentsRequired: false })
    );
    const report = zipProblemsetAttachments(root);
    expect(report.archives.map(a => a.id)).toEqual(['a']);
    expect(
      fs.existsSync(path.join(root, 'output/attachements/b-Attachments.zip'))
    ).toBe(false);
    expect(fs.readFileSync(pdf, 'utf8')).toBe('%PDF-unchanged');
  });
  it('rejects unsafe public symlinks and leaves existing releases untouched', () => {
    const { root, results } = fixture();
    fs.mkdirSync(path.join(results[0].problem, 'attachments'));
    fs.writeFileSync(
      path.join(results[0].problem, 'attachments/public.txt'),
      'public'
    );
    zipProblemsetAttachments(root);
    const file = path.join(root, 'output/attachements/a-Attachments.zip');
    const before = fs.readFileSync(file);
    fs.symlinkSync(
      '../Latex.json',
      path.join(results[0].problem, 'attachments/leak')
    );
    expect(() => zipProblemsetAttachments(root)).toThrow(/symlink/i);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});

it('includes Windows helpers but excludes .out answers from public ZIPs', () => {
  const { root, results } = fixture();
  const folder = path.join(results[0].problem, 'attachments');
  fs.mkdirSync(folder);
  for (const [name, content] of Object.entries({
    'compile.sh': '#!/bin/sh\n',
    'compile.bat': '@echo off\r\n',
    'sample.in': 'input',
    'sample.out': 'private answer',
    'ANSWER.OUT': 'private answer',
  }))
    fs.writeFileSync(path.join(folder, name), content);
  const report = zipProblemsetAttachments(root);
  expect(zipMembers(report.archives[0].archive)).toEqual({
    'compile.bat': '@echo off\r\n',
    'compile.sh': '#!/bin/sh\n',
    'sample.in': 'input',
  });
});
