import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { compileTarget, type CompileOptions } from './compiler';
import {
  component,
  inside,
  invalid,
  json,
  object,
  readJson,
  string,
} from './files';
import { statementReleaseName, statementPdfFilename } from './tex';
import { publicAttachmentArchiveName } from './gather';

const RECEIPT = '.polyman-drive-upload.json';
const digest = (data: Buffer) =>
  crypto.createHash('sha256').update(data).digest('hex');

function overlaps(a: string, b: string): boolean {
  const contains = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return (
      relative === '' ||
      (!relative.startsWith('..' + path.sep) &&
        relative !== '..' &&
        !path.isAbsolute(relative))
    );
  };
  return contains(a, b) || contains(b, a);
}

function ownedPath(name: string): void {
  const parts = name.split('/');
  if (parts.length > 2 || !/\.(pdf|zip)$/.test(name))
    invalid('Invalid Drive receipt filename');
  for (const part of parts) component(part);
}

/** Never copy a symlink, even if it is unrelated to the managed release. */
function checkTree(directory: string): void {
  if (!fs.existsSync(directory)) return;
  if (!fs.statSync(directory).isDirectory())
    invalid(`Expected directory: ${directory}`);
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = inside(directory, entry.name);
    if (entry.isDirectory()) checkTree(file);
    else if (!entry.isFile()) invalid(`Unsupported Drive output: ${file}`);
  }
}

/** Replace owned nested files in a staged tree while preserving unrelated data. */
function publish(directory: string, incoming: Map<string, Buffer>): void {
  checkTree(directory);
  const old = new Map<string, string>();
  const receipt = inside(directory, RECEIPT);
  if (fs.existsSync(receipt)) {
    const state = object(readJson(receipt), 'Drive receipt');
    if (state['version'] !== 1) invalid('Unsupported Drive receipt version');
    for (const [name, value] of Object.entries(
      object(state['files'], 'Drive receipt files')
    )) {
      ownedPath(name);
      old.set(name, string(value, 'Drive file hash'));
      const file = inside(directory, name);
      if (fs.existsSync(file) && digest(fs.readFileSync(file)) !== value)
        invalid(`Drive file was modified: ${file}`);
    }
  }
  for (const name of incoming.keys()) {
    ownedPath(name);
    if (fs.existsSync(inside(directory, name)) && !old.has(name))
      invalid(`Cannot overwrite unmanaged Drive file: ${name}`);
  }
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  const stage = fs.mkdtempSync(
    path.join(path.dirname(directory), '.polyman-drive-')
  );
  const backup = stage + '-previous';
  try {
    if (fs.existsSync(directory))
      fs.cpSync(directory, stage, { recursive: true });
    for (const name of old.keys()) {
      if (incoming.has(name)) continue;
      fs.rmSync(inside(stage, name), { force: true });
      let parent = path.dirname(inside(stage, name));
      while (
        parent !== stage &&
        fs.existsSync(parent) &&
        fs.readdirSync(parent).length === 0
      ) {
        fs.rmdirSync(parent);
        parent = path.dirname(parent);
      }
    }
    for (const [name, data] of incoming) {
      const file = inside(stage, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    fs.writeFileSync(
      path.join(stage, RECEIPT),
      json({
        version: 1,
        files: Object.fromEntries(
          [...incoming].map(([name, data]) => [name, digest(data)])
        ),
      })
    );
    const exists = fs.existsSync(directory);
    if (exists) fs.renameSync(directory, backup);
    try {
      fs.renameSync(stage, directory);
    } catch (error) {
      if (exists) fs.renameSync(backup, directory);
      throw error;
    }
    if (exists) fs.rmSync(backup, { recursive: true });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function releaseFile(directory: string, receipt: string, name: string): Buffer {
  const file = inside(directory, name);
  if (!fs.existsSync(file))
    return invalid(
      `Missing release file: ${file}. Run problemset output update first.`
    );
  const state = object(readJson(inside(directory, receipt)), 'Release receipt');
  if (state['version'] !== 1) invalid('Unsupported release receipt version');
  const expected = object(state['files'], 'Release files')[name];
  const data = fs.readFileSync(file);
  if (expected === undefined) invalid(`Unmanaged source release: ${file}`);
  if (digest(data) !== expected)
    invalid(`Source release was modified: ${file}`);
  return data;
}

/** Validate names and destinations before building or publishing. */
function layout(target: string) {
  const problemset = fs.realpathSync(path.resolve(target));
  const manifest = object(
    readJson(inside(problemset, 'Problemset.json')),
    'Problemset.json'
  );
  if (
    manifest['version'] !== 1 ||
    manifest['kind'] !== 'problemset' ||
    !Array.isArray(manifest['entries'])
  )
    return invalid('Expected a version-1 problemset with entries');
  const directory = inside(problemset, 'output/drive-upload');
  const pdfDirectory = inside(
    problemset,
    string(manifest['pdfOutput'] ?? 'output/pdfs', 'pdfOutput')
  );
  const zipDirectory = inside(problemset, 'output/attachements');
  if (
    overlaps(directory, pdfDirectory) ||
    overlaps(directory, zipDirectory) ||
    overlaps(pdfDirectory, zipDirectory)
  )
    invalid('Release output directories overlap');
  const ids = new Set<string>(),
    problems = new Set<string>(),
    names = new Set<string>();
  const members = manifest['entries'].map(value => {
    const entry = object(value, 'problemset entry');
    const id = component(string(entry['id'], 'entry.id'));
    const problem = inside(problemset, string(entry['path'], 'entry.path'));
    if (
      ids.has(id.toLowerCase()) ||
      problems.has(problem) ||
      problem === problemset
    )
      invalid('Duplicate or self-referencing problemset member');
    ids.add(id.toLowerCase());
    problems.add(problem);
    if (
      [directory, pdfDirectory, zipDirectory].some(output =>
        overlaps(problem, output)
      )
    )
      invalid('Release output overlaps a problem directory');
    const latex = object(readJson(inside(problem, 'Latex.json')), 'Latex.json');
    const text = fs.readFileSync(
      inside(problem, string(latex['entry'], 'LaTeX entry')),
      'utf8'
    );
    const name = component(statementReleaseName(text, id));
    const pdfName = statementPdfFilename(text, id);
    if (names.has(name.toLowerCase()) || names.has(pdfName.toLowerCase()))
      invalid(`Duplicate Drive problem name: ${name}`);
    names.add(name.toLowerCase());
    names.add(pdfName.toLowerCase());
    return { id, problem, name, pdfName };
  });
  checkTree(directory);
  return { problemset, directory, pdfDirectory, zipDirectory, members };
}

/** Arrange existing, receipt-verified local release artifacts for Drive upload. */
export function prepareDriveUpload(target: string) {
  const { problemset, directory, pdfDirectory, zipDirectory, members } =
    layout(target);
  // Validate every member/name before reading or replacing any output.
  const incoming = new Map<string, Buffer>();
  const items = members.map(member => {
    const { problem, name, pdfName } = member;
    const expectedZip = publicAttachmentArchiveName(problem, member.id);
    const hasZip = expectedZip !== undefined;
    const zipName =
      expectedZip ?? pdfName.replace(/\.pdf$/i, '-Attachments.zip');
    if (
      hasZip &&
      !fs.existsSync(inside(zipDirectory, '.polyman-attachments.json'))
    )
      invalid(`Missing attachment release: ${zipName}`);
    const prefix = hasZip ? name + '/' : '';
    const pdf = releaseFile(pdfDirectory, '.polyman-pdfs.json', pdfName);
    if (pdf.subarray(0, 5).toString() !== '%PDF-')
      invalid(`Invalid PDF: ${pdfName}`);
    incoming.set(prefix + pdfName, pdf);
    if (hasZip)
      incoming.set(
        prefix + zipName,
        releaseFile(zipDirectory, '.polyman-attachments.json', zipName)
      );
    return {
      ...member,
      pdf: path.join(directory, prefix + pdfName),
      ...(hasZip ? { archive: path.join(directory, prefix + zipName) } : {}),
    };
  });
  publish(directory, incoming);
  return { ok: true as const, problemset, directory, items };
}

/** Rebuild PDFs/public ZIPs, then publish the Drive layout only after success. */
export async function updateProblemsetOutput(
  target: string,
  options: CompileOptions = {},
  run?: Parameters<typeof compileTarget>[2]
) {
  layout(target);
  const build = await compileTarget(
    target,
    { ...options, collectOnFailure: false },
    run
  );
  if (!build.ok) return { ok: false as const, exitCode: build.exitCode, build };
  const driveUpload = prepareDriveUpload(target);
  return { ok: true as const, exitCode: 0, build, driveUpload };
}
