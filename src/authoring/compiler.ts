import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { PolymanError } from '../errors';
import { inside, invalid, object, readJson, string, tree } from './files';
import { importedProblems } from './manifests';
import { isLatexEntry, redirectPaths, statementPdfFilename } from './tex';
import { gatherPdfs, type PdfCollection } from './gather';

export interface CompileOptions {
  timeout?: number;
  /** Preserve the previous release collection when any compilation fails. */
  collectOnFailure?: boolean;
}
export interface LatexJob {
  cwd: string;
  entry: string;
  pdf: string;
  output: string;
  timeout: number;
  log: string;
}
export interface BuildResult {
  problem: string;
  ok: boolean;
  exitCode: number;
  pdf?: string;
  pdfName?: string;
  log?: string;
  error?: string;
}

/** Spawn an executable directly; filenames never pass through a shell. */
async function runXeLatex(job: LatexJob): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'xelatex',
      [
        '-interaction=nonstopmode',
        '-halt-on-error',
        '-no-shell-escape',
        `-output-directory=${job.output}`,
        job.entry,
      ],
      {
        cwd: job.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      }
    );
    const terminate = () => {
      if (child.pid === undefined) return;
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    // The CLI's existing signal handler exits after cleaning its executor.
    // This child belongs to the PDF service, so register its own exit cleanup.
    process.once('exit', terminate);
    let tail = '';
    const capture = (chunk: Buffer) => {
      fs.appendFileSync(job.log, chunk);
      tail = (tail + chunk.toString()).slice(-12000);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, job.timeout);
    child.on('error', error => {
      clearTimeout(timer);
      process.removeListener('exit', terminate);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      process.removeListener('exit', terminate);
      if (timedOut)
        reject(new Error(`XeLaTeX timed out after ${job.timeout} ms`));
      else if (code !== 0)
        reject(
          new Error(`XeLaTeX exited ${String(code)}. ${tail.slice(-3000)}`)
        );
      else resolve(''); // Output has already been streamed to the persistent log.
    });
  });
}

async function compileProblem(
  problem: string,
  timeout: number,
  run: (job: LatexJob) => Promise<string>
): Promise<BuildResult> {
  const build = path.join(problem, 'build');
  const log = path.join(build, 'latex.log');
  const pdf = path.join(build, 'statement.pdf');
  let logReady = false;
  let stage: string | undefined;
  try {
    inside(problem, 'build/latex.log');
    inside(problem, 'build/statement.pdf');
    fs.mkdirSync(build, { recursive: true });
    fs.writeFileSync(log, '');
    logReady = true;
    fs.rmSync(pdf, { force: true });
    const data = object(
      readJson(path.join(problem, 'Latex.json')),
      'Latex.json'
    );
    if (
      data['version'] !== 1 ||
      data['kind'] !== 'problem' ||
      data['engine'] !== 'xelatex'
    )
      invalid('Only imported version-1 XeLaTeX problems can be compiled');
    const entry = inside(problem, string(data['entry'], 'LaTeX entry'));
    if (!isLatexEntry(entry)) invalid('LaTeX entry must be a .tex file');
    const pdfName = statementPdfFilename(fs.readFileSync(entry, 'utf8'));
    const source =
      data['sourceRoot'] === undefined
        ? path.dirname(entry)
        : inside(problem, string(data['sourceRoot'], 'LaTeX source root'));
    const relativeEntry = path
      .relative(source, entry)
      .split(path.sep)
      .join('/');
    inside(source, relativeEntry);
    const aliases: Record<string, string> = {};
    for (const [prefix, value] of Object.entries(
      object(data['aliases'], 'LaTeX aliases')
    )) {
      const relative = string(value, 'LaTeX alias destination');
      inside(
        source,
        path.posix.join(path.posix.dirname(relativeEntry), relative)
      );
      aliases[prefix] = relative;
    }
    const packageAliases: Record<string, string> = {};
    for (const [name, value] of Object.entries(
      object(data['packageAliases'] ?? {}, 'LaTeX package aliases')
    )) {
      string(name, 'LaTeX package alias');
      const relative = string(value, 'LaTeX package alias destination');
      inside(
        source,
        path.posix.join(path.posix.dirname(relativeEntry), relative)
      );
      packageAliases[name] = relative;
    }
    stage = fs.mkdtempSync(path.join(os.tmpdir(), 'polyman-latex-'));
    const stagedSource = path.join(stage, 'source'),
      output = path.join(stage, 'output');
    fs.mkdirSync(stagedSource);
    fs.mkdirSync(output);
    for (const [relative, buffer] of tree(source)) {
      const destination = inside(stagedSource, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(
        destination,
        /\.(tex|sty|cls)$/i.test(relative)
          ? redirectPaths(buffer.toString('utf8'), aliases, packageAliases)
          : buffer
      );
    }
    const generatedPdf = path.join(
      output,
      path.basename(entry, path.extname(entry)) + '.pdf'
    );
    const job: LatexJob = {
      cwd: path.dirname(inside(stagedSource, relativeEntry)),
      entry: path.basename(entry),
      pdf: generatedPdf,
      output,
      timeout,
      log,
    };
    for (let pass = 0; pass < 2; pass++) fs.appendFileSync(log, await run(job));
    if (
      !fs.existsSync(generatedPdf) ||
      fs.readFileSync(generatedPdf).subarray(0, 5).toString() !== '%PDF-'
    )
      throw new Error('XeLaTeX did not produce a valid PDF');
    fs.copyFileSync(generatedPdf, pdf);
    return {
      problem,
      ok: true,
      exitCode: 0,
      pdf,
      ...(pdfName === undefined ? {} : { pdfName }),
      log,
    };
  } catch (error) {
    const missing =
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT' &&
      error.message.includes('xelatex');
    const message = missing
      ? 'XeLaTeX is not available on PATH. Install it locally before running pdf-compile.'
      : error instanceof Error
        ? error.message
        : String(error);
    if (logReady) fs.appendFileSync(log, `\n${String(error)}\n`);
    return {
      problem,
      ok: false,
      exitCode: missing
        ? 3
        : error instanceof PolymanError
          ? error.exitCode
          : 1,
      ...(logReady ? { log } : {}),
      error: message,
    };
  } finally {
    if (stage !== undefined) fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** Explicit only: importing never calls this service or probes the local engine. */
export async function compileTarget(
  target: string,
  options: CompileOptions = {},
  run: (job: LatexJob) => Promise<string> = runXeLatex
): Promise<{
  ok: boolean;
  exitCode: number;
  results: BuildResult[];
  collections: PdfCollection[];
}> {
  const timeout = options.timeout ?? 60000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0)
    invalid('timeout must be a positive integer in milliseconds');
  const results: BuildResult[] = [];
  for (const problem of importedProblems(path.resolve(target)))
    results.push(await compileProblem(problem, timeout, run));
  if (!results.length) invalid('No imported problems in target');
  const collections =
    options.collectOnFailure === false && results.some(result => !result.ok)
      ? []
      : gatherPdfs(target, results);
  const exitCode = Math.max(
    0,
    ...results.map(result => result.exitCode),
    ...collections.map(collection => collection.exitCode)
  );
  return {
    ok:
      results.every(result => result.ok) &&
      collections.every(collection => collection.ok),
    exitCode,
    results,
    collections,
  };
}
