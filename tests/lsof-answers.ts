import { listenersOn } from '../src/main/ports'

/**
 * Before a test that needs the real lsof: waits until it answers. When a Mac has much to do, lsof
 * is at times stuck inside the system for up to a minute, for every program at once, and Gui then
 * rightly says that it can't tell. The limit is for `beforeEach`.
 */
export async function lsofAnswers() {
  if (process.platform !== 'darwin') return
  for (const at = Date.now(); Date.now() - at < LSOF_WAIT_MS - 5000; )
    if ((await listenersOn(1)) !== null) return
}
export const LSOF_WAIT_MS = 90_000
