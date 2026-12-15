import { expect, it } from 'vitest';
import { judgeVerdict } from '../../src/helpers/task-judge';
it('treats testlib unexpected EOF and dirt as contestant format failures', () => {
  for (const exitCode of [4, 8])
    expect(
      judgeVerdict({
        exitCode,
        success: false,
        stdout: '',
        stderr: 'unexpected output',
      })
    ).toMatchObject({ verdict: 'PE', score: 0 });
});
