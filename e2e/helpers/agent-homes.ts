import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** Each agent's own variable for its settings folder, which also holds its login. */
const HOMES = { codex: 'CODEX_HOME' }

/**
 * Gives the agents Gui starts for real empty settings folders under `base` (a launch checks
 * Codex, say), so a test doesn't connect to the developer's MCP servers with their logins.
 * They read as signed out. A run that sends real messages (GUI_E2E_AGENT) keeps the real ones.
 */
export function agentHomes(base: string): { GUI_E2E_AGENT_ENV: string } {
  // Set even then, so a value in the caller's shell can't leak in.
  if (process.env.GUI_E2E_AGENT) return { GUI_E2E_AGENT_ENV: '' }
  const env: Record<string, string> = {}
  for (const [agent, variable] of Object.entries(HOMES)) {
    const home = join(base, 'agent-homes', agent)
    // Codex refuses a CODEX_HOME that isn't there.
    mkdirSync(home, { recursive: true })
    env[variable] = home
  }
  return { GUI_E2E_AGENT_ENV: JSON.stringify(env) }
}
