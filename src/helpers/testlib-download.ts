/**
 * @fileoverview Utility for downloading testlib.h from GitHub.
 * Provides simple file download functionality with redirect handling.
 */

import https from 'https';
import fs from 'fs';
import path from 'path';
import { PolymanError } from '../errors';

/** Install a local testlib.h and optional genlib.h without network access. */
export function installLocalHeaders(
  sourceDirectory: string,
  targetDirectory = process.cwd()
): void {
  const names = ['testlib.h'];
  if (fs.existsSync(path.join(sourceDirectory, 'genlib.h')))
    names.push('genlib.h');
  // Read and check the complete pair before writing either header.
  const headers = names.map(name => {
    const source = path.resolve(sourceDirectory, name);
    if (!fs.existsSync(source) || !fs.statSync(source).isFile())
      throw new PolymanError(`Missing local header: ${source}`, 2);
    const content = fs.readFileSync(source);
    const target = path.resolve(targetDirectory, name);
    const exists = fs.existsSync(target);
    if (exists && !fs.readFileSync(target).equals(content))
      throw new PolymanError(
        `${target} already exists with different contents; it was not replaced`,
        2
      );
    return { target, content, exists };
  });
  for (const { target, content, exists } of headers)
    if (!exists) fs.writeFileSync(target, content, { flag: 'wx' });
}

/**
 * Downloads a file from a URL using HTTPS.
 * Automatically handles HTTP redirects (301, 302).
 *
 * @param {string} url - The URL to download from
 * @returns {Promise<string>} The downloaded file content as a string
 *
 * @throws {PolymanError} With exit code 4 if the download fails or the HTTP
 *   status is not 200/301/302
 *
 * @example
 * const testlibContent = await downloadFile(
 *   'https://raw.githubusercontent.com/MikeMirzayanov/testlib/master/testlib.h'
 * );
 * fs.writeFileSync('testlib.h', testlibContent);
 */
export function downloadFile(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    https
      .get(url, response => {
        if (response.statusCode === 302 || response.statusCode === 301) {
          const redirectUrl = response.headers.location;
          if (redirectUrl) {
            downloadFile(redirectUrl).then(resolve).catch(reject);
            return;
          }
        }

        if (response.statusCode !== 200) {
          reject(
            new PolymanError(
              `Failed to download file. HTTP status: ${response.statusCode}`,
              4
            )
          );
          return;
        }

        let data = '';
        response.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });

        response.on('end', () => {
          resolve(data);
        });
      })
      .on('error', err => {
        reject(new PolymanError(`Download failed: ${err.message}`, 4));
      });
  });
}
