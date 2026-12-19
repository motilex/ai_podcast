// Harness dispatch hook. Record only the digest and sizes, never the credentials or text.
import {createHash} from "node:crypto"
import {writeFileSync} from "node:fs"
export const name = "interview-once"
export const inject = ["llm"]
export function apply(ctx, config) {
  ctx.on("llm/stream", (request, next) => {
    const {messages, tools, model, provider, maxTokens, sessionId} = request
    const blocks = messages.filter(m => m.role === "user").flatMap(m => m.content)
    const sha256 = createHash("sha256").update(blocks[0]?.text ?? "").digest("hex")
    const bytes = Buffer.byteLength(JSON.stringify(messages))
    const audit = {sessionId, model, provider, maxTokens, bytes, sha256,
      roles: messages.map(m => m.role), tools: tools?.length ?? 0}
    if (model !== "deepseek-flash" || provider !== "deepseek-account" ||
        maxTokens !== 8192 || bytes > 210000 || audit.tools || blocks.length !== 1 ||
        sha256 !== config.sha256 || audit.roles.join(",") !== "system,user") {
      throw new Error("Rejected before inference: " + JSON.stringify(audit))
    }
    // Exclusive creation also stops a retry or a second invocation of this run.
    writeFileSync(config.audit, JSON.stringify(audit) + "\n", {flag: "wx", mode: 0o600})
    if (config.dry) throw new Error("Offline input audit complete")
    return next()
  })
}
