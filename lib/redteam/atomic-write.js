import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const FSYNC_UNSUPPORTED = new Set(['EINVAL', 'ENOTSUP'])

/**
 * Write a temp file, fsync, then rename.
 * A bare writeFileSync overwrite of the original file leaves half a JSON document when the process crashes mid-write; the read side then treats the parse error as
 * swallowed as a default value, so the user’s settings vanish silently.
 */
export function atomicWriteFileSync(file, text) {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  let fd
  let staged = false
  try {
    fd = openSync(tmp, 'wx', 0o600)
    staged = true
    writeFileSync(fd, text, 'utf8')
    try {
      fsyncSync(fd)
    } catch (error) {
      if (!error || !FSYNC_UNSUPPORTED.has(error.code)) throw error
    }
    const closing = fd
    fd = undefined
    closeSync(closing)
    renameSync(tmp, file)
  } catch (error) {
    let cleanupError
    if (fd !== undefined) {
      try { closeSync(fd) } catch (closeError) { cleanupError = closeError }
    }
    if (staged) {
      try { unlinkSync(tmp) } catch (unlinkError) {
        if (!unlinkError || unlinkError.code !== 'ENOENT') cleanupError ||= unlinkError
      }
    }
    if (cleanupError && error && typeof error === 'object') {
      try {
        Object.defineProperty(error, 'cleanupError', { value: cleanupError, enumerable: false, configurable: true })
      } catch { /* preserve the original write failure */ }
    }
    throw error
  }
}
