import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"

const MAX_NAME_LENGTH = 50
const MAX_PROMPT_CHARS = 2000
const MODEL_ENV = "PI_AUTO_TITLE_MODEL"
const TITLE_RETRIES_AFTER_STARTUP_MS = [1000, 3000, 8000]
const ONE_OFF_CALL = { cacheRetention: "none" } as const
const SUMMARY_PROMPT =
  "Write a 3-6 word title for a coding session that starts with the user's message. " +
  "Use the message's language. Reply with the title only: no quotes, no trailing period."

const clip = (s: string) => (s.length > MAX_NAME_LENGTH ? `${s.slice(0, MAX_NAME_LENGTH - 1)}…` : s)
const firstLineOf = (s: string) => s.split("\n")[0]
const stripWrappingMarksAndPeriod = (s: string) => s.replace(/^["'`*]+|["'`*.]+$/g, "")

function resolveSummaryModel(ctx: ExtensionContext) {
  const modelRef = process.env[MODEL_ENV]?.trim()
  if (!modelRef) return ctx.model
  const providerEnd = modelRef.indexOf("/")
  const model =
    providerEnd > 0
      ? ctx.modelRegistry.find(modelRef.slice(0, providerEnd), modelRef.slice(providerEnd + 1))
      : undefined
  if (model) return model
  ctx.ui.notify(`pi-auto-title: ${MODEL_ENV}="${modelRef}" not found; using the session model`, "warning")
  return ctx.model
}

async function summarize(ctx: ExtensionContext, text: string): Promise<string | undefined> {
  const model = resolveSummaryModel(ctx)
  if (!model) return
  const reply = await ctx.modelRegistry.complete(model, {
    systemPrompt: SUMMARY_PROMPT,
    messages: [{ role: "user", content: text.slice(0, MAX_PROMPT_CHARS), timestamp: Date.now() }],
  }, ONE_OFF_CALL)
  if (reply.stopReason === "error") return
  const replyText = reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("")
  const title = stripWrappingMarksAndPeriod(firstLineOf(replyText.trim())).trim()
  return title || undefined
}

export default function (pi: ExtensionAPI) {
  let sessionShutDown = false

  const showName = (ctx: ExtensionContext) => {
    if (sessionShutDown) return
    const name = pi.getSessionName()
    if (ctx.mode === "tui" && name) ctx.ui.setTitle(name)
  }

  pi.on("session_info_changed", (_event, ctx) => showName(ctx))
  pi.on("session_start", (_event, ctx) => {
    for (const ms of TITLE_RETRIES_AFTER_STARTUP_MS) setTimeout(() => showName(ctx), ms)
  })
  pi.on("session_shutdown", () => {
    sessionShutDown = true
  })
  pi.on("agent_start", (_event, ctx) => showName(ctx))

  pi.on("input", (event, ctx) => {
    if (ctx.mode !== "tui" || event.source === "extension" || pi.getSessionName()) return
    const text = event.text.trim()
    const firstLine = firstLineOf(text).replace(/\s+/g, " ")
    if (!firstLine || firstLine.startsWith("/") || firstLine.startsWith("!")) return
    const draft = clip(firstLine)
    pi.setSessionName(draft)
    summarize(ctx, text)
      .then((title) => {
        const renamedMeanwhile = pi.getSessionName() !== draft
        if (title && !renamedMeanwhile) pi.setSessionName(clip(title))
      })
      .catch(() => {})
  })
}
