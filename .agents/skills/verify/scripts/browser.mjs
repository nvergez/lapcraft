#!/usr/bin/env node
// Drives the run's headless Chrome over CDP. Invoke through `verify.sh browser <cmd>`,
// which sets APP_URL, CDP_URL, EVIDENCE_DIR and PLAYWRIGHT_DIR.
//
// Selectors are Playwright selector strings: `role=button[name="Sign in"]`, `#auth-email`,
// `text=Laps`, chained with `>>` (e.g. `role=row[name=/Lap 2/] >> role=button >> nth=-1`).
// Actions are strict: a selector that matches 2+ elements fails loudly.
//
//   open <path-or-url>              navigate (paths are relative to APP_URL); waits for network idle
//   click <sel>                     click
//   fill <sel> <value>              replace an input's value
//   press <key> [sel]               keyboard press (on sel if given, else the page)
//   upload <file> [sel]             set a file input (default: input[type=file])
//   wait <sel> [hidden|visible|attached|detached]   wait for state (default visible)
//   text <sel>                      print innerText of the first match
//   count <sel>                     print number of matches
//   aria [sel] [--out <file>]       print/save the ARIA snapshot (default: body)
//   shot <file> [--full]            screenshot
//   download <sel> <file>           click sel and save the resulting download
//   url                             print current URL
//   eval <js>                       evaluate an expression in the page, print JSON
//   run <journey.mjs> [args...]     run a scripted journey (see journeys/README in SKILL.md)
//
// Relative output files resolve against EVIDENCE_DIR. Timeout per action: VERIFY_TIMEOUT ms (15000).

import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const { APP_URL, CDP_URL, EVIDENCE_DIR, PLAYWRIGHT_DIR } = process.env
if (!APP_URL || !CDP_URL || !EVIDENCE_DIR || !PLAYWRIGHT_DIR) {
  console.error('browser.mjs: run through `verify.sh browser ...`')
  process.exit(2)
}
const TIMEOUT = Number(process.env.VERIFY_TIMEOUT ?? 15000)

const { chromium } = await import(pathToFileURL(join(PLAYWRIGHT_DIR, 'index.mjs')).href)

const evidencePath = (p) => {
  const out = isAbsolute(p) ? p : join(EVIDENCE_DIR, p)
  mkdirSync(dirname(out), { recursive: true })
  return out
}
const toUrl = (p) => (/^https?:/.test(p) ? p : new URL(p, APP_URL).href)

const browser = await chromium.connectOverCDP(CDP_URL)
const context = browser.contexts()[0]
const page = context.pages().find((p) => !p.url().startsWith('devtools:')) ?? (await context.newPage())
page.setDefaultTimeout(TIMEOUT)

const [cmd, ...args] = process.argv.slice(2)
let exitCode = 0

async function saveDownload(trigger, file) {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger()])
  const out = evidencePath(file)
  await download.saveAs(out)
  return out
}

try {
  switch (cmd) {
    case 'open':
      await page.goto(toUrl(args[0] ?? '/'), { waitUntil: 'networkidle' })
      console.log(page.url())
      break
    case 'click':
      await page.locator(args[0]).click()
      break
    case 'fill':
      await page.locator(args[0]).fill(args[1] ?? '')
      break
    case 'press':
      if (args[1]) await page.locator(args[1]).press(args[0])
      else await page.keyboard.press(args[0])
      break
    case 'upload':
      await page.locator(args[1] ?? 'input[type=file]').setInputFiles(resolve(args[0]))
      break
    case 'wait':
      await page.locator(args[0]).first().waitFor({ state: args[1] ?? 'visible' })
      break
    case 'text':
      console.log(await page.locator(args[0]).first().innerText())
      break
    case 'count':
      console.log(await page.locator(args[0]).count())
      break
    case 'aria': {
      const outIdx = args.indexOf('--out')
      const out = outIdx >= 0 ? args.splice(outIdx, 2)[1] : null
      const snap = await page.locator(args[0] ?? 'body').first().ariaSnapshot()
      if (out) writeFileSync(evidencePath(out), snap + '\n')
      else console.log(snap)
      break
    }
    case 'shot': {
      const out = evidencePath(args[0])
      await page.screenshot({ path: out, fullPage: args.includes('--full') })
      console.log(out)
      break
    }
    case 'download':
      console.log(await saveDownload(() => page.locator(args[0]).click(), args[1]))
      break
    case 'url':
      console.log(page.url())
      break
    case 'eval':
      console.log(JSON.stringify(await page.evaluate(args[0]), null, 2))
      break
    case 'run':
      exitCode = await runJourney(args[0], args.slice(1))
      break
    default:
      console.error('usage: verify.sh browser <open|click|fill|press|upload|wait|text|count|aria|shot|download|url|eval|run> ...')
      exitCode = 2
  }
} catch (err) {
  console.error(`browser ${cmd} failed: ${err.message.split('\n').slice(0, 6).join('\n')}`)
  exitCode = 1
} finally {
  // Disconnect only; the browser and its page belong to the run and stay up.
  await browser.close().catch(() => {})
}
process.exit(exitCode)

// A journey is an ES module: `export default async ({ page, step, check, ... }) => {}`.
// Every step() writes NN-<label>.png and NN-<label>.aria.txt into the journey's evidence
// dir and appends to journey.log, so the artifacts show each action and its result.
async function runJourney(file, journeyArgs) {
  const mod = await import(pathToFileURL(resolve(file)).href)
  const name = file.split('/').pop().replace(/\.m?js$/, '')
  const dir = evidencePath(join(name, '.keep')).replace(/\/\.keep$/, '')
  const logFile = join(dir, 'journey.log')
  writeFileSync(logFile, `journey ${name} @ ${new Date().toISOString()} app=${APP_URL}\n`)
  const note = (line) => {
    appendFileSync(logFile, line + '\n')
    console.log(line)
  }
  const consoleErrors = []
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))

  let n = 0
  const step = async (label) => {
    n += 1
    const base = join(dir, `${String(n).padStart(2, '0')}-${label}`)
    await page.screenshot({ path: `${base}.png` })
    writeFileSync(`${base}.aria.txt`, (await page.locator('body').ariaSnapshot()) + '\n')
    note(`step ${n}: ${label}  (${page.url()})`)
  }
  const check = (cond, msg) => {
    assert.ok(cond, msg)
    note(`  ok: ${msg}`)
  }
  const download = (trigger, filename) => saveDownload(trigger, join(name, filename))

  try {
    await mod.default({
      page, context, step, check, note, download, assert,
      app: APP_URL, evidence: dir, fixtures: join(EVIDENCE_DIR, 'fixtures'), args: journeyArgs,
      url: toUrl,
    })
    note(`PASS ${name}`)
    return 0
  } catch (err) {
    await page.screenshot({ path: join(dir, 'FAILED.png') }).catch(() => {})
    note(`FAIL ${name}: ${err.message.split('\n')[0]}`)
    return 1
  } finally {
    if (consoleErrors.length) {
      writeFileSync(join(dir, 'console-errors.txt'), consoleErrors.join('\n') + '\n')
      note(`  ${consoleErrors.length} console error(s) -> console-errors.txt`)
    }
  }
}
