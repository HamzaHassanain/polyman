import { clearLogs } from '../helpers/clearlog';
import path from 'path';
import type { Command } from 'commander';
import { exitCodeFor } from '../errors';
import { fmt } from '../formatter';
import { writeAllSync } from '../report';
import { createTemplateAction, fullVerificationAction } from '../actions';
import { compileTarget } from './compiler';
import { zipProblemsetAttachments } from './gather';
import { prepareDriveUpload, updateProblemsetOutput } from './drive-upload';
import { importOverleaf } from './importer';
import { prepareProblems } from './prepare';
import { addAuthoringChild, createAuthoringTarget } from './manifests';
import type { ImportOptions } from './types';

async function action(json: boolean, work: () => unknown): Promise<void> {
  try {
    const result: unknown = await work();
    if (json) writeAllSync(process.stdout.fd, JSON.stringify(result) + '\n');
    else fmt.info(JSON.stringify(result, null, 2));
  } catch (error) {
    if (!json) throw error;
    const exitCode = exitCodeFor(error);
    writeAllSync(
      process.stdout.fd,
      JSON.stringify({
        ok: false,
        exitCode,
        error: error instanceof Error ? error.message : String(error),
      }) + '\n'
    );
    process.exitCode = exitCode;
  }
}

function buildCommand(command: Command): void {
  command
    .argument('<target>', 'Imported group, problemset, or problem directory')
    .option(
      '--timeout <ms>',
      'XeLaTeX timeout per pass in milliseconds',
      '60000'
    )
    .option('--json', 'Print a machine-readable report')
    .action(
      async (target: string, options: { timeout: string; json?: boolean }) => {
        await action(options.json === true, async () => {
          const result = await compileTarget(target, {
            timeout: Number(options.timeout),
          });
          if (!result.ok) process.exitCode = result.exitCode;
          return result;
        });
      }
    );
}

/** Keep authoring separate from execution/remote actions; no global CLI subprocess. */
export function registerAuthoringCommands(program: Command): void {
  program
    .command('clearlog [target]')
    .description(
      'Clear logs and keep the two latest Polygon pull recovery runs per logs directory'
    )
    .option('--dry-run', 'Preview cleanup without deleting files')
    .option(
      '--include-backups',
      'Delete all Polygon pull backups and staged downloads'
    )
    .option('--json', 'Print a machine-readable report')
    .action(
      async (
        target: string | undefined,
        options: { dryRun?: boolean; includeBackups?: boolean; json?: boolean }
      ) => {
        await action(options.json === true, () =>
          clearLogs(target ?? '.', options)
        );
      }
    );

  program
    .command('prepare <target>')
    .description(
      'Normalize .in/.out files and set Thai statements with coded titles from TeX'
    )
    .option('--dry-run', 'Show the complete plan without changing files')
    .option('--verify', 'Generate, validate and judge every prepared problem')
    .option('--json', 'Print a machine-readable report')
    .action(
      async (
        target: string,
        options: { dryRun?: boolean; verify?: boolean; json?: boolean }
      ) => {
        await action(options.json === true, async () => {
          const prepared = prepareProblems(target, options);
          if (!options.verify || options.dryRun) return prepared;
          const cwd = process.cwd();
          const output = fmt.getOutput();
          const verification: { path: string; ok: boolean; error?: string }[] =
            [];
          if (options.json) fmt.setOutput('stderr');
          try {
            for (const problem of prepared.problems) {
              try {
                process.chdir(problem.path);
                await fullVerificationAction();
                verification.push({ path: problem.path, ok: true });
              } catch (error) {
                verification.push({
                  path: problem.path,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                });
              } finally {
                process.chdir(cwd);
              }
            }
          } finally {
            fmt.setOutput(output);
          }
          const ok = verification.every(result => result.ok);
          if (!ok) process.exitCode = 1;
          return { ...prepared, ok, verification };
        });
      }
    );

  for (const kind of ['group', 'problemset', 'problem'] as const) {
    const parent = program
      .command(kind)
      .description(`Manage ${kind} authoring workspaces`);
    if (kind === 'problemset') {
      parent
        .command('drive-upload [target]')
        .description(
          'Arrange current PDFs and public ZIPs in output/drive-upload'
        )
        .option('--json', 'Print a machine-readable report')
        .action(
          async (target: string | undefined, options: { json?: boolean }) => {
            await action(options.json === true, () =>
              prepareDriveUpload(target ?? '.')
            );
          }
        );
      parent
        .command('output')
        .description('Manage all local release outputs')
        .command('update [target]')
        .description('Rebuild PDFs, public ZIPs and Drive upload files')
        .option(
          '--timeout <ms>',
          'XeLaTeX timeout per pass in milliseconds',
          '60000'
        )
        .option('--json', 'Print a machine-readable report')
        .action(
          async (
            target: string | undefined,
            options: { timeout: string; json?: boolean }
          ) => {
            await action(options.json === true, async () => {
              const result = await updateProblemsetOutput(target ?? '.', {
                timeout: Number(options.timeout),
              });
              if (!result.ok) process.exitCode = result.exitCode;
              return result;
            });
          }
        );
      parent
        .command('attachments')
        .description('Manage local public attachment archives')
        .command('zip [target]')
        .description(
          'Build public problem ZIPs without compiling PDFs (target defaults to the current directory)'
        )
        .option('--json', 'Print a machine-readable report')
        .action(
          async (target: string | undefined, options: { json?: boolean }) => {
            await action(options.json === true, () =>
              zipProblemsetAttachments(target ?? '.')
            );
          }
        );
    }
    if (kind === 'problem') {
      parent
        .command('new <target>')
        .description('Create a standard Polyman problem template')
        .option('--json', 'Print a machine-readable report')
        .action((target: string, options: { json?: boolean }) => {
          createTemplateAction(target, { json: options.json === true });
        });
    }
    if (kind !== 'problem') {
      parent
        .command('add <target> <child>')
        .description(
          'Register an existing imported child inside this collection'
        )
        .option('--id <id>', 'Stable child identifier')
        .option('--json', 'Print a machine-readable report')
        .action(
          async (
            target: string,
            child: string,
            options: { id?: string; json?: boolean }
          ) => {
            await action(options.json === true, () => {
              addAuthoringChild(kind, target, child, options.id);
              return {
                ok: true,
                target: path.resolve(target),
                child: path.resolve(child),
              };
            });
          }
        );
      parent
        .command('new <target>')
        .description(`Create an empty ${kind}`)
        .option('--name <name>', 'Display name (defaults to directory name)')
        .option('--json', 'Print a machine-readable report')
        .action(
          async (
            target: string,
            options: { name?: string; json?: boolean }
          ) => {
            await action(options.json === true, () => {
              createAuthoringTarget(
                kind,
                target,
                options.name ?? path.basename(path.resolve(target))
              );
              return { ok: true, kind, target: path.resolve(target) };
            });
          }
        );
    }
    parent
      .command('import <source>')
      .description('Import Overleaf LaTeX and assets without compiling')
      .requiredOption('--target <directory>', 'Destination directory')
      .option(
        '--config <file>',
        'Root polyman-import.json (otherwise discovered from source ancestors)'
      )
      .option('--set <id>', 'Import only this configured problemset')
      .option(
        '--statement-content',
        'Explicitly import statement body sections and examples'
      )
      .option('--dry-run', 'Plan and validate without writing files')
      .option(
        '--update',
        'Update unchanged managed files; preserve handwritten files'
      )
      .option('--json', 'Print a machine-readable report')
      .action(
        async (source: string, options: ImportOptions & { json?: boolean }) => {
          await action(options.json === true, () =>
            importOverleaf(kind, source, options)
          );
        }
      );
    buildCommand(
      parent
        .command('build')
        .description('Compile imported statements using local XeLaTeX')
    );
  }
  buildCommand(
    program
      .command('pdf-compile')
      .description('Compile an imported group, problemset, or problem to PDFs')
  );
}
