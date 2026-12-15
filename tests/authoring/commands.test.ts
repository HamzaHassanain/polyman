import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { registerAuthoringCommands } from '../../src/authoring/commands';

describe('authoring command registration', () => {
  it('registers a standalone problemset attachments zip command', () => {
    const program = new Command();
    registerAuthoringCommands(program);
    const problemset = program.commands.find(c => c.name() === 'problemset')!;
    const attachments = problemset.commands.find(
      c => c.name() === 'attachments'
    );
    expect(attachments).toBeDefined();
    expect(attachments!.commands.map(c => c.name())).toContain('zip');
    expect(attachments!.commands[0].options.map(o => o.long)).toContain(
      '--json'
    );
  });
  it('offers each import/build level and the explicit pdf-compile alias', () => {
    const program = new Command();
    registerAuthoringCommands(program);
    for (const name of ['group', 'problemset', 'problem']) {
      const command = program.commands.find(item => item.name() === name)!;
      expect(command.commands.map(item => item.name())).toContain('new');
      expect(command.commands.map(item => item.name())).toContain('import');
      expect(command.commands.map(item => item.name())).toContain('build');
      const importing = command.commands.find(
        item => item.name() === 'import'
      )!;
      expect(importing.options.map(item => item.long)).toContain('--dry-run');
      expect(importing.options.map(item => item.long)).toContain('--update');
    }
    expect(program.commands.map(item => item.name())).toContain('pdf-compile');
  });
});

it('offers Drive preparation and complete output refresh with optional targets', () => {
  const program = new Command();
  registerAuthoringCommands(program);
  const parent = program.commands.find(c => c.name() === 'problemset')!;
  const drive = parent.commands.find(c => c.name() === 'drive-upload')!;
  const output = parent.commands.find(c => c.name() === 'output')!;
  const update = output?.commands.find(c => c.name() === 'update');
  expect(drive).toBeDefined();
  expect(update).toBeDefined();
  expect(drive.registeredArguments[0].required).toBe(false);
  expect(update!.options.map(o => o.long)).toContain('--timeout');
});
