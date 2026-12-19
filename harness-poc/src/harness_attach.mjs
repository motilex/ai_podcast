// Offline only. Run when the desktop host has closed its workspace registry.
export const name = "interview-attach"
export const inject = ["workspaceRegistry"]
export function apply(ctx, config) {
  const exit = ctx.get("appExit")
  async function attach() {
    await ctx.get("loader")?.await()
    const project = await ctx.workspaceRegistry.resolveByPath(config.workspace)
    if (!project || !/^session-[a-f0-9-]{36}$/.test(config.sessionId)) throw new Error("Invalid target")
    const existing = project.sessionIds
    await project.attachSession(config.sessionId)
    const current = project.sessionIds
    if (!current.includes(config.sessionId) || existing.some(id => !current.includes(id))) {
      throw new Error("Workspace membership check failed")
    }
    console.log(JSON.stringify({workspace: project.title, sessionId: config.sessionId,
      before: existing.length, after: current.length}))
    exit(0)
  }
  attach().catch(err => { console.error(err.message); exit(1) })
}
