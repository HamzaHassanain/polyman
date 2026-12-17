import { expect, it } from 'vitest';
import {
  interactorAdapter,
  transcriptChecker,
} from '../../../src/helpers/remote/task-export-adapters';

it('does not rename testlib quitf, so ouf.quitf and quit(_ok) still compile', () => {
  expect(interactorAdapter('int main(){}', false)).not.toMatch(
    /#define\s+quitf/
  );
});
it('scores an interactor that finishes _ok without a score line as full marks', () => {
  expect(transcriptChecker()).toMatch(/double score = 1;/);
});
