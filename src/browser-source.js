'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');

const MAX_CODE_FILE_BYTES = 1024 * 1024;
const invalid = message => Object.assign(new Error(message), {
  code: 'INVALID_ARGUMENT', executionStarted: false,
  issues: [{ code: 'BROWSER_CODE_SOURCE', field: 'codeFile', message }]
});

// A file is read on the MCP host, never through the browser or a remote URL.
// Keep its contents in the request fingerprint, so changing the file cannot
// silently replay a different program under an already-used requestId.
function resolveCodeFile(args) {
  if (args.codeFile === undefined) return args;
  if (args.code !== undefined || args.script !== undefined) {
    throw invalid('Provide exactly one of code, codeFile or script.');
  }
  if (typeof args.codeFile !== 'string' || !args.codeFile.trim() || !path.isAbsolute(args.codeFile)) {
    throw invalid('codeFile must be an absolute path on the MCP server host. Otherwise pass the file contents in code.');
  }
  let fd;
  let bytes;
  try {
    fd = fs.openSync(args.codeFile, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw invalid('codeFile must be a regular UTF-8 text file.');
    if (stat.size > MAX_CODE_FILE_BYTES) throw invalid('codeFile exceeds the 1 MiB limit.');
    const buffer = Buffer.alloc(MAX_CODE_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > MAX_CODE_FILE_BYTES) throw invalid('codeFile exceeds the 1 MiB limit.');
    bytes = buffer.subarray(0, length);
  } catch (error) {
    if (error.code === 'INVALID_ARGUMENT') throw error;
    throw invalid(`Cannot read codeFile (${error.code || 'file read failed'}). Check the path on the MCP server host, or pass inline code.`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  let code;
  try { code = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw invalid('codeFile must contain valid UTF-8 text.'); }
  if (!code.trim()) throw invalid('codeFile is empty. Provide a program in code, codeFile or script.');
  return { ...args, code, codeFileSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

module.exports = { resolveCodeFile, MAX_CODE_FILE_BYTES };
