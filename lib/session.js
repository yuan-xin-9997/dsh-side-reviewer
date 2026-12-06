/**
 * Addresses and route labels shared by the Host half.
 *
 * The right Sidebar renders a child Session through the shipped `subagentchat`
 * tab type. That type claims one canonical `dsh-resource://` address per child,
 * composed from the direct parent, the child, and the child's continuation mode;
 * composing the same string here is what lets this plugin open the shipped chat
 * tab instead of drawing a conversation of its own.
 */

/** Resource-address prefix the shipped Sidebar chat tab claims. */
export const SUBAGENT_CHAT_PREFIX = 'dsh-resource://subagentchat/session/'

/**
 * Compose the Sidebar chat address of one direct child Session.
 * @param {string} parentSessionId - the child's direct parent Session.
 * @param {string} childSessionId - the child Session to show.
 * @param {'continuable' | 'one-shot'} [mode] - the child's continuation mode.
 * @returns {string} the canonical address the shipped tab type parses.
 */
export function subagentChatAddress(parentSessionId, childSessionId, mode = 'continuable') {
  const query = new URLSearchParams({ parent: String(parentSessionId), mode })
  return `${SUBAGENT_CHAT_PREFIX}${encodeURIComponent(String(childSessionId))}?${query}`
}

/**
 * Label the effective model route of one agent for the console header.
 * @param {unknown} agent - a live Host agent, when one exists.
 * @returns {{ provider: string | null, model: string | null, reasoningEffort: string | null, label: string }} the route.
 */
export function routeOf(agent) {
  const options = agent !== undefined && agent !== null && typeof agent === 'object' ? agent.options : undefined
  let provider = typeof options?.provider === 'string' ? options.provider : null
  let model = typeof options?.model === 'string' ? options.model : null
  let reasoningEffort = typeof options?.reasoningEffort === 'string' ? options.reasoningEffort : null
  try {
    // The latest committed request header owns the route after request-time
    // selection; creation options remain the fallback before the first request.
    const config = agent?.session?.requestHeader?.()?.config
    if (config !== undefined && config !== null) {
      if (typeof config.provider === 'string') provider = config.provider
      if (typeof config.model === 'string') model = config.model
      reasoningEffort = typeof config.reasoningEffort === 'string' ? config.reasoningEffort : reasoningEffort
    }
  } catch (error) {
    // A log that cannot be folded yet simply leaves the creation route in place.
  }
  const label = [model, reasoningEffort].filter(part => typeof part === 'string' && part.length > 0).join(' · ')
  return { provider, model, reasoningEffort, label }
}

/**
 * Normalize this row's config over the defaults the plugin ships.
 * @param {unknown} config - the Loader row's `config` map.
 * @returns {{ provider: string, mirror: boolean, maxTurns: number, assistantExcerpt: number, maxFiles: number }} settings.
 */
export function normalizeConfig(config) {
  const source = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : {}
  return {
    provider: typeof source.provider === 'string' && source.provider.length > 0 ? source.provider : 'spawn',
    mirror: source.mirror !== false,
    maxTurns: Number.isSafeInteger(source.maxTurns) && source.maxTurns > 0 ? source.maxTurns : 60,
    assistantExcerpt: Number.isSafeInteger(source.assistantExcerpt) && source.assistantExcerpt > 0 ? source.assistantExcerpt : 600,
    maxFiles: Number.isSafeInteger(source.maxFiles) && source.maxFiles > 0 ? source.maxFiles : 40,
  }
}
