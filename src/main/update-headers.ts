import type { AppUpdater } from 'electron-updater'
import type { UpdateExecutor } from './resume-update'

/**
 * What an update request says: which version of Gui asks, so usegui.com can count update checks
 * by it (www/worker.js), and nothing else about the user. Left alone, Electron says the
 * computer's language.
 */
export const updateHeaders = (version: string) => ({
  'User-Agent': `Gui/${version}`,
  'Accept-Language': 'en-US',
})

/** The same for every copy, in place of a number of its own */
const NO_ID = '00000000-0000-0000-0000-000000000000'

/**
 * Has electron-updater send `updateHeaders`, and nothing that tells one copy from another.
 *
 * electron-updater makes each copy a random number, keeps it in `.updaterId` in Gui's folder and
 * sends it with every check, so that a feed can offer a version to only some copies
 * (`stagingPercentage`, which with this would offer it to all; Gui's feeds have none). Here it
 * makes and reads none, and the header is dropped in the one place every request passes.
 */
export function sendOnlyVersion(updater: AppUpdater, version: string) {
  updater.requestHeaders = updateHeaders(version)
  // Neither is in electron-updater's types; tests/update-headers.test.ts sees if one has changed.
  Object.assign(updater, { getOrCreateStagingUserId: async () => NO_ID })
  const { httpExecutor: executor } = updater as unknown as { httpExecutor?: UpdateExecutor }
  if (typeof executor?.createRequest !== 'function') return
  const { createRequest } = executor
  executor.createRequest = (options, callback) => {
    delete (options as { headers?: Record<string, string> }).headers?.['x-user-staging-id']
    return createRequest.call(executor, options, callback)
  }
}
