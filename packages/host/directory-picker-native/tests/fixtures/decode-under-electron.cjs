/**
 * Subprocess fixture: exercise the production UTF-16 reader with REAL koffi
 * under whatever runtime launched this file. Mocked koffi cannot detect the
 * failure this guards — `koffi.view` aborts the Electron process outright
 * (`FATAL ERROR: Error::New napi_get_last_error_info`, exit 134) instead of
 * throwing, so only a real out-of-process run observes it.
 *
 * Usage: `<runtime> decode-under-electron.cjs <mode>` where mode is
 * `string16` (the shipped reader; prints one JSON array of decoded strings)
 * or `view` (the removed reader; expected to abort under Electron).
 */

const koffi = require('koffi')

/** The cases the shipped reader must round-trip, including the ones that broke. */
const CASES = [
  'C:\\Users\\shirs\\projects',
  'C:\\Program Files\\Gyaani Workspace',
  'C:\\选中\\directory',
  'C:\\Ā\\work',
  'C:\\emoji\\🚀\\repo',
  'C:\\' + 'segment\\'.repeat(400) + 'end',
]

/**
 * Allocate a NUL-terminated UTF-16 string koffi can read as a pointer.
 * @param {string} text - the string to place in native memory.
 * @returns {Buffer} the allocated buffer.
 */
function nativeUtf16(text) {
  const buffer = Buffer.alloc(Buffer.byteLength(text, 'utf16le') + 2)
  buffer.write(text, 'utf16le')
  return buffer
}

if (process.argv[2] === 'view') {
  // The removed reader, kept only so the guard can prove why it was removed.
  const bytes = Buffer.from(koffi.view(nativeUtf16(CASES[0]), 32768))
  let end = 0
  while (end + 1 < bytes.length && bytes[end] !== 0) end += 2
  process.stdout.write(JSON.stringify([bytes.toString('utf16le', 0, end)]))
} else {
  process.stdout.write(JSON.stringify(CASES.map(text => koffi.decode.string16(nativeUtf16(text)))))
}
