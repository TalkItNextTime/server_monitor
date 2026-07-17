import { test, expect, type Page } from '@playwright/test'

const PASSWORD = process.env.SM_E2E_PASSWORD ?? 'PlaywrightAdmin!23'

async function login(page: Page) {
  await page.goto('/admin/login')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await expect(page).toHaveURL(/\/admin\/?$/)
}

test.describe('agent detail', () => {
  test('fleet lists the seeded agent and opens its detail', async ({ page }) => {
    await login(page)
    await page.getByRole('link', { name: /pw-web-host/ }).click()
    await expect(page).toHaveURL(/\/admin\/agents\//)
    // Hostname heading and the core metric panels render.
    await expect(page.getByRole('heading', { name: 'pw-web-host' })).toBeVisible()
    await expect(page.getByRole('main').getByText('CPU', { exact: true }).first()).toBeVisible()
    await expect(page.getByRole('main').getByText('Memory', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Network interfaces')).toBeVisible()
  })

  test('detail shows disk and network interface data', async ({ page }) => {
    await login(page)
    await page.getByRole('link', { name: /pw-web-host/ }).click()
    await expect(page).toHaveURL(/\/admin\/agents\//)
    await expect(page.getByText('Disks')).toBeVisible()
    // The seeded NIC name appears in the interfaces panel.
    await expect(page.getByText('eth0').first()).toBeVisible()
  })

  test('deep link to a protected agent route requires auth', async ({ page }) => {
    const agentId = process.env.SM_E2E_AGENT_ID ?? ''
    await page.goto(`/admin/agents/${agentId}`)
    // No session → redirected to the admin login.
    await expect(page).toHaveURL(/\/admin\/login$/)
  })
})
