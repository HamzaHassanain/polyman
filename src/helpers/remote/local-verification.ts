import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import type ConfigFile from '../../types';

export interface LocalPushVerification {
  ok: boolean;
  checks: { command: string; ok: boolean; diagnostics: string[] }[];
}
const knownSteps = new Set([
  'read-config',
  'generate-tests',
  'validate-tests',
  'compile-checker',
  'compile-validator',
  'compile-solutions',
  'judge-tests',
]);

/** Run the real local pipeline in a separate process so its JSON/report state
 * cannot overwrite the parent push report. Never echo child compiler excerpts. */
export async function verifyLocalBeforePush(
  directory: string,
  config: ConfigFile
): Promise<LocalPushVerification> {
  const result: LocalPushVerification = { ok: false, checks: [] };
  const cli = [
    path.resolve(__dirname, '../../cli.js'),
    path.resolve(__dirname, '../../../dist/cli.js'),
  ].find(file => fs.existsSync(file));
  if (!cli)
    return {
      ok: false,
      checks: [
        {
          command: 'verify',
          ok: false,
          diagnostics: [
            'Built Polyman CLI is unavailable; run npm run build before pushing.',
          ],
        },
      ],
    };
  const commands = [['verify']];
  if (config.checker?.testsFilePath && !config.checker.isStandard)
    commands.push(['test', 'checker']);
  if (config.validator?.testsFilePath) commands.push(['test', 'validator']);
  for (const args of commands) {
    const check = await new Promise<LocalPushVerification['checks'][number]>(
      resolve => {
        // Own process group so a timeout can kill solutions it started.
        // execFile forwards `detached` to spawn but its types omit it.
        const options = {
          cwd: directory,
          timeout: 600000,
          maxBuffer: 16 * 1024 * 1024,
          encoding: 'utf8' as const,
          killSignal: 'SIGKILL' as const,
          detached: process.platform !== 'win32',
        };
        const child = execFile(
          process.execPath,
          [cli, ...args, '--json'],
          options,
          (error, stdout) => {
            if (error?.killed && child.pid && process.platform !== 'win32')
              try {
                process.kill(-child.pid, 'SIGKILL');
              } catch {
                /* Group already gone. */
              }
            let ok = false;
            let step: string | undefined;
            try {
              const report = JSON.parse(stdout) as {
                ok?: unknown;
                failedStep?: unknown;
              } | null;
              ok = error === null && report?.ok === true;
              if (
                typeof report?.failedStep === 'string' &&
                knownSteps.has(report.failedStep)
              )
                step = report.failedStep;
            } catch {
              /* An absent or unreadable report is never success. */
            }
            resolve({
              command: args.join(' '),
              ok,
              diagnostics: ok
                ? []
                : [
                    error?.killed
                      ? 'Local verification timed out.'
                      : `Local ${args.join(' ')} failed${step ? ' at ' + step : ' or returned an unreadable report'}. Run polyman ${args.join(' ')} --json in the problem directory for details; private source excerpts are omitted here.`,
                  ],
            });
          }
        );
        child.stdin?.end();
      }
    );
    result.checks.push(check);
    if (!check.ok) return result;
  }
  result.ok = true;
  return result;
}
