import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { PolygonExport } from '../../../src/helpers/remote/task-export';
import { verifyPolygonExport } from '../../../src/helpers/remote/task-export-preflight';

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of temporary.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): PolygonExport {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-preflight-'));
  temporary.push(directory);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    fs.writeFileSync(path.join(directory, name), content);
  }
  return {
    directory,
    config: {
      name: 'preflight',
      taskType: 'function',
      timeLimit: 1000,
      memoryLimit: 256,
      inputFile: 'stdin',
      outputFile: 'stdout',
      interactive: false,
      statements: {},
      solutions: [{ name: 'main', source: 'main.cpp', tag: 'MA' }],
    },
    info: {},
    resources: [],
    materials: [],
    warnings: [],
    testPoints: [],
    dispose: () => {},
  };
}

const nativeOnly = { windowsCompiler: null };
const mingw = 'i686-w64-mingw32-g++';
const hasMingw = (process.env['PATH'] ?? '')
  .split(path.delimiter)
  .some(directory => fs.existsSync(path.join(directory, mingw)));
describe('Polygon compile preflight (real compiler)', () => {
  it('rejects an invalid staged grader without leaking its private source line', async () => {
    const secret = 'private-key-0123456789abcdef0123456789abcdef';
    const plan = fixture({ 'main.cpp': 'int answer(){return 42;}' });
    plan.resources.push({
      filename: 'grader.cpp',
      content: `int answer(); int main(){const char* key="${secret}"; return F_GETFD + answer();}`,
      solution: true,
      type: 'resource',
    });
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(report.ok).toBe(false);
    expect(report.checks[0]).toMatchObject({ role: 'solution', ok: false });
    expect(report.checks[0].diagnostics.join(' ')).toMatch(
      /undeclared|compilation/i
    );
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(JSON.stringify(report)).not.toContain('const char*');
  });

  it('never returns compiler prose from #error or static_assert messages', async () => {
    const secret = 'private-protocol-key-0123456789abcdef';
    const plan = fixture({
      'main.cpp': `#error ${secret}\nstatic_assert(false, "${secret}");\nint main(){}`,
    });
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(report.ok).toBe(false);
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(report.checks[0].diagnostics.join(' ')).toContain(
      'compilation error'
    );
  });

  it.skipIf(process.platform === 'win32')(
    'resolves configured relative compiler paths and treats source filenames as literal arguments',
    async () => {
      const filename = 'source; touch injected.cpp';
      const plan = fixture({ [filename]: 'int main(){return 0;}' });
      plan.config.solutions[0].source = filename;
      const compiler = 'compiler with spaces';
      fs.writeFileSync(
        path.join(plan.directory, compiler),
        '#!/bin/sh\nexec g++ "$@"\n',
        { mode: 0o700 }
      );
      plan.config.compiler = { cpp: './' + compiler };
      const report = await verifyPolygonExport(plan, nativeOnly);
      expect(report.ok, JSON.stringify(report)).toBe(true);
      expect(fs.existsSync(path.join(plan.directory, 'injected.cpp'))).toBe(
        false
      );
    }
  );

  it.skipIf(process.platform === 'win32')(
    'times out a compiler without including its output or source in the report',
    async () => {
      const plan = fixture({ 'main.cpp': 'int main(){return 0;}' });
      const compiler = path.join(plan.directory, 'slow-compiler');
      fs.writeFileSync(
        compiler,
        `#!${process.execPath}\nsetTimeout(() => {}, 10000);\n`,
        { mode: 0o700 }
      );
      plan.config.compiler = { cpp: compiler };
      const report = await verifyPolygonExport(plan, {
        ...nativeOnly,
        timeoutMs: 50,
      });
      expect(report.ok).toBe(false);
      expect(report.checks[0].diagnostics).toEqual(['Compiler timed out.']);
    }
  );

  it('rejects a missing platform header using bounded source-free diagnostics', async () => {
    const plan = fixture({
      'main.cpp': '#include "missing-platform-header.h"\nint main(){return 0;}',
    });
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(report.ok).toBe(false);
    expect(report.checks[0].diagnostics.join(' ')).toMatch(/header/i);
    expect(report.checks[0].diagnostics.join(' ').length).toBeLessThan(4000);
  });

  it('compiles every staged solution and tool while linking grader cpp only into solutions', async () => {
    const plan = fixture({
      'main.cpp': '#include "api.h"\nint answer(){return 42;}',
      'other.cpp': 'int answer(){return 17;}',
      'checker.cpp': '#include "testlib.h"\nint main(){return 0;}',
      'validator.cpp': '#include "testlib.h"\nint main(){return 0;}',
      'generator.cpp': '#include "testlib.h"\nint main(){return 0;}',
      'interactor.cpp': '#include "testlib.h"\nint main(){return 0;}',
      'unrelated.cpp':
        '#error must not be picked up from the problem directory',
    });
    plan.config.solutions.push({
      name: 'other',
      source: 'other.cpp',
      tag: 'WA',
    });
    plan.config.checker = { name: 'checker', source: 'checker.cpp' };
    plan.config.validator = { name: 'validator', source: 'validator.cpp' };
    plan.config.generators = [{ name: 'generator', source: 'generator.cpp' }];
    plan.config.interactor = { name: 'interactor', source: 'interactor.cpp' };
    plan.resources.push(
      {
        filename: 'api.h',
        content: 'int answer();',
        solution: true,
        type: 'resource',
      },
      {
        filename: 'grader.cpp',
        content: '#include "api.h"\nint main(){return answer();}',
        solution: true,
        type: 'resource',
      },
      {
        filename: 'unrelated.cpp',
        content: '#error auxiliary file must not be linked',
        solution: false,
        type: 'aux',
      }
    );
    const before = fs.readdirSync(plan.directory).sort();
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(
      report.checks.filter(c => c.target === 'native').every(c => c.ok),
      JSON.stringify(report)
    ).toBe(true);
    expect(report.ok).toBe(true);
    expect(
      report.checks.filter(c => c.target === 'native').map(c => c.role)
    ).toEqual([
      'solution',
      'solution',
      'checker',
      'validator',
      'generator',
      'interactor',
    ]);
    expect(report.coverage).toBe('native-only');
    expect(report.warnings.join(' ')).toMatch(/Windows.*not|not.*Windows/i);
    expect(fs.readdirSync(plan.directory).sort()).toEqual(before);
    expect(plan.resources.some(r => r.filename === 'testlib.h')).toBe(false);
  }, 60000);

  it('does not expose solution-only headers to checker or validator compilation', async () => {
    const plan = fixture({
      'main.cpp': 'int answer(){return 0;}',
      'checker.cpp': '#include "private-api.h"\nint main(){return 0;}',
      'validator.cpp': '#include "private-api.h"\nint main(){return 0;}',
    });
    plan.config.checker = { name: 'checker', source: 'checker.cpp' };
    plan.config.validator = { name: 'validator', source: 'validator.cpp' };
    plan.resources.push(
      {
        filename: 'private-api.h',
        content: 'int answer();',
        solution: true,
        type: 'resource',
      },
      {
        filename: 'grader.cpp',
        content: '#include "private-api.h"\nint main(){return answer();}',
        solution: true,
        type: 'resource',
      }
    );
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(
      report.checks.filter(c => c.target === 'native').map(c => c.ok)
    ).toEqual([true, false, false]);
  });

  it('preserves standard non-C++ pushes with an explicit unchecked-language warning', async () => {
    const plan = fixture({ 'main.py': 'print(42)' });
    plan.config.taskType = 'standard';
    plan.config.solutions[0].source = 'main.py';
    plan.config.solutions[0].sourceType = 'python.3';
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(report.ok).toBe(true);
    expect(report.checks).toEqual([]);
    expect(report.warnings.join(' ')).toMatch(/non-C\+\+.*not checked/i);
  });

  it('allows a valid linked grader with the existing compiler when MinGW is absent', async () => {
    const plan = fixture({ 'main.cpp': 'int answer(){return 0;}' });
    plan.resources.push({
      filename: 'grader.cpp',
      content: 'int answer(); int main(){return answer();}',
      solution: true,
      type: 'resource',
    });
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(report.ok, JSON.stringify(report)).toBe(true);
    expect(report.checks).toHaveLength(1);
    expect(report.checks[0]).toMatchObject({ target: 'native', ok: true });
    expect(report.coverage).toBe('native-only');
    expect(report.warnings.join(' ')).toMatch(/not verified/i);
    expect(report.warnings.join(' ')).not.toMatch(
      /must install|require.*compiler/i
    );
  });

  it('checks alternative solutions instead of stopping after the model compiles', async () => {
    const plan = fixture({
      'main.cpp': 'int main(){return 0;}',
      'other.cpp': 'int main(){ return UNDECLARED; }',
    });
    plan.config.solutions.push({
      name: 'other',
      source: 'other.cpp',
      tag: 'WA',
    });
    const report = await verifyPolygonExport(plan, nativeOnly);
    expect(report.ok).toBe(false);
    expect(report.checks.map(c => c.ok)).toEqual([true, false]);
  });

  it('does not claim Polygon Windows coverage for an explicit native compiler override', async () => {
    const plan = fixture({ 'main.cpp': 'int main(){return 0;}' });
    vi.stubEnv('POLYMAN_POLYGON_CXX', 'g++');
    const report = await verifyPolygonExport(plan);
    expect(report.ok).toBe(false);
    expect(report.coverage).toBe('native-only');
    expect(report.warnings.join(' ')).toMatch(/Windows|MinGW/);
  });

  it.skipIf(!hasMingw)(
    'catches the F_GETFD incompatibility with a real 32-bit Windows compiler after native compilation succeeds',
    async () => {
      const plan = fixture({ 'main.cpp': 'int answer(){return 0;}' });
      plan.resources.push({
        filename: 'grader.cpp',
        content:
          '#include <fcntl.h>\nint answer(); int main(){return F_GETFD + answer();}',
        solution: true,
        type: 'resource',
      });
      const report = await verifyPolygonExport(plan, {
        windowsCompiler: mingw,
      });
      expect(report.ok).toBe(false);
      expect(report.coverage).toBe('windows-target');
      expect(report.checks).toMatchObject([
        { target: 'native', ok: true },
        { target: 'windows', machine: 'i686-w64-mingw32', ok: false },
      ]);
      expect(report.checks[1].diagnostics.join(' ')).toMatch(
        /undeclared|compilation/
      );
    }
  );
});
