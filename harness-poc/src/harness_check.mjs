// Read the provider's effective limits and the signed-in account's CNY wallets.
// This CLI overlay runs with the headless model runner disabled.
export const name = "interview-check"
export const inject = ["deepseekAccount", "llm", "agentDefaultModel"]
export function apply(ctx) {
  const exit = ctx.get("appExit")
  async function inspect() {
    await ctx.get("loader")?.await()
    const {provider, model} = ctx.agentDefaultModel.currentSelection()
    const info = await ctx.llm.resolveModelInfo(provider, model)
    const balance = await ctx.deepseekAccount.getBalance({
      version: "0.2.2-rc.1", locale: "zh-CN",
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
    })
    const cny = rows => rows.filter(row => row.currency === "CNY").map(row => row.balance)
    console.log(JSON.stringify({provider, model, name: info.name, context: info.context?.contextWindow,
      limit: info.defaultMaxTokens, status: balance?.status ?? "signed-out",
      paid: cny(balance?.value ?? []), bonus: cny(balance?.bonusWallets ?? [])}))
    exit(0)
  }
  inspect().catch(err => { console.error("Account check failed", err.code ?? err.name); exit(1) })
}
