import { isRegion } from '../../src/shared/types'
import { waitFor } from './env'
import type { GuiSession } from './session'

// Playwright gives a page up for good once its process ends, as it does when the user says an
// address such as myapp.test is their app. What the preview shows from then on is asked for, and
// picked, through Electron.

/** Runs `code` in the page the preview shows. */
export const inPage = (session: GuiSession, code: string): Promise<unknown> =>
  session.app.evaluate(({ webContents }, script) => {
    const preview = webContents.getAllWebContents().find((wc) => /^https?:/.test(wc.getURL()))
    return preview?.mainFrame.executeJavaScript(script)
  }, code)

/** Picks an element as the user does (`GuiSession.pickElement`). */
export async function pickIn(session: GuiSession, selector: string) {
  const center = `(() => {
    const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect()
    return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })()`
  const at = await waitFor(
    async () => (await inPage(session, center)) as { x: number; y: number } | null,
    `"${selector}" on the page`,
  )
  const { frame, zoom } = (await session.state()).preview
  const scale = frame?.scale ?? zoom
  const picked = await session.pickAt({ x: at.x * scale, y: at.y * scale })
  if (isRegion(picked)) throw new Error(`Clicking "${selector}" picked an area`)
  return picked
}
