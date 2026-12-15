import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { gatherPdfs } from '../../src/authoring/gather';
import {
  prepareDriveUpload,
  updateProblemsetOutput,
} from '../../src/authoring/drive-upload';
import type { BuildResult } from '../../src/authoring/compiler';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drive upload '));
  roots.push(root);
  const results: BuildResult[] = [];
  for (const [id, title, attachments] of [
    ['a', 'C0001 - AplusB', false],
    ['b', 'C0002 - AxB', true],
  ] as const) {
    const problem = path.join(root, 'problems', id);
    fs.mkdirSync(path.join(problem, 'statements/source'), { recursive: true });
    fs.mkdirSync(path.join(problem, 'build'));
    fs.writeFileSync(
      path.join(problem, 'statements/source/main.tex'),
      `\\documentclass{article}\n\\begin{document}\n\\begin{problem}{Thai}{standard input}{standard output}{1 second}{256 megabytes}{${title}}\n\\end{problem}\n\\end{document}`
    );
    fs.writeFileSync(
      path.join(problem, 'Latex.json'),
      JSON.stringify({
        version: 1,
        kind: 'problem',
        name: 'Wrong metadata',
        entry: 'statements/source/main.tex',
        engine: 'xelatex',
        aliases: {},
      })
    );
    fs.writeFileSync(
      path.join(problem, 'Config.json'),
      JSON.stringify({ attachmentsRequired: attachments })
    );
    if (attachments) {
      fs.mkdirSync(path.join(problem, 'attachments'));
      fs.writeFileSync(path.join(problem, 'attachments/sample.in'), '2 3\n');
      fs.writeFileSync(path.join(problem, 'attachments/sample.out'), 'PRIVATE');
    }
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
        name: 'Wrong title',
        path: 'problems/' + id,
      })),
    })
  );
  expect(gatherPdfs(root, results)[0].ok).toBe(true);
  return { root, results, drive: path.join(root, 'output/drive-upload') };
}
function files(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.'))
    .map(e => path.relative(root, path.join(e.parentPath, e.name)))
    .sort();
}

describe('Drive release preparation', () => {
  it('uses coded TeX folders only for problems with public ZIPs and preserves bytes', () => {
    const { root, drive } = fixture();
    const report = prepareDriveUpload(root);
    expect(report.ok).toBe(true);
    expect(files(drive)).toEqual([
      'C0001-AplusB.pdf',
      'C0002 - AxB/C0002-AxB-Attachments.zip',
      'C0002 - AxB/C0002-AxB.pdf',
    ]);
    expect(fs.readFileSync(path.join(drive, 'C0001-AplusB.pdf'), 'utf8')).toBe(
      '%PDF-a'
    );
    expect(
      fs.readFileSync(path.join(drive, 'C0002 - AxB/C0002-AxB-Attachments.zip'))
    ).toEqual(
      fs.readFileSync(
        path.join(root, 'output/attachements/C0002-AxB-Attachments.zip')
      )
    );
    expect(
      fs
        .readFileSync(path.join(drive, 'C0002 - AxB/C0002-AxB-Attachments.zip'))
        .includes(Buffer.from('PRIVATE'))
    ).toBe(false);
  });
  it('cleans stale owned folders on selection changes and preserves unrelated files', () => {
    const { root, results, drive } = fixture();
    prepareDriveUpload(root);
    fs.writeFileSync(path.join(drive, 'my-notes.txt'), 'keep');
    fs.writeFileSync(
      path.join(results[1].problem, 'Config.json'),
      JSON.stringify({ attachmentsRequired: false })
    );
    gatherPdfs(root, results);
    prepareDriveUpload(root);
    expect(files(drive)).toEqual([
      'C0001-AplusB.pdf',
      'C0002-AxB.pdf',
      'my-notes.txt',
    ]);
    expect(fs.existsSync(path.join(drive, 'C0002 - AxB'))).toBe(false);
  });
  it('rejects modified managed and unmanaged destinations without partial changes', () => {
    const { root, drive } = fixture();
    fs.mkdirSync(drive);
    fs.writeFileSync(path.join(drive, 'C0001-AplusB.pdf'), 'manual');
    expect(() => prepareDriveUpload(root)).toThrow(/unmanaged/i);
    expect(files(drive)).toEqual(['C0001-AplusB.pdf']);
    fs.unlinkSync(path.join(drive, 'C0001-AplusB.pdf'));
    prepareDriveUpload(root);
    fs.writeFileSync(path.join(drive, 'C0001-AplusB.pdf'), 'edited');
    expect(() => prepareDriveUpload(root)).toThrow(/modified/i);
    expect(fs.readFileSync(path.join(drive, 'C0001-AplusB.pdf'), 'utf8')).toBe(
      'edited'
    );
  });
  it('rejects missing or modified source releases before replacing the previous layout', () => {
    const { root, drive } = fixture();
    prepareDriveUpload(root);
    const receipt = fs.readFileSync(
      path.join(drive, '.polyman-drive-upload.json')
    );
    const pdf = path.join(root, 'output/pdfs/C0001-AplusB.pdf');
    fs.writeFileSync(pdf, '%PDF-modified');
    expect(() => prepareDriveUpload(root)).toThrow(/modified/i);
    fs.unlinkSync(pdf);
    expect(() => prepareDriveUpload(root)).toThrow(/missing/i);
    expect(
      fs.readFileSync(path.join(drive, '.polyman-drive-upload.json'))
    ).toEqual(receipt);
  });
  it('rejects symlinks anywhere in the destination and unsafe or duplicate TeX names', () => {
    const { root, results, drive } = fixture();
    fs.mkdirSync(drive);
    fs.symlinkSync('../../Problemset.json', path.join(drive, 'link'));
    expect(() => prepareDriveUpload(root)).toThrow(/symlink/i);
    fs.unlinkSync(path.join(drive, 'link'));
    const entry = path.join(results[1].problem, 'statements/source/main.tex');
    fs.writeFileSync(
      entry,
      fs.readFileSync(entry, 'utf8').replace('C0002 - AxB', 'C0001 - AplusB')
    );
    expect(() => prepareDriveUpload(root)).toThrow(/duplicate/i);
    fs.writeFileSync(
      entry,
      fs.readFileSync(entry, 'utf8').replace('C0001 - AplusB', '../escape')
    );
    expect(() => prepareDriveUpload(root)).toThrow(/path component/i);
  });
  it('rejects overlapping release outputs', () => {
    const { root } = fixture();
    const file = path.join(root, 'Problemset.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    manifest['pdfOutput'] = 'output/drive-upload/pdfs';
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(() => prepareDriveUpload(root)).toThrow(/overlap/i);
  });
});

describe('update all release outputs', () => {
  it('builds current PDFs and ZIPs before arranging the Drive layout', async () => {
    const { root, drive } = fixture();
    const result = await updateProblemsetOutput(root, {}, job => {
      fs.writeFileSync(job.pdf, '%PDF-new');
      return Promise.resolve('compiled');
    });
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(drive, 'C0001-AplusB.pdf'), 'utf8')).toBe(
      '%PDF-new'
    );
    expect(files(drive)).toHaveLength(3);
  });
  it('reports compiler failure and keeps the previous Drive release', async () => {
    const { root, drive } = fixture();
    prepareDriveUpload(root);
    const result = await updateProblemsetOutput(root, {}, () =>
      Promise.reject(new Error('compile failed'))
    );
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(
      fs.readFileSync(path.join(root, 'output/pdfs/C0001-AplusB.pdf'), 'utf8')
    ).toBe('%PDF-a');
    expect(fs.readFileSync(path.join(drive, 'C0001-AplusB.pdf'), 'utf8')).toBe(
      '%PDF-a'
    );
  });
});

it('requires an attachment release for a function task with public files', () => {
  const { root, results } = fixture();
  fs.writeFileSync(
    path.join(results[1].problem, 'Config.json'),
    JSON.stringify({ taskType: 'function' })
  );
  fs.unlinkSync(
    path.join(root, 'output/attachements/.polyman-attachments.json')
  );
  expect(() => prepareDriveUpload(root)).toThrow(/missing.*attachment/i);
});

it('rejects output overlap before rebuilding any PDF', async () => {
  const { root, results } = fixture();
  const file = path.join(root, 'Problemset.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
    string,
    unknown
  >;
  manifest['pdfOutput'] = 'output/drive-upload/pdfs';
  fs.writeFileSync(file, JSON.stringify(manifest));
  await expect(
    updateProblemsetOutput(root, {}, job => {
      fs.writeFileSync(job.pdf, '%PDF-replaced');
      return Promise.resolve('built');
    })
  ).rejects.toThrow(/overlap/i);
  expect(fs.readFileSync(results[0].pdf!, 'utf8')).toBe('%PDF-a');
});
