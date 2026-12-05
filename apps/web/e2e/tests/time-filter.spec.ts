import { test, expect, type Page } from '@playwright/test'

const CARDS = 'a[href*="/sessions/session-"]'

function bar(page: Page) {
  return page.getByTestId('time-filter-bar')
}

function totalSessions(page: Page) {
  return page.locator('div.rounded-xl').filter({ hasText: 'Total Sessions' }).first()
}

async function gotoSessions(page: Page, query = '') {
  await page.goto(`/sessions${query}`)
  // Wait for hydration/content before interacting
  await expect(page.locator(CARDS).first()).toBeVisible({ timeout: 15_000 })
}

async function gotoStats(page: Page, query = '') {
  await page.goto(`/stats${query}`)
  await expect(totalSessions(page)).toBeVisible({ timeout: 15_000 })
}

test.describe('Global Time Filter', () => {
  test('Given sessions list, When I pick 7d then All time, Then results empty then restored and range param cleared', async ({
    page,
  }) => {
    await gotoSessions(page)
    await bar(page).getByRole('button', { name: '7d' }).click()
    await expect(page).toHaveURL(/range=7d/)
    await expect(page.getByText('No sessions match your filters')).toBeVisible()
    await bar(page).getByRole('button', { name: 'All time' }).click()
    await expect(page).not.toHaveURL(/range=/)
    await expect(page.locator(CARDS)).toHaveCount(4)
  })

  test('Given sessions list, When I hide empty sessions, Then empty session is hidden and filter persists to Stats', async ({
    page,
  }) => {
    await gotoSessions(page)
    await bar(page).getByLabel('Hide empty sessions').check()
    await expect(page).toHaveURL(/hideEmpty=true/)
    await expect(page.locator(CARDS)).toHaveCount(3)
    await expect(page.locator('a[href*="/sessions/session-004"]')).toHaveCount(0)
    await page.click('aside a[href^="/stats"]')
    await expect(page).toHaveURL(/hideEmpty=true/)
    await expect(totalSessions(page)).toContainText('3')
  })

  test('Given stats page, When I pick 30d then All time, Then Total Sessions goes 3 -> 0 -> 3', async ({
    page,
  }) => {
    await gotoStats(page)
    await expect(totalSessions(page)).toContainText('3')
    await bar(page).getByRole('button', { name: '30d' }).click()
    await expect(page).toHaveURL(/range=30d/)
    await expect(totalSessions(page)).toContainText('0')
    await bar(page).getByRole('button', { name: 'All time' }).click()
    await expect(totalSessions(page)).toContainText('3')
  })

  test('Given a custom from/to URL, When I open stats, Then only that day is counted and From shows the date', async ({
    page,
  }) => {
    await gotoStats(page, '?from=2025-06-15&to=2025-06-15')
    // Two fixture transcripts (session-001, session-003) start on 2025-06-15
    await expect(totalSessions(page)).toContainText('2')
    await expect(bar(page).getByLabel('From date')).toHaveValue('2025-06-15')
  })

  test('Given range=30d on sessions, When I navigate to Stats and its Projects tab, Then range is retained', async ({
    page,
  }) => {
    await page.goto('/sessions?range=30d')
    await expect(bar(page)).toBeVisible({ timeout: 15_000 })
    await page.click('aside a[href^="/stats"]')
    await expect(page).toHaveURL(/range=30d/)
    await expect(totalSessions(page)).toBeVisible({ timeout: 15_000 })
    await page.click('button:has-text("Projects")')
    await expect(page).toHaveURL(/tab=projects/)
    await expect(page).toHaveURL(/range=30d/)
  })

  test('Given an invalid range param, When I open sessions, Then it falls back to All time', async ({
    page,
  }) => {
    await gotoSessions(page, '?range=bogus')
    await expect(page.locator(CARDS)).toHaveCount(4)
    await expect(bar(page).getByRole('button', { name: 'All time' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  test('Given the app, Then the filter bar shows on sessions and stats but not on settings or session detail', async ({
    page,
  }) => {
    await gotoSessions(page)
    await expect(bar(page)).toBeVisible()
    await page.goto('/stats')
    await expect(bar(page)).toBeVisible({ timeout: 15_000 })
    await page.goto('/settings')
    await expect(page.locator('h1')).toContainText('Settings')
    await expect(bar(page)).toHaveCount(0)
    await gotoSessions(page)
    await page.locator('a[href*="/sessions/session-001"]').click()
    await expect(page).toHaveURL(/\/sessions\/session-001/)
    await expect(bar(page)).toHaveCount(0)
  })

  test('Given page 2 of sessions, When I pick 7d, Then page resets to 1', async ({ page }) => {
    await page.goto('/sessions?page=2&pageSize=5&range=all')
    await expect(bar(page)).toBeVisible({ timeout: 15_000 })
    // Page 2 has no cards to wait on, so retry the click until hydration lets it take effect
    await expect(async () => {
      await bar(page).getByRole('button', { name: '7d' }).click()
      await expect(page).toHaveURL(/page=1/, { timeout: 1000 })
    }).toPass({ timeout: 15_000 })
  })
})
