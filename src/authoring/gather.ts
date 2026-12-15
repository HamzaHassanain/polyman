import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { crc32 } from 'zlib';
import { exitCodeFor } from '../errors';
import {
  component,
  inside,
  invalid,
  json,
  object,
  readJson,
  string,
} from './files';
import { importedProblems } from './manifests';
import { taskType } from '../helpers/task-config';
import type ConfigFile from '../types';
import { statementPdfFilename } from './tex';
import type { BuildResult } from './compiler';

export interface PdfCollection {
  problemset: string;
  directory?: string;
  ok: boolean;
  exitCode: number;
  pdfs: { problem: string; pdf: string }[];
  skipped: string[];
  attachments?: {
    directory: string;
    archives: { id: string; problem: string; archive: string; files: number }[];
  };
  error?: string;
}

const RECEIPT = '.polyman-pdfs.json';
const ATTACHMENT_RECEIPT = '.polyman-attachments.json';
const hash = (data: Buffer) =>
  crypto.createHash('sha256').update(data).digest('hex');

function overlaps(first: string, second: string): boolean {
  const contains = (root: string, child: string) => {
    const relative = path.relative(root, child);
    return (
      relative === '' ||
      (!relative.startsWith('..' + path.sep) &&
        relative !== '..' &&
        !path.isAbsolute(relative))
    );
  };
  return contains(first, second) || contains(second, first);
}

interface PublicAttachment {
  data: Buffer;
  mode: number;
}

/** Stored UTF-8 ZIP, avoiding shell tools and preserving public file contents. */
function attachmentZip(files: Map<string, PublicAttachment>): Buffer {
  if (files.size >= 65535) invalid('Too many public attachment files for ZIP');
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [filename, { data, mode }] of files) {
    const name = Buffer.from(filename);
    if (name.length > 65535 || data.length > 0xffffffff)
      invalid('Public attachment exceeds ZIP limits');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(0x21, 12); // 1980-01-01: reproducible archive timestamp.
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(0x0314, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, data);
    central.push(entry, name);
    offset += header.length + name.length + data.length;
    if (offset > 0xffffffff)
      invalid('Public attachment archive exceeds ZIP limits');
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** Match PDF release naming; ordinary non-LaTeX tasks use their coded metadata. */
function attachmentFilename(problem: string, id: string): string {
  const latexFile = inside(problem, 'Latex.json');
  if (fs.existsSync(latexFile)) {
    const metadata = object(readJson(latexFile), 'Latex.json');
    if (metadata['entry'] !== undefined) {
      const text = fs.readFileSync(
        inside(problem, string(metadata['entry'], 'LaTeX entry')),
        'utf8'
      );
      return (
        statementPdfFilename(text, id).replace(/\.pdf$/i, '') +
        '-Attachments.zip'
      );
    }
  }
  const configFile = inside(problem, 'Config.json');
  let name = id;
  if (fs.existsSync(configFile)) {
    const config = object(readJson(configFile), 'Config.json');
    const statements = object(config['statements'] ?? {}, 'statements');
    const statement = object(
      statements['english'] ?? statements['thai'] ?? {},
      'statement'
    );
    if (statement['name'] !== undefined)
      name = string(statement['name'], 'statement.name');
    else if (config['name'] !== undefined)
      name = string(config['name'], 'Config.name');
  }
  return (
    statementPdfFilename('', name).replace(/\.pdf$/i, '') + '-Attachments.zip'
  );
}

/** Only the explicitly public attachments/ tree is eligible; never follow links. */
function publicAttachments(problem: string): Map<string, PublicAttachment> {
  const files = new Map<string, PublicAttachment>();
  const root = inside(problem, 'attachments');
  const visit = (directory: string, prefix: string) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const file = inside(root, prefix + entry.name);
      component(entry.name);
      if (entry.isDirectory()) visit(file, prefix + entry.name + '/');
      else if (entry.isFile()) {
        const name = prefix + entry.name;
        // Expected answers are private, including mixed-case extensions.
        if (/\.out$/i.test(name)) continue;
        if (
          [...files.keys()].some(
            existing => existing.toLowerCase() === name.toLowerCase()
          )
        )
          invalid(`Duplicate public attachment: ${name}`);
        files.set(name, {
          data: fs.readFileSync(file),
          mode: fs.statSync(file).mode & 0o777,
        });
      } else invalid(`Unsupported public attachment: ${file}`);
    }
  };
  if (fs.existsSync(root)) visit(root, '');
  return files;
}

/** Expected public archive, using the same selection/privacy rules as ZIP creation. */
export function publicAttachmentArchiveName(
  problem: string,
  id: string
): string | undefined {
  return needsAttachments(problem) && publicAttachments(problem).size
    ? attachmentFilename(problem, id)
    : undefined;
}

function needsAttachments(problem: string): boolean {
  const file = inside(problem, 'Config.json');
  // Older imported statements may have only Latex.json and a public folder.
  if (!fs.existsSync(file)) return true;
  const config = object(readJson(file), 'Config.json');
  const required = config['attachmentsRequired'];
  if (required !== undefined) {
    if (typeof required !== 'boolean')
      return invalid('attachmentsRequired must be a boolean');
    return required;
  }
  return taskType(config as unknown as ConfigFile) !== 'standard';
}

/** Stage only owned release files; preserve unrelated files and reject edits. */
function stageFiles(
  directory: string,
  incoming: Map<string, Buffer>,
  receiptName: string,
  extension: string
): string {
  let stage: string | undefined;
  try {
    if (fs.existsSync(directory) && !fs.statSync(directory).isDirectory())
      invalid(`Release destination is not a directory: ${directory}`);
    const old: Record<string, string> = {};
    const receipt = inside(directory, receiptName);
    if (fs.existsSync(receipt)) {
      const state = object(readJson(receipt), 'Release collection receipt');
      if (state['version'] !== 1)
        invalid('Unsupported release collection receipt');
      for (const [name, value] of Object.entries(
        object(state['files'], 'Release receipt files')
      )) {
        component(name);
        if (!name.endsWith(extension))
          invalid('Invalid release receipt filename');
        old[name] = string(value, 'Release hash');
        const file = inside(directory, name);
        if (fs.existsSync(file) && hash(fs.readFileSync(file)) !== value)
          invalid(`Collected release file was modified: ${file}`);
      }
    }
    for (const name of incoming.keys())
      if (fs.existsSync(inside(directory, name)) && !Object.hasOwn(old, name))
        invalid(`Cannot overwrite unmanaged release file: ${name}`);
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    stage = fs.mkdtempSync(
      path.join(path.dirname(directory), '.polyman-release-')
    );
    if (fs.existsSync(directory))
      fs.cpSync(directory, stage, { recursive: true });
    for (const name of Object.keys(old))
      if (!incoming.has(name)) fs.rmSync(inside(stage, name), { force: true });
    for (const [name, data] of incoming)
      fs.writeFileSync(inside(stage, name), data);
    fs.writeFileSync(
      inside(stage, receiptName),
      json({
        version: 1,
        files: Object.fromEntries(
          [...incoming].map(([name, data]) => [name, hash(data)])
        ),
      })
    );
    return stage;
  } catch (error) {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

function publishStage(stage: string, directory: string): void {
  const backup = stage + '-previous';
  const exists = fs.existsSync(directory);
  if (exists) fs.renameSync(directory, backup);
  try {
    fs.renameSync(stage, directory);
  } catch (error) {
    if (exists) fs.renameSync(backup, directory);
    throw error;
  }
  if (exists) fs.rmSync(backup, { recursive: true });
}

function collect(
  problemset: string,
  results: readonly BuildResult[]
): PdfCollection {
  const pdfs: PdfCollection['pdfs'] = [],
    skipped: string[] = [];
  let stage: string | undefined;
  let attachmentStage: string | undefined;
  try {
    const manifest = object(
      readJson(path.join(problemset, 'Problemset.json')),
      'Problemset.json'
    );
    const output = string(manifest['pdfOutput'] ?? 'output/pdfs', 'pdfOutput');
    const directory = inside(problemset, output);
    if (directory === problemset)
      invalid('pdfOutput must be a dedicated subdirectory');
    const attachmentDirectory = inside(problemset, 'output/attachements');
    if (overlaps(directory, attachmentDirectory))
      invalid('PDF output overlaps the public attachment directory');
    const attachmentArchives = new Map<
      string,
      { id: string; problem: string; data: Buffer; files: number }
    >();
    const entries = manifest['entries'];
    if (!Array.isArray(entries))
      return invalid('Problemset entries must be an array');
    const incoming = new Map<string, { problem: string; data: Buffer }>();
    for (const value of entries) {
      const entry = object(value, 'problemset entry');
      const problem = inside(problemset, string(entry['path'], 'entry.path'));
      const relative = path.relative(problem, directory);
      if (
        relative === '' ||
        (!relative.startsWith('..' + path.sep) &&
          relative !== '..' &&
          !path.isAbsolute(relative))
      )
        invalid('pdfOutput must not be inside a problem directory');
      const reverse = path.relative(directory, problem);
      if (
        reverse === '' ||
        (!reverse.startsWith('..' + path.sep) &&
          reverse !== '..' &&
          !path.isAbsolute(reverse))
      )
        invalid('pdfOutput must not contain problem directories');
      const id = component(string(entry['id'], 'entry.id'));
      if (overlaps(problem, attachmentDirectory))
        invalid('Attachment output overlaps a problem directory');
      if (needsAttachments(problem)) {
        const files = publicAttachments(problem);
        if (files.size) {
          const name = component(attachmentFilename(problem, id));
          if (
            [...attachmentArchives.keys()].some(
              existing => existing.toLowerCase() === name.toLowerCase()
            )
          )
            invalid(`Duplicate attachment archive: ${name}`);
          attachmentArchives.set(name, {
            id,
            problem,
            files: files.size,
            data: attachmentZip(files),
          });
        }
      }
      const result = results.find(
        result => path.resolve(result.problem) === problem
      );
      if (!result) return invalid(`Missing build result: ${problem}`);
      if (!result.ok) {
        skipped.push(problem);
        continue;
      }
      const source = inside(problem, 'build/statement.pdf');
      if (result.pdf !== source)
        invalid(`Unexpected PDF path in build result: ${problem}`);
      const data = fs.readFileSync(source);
      if (data.subarray(0, 5).toString() !== '%PDF-')
        invalid(`Invalid PDF: ${source}`);
      let filename = result.pdfName;
      if (filename === undefined) {
        const metadata = object(
          readJson(path.join(problem, 'Latex.json')),
          'Latex.json'
        );
        const text =
          metadata['entry'] === undefined
            ? ''
            : fs.readFileSync(
                inside(problem, string(metadata['entry'], 'LaTeX entry')),
                'utf8'
              );
        filename = statementPdfFilename(text, id);
      }
      const name = component(filename.replace(/\s+/g, ''));
      if (!name.endsWith('.pdf')) invalid('PDF filename must end with .pdf');
      if (
        [...incoming.keys()].some(
          existing => existing.toLowerCase() === name.toLowerCase()
        )
      )
        invalid(`Duplicate PDF filename: ${name}`);
      incoming.set(name, { problem, data });
    }
    attachmentStage = stageFiles(
      attachmentDirectory,
      new Map([...attachmentArchives].map(([name, item]) => [name, item.data])),
      ATTACHMENT_RECEIPT,
      '.zip'
    );
    stage = stageFiles(
      directory,
      new Map([...incoming].map(([name, item]) => [name, item.data])),
      RECEIPT,
      '.pdf'
    );
    for (const [name, item] of incoming)
      pdfs.push({ problem: item.problem, pdf: path.join(directory, name) });
    publishStage(stage, directory);
    publishStage(attachmentStage, attachmentDirectory);
    return {
      problemset,
      directory,
      ok: true,
      exitCode: 0,
      pdfs,
      skipped,
      attachments: {
        directory: attachmentDirectory,
        archives: [...attachmentArchives].map(([name, item]) => ({
          id: item.id,
          problem: item.problem,
          archive: path.join(attachmentDirectory, name),
          files: item.files,
        })),
      },
    };
  } catch (error) {
    return {
      problemset,
      ok: false,
      exitCode: exitCodeFor(error),
      pdfs: [],
      skipped,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (stage !== undefined) fs.rmSync(stage, { recursive: true, force: true });
    if (attachmentStage !== undefined)
      fs.rmSync(attachmentStage, { recursive: true, force: true });
  }
}

/** Build public problem archives independently of statement compilation. */
export function zipProblemsetAttachments(target: string): {
  ok: true;
  problemset: string;
  directory: string;
  archives: { id: string; problem: string; archive: string; files: number }[];
  skipped: string[];
} {
  const problemset = fs.realpathSync(path.resolve(target));
  const manifest = object(
    readJson(path.join(problemset, 'Problemset.json')),
    'Problemset.json'
  );
  const entries = manifest['entries'];
  if (
    manifest['version'] !== 1 ||
    manifest['kind'] !== 'problemset' ||
    !Array.isArray(entries)
  )
    return invalid('Expected a version-1 Problemset.json with entries');
  const directory = inside(problemset, 'output/attachements');
  const pdfDirectory = inside(
    problemset,
    string(manifest['pdfOutput'] ?? 'output/pdfs', 'pdfOutput')
  );
  if (overlaps(directory, pdfDirectory))
    invalid('PDF output overlaps the public attachment directory');
  const ids = new Set<string>(),
    problems = new Set<string>();
  const incoming = new Map<string, Buffer>();
  const archives: {
    id: string;
    problem: string;
    archive: string;
    files: number;
  }[] = [];
  const skipped: string[] = [];
  // Validate and read every member before replacing an existing release.
  for (const value of entries) {
    const entry = object(value, 'problemset entry');
    const id = component(string(entry['id'], 'entry.id'));
    const problem = inside(problemset, string(entry['path'], 'entry.path'));
    if (
      problem === problemset ||
      ids.has(id.toLowerCase()) ||
      problems.has(problem)
    )
      invalid('Duplicate or self-referencing problemset entry');
    ids.add(id.toLowerCase());
    problems.add(problem);
    if (overlaps(problem, directory))
      invalid('Attachment output overlaps a problem directory');
    if (
      !fs.existsSync(inside(problem, 'Config.json')) &&
      !fs.existsSync(inside(problem, 'Latex.json'))
    )
      invalid(`Expected Config.json or Latex.json at ${problem}`);
    if (!needsAttachments(problem)) {
      skipped.push(problem);
      continue;
    }
    const files = publicAttachments(problem);
    if (!files.size) {
      skipped.push(problem);
      continue;
    }
    const name = component(attachmentFilename(problem, id));
    if (
      [...incoming.keys()].some(
        existing => existing.toLowerCase() === name.toLowerCase()
      )
    )
      invalid(`Duplicate attachment archive: ${name}`);
    incoming.set(name, attachmentZip(files));
    archives.push({
      id,
      problem,
      archive: path.join(directory, name),
      files: files.size,
    });
  }
  const stage = stageFiles(directory, incoming, ATTACHMENT_RECEIPT, '.zip');
  try {
    publishStage(stage, directory);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return { ok: true, problemset, directory, archives, skipped };
}

/** Collect only this build's successful results, after all compilation finishes. */
export function gatherPdfs(
  target: string,
  results: readonly BuildResult[]
): PdfCollection[] {
  target = fs.realpathSync(path.resolve(target));
  const problems = importedProblems(target); // Validate every path before copying.
  if (fs.existsSync(path.join(target, 'Latex.json'))) return [];
  let sets: string[];
  if (fs.existsSync(path.join(target, 'Problemset.json'))) sets = [target];
  else {
    const group = object(
      readJson(path.join(target, 'Group.json')),
      'Group.json'
    );
    const entries = group['entries'];
    if (!Array.isArray(entries))
      return invalid('Group entries must be an array');
    sets = entries.map(value =>
      inside(target, string(object(value, 'group entry')['path'], 'entry.path'))
    );
  }
  const outputs = new Map<string, string[]>();
  const failures = new Map<string, PdfCollection>();
  for (const set of sets) {
    try {
      const manifest = object(
        readJson(path.join(set, 'Problemset.json')),
        'Problemset.json'
      );
      outputs.set(set, [
        inside(
          set,
          string(manifest['pdfOutput'] ?? 'output/pdfs', 'pdfOutput')
        ),
        inside(set, 'output/attachements'),
      ]);
    } catch (error) {
      failures.set(set, {
        problemset: set,
        ok: false,
        exitCode: exitCodeFor(error),
        pdfs: [],
        skipped: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // Preflight all destinations together, including nested registered sets.
  for (const [set, destinations] of outputs) {
    if (
      destinations.some(
        directory =>
          problems.some(problem => overlaps(problem, directory)) ||
          [...outputs].some(
            ([other, values]) =>
              other !== set &&
              values.some(output => overlaps(output, directory))
          )
      ) ||
      overlaps(destinations[0], destinations[1])
    ) {
      failures.set(set, {
        problemset: set,
        ok: false,
        exitCode: 2,
        pdfs: [],
        skipped: [],
        error:
          'Release output paths overlap another output or problem directory',
      });
    }
  }
  return sets.map(set => failures.get(set) ?? collect(set, results));
}
