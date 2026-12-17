import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  testTextFromRemote,
  testTextToRemote,
} from '../../../src/helpers/remote/test-text';

afterEach(() => vi.unstubAllGlobals());

// Linux is the judge target; the platform is pinned so the result does not
// depend on the machine running the tests.
const onLinux = () =>
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');

describe('validator and checker test text', () => {
  it('converts every line break to CRLF and keeps blank lines', () => {
    onLinux();
    expect(testTextToRemote('a\n\n\n\nb\rc\r\nd')).toBe(
      'a\r\n\r\n\r\n\r\nb\r\nc\r\nd'
    );
  });

  it('converts back to LF and keeps blank lines', () => {
    onLinux();
    expect(testTextFromRemote('a\r\n\r\n\r\n\r\nb\rc')).toBe('a\n\n\n\nb\nc');
  });

  it('does not add or remove a trailing line break', () => {
    onLinux();
    expect(testTextToRemote('x')).toBe('x');
    expect(testTextToRemote('x\n')).toBe('x\r\n');
    expect(testTextFromRemote('x')).toBe('x');
  });

  it('round-trips a test input with blank lines', () => {
    onLinux();
    const input = '3\n\n\n1 2 3';
    expect(testTextFromRemote(testTextToRemote(input))).toBe(input);
  });
});
