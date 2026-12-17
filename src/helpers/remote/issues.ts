/** Validation and display for `polyman remote issues`. */
import { PolymanError } from '../../errors';
import type { Issue, IssueType } from '../../types';

export const ISSUE_TYPES: readonly IssueType[] = [
  'DISCUSSION',
  'ENHANCEMENT',
  'BUG',
];
const MAX_TEXT = 16384;

function usage(message: string): never {
  throw new PolymanError(message, 2);
}

export function parseIssueType(value: string): IssueType {
  const type = ISSUE_TYPES.find(t => t === value.toUpperCase());
  if (!type) usage(`--type must be one of ${ISSUE_TYPES.join(', ')}`);
  return type;
}

export function parseIssueStatus(value: string): 'CLOSED' | 'REOPENED' {
  const status = value.toUpperCase();
  if (status !== 'CLOSED' && status !== 'REOPENED')
    usage('--status must be CLOSED or REOPENED');
  return status;
}

export function parseIssueId(value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value))
    usage('This operation needs a numeric issue id');
  return Number(value);
}

/** Markdown text for a new issue or a comment: UTF-16 length up to Polygon's limit. */
export function checkText(name: string, text: string, required: boolean): void {
  if (required && text.trim() === '') usage(`${name} must not be blank`);
  if (text.length > MAX_TEXT)
    usage(`${name} is at most ${MAX_TEXT} characters`);
}

/** Tags removed and the common entities decoded; enough to read Polygon's sanitized HTML. */
export function htmlText(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

export function issueLine(i: Issue): string {
  const who = i.assignee ? ` -> ${i.assignee}` : '';
  const first = htmlText(i.html).split('\n')[0] ?? '';
  const text = first.length > 70 ? `${first.slice(0, 67)}...` : first;
  return `#${i.id} ${i.status} ${i.type} by ${i.author}${who} (${i.comments.length} comments) — ${text}`;
}

export function issueDetail(i: Issue): string[] {
  const lines = [issueLine(i), '', htmlText(i.html)];
  for (const c of i.comments) {
    const changes = [
      c.status && `status ${c.status}`,
      c.type && `type ${c.type}`,
      c.assignee && `assignee ${c.assignee}`,
    ].filter(Boolean);
    lines.push(
      '',
      `— ${c.author}${changes.length ? ` (${changes.join(', ')})` : ''}`,
      htmlText(c.html)
    );
  }
  return lines;
}
