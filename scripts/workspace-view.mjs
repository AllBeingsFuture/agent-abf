export async function workspaceView(page, label) {
  await page.getByRole('button', { name: '切换工作区视图' }).click()
  await page.locator('.actionMenu:popover-open').getByRole('button', { name: label, exact: true }).click()
}
