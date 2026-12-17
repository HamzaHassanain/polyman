import { describe, expect, it } from 'vitest';
import {
  checkText,
  htmlText,
  issueDetail,
  issueLine,
  parseIssueId,
  parseIssueStatus,
  parseIssueType,
} from '../../../src/helpers/remote/issues';
import type { Issue } from '../../../src/types';

const issue: Issue = {
  id: 7,
  type: 'BUG',
  status: 'OPENED',
  author: 'alice',
  assignee: 'bob',
  html: '<p>Sample &lt;2&gt; is wrong</p>',
  creationTimeSeconds: 0,
  modificationTimeSeconds: 0,
  comments: [
    {
      author: 'bob',
      html: '<p>On it</p>',
      creationTimeSeconds: 0,
      status: 'CLOSED',
    },
  ],
};

describe('issue helpers', () => {
  it('parses types, statuses and ids strictly', () => {
    expect(parseIssueType('bug')).toBe('BUG');
    expect(() => parseIssueType('typo')).toThrow(
      /DISCUSSION, ENHANCEMENT, BUG/
    );
    expect(parseIssueStatus('closed')).toBe('CLOSED');
    expect(() => parseIssueStatus('OPENED')).toThrow(/CLOSED or REOPENED/);
    expect(parseIssueId('12')).toBe(12);
    expect(() => parseIssueId(undefined)).toThrow(/issue id/);
    expect(() => parseIssueId('1x')).toThrow(/issue id/);
  });

  it('enforces Polygon text limits', () => {
    expect(() => checkText('--content', '  ', true)).toThrow(/blank/);
    expect(() => checkText('--content', 'x'.repeat(16385), true)).toThrow(
      /16384/
    );
    expect(() => checkText('--comment', '', false)).not.toThrow();
    expect(() => checkText('--content', 'x'.repeat(16384), true)).not.toThrow();
  });

  it('turns Polygon HTML into readable text', () => {
    expect(htmlText('<p>a &amp; b</p><p>&lt;c&gt;</p>')).toBe('a & b\n<c>');
  });

  it('prints one line per issue and a full thread for show', () => {
    expect(issueLine(issue)).toBe(
      '#7 OPENED BUG by alice -> bob (1 comments) — Sample <2> is wrong'
    );
    const lines = issueDetail(issue);
    expect(lines).toContain('Sample <2> is wrong');
    expect(lines).toContain('— bob (status CLOSED)');
    expect(lines).toContain('On it');
  });
});
