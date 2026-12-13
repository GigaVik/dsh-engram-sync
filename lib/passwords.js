import { readFile } from 'node:fs/promises'
import { SyncError } from './errors.js'

/**
 * Resolve the PostgreSQL password without ever copying it into the config.
 *
 * Order: an explicit `password_file` (a mode-600 file outside the workspace),
 * then the DSH credentials seam (the vault when it is the provider), then the
 * process environment. A URL password is handled earlier by the remote store.
 *
 * @param {object} options
 * @param {() => { resolve?: (name: string) => Promise<{ value?: string } | undefined> } | undefined} [options.getCredentials]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {typeof readFile} [options.readFileImpl]
 * @param {Console} [options.logger]
 */
export function createPasswordResolver({ getCredentials, env = process.env, readFileImpl = readFile, logger = console } = {}) {
  return async function resolvePassword({ passwordEnv, passwordFile }) {
    if (typeof passwordFile === 'string' && passwordFile !== '') {
      let text
      try {
        text = await readFileImpl(passwordFile, 'utf8')
      } catch (error) {
        throw new SyncError(
          'config',
          `cannot read password_file ${passwordFile}`,
          error?.code ?? error?.message ?? error,
        )
      }
      const value = String(text).replace(/^\uFEFF/, '').trim()
      if (value === '') throw new SyncError('config', `password_file is empty (${passwordFile})`)
      return value
    }

    let credentials
    try {
      credentials = typeof getCredentials === 'function' ? getCredentials() : undefined
    } catch {
      credentials = undefined
    }
    if (credentials !== undefined && credentials !== null && typeof credentials.resolve === 'function') {
      try {
        const found = await credentials.resolve(passwordEnv)
        if (found !== undefined && found !== null && typeof found.value === 'string' && found.value !== '') {
          return found.value
        }
      } catch (error) {
        logger.warn?.(`[dsh-engram-sync] credential lookup failed: ${error?.message ?? error}`)
      }
    }

    const fromEnv = env[passwordEnv]
    return typeof fromEnv === 'string' && fromEnv !== '' ? fromEnv : undefined
  }
}
