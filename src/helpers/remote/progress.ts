import { fmt } from '../../formatter';

/** Formatter routing keeps tagged human progress off JSON stdout. */
export function remoteProgress(
  operation: 'push' | 'commit' | 'package' | 'pull',
  tag: string | readonly string[],
  state: 'START' | 'OK' | 'FAILED' | 'CACHED' | 'SUMMARY' | 'DISABLED',
  detail = ''
): void {
  fmt.info(
    `[${operation.toUpperCase()}][${typeof tag === 'string' ? tag : tag.join('][')}][${state}]${detail ? ' ' + detail : ''}`
  );
}
