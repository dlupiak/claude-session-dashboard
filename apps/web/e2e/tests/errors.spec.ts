import { test, expect } from '@playwright/test'

test.describe('Errors', () => {
  test('Given fixture sessions with an error, When I open Errors from the sidebar, Then I see the heading and the error row', async ({
    page,
  }) => {
    await page.goto('/sessions')
    await page.locator('aside').getByRole('link', { name: 'Errors' }).click()
    await expect(page).toHaveURL(/\/errors/)
    await expect(page.getByRole('heading', { name: 'Errors', level: 1 })).toBeVisible()
    await expect(page.getByRole('table').getByText('overloaded')).toBeVisible()
  })
})
