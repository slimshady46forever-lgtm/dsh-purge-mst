import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'

/**
 * Write a temp file, fsync, then rename.
 * A bare writeFileSync overwrite of the original file leaves half a JSON document when the process crashes mid-write; the read side then treats the parse error as
 * swallowed as a default value, so the user’s settings vanish silently.
 */
export function atomicWriteFileSync(file, text) {
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36)
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, text)
    try { fsyncSync(fd) } catch { /* unsupported on some filesystems, ignore */ }
  } catch (error) {
    try { closeSync(fd) } catch { /* ignore */ }
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
  try {
    closeSync(fd)
  } catch { /* ignore */ }
  try {
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
}
