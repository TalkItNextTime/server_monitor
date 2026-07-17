import { test, expect } from '@playwright/test'

test.describe('public status page', () => {
  test('the root renders the public overview without an auth redirect', async ({ page }) => {
    await page.goto('/')
    // "/" is the public page now: it must NOT bounce to any login route.
    await expect(page).toHaveURL(/\/$/)
    // Header title from PublicLayout.
    await expect(page.getByRole('link', { name: '状态监控' })).toBeVisible()
    // Summary stats region (aria-label) plus a concrete stat label.
    await expect(page.getByLabel('节点概览')).toBeVisible()
    await expect(page.getByText('在线', { exact: true })).toBeVisible()
  })

  test('the published node appears as a card', async ({ page }) => {
    await page.goto('/')
    // The seeded profile alias renders inside a NodeCard.
    await expect(page.getByText('美国1', { exact: true })).toBeVisible()
  })

  test('clicking the node card opens its public detail with a latency section', async ({ page }) => {
    await page.goto('/')
    await page.getByText('美国1', { exact: true }).click()
    await expect(page).toHaveURL(/\/nodes\//)
    // Detail heading is the alias.
    await expect(page.getByRole('heading', { name: '美国1' })).toBeVisible()
    // Overview stat labels rendered by PublicNodeDetailPage.
    await expect(page.getByText('CPU', { exact: true })).toBeVisible()
    await expect(page.getByText('内存', { exact: true })).toBeVisible()
    // The latency section renders. No probe samples are seeded (the agent never
    // runs TCP probes here), so the section shows its empty state rather than a
    // populated chart.
    await expect(page.getByRole('region', { name: '延迟' })).toBeVisible()
    await expect(page.getByText('暂无探测数据')).toBeVisible()
  })

  test('the card-style toggle switches variants without breaking the grid', async ({ page }) => {
    await page.goto('/')
    const toggle = page.getByRole('group', { name: '卡片样式' })
    await expect(toggle).toBeVisible()
    // Card still visible after switching to the "紧凑" (compact) variant.
    await toggle.getByRole('button', { name: '紧凑' }).click()
    await expect(page.getByText('美国1', { exact: true })).toBeVisible()
    // And after switching to "直条" (bars).
    await toggle.getByRole('button', { name: '直条' }).click()
    await expect(page.getByText('美国1', { exact: true })).toBeVisible()
  })

  test('an unknown public id shows the not-found copy instead of crashing', async ({ page }) => {
    await page.goto('/nodes/nonexistentpublicid')
    await expect(page.getByText('节点不存在或未公开')).toBeVisible()
  })
})
