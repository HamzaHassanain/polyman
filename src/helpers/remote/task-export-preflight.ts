import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import type { PolygonExport } from './task-export';
import {
  cppStandardFromSourceType,
  isCppSource,
  resolveCppCompiler,
} from '../utils';

export interface PolygonCompileCheck {
  role: 'solution' | 'checker' | 'validator' | 'generator' | 'interactor';
  name: string;
  source: string;
  compiler: string;
  machine: string;
  target: 'native' | 'windows';
  ok: boolean;
  diagnostics: string[];
}
export interface PolygonPreflightReport {
  ok: boolean;
  coverage: 'native-only' | 'windows-target';
  warnings: string[];
  checks: PolygonCompileCheck[];
}
export interface PolygonPreflightOptions {
  timeoutMs?: number;
  /** Explicit compiler executable, or null to restrict checks to native. */
  windowsCompiler?: string | null;
}
interface CompileJob {
  role: PolygonCompileCheck['role'];
  name: string;
  source: string;
  sourceType?: string;
}
interface Compiler {
  executable: string;
  machine: string;
}
interface ProcessResult {
  ok: boolean;
  stderr: string;
  stdout: string;
  failure?: 'timeout' | 'unavailable' | 'compile';
}

/** Never run exported programs, invoke a shell, download headers, or contact Polygon. */
function execute(
  compiler: string,
  args: string[],
  cwd: string,
  timeout: number
): Promise<ProcessResult> {
  return new Promise(resolve => {
    execFile(
      compiler,
      args,
      {
        cwd,
        timeout,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        resolve({
          ok: error === null,
          stdout,
          stderr,
          ...(error === null
            ? {}
            : {
                failure: error.killed
                  ? 'timeout'
                  : error.code === 'ENOENT'
                    ? 'unavailable'
                    : 'compile',
              }),
        });
      }
    );
  });
}

/** Compiler diagnostics can echo an entire private-key-containing source line,
 * even with caret output disabled (#error and static_assert also echo strings).
 * Return locations and fixed error categories only, never arbitrary compiler text. */
function diagnostics(result: ProcessResult): string[] {
  if (result.failure === 'timeout') return ['Compiler timed out.'];
  if (result.failure === 'unavailable')
    return ['Compiler executable is unavailable.'];
  const lines: string[] = [];
  for (const line of result.stderr.split(/\r?\n/)) {
    const location =
      /(?:^|[/\\])([^/\\:]+\.(?:cpp|cc|cxx|h|hpp)):(\d+)(?::(\d+))?:\s*(?:fatal )?error: (.*)$/.exec(
        line
      );
    if (!location) continue;
    const message = location[4];
    const category = /No such file or directory|file not found/i.test(message)
      ? 'missing header'
      : /not declared|undeclared|does not name a type|unknown type name/i.test(
            message
          )
        ? 'undeclared identifier or type'
        : 'compilation error';
    lines.push(
      `${location[1]}:${location[2]}${location[3] ? ':' + location[3] : ''}: ${category}`
    );
    if (lines.length === 12) break;
  }
  if (!lines.length)
    lines.push(
      /undefined reference|multiple definition|ld:|linker command failed/.test(
        result.stderr
      )
        ? 'Linker error (missing or duplicate definitions).'
        : 'Compilation failed; compiler source excerpts were omitted to protect private grader data.'
    );
  return lines;
}

function machineArchitecture(machine: string): '32' | '64' | undefined {
  if (!/(mingw|windows)/i.test(machine)) return undefined;
  if (/^x86_64-/i.test(machine)) return '64';
  if (/^i[3-6]86-/i.test(machine)) return '32';
  return undefined;
}
function architecture(job: CompileJob): '32' | '64' {
  return /64|winlibs|gcc14/i.test(job.sourceType ?? '') ? '64' : '32';
}
function jobs(plan: PolygonExport): CompileJob[] {
  const { config } = plan;
  return [
    ...config.solutions.map(s => ({ ...s, role: 'solution' as const })),
    ...(config.checker && !config.checker.isStandard
      ? [{ ...config.checker, role: 'checker' as const }]
      : []),
    ...(config.validator
      ? [{ ...config.validator, role: 'validator' as const }]
      : []),
    ...(config.generators ?? []).map(g => ({
      ...g,
      role: 'generator' as const,
    })),
    ...(config.interactor
      ? [{ ...config.interactor, role: 'interactor' as const }]
      : []),
  ];
}

async function compile(
  plan: PolygonExport,
  job: CompileJob,
  compiler: Compiler,
  target: PolygonCompileCheck['target'],
  root: string,
  timeout: number
): Promise<PolygonCompileCheck> {
  const check: PolygonCompileCheck = {
    role: job.role,
    name: job.name,
    source: job.source,
    compiler: compiler.executable,
    machine: compiler.machine,
    target,
    ok: false,
    diagnostics: [],
  };
  if (
    !isCppSource(job.source) ||
    (job.sourceType && !job.sourceType.startsWith('cpp.'))
  ) {
    check.diagnostics = [
      'Compile preflight currently supports C++ exports only.',
    ];
    return check;
  }
  if (job.sourceType?.includes('.ms20')) {
    check.diagnostics = [
      'Microsoft C++ source types require their actual compiler; GNU/MinGW cannot verify them.',
    ];
    return check;
  }
  const directory = fs.mkdtempSync(path.join(root, 'compile-'));
  try {
    const filename = path.basename(job.source);
    const source = fs.readFileSync(path.resolve(plan.directory, job.source));
    fs.writeFileSync(path.join(directory, filename), source);
    const linked: string[] = [];
    for (const resource of plan.resources) {
      if (
        resource.type !== 'resource' ||
        (resource.solution && job.role !== 'solution')
      )
        continue;
      const cpp = isCppSource(resource.filename);
      if (cpp && (job.role !== 'solution' || !resource.solution)) continue;
      if (
        path.basename(resource.filename) !== resource.filename ||
        resource.filename === filename
      )
        throw new Error('Invalid or conflicting resource filename');
      fs.writeFileSync(
        path.join(directory, resource.filename),
        resource.content
      );
      if (cpp) linked.push('./' + resource.filename);
    }
    // testlib is supplied by Polygon, but remains private and local here.
    const headerDirectories = [
      process.env['POLYMAN_TESTLIB_DIR'],
      plan.directory,
      path.resolve(__dirname, '../../../corpus/vendor'),
    ].filter((d): d is string => Boolean(d));
    for (const header of ['testlib.h', 'genlib.h']) {
      const local = headerDirectories
        .map(d => path.join(d, header))
        .find(p => fs.existsSync(p));
      if (local && !fs.existsSync(path.join(directory, header)))
        fs.copyFileSync(local, path.join(directory, header));
    }
    const result = await execute(
      compiler.executable,
      [
        '-O2',
        `-std=${cppStandardFromSourceType(job.sourceType) ?? 'c++17'}`,
        '-DONLINE_JUDGE',
        ...(target === 'windows' ? ['-static', '-Wl,--stack=268435456'] : []),
        '-fno-diagnostics-show-caret',
        '-fdiagnostics-color=never',
        '-I',
        directory,
        './' + filename,
        ...linked,
        '-o',
        'preflight.exe',
      ],
      directory,
      timeout
    );
    check.ok = result.ok;
    check.diagnostics = result.ok ? [] : diagnostics(result);
    if (
      !result.ok &&
      /testlib.h.*(?:No such file|file not found)/.test(result.stderr)
    )
      check.diagnostics.push(
        'Install a local header with polyman download-testlib, or set POLYMAN_TESTLIB_DIR; preflight never downloads it.'
      );
  } catch {
    check.diagnostics = [
      'Unable to prepare the staged source or resource files for compilation.',
    ];
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  return check;
}

/** Compile exact staged upload bytes in independent directories before any remote mutation.
 * Native checks never imply Polygon compatibility. A matching Windows-target
 * compiler is used when available, without requiring additional installations. */
export async function verifyPolygonExport(
  plan: PolygonExport,
  options: PolygonPreflightOptions = {}
): Promise<PolygonPreflightReport> {
  const report: PolygonPreflightReport = {
    ok: false,
    coverage: 'native-only',
    warnings: [],
    checks: [],
  };
  const timeout = options.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0) {
    report.warnings.push(
      'Compile timeout must be a positive integer in milliseconds.'
    );
    return report;
  }
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'polyman-polygon-preflight-')
  );
  try {
    const executablePath = (executable: string) =>
      executable.includes('/') || executable.includes('\\')
        ? path.resolve(plan.directory, executable)
        : executable;
    const nativeExecutable = executablePath(
      resolveCppCompiler(plan.config.compiler ?? {})
    );
    const nativeProbe = await execute(
      nativeExecutable,
      ['-dumpmachine'],
      root,
      Math.min(timeout, 5000)
    );
    const native: Compiler = {
      executable: nativeExecutable,
      machine: nativeProbe.ok
        ? nativeProbe.stdout
            .trim()
            .replace(/[^a-zA-Z0-9_.-]/g, '')
            .slice(0, 100)
        : 'unknown',
    };
    const configured =
      options.windowsCompiler === undefined
        ? process.env['POLYMAN_POLYGON_CXX']?.trim()
        : options.windowsCompiler;
    const candidates =
      configured === null
        ? []
        : configured
          ? [configured]
          : [
              'i686-w64-mingw32-g++',
              'x86_64-w64-mingw32-g++',
              ...(machineArchitecture(native.machine)
                ? [native.executable]
                : []),
            ];
    const windows = new Map<'32' | '64', Compiler>();
    for (const candidate of new Set(candidates)) {
      const executable = executablePath(candidate);
      const probe = await execute(
        executable,
        ['-dumpmachine'],
        root,
        Math.min(timeout, 5000)
      );
      const machine = probe.stdout.trim();
      const arch = probe.ok ? machineArchitecture(machine) : undefined;
      if (arch) windows.set(arch, { executable, machine });
    }
    if (windows.size)
      report.warnings.push(
        'Windows target checks use the reported local MinGW architecture; the exact Polygon compiler version and environment are not verified.'
      );
    let targetMissing = Boolean(configured) && windows.size === 0;
    if (targetMissing)
      report.warnings.push(
        'POLYMAN_POLYGON_CXX must name an available Windows-target MinGW compiler; native g++ cannot verify Polygon Windows compatibility.'
      );
    const linkedGrader = plan.resources.some(
      r => r.type === 'resource' && r.solution && isCppSource(r.filename)
    );
    const allJobs = jobs(plan).filter(job => {
      if (
        isCppSource(job.source) &&
        (!job.sourceType || job.sourceType.startsWith('cpp.'))
      )
        return true;
      if (linkedGrader) return true;
      report.warnings.push(
        `Non-C++ ${job.role} ${job.name} was not checked by the C++ compile preflight.`
      );
      return false;
    });
    for (const job of allJobs) {
      report.checks.push(
        await compile(plan, job, native, 'native', root, timeout)
      );
      const windowsCompiler = windows.get(architecture(job));
      if (windowsCompiler)
        report.checks.push(
          await compile(plan, job, windowsCompiler, 'windows', root, timeout)
        );
      else {
        targetMissing = true;
        if (configured) {
          const arch = architecture(job);
          const executable =
            arch === '32' ? 'i686-w64-mingw32-g++' : 'x86_64-w64-mingw32-g++';
          const packageName =
            arch === '32' ? 'g++-mingw-w64-i686' : 'g++-mingw-w64-x86-64';
          report.checks.push({
            role: job.role,
            name: job.name,
            source: job.source,
            compiler: executable,
            machine: 'unavailable',
            target: 'windows',
            ok: false,
            diagnostics: [
              `Missing ${arch}-bit Windows-target compiler. On Debian/Ubuntu, run sudo apt install ${packageName}; elsewhere install the matching MinGW toolchain. Set POLYMAN_POLYGON_CXX=${executable} if needed.`,
            ],
          });
        }
      }
    }
    if (targetMissing) {
      report.warnings.push(
        'Native compilation only: Polygon Windows target compatibility was not verified for every exported source.'
      );
    } else if (allJobs.length) report.coverage = 'windows-target';
    report.ok =
      report.checks.every(c => c.ok) && !(targetMissing && Boolean(configured));
    return report;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
