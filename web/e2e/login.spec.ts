import { test, expect } from '@playwright/test'

const PASSWORD = process.env.SM_E2E_PASSWORD ?? 'PlaywrightAdmin!23'

test.describe('admin login', () => {
  test('unauthenticated visit to /admin redirects to the admin login', async ({ page }) => {
    await page.goto('/admin')
    await expect(page).toHaveURL(/\/admin\/login$/)
    await expect(page.getByLabel('Password')).toBeVisible()
  })

  test('wrong password shows an error and stays on the admin login', async ({ page }) => {
    await page.goto('/admin/login')
    await page.getByLabel('Password').fill('wrong-password-000')
    await page.getByRole('button', { name: /sign in/i }).click()
    await expect(page.getByRole('alert')).toContainText(/invalid credentials/i)
    await expect(page).toHaveURL(/\/admin\/login$/)
  })

  test('correct password logs in and lands on the fleet', async ({ page }) => {
    await page.goto('/admin/login')
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: /sign in/i }).click()
    await expect(page).toHaveURL(/\/admin\/?$/)
    // "Fleet" appears as the main panel title (nav also has a Fleet link).
    await expect(page.getByRole('main').getByText('Fleet', { exact: true })).toBeVisible()
    // The seeded agent is rendered as a fleet card link.
    await expect(page.getByRole('link', { name: /pw-web-host/ })).toBeVisible()
  })

  test('/login redirects to the admin login', async ({ page }) => {
    await page.goto('/login')
    await expect(page).toHaveURL(/\/admin\/login$/)
    await expect(page.getByLabel('Password')).toBeVisible()
  })
})
