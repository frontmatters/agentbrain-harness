// Browser sign-in through the real assembly: the printed launch-token URL
// gives a real Chromium page the HttpOnly session cookie, lands on clean `/`,
// and keeps the UI working across reloads; a browser without the cookie gets
// the 401 page and cannot call the Host API.
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, launchWebScaffold, watchConsole, webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const MODE = webSnapshotMode()

/** Call one Host API method from inside the page, the way the shipped client does. */
function pageRpcStatus(page: Page, method: string): Promise<number> {
  return page.evaluate(async (name) => {
    const response = await fetch(`/api/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: `browser-auth-${name}`, method: name, payload: {} }),
    })
    return response.status
  }, method)
}

describe.skipIf(MODE === 'record')('web e2e: browser launch-token sign-in', () => {
  let scaffold: WebScaffold
  let browser: Browser

  beforeAll(async () => {
    scaffold = await launchWebScaffold()
    browser = await chromium.launch()
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('refuses a browser that never opened the token URL', async () => {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      const response = await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
      expect(response?.status()).toBe(401)
      expect(await page.locator('body').innerText()).toContain('abh web authentication required')
      expect(await pageRpcStatus(page, 'host.describe')).toBe(401)
      expect(await context.cookies()).toEqual([])
    } finally {
      await context.close()
    }
  })

  it('signs in through the token URL and keeps working after reloads', async () => {
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      expect(page.url()).toBe(`${scaffold.baseUrl}/`)
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })

      const cookies = await page.context().cookies()
      expect(cookies).toHaveLength(1)
      expect(cookies[0]).toMatchObject({ path: '/', httpOnly: true, secure: false, sameSite: 'Strict' })
      expect(cookies[0]!.name).toMatch(/^abh-auth-[A-Za-z0-9_-]{43}$/u)
      expect(await page.evaluate(() => document.cookie)).toBe('')
      expect(await pageRpcStatus(page, 'host.describe')).toBe(200)

      for (let reload = 0; reload < 2; reload += 1) {
        const reloadWarnings = tripwire.warnings.length
        await page.reload({ waitUntil: 'load' })
        acknowledgeReloadConnectionLoss(tripwire, reloadWarnings)
        expect(page.url()).toBe(`${scaffold.baseUrl}/`)
        await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
        expect(await pageRpcStatus(page, 'host.describe')).toBe(200)
      }

      // A stale bookmark of an earlier process's token, paired with a valid
      // cookie, is cleaned up to `/` instead of failing.
      const staleWarnings = tripwire.warnings.length
      await page.goto(`${scaffold.baseUrl}/?token=stale-launch-token`, { waitUntil: 'load' })
      acknowledgeReloadConnectionLoss(tripwire, staleWarnings)
      expect(page.url()).toBe(`${scaffold.baseUrl}/`)
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)
})
