import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import type ConfigFile from '../../types';
import type { Material, ProblemInfo } from '../../types';
import { PolymanError } from '../../errors';
import { insideProblem as lexicalInsideProblem, isCppSource } from '../utils';
import { taskType, assertRemoteTaskSupported } from '../task-config';
import { getResolvedTests } from '../testset';
import { readSubmittedOutput } from '../task-output';
import {
  checkerAdapter,
  communicationManager,
  interactorAdapter,
  phaseGrader,
  replaySolution,
  transcriptChecker,
} from './task-export-adapters';

export interface ExportResource {
  filename: string;
  content: string;
  solution: boolean;
  type: 'resource' | 'aux';
}
export interface PolygonExport {
  directory: string;
  config: ConfigFile;
  info: Partial<ProblemInfo>;
  resources: ExportResource[];
  materials: Material[];
  warnings: string[];
  testPoints: { testset: string; index: number; points: number }[];
  dispose: () => void;
}

function invalid(message: string): never {
  throw new PolymanError(`Cannot export task to Polygon: ${message}`, 2);
}

/** Confine real paths too, including existing parents of files to be created. */
function insideProblem(root: string, source: string): string {
  const file = lexicalInsideProblem(root, source);
  let parent = file;
  while (!fs.existsSync(parent)) {
    if (fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
      invalid(`dangling symlink: ${source}`);
    parent = path.dirname(parent);
  }
  const relative = path.relative(
    fs.realpathSync(root),
    fs.realpathSync(parent)
  );
  if (
    path.isAbsolute(relative) ||
    relative === '..' ||
    relative.startsWith('..' + path.sep)
  )
    invalid(`symlink escapes outside the problem: ${source}`);
  return file;
}

/** Public contestant files are opt-in and separate from private tool resources. */
function addPublicAttachments(plan: PolygonExport, root: string): void {
  const attachments = insideProblem(root, 'attachments');
  if (!fs.existsSync(attachments)) return;
  const names: string[] = [];
  for (const filename of fs.readdirSync(attachments)) {
    if (!/\.(h|hpp|cpp|sh|bat|py|in|txt|md)$/i.test(filename)) continue;
    const file = insideProblem(root, path.join(attachments, filename));
    if (!fs.statSync(file).isFile()) continue;
    names.push(filename);
    plan.resources.push({
      filename,
      content: fs.readFileSync(file, 'utf8'),
      solution: false,
      type: 'aux',
    });
  }
  if (names.length)
    plan.materials.push({
      name: 'attachments',
      publishStrategy: 'WITH_STATEMENT',
      items: [{ type: 'AUX_FILES', names }],
    });
}

/** Bundle task headers while preserving the standalone testlib include. */
function sourceBundler(root: string, includeDirectories: string[]) {
  const headers = new Map<string, string>();
  const headerOriginals = new Map<string, string>();
  const active = new Set<string>();
  const read = (source: string): string => {
    const file = insideProblem(root, source);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      invalid(`missing source ${source}`);
    if (active.has(file)) return '';
    active.add(file);
    try {
      return fs
        .readFileSync(file, 'utf8')
        .replace(/^\s*#\s*pragma\s+once[^\r\n]*/gm, '')
        .replace(
          /^\s*#\s*include\s*"([^"\r\n]+)"[^\r\n]*/gm,
          (_line, name: string) => {
            if (path.basename(name) === 'testlib.h')
              return '#include "testlib.h"';
            const candidates = [
              path.dirname(file),
              ...includeDirectories,
              root,
            ].map(dir => path.resolve(dir, name));
            const found = candidates.find(p => fs.existsSync(p));
            if (!found) invalid(`missing quoted header ${name} in ${source}`);
            const safe = insideProblem(root, found);
            if (active.has(safe)) return '';
            const content = read(safe);
            const basename = path.basename(safe);
            const raw = fs.readFileSync(safe, 'utf8');
            const old = headerOriginals.get(basename);
            if (old !== undefined && old !== raw)
              invalid(`conflicting header filename ${basename}`);
            headerOriginals.set(basename, raw);
            headers.set(
              basename,
              raw.replace(
                /(^\s*#\s*include\s*")([^"\r\n]+)(")/gm,
                (_line, before: string, name: string, after: string) =>
                  before + path.basename(name) + after
              )
            );
            const key = crypto
              .createHash('sha256')
              .update(path.relative(root, safe))
              .digest('hex')
              .slice(0, 20);
            return `\n#ifndef POLYMAN_EXPORT_${key}\n#define POLYMAN_EXPORT_${key}\n${content}\n#endif\n`;
          }
        );
    } finally {
      active.delete(file);
    }
  };
  return { read, headers };
}

/** Prepare everything locally; callers must dispose even when a remote call fails. */
export function preparePolygonExport(
  problemDir: string,
  original: ConfigFile,
  options: {
    attachments?: boolean;
    generators?: boolean;
    /** Read-only previews: omit not-yet-generated inputs with a warning. */
    skipMissingInputs?: boolean;
  } = {}
): PolygonExport {
  const mode = taskType(original);
  const manualExport = options.generators !== true;
  const resolved = manualExport
    ? (original.testsets ?? []).map(testset =>
        getResolvedTests(testset, original.generators ?? [], problemDir)
      )
    : [];
  const hasGeneratedInputs = resolved.some(tests =>
    tests.some(test => test.source.kind === 'generator')
  );
  if (
    hasGeneratedInputs &&
    (mode === 'output-only' ||
      ((mode === 'interactive' || mode === 'communication') &&
        original.testsets?.some(testset =>
          testset.manualTests?.some(test => test.output !== undefined)
        )))
  )
    invalid(
      'jury-hint and output-only exports require explicit manual inputs and their jury outputs'
    );
  const standardConfig = manualExport ? structuredClone(original) : original;
  if (manualExport) {
    standardConfig.generators = [];
    for (const testset of standardConfig.testsets ?? [])
      delete testset.generatorScript;
  }
  const info: Partial<ProblemInfo> = {
    inputFile: original.inputFile,
    outputFile: original.outputFile,
    timeLimit: original.timeLimit,
    memoryLimit: original.memoryLimit,
    interactive: mode === 'interactive' || mode === 'communication',
    runTwice: mode === 'communication',
    ...(original.skipDuplicatedTestsValidation !== undefined
      ? {
          skipDuplicatedTestsValidation: original.skipDuplicatedTestsValidation,
        }
      : {}),
    ...(mode === 'communication' ? { interactiveSecondRun: false } : {}),
  };
  const empty: PolygonExport = {
    directory: problemDir,
    config: standardConfig,
    info,
    resources: [],
    materials: [],
    warnings: [],
    testPoints: [],
    dispose: () => {},
  };
  if (mode === 'standard' && !hasGeneratedInputs) {
    if (options.attachments) addPublicAttachments(empty, problemDir);
    return empty;
  }
  assertRemoteTaskSupported(original);
  if (mode === 'interactive' && !original.interactor)
    invalid('interactive export requires an external interactor');
  if (
    mode === 'communication' &&
    (original.interactor || original.communication?.phases.length !== 2)
  )
    invalid(
      'communication export currently requires exactly two grader phases'
    );
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'polyman-polygon-export-')
  );
  const dispose = () => fs.rmSync(directory, { recursive: true, force: true });
  try {
    const config = structuredClone(original);
    const result: PolygonExport = {
      directory,
      config,
      info,
      resources: [],
      materials: [],
      warnings: [],
      testPoints: [],
      dispose,
    };
    // Internal symlinks become independent copies. Refuse external links so
    // staging can never write through to the original or publish other files.
    fs.cpSync(problemDir, directory, {
      recursive: true,
      dereference: true,
      filter: source => {
        if (
          [
            '.polyman',
            '.git',
            'node_modules',
            'testsets',
            'solutions-outputs',
          ].includes(path.basename(source))
        )
          return false;
        insideProblem(problemDir, source);
        return true;
      },
    });
    const includes = (config.grader?.includeDirectories ?? []).map(p =>
      insideProblem(problemDir, p)
    );
    const bundle = sourceBundler(problemDir, includes);
    const occupied = new Set<string>();
    const write = (source: string, content: string): string => {
      const file = insideProblem(directory, source);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      return source;
    };
    const reserve = (name: string) => {
      if (occupied.has(name)) invalid(`duplicate Polygon filename ${name}`);
      occupied.add(name);
    };
    const resource = (
      filename: string,
      content: string,
      solution: boolean,
      type: 'resource' | 'aux' = solution ? 'resource' : 'aux'
    ) => {
      if (type === 'resource') reserve(filename);
      write(
        type === 'resource' ? filename : `polygon-export/public/${filename}`,
        content
      );
      result.resources.push({ filename, content, solution, type });
    };
    if (manualExport) {
      for (const [position, testset] of (config.testsets ?? []).entries()) {
        const originals = new Map(
          (testset.manualTests ?? []).map(test => [test.index, test])
        );
        testset.manualTests = resolved[position].flatMap(test => {
          const existing = originals.get(test.index);
          if (existing)
            return [
              {
                ...existing,
                input: path.relative(
                  problemDir,
                  insideProblem(problemDir, existing.input)
                ),
                ...(existing.output
                  ? {
                      output: path.relative(
                        problemDir,
                        insideProblem(problemDir, existing.output)
                      ),
                    }
                  : {}),
              },
            ];
          const input = insideProblem(
            problemDir,
            path.join('testsets', testset.name, `test${test.index}.txt`)
          );
          if (!fs.existsSync(input)) {
            if (!options.skipMissingInputs)
              invalid(
                `generated input ${testset.name}/${test.index} is missing; run polyman generate --all before pushing tests`
              );
            result.warnings.push(
              `generated input ${testset.name}/${test.index} is missing; run polyman generate --all for a complete comparison`
            );
            return [];
          }
          const filename = `polygon-export/manual/${position}/${test.index}.in`;
          return [
            {
              index: test.index,
              input: write(filename, fs.readFileSync(input, 'utf8')),
              ...(test.group !== undefined ? { group: test.group } : {}),
              ...(test.points !== undefined ? { points: test.points } : {}),
              ...(test.useInStatements !== undefined
                ? { useInStatements: test.useInStatements }
                : {}),
            },
          ];
        });
        delete testset.generatorScript;
      }
      config.generators = [];
    }
    if (mode === 'standard') {
      if (options.attachments) addPublicAttachments(result, problemDir);
      return result;
    }
    const manualRoot = manualExport ? directory : problemDir;
    const manualPath = (source: string) => insideProblem(manualRoot, source);
    // Polygon supplies testlib to its tools. Preserve includes without
    // requiring a local copy or uploading the library implementation.
    const allTests = (config.testsets ?? []).flatMap(testset =>
      getResolvedTests(
        {
          ...testset,
          manualTests: (testset.manualTests ?? []).map(m => ({
            ...m,
            input: manualPath(m.input),
            ...(m.output ? { output: manualPath(m.output) } : {}),
          })),
        },
        config.generators ?? [],
        problemDir
      ).map(test => ({ testset, test }))
    );
    const enveloped =
      (mode === 'interactive' || mode === 'communication') &&
      (config.testsets ?? []).some(t =>
        t.manualTests?.some(m => m.output !== undefined)
      );
    if (
      (enveloped || mode === 'output-only') &&
      allTests.some(t => t.test.source.kind !== 'manual')
    )
      invalid(
        'jury-hint and output-only exports require explicit manual inputs'
      );

    for (const solution of config.solutions) {
      if (mode === 'output-only') {
        const source = insideProblem(problemDir, solution.source);
        const cases = allTests.map(({ testset, test }) => {
          const manual = testset.manualTests!.find(
            m => m.index === test.index
          )!;
          const input = fs.readFileSync(manualPath(manual.input), 'utf8');
          const name = path.parse(manual.input).name + '.out';
          if (fs.existsSync(source) && fs.statSync(source).isDirectory())
            insideProblem(problemDir, path.join(source, name));
          const bytes = readSubmittedOutput(source, name);
          if (solution.tag === 'MA' && bytes === undefined)
            invalid(`main output missing: ${solution.source}/${name}`);
          return { input, output: bytes?.toString('utf8') ?? '' };
        });
        const known = new Map<string, string>();
        for (const c of cases) {
          const key = c.input.replace(/\r\n/g, '\n');
          if (known.has(key) && known.get(key) !== c.output)
            invalid('identical inputs have different submitted outputs');
          known.set(key, c.output);
        }
        solution.source = write(
          `polygon-export/${solution.name}.cpp`,
          replaySolution(cases)
        );
        solution.sourceType = 'cpp.g++17';
      } else {
        if (!isCppSource(solution.source))
          invalid('linked grader export supports C++ solutions');
        write(solution.source, bundle.read(solution.source));
      }
      reserve(path.basename(solution.source));
    }
    for (const generator of config.generators ?? []) {
      reserve(path.basename(generator.source));
      if (isCppSource(generator.source))
        write(generator.source, bundle.read(generator.source));
      else insideProblem(problemDir, generator.source);
    }
    if (config.grader) {
      for (const [i, source] of config.grader.sources.entries()) {
        const content = bundle.read(source);
        resource(
          path.basename(source),
          mode === 'communication' && i === 0
            ? phaseGrader(content, config.communication!.phases)
            : content,
          true
        );
      }
      for (const [filename, content] of bundle.headers) {
        if (isCppSource(filename)) continue;
        resource(filename, '#pragma once\n' + content, true);
      }
    }
    if (config.interactor) {
      reserve(path.basename(config.interactor.source));
      write(
        config.interactor.source,
        interactorAdapter(bundle.read(config.interactor.source), enveloped)
      );
      config.checker = {
        name: 'polyman-transcript',
        source: write(
          'polygon-export/polyman-transcript.cpp',
          transcriptChecker()
        ),
      };
    } else if (mode === 'communication') {
      config.interactor = {
        name: 'polyman-relay',
        source: write(
          'polygon-export/polyman-relay.cpp',
          communicationManager(enveloped)
        ),
      };
    }
    if (config.checker && !config.checker.isStandard) {
      reserve(path.basename(config.checker.source));
      if (mode !== 'interactive')
        write(
          config.checker.source,
          checkerAdapter(bundle.read(config.checker.source), enveloped)
        );
      delete config.checker.testsFilePath; // Original unit tests exercise the local checker ABI.
    }
    if (config.validator) {
      if (enveloped)
        invalid(
          'a jury-envelope export needs an export-compatible validator; omit the local validator'
        );
      reserve(path.basename(config.validator.source));
      write(config.validator.source, bundle.read(config.validator.source));
    }
    for (const testset of config.testsets ?? []) {
      for (const manual of testset.manualTests ?? []) {
        const input = fs.readFileSync(manualPath(manual.input));
        if (enveloped) {
          const jury = manual.output
            ? fs.readFileSync(manualPath(manual.output))
            : Buffer.alloc(0);
          manual.input = write(
            `polygon-export/data/${testset.name}-${manual.index}.in`,
            `POLYMAN_EXPORT_V1 ${input.length} ${jury.length}\n${input.toString('hex')}\n${jury.toString('hex')}\n`
          );
          manual.useInStatements = false;
        }
      }
      const tests = allTests
        .filter(t => t.testset.name === testset.name)
        .map(t => t.test);
      for (const group of testset.groups ?? []) {
        if (group.points === undefined) continue;
        const members = tests.filter(t => t.group === group.name);
        if (!members.length) invalid(`scoring group ${group.name} is empty`);
        if (group.scoring === 'minimum')
          result.warnings.push(
            `group ${group.name} uses scoring "minimum", which Polygon cannot represent; it will be all-or-nothing there`
          );
        group.pointsPolicy = 'COMPLETE_GROUP';
        for (const [i, member] of members.entries())
          result.testPoints.push({
            testset: testset.name,
            index: member.index,
            points: i === members.length - 1 ? group.points : 0,
          });
      }
      if (
        testset.manualTests?.some(m => m.points !== undefined) ||
        testset.groups?.some(g => g.points !== undefined)
      )
        testset.pointsEnabled = true;
    }
    if (options.attachments) addPublicAttachments(result, problemDir);
    if (mode === 'output-only') {
      if (options.attachments)
        result.materials.push({
          name: 'inputs',
          publishStrategy: 'WITH_STATEMENT',
          items: [
            {
              type: 'TEST_INPUTS',
              tests: (config.testsets ?? []).map(t => ({
                testset: t.name,
                all: true,
              })),
            },
          ],
        });
      result.warnings.push(
        'Enable output-only (ZIP submissions) in the Codeforces contest problem settings; Polygon has no output-only flag.'
      );
    }
    return result;
  } catch (error) {
    dispose();
    throw error;
  }
}
