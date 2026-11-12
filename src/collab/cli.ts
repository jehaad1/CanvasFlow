#!/usr/bin/env node
// `canvasflow-server --port 8787 --data ./rooms --origin https://app.example.com`. Its own entry, so importing `canvasflow/server` never starts a server.
import { HELP, parseArgs } from './args'
import { startServer } from './server'

const parsed = parseArgs(process.argv.slice(2), process.env)
if (parsed.kind === 'help') {
  console.log(parsed.text)
} else if (parsed.kind === 'error') {
  console.error(`canvasflow-server: ${parsed.message}\n\n${HELP}`)
  process.exitCode = 1
} else {
  const server = startServer(parsed.options)
  // `docker stop`, a deploy or Ctrl+C: write every room before leaving, or the last second of edits (the save is debounced) is lost.
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    // A connection that will not hang up must not keep the process from leaving.
    setTimeout(() => process.exit(0), 5000).unref()
    void server.close().then(() => process.exit(0))
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
