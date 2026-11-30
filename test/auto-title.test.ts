import { test, beforeEach, afterEach, mock } from "node:test"
import assert from "node:assert/strict"
import extension from "../extensions/auto-title.ts"

const ENV = "PI_AUTO_TITLE_MODEL"
const sessionModel = { provider: "session", id: "session-model" }
const otherModel = { provider: "openrouter", id: "google/gemini-flash" }
const findRegistered = (provider: string, id: string) =>
  [otherModel].find((m) => m.provider === provider && m.id === id)
const findAnyModel = () => otherModel
const textReply = (text: string, stopReason = "stop") => ({ stopReason, content: [{ type: "text", text }] })

type Options = {
  reply?: string
  find?: (provider: string, id: string) => unknown
  complete?: () => Promise<unknown>
  mode?: string
  sessionName?: string
}

function setup({ reply = "Short title", find = findRegistered, complete, mode = "tui", sessionName }: Options = {}) {
  const handlers = new Map<string, Function>()
  let name = sessionName
  let shutDown = false
  const names: string[] = []
  const titles: string[] = []
  const usedModels: unknown[] = []
  const usedOptions: unknown[] = []
  const notices: string[] = []
  const pi = {
    on: (event: string, handler: Function) => handlers.set(event, handler),
    getSessionName: () => {
      if (shutDown) throw new Error("This extension ctx is stale")
      return name
    },
    setSessionName: (n: string) => {
      name = n
      names.push(n)
    },
  }
  const ctx = {
    mode,
    model: sessionModel,
    ui: { setTitle: (t: string) => titles.push(t), notify: (msg: string) => notices.push(msg) },
    modelRegistry: {
      find,
      complete: async (model: unknown, _context: unknown, options: unknown) => {
        usedModels.push(model)
        usedOptions.push(options)
        return complete ? complete() : textReply(reply)
      },
    },
  }
  extension(pi as never)
  const emit = (event: string, payload: object = {}) => {
    const result = handlers.get(event)?.(payload, ctx)
    if (event === "session_shutdown") shutDown = true
    return result
  }
  const send = async (text: string, source = "interactive") => {
    await emit("input", { text, source })
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { pi, emit, send, names, titles, usedModels, usedOptions, notices }
}

beforeEach(() => {
  delete process.env[ENV]
})

afterEach(() => {
  mock.timers.reset()
})

test("names the session from the first prompt, then replaces it with the summary", async () => {
  const s = setup({ reply: '"Alertas de temperatura RAID5."' })
  await s.send("quiero configurar   alertas\nde temperatura")
  assert.deepEqual(s.names, ["quiero configurar alertas", "Alertas de temperatura RAID5"])
})

test("asks for a one-off call so session-backed providers keep the summary out of the session", async () => {
  const s = setup()
  await s.send("hello")
  assert.deepEqual(s.usedOptions, [{ cacheRetention: "none" }])
})

test("clips long names to 50 characters", async () => {
  const s = setup()
  await s.send("x".repeat(80))
  assert.equal(s.names[0], `${"x".repeat(49)}…`)
})

test("only the first prompt names the session", async () => {
  const s = setup()
  await s.send("first topic")
  await s.send("second topic")
  assert.deepEqual(s.names, ["first topic", "Short title"])
  assert.equal(s.usedModels.length, 1)
})

test("ignores slash commands and shell escapes", async () => {
  const s = setup()
  await s.send("/model")
  await s.send("!ls")
  assert.deepEqual(s.names, [])
})

test("ignores prompts sent by other extensions", async () => {
  const s = setup()
  await s.send("hello", "extension")
  assert.deepEqual(s.names, [])
})

test("only names sessions in the interactive TUI", async () => {
  const s = setup({ mode: "rpc" })
  await s.send("hello")
  assert.deepEqual(s.names, [])
})

test("keeps a name set while the summary was pending", async () => {
  const s = setup({
    complete: async () => {
      s.pi.setSessionName("Renamed with /name")
      return textReply("Summary")
    },
  })
  await s.send("hello")
  assert.deepEqual(s.names, ["hello", "Renamed with /name"])
})

test("keeps the first-line name when the model replies with an error", async () => {
  const s = setup({ complete: async () => textReply("partial", "error") })
  await s.send("hello")
  assert.deepEqual(s.names, ["hello"])
})

test("keeps the first-line name when the model call throws", async () => {
  const s = setup({
    complete: async () => {
      throw new Error("offline")
    },
  })
  await s.send("hello")
  assert.deepEqual(s.names, ["hello"])
})

test("reapplies the session name as the title after startup", () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  const s = setup({ sessionName: "Resumed session" })
  s.emit("session_start")
  mock.timers.tick(10_000)
  assert.equal(s.titles.at(-1), "Resumed session")
})

test("stops reapplying the title once the session shuts down", () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  const s = setup({ sessionName: "Old session" })
  s.emit("session_start")
  s.emit("session_shutdown")
  mock.timers.tick(10_000)
  assert.deepEqual(s.titles, [])
})

test("leaves a replaced session alone, even if its session_start arrives late", () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  const s = setup({ sessionName: "Old session" })
  s.emit("session_shutdown")
  s.emit("session_start")
  mock.timers.tick(10_000)
  assert.deepEqual(s.titles, [])
})

test("without PI_AUTO_TITLE_MODEL the summary uses the session model, even if others exist", async () => {
  const s = setup({ find: findAnyModel })
  await s.send("hello")
  assert.deepEqual(s.usedModels, [sessionModel])
})

test("PI_AUTO_TITLE_MODEL picks provider/model, splitting at the first slash", async () => {
  process.env[ENV] = "openrouter/google/gemini-flash"
  const s = setup()
  await s.send("hello")
  assert.deepEqual(s.usedModels, [otherModel])
  assert.deepEqual(s.notices, [])
})

test("an unknown PI_AUTO_TITLE_MODEL warns and falls back to the session model", async () => {
  process.env[ENV] = "nope/missing"
  const s = setup()
  await s.send("hello")
  assert.deepEqual(s.usedModels, [sessionModel])
  assert.equal(s.notices.length, 1)
  assert.match(s.notices[0], /nope\/missing/)
})
