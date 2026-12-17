/**
 * Line endings for validator and checker test text.
 *
 * Polygon stores these as CRLF without a trailing EOL. Unlike the helpers in
 * `utils.ts`, nothing is collapsed here: a blank line in a test input is
 * data, and removing one changes the test.
 */

/** Converts local test text to CRLF for upload; kept as is on Windows. */
export function testTextToRemote(content: string): string {
  if (process.platform === 'win32') return content;
  return content.replace(/\r\n|\r|\n/g, '\r\n');
}

/** Converts test text from Polygon to the local convention; kept as is on Windows. */
export function testTextFromRemote(content: string): string {
  if (process.platform === 'win32') return content;
  return content.replace(/\r\n|\r/g, '\n');
}
