import { PolymanError } from '../../errors';
import type { ProblemAccess } from '../../types';

export type RequestedAccess = 'READ' | 'WRITE' | 'NONE';
export const REQUESTED_ACCESS: readonly RequestedAccess[] = [
  'READ',
  'WRITE',
  'NONE',
];
const RANK = { NONE: 0, READ: 1, WRITE: 2, OWNER: 3 } as const;

export interface AccessPlan {
  /** The direct entry before the change; NONE when there is none. */
  current: ProblemAccess['accessType'] | 'NONE';
  /** Nothing to send: the direct entry already has the requested type. */
  unchanged: boolean;
  /** Lowers a direct entry. polyman cannot tell which login is the caller's,
   * so any lowering may lock the caller out, and Polygon allows no retry then. */
  lowers: boolean;
}

/** Checks a requested change against the direct entries Polygon listed. */
export function planAccessChange(
  entries: ProblemAccess[],
  login: string,
  requested: string
): AccessPlan {
  if (login.startsWith('@'))
    throw new PolymanError(
      'User-group logins (starting with @) are not supported by problem.setAccess',
      2
    );
  if (!REQUESTED_ACCESS.includes(requested as RequestedAccess))
    throw new PolymanError(
      'Access must be READ, WRITE or NONE (OWNER cannot be assigned)',
      2
    );
  const current =
    entries.find(e => e.login.toLowerCase() === login.toLowerCase())
      ?.accessType ?? 'NONE';
  if (current === 'OWNER')
    throw new PolymanError(
      `${login} is the direct owner; an owner cannot be downgraded or removed`,
      2
    );
  const next = requested as RequestedAccess;
  return {
    current,
    unchanged: current === next,
    lowers: RANK[next] < RANK[current],
  };
}
