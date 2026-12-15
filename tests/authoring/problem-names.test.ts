import { expect, it } from 'vitest';
import {
  polygonNameFromEnglish,
  statementPolygonName,
} from '../../src/authoring/tex';
const problem = (english: string) =>
  String.raw`\begin{problem}{ไทย}{stdin}{stdout}{\TimeLimit}{\MemoryLimit}{${english}}\end{problem}`;

it('uses the literal coded slug from contestheader while keeping statement titles independent', () => {
  const tex =
    String.raw`\contestheader{Camp}{Author}{Stars}{C0004-brokennumpad}{Thai}` +
    problem('C0004 - Broken Numpad');
  expect(statementPolygonName(tex, 'c0004')).toBe('c0004-brokennumpad');
  const typo =
    String.raw`\contestheader{Camp}{Author}{Stars}{C0001-aplusb}{Thai}` +
    problem('C001 - AplusB');
  expect(statementPolygonName(typo, 'c0001')).toBe('c0001-aplusb');
});

it('derives a code-title slug when there is no contestheader and preserves a supplied full slug', () => {
  expect(statementPolygonName(problem('C0004 - Broken Numpad'), 'c0004')).toBe(
    'c0004-brokennumpad'
  );
  expect(polygonNameFromEnglish('C0004 - Broken Numpad', 'c0004')).toBe(
    'c0004-brokennumpad'
  );
  expect(polygonNameFromEnglish('C001 - AplusB', 'c0001')).toBe('c0001-aplusb');
  expect(
    polygonNameFromEnglish('C0002 - AxB', 'c0006-dynamicrangequeries')
  ).toBe('c0006-dynamicrangequeries');
  expect(polygonNameFromEnglish('Ordinary title', 'existing-slug')).toBe(
    'existing-slug'
  );
});

it('ignores commented headers and does not parse statement body or limit macros for the slug', () => {
  const tex =
    String.raw`% \contestheader{Fake}{Fake}{Fake}{C0004-wrong}{Thai}` +
    '\n' +
    problem('C0004 - Broken Numpad');
  expect(statementPolygonName(tex, 'c0004')).toBe('c0004-brokennumpad');
});
