import { expect, test } from '@playwright/test'
import { freshPhone, login, otpFor, seed } from './helpers'

/**
 * T36: the six SPEC flows, run in order against the seeded demo club. They
 * share one database, so the suite is serial and a single worker.
 */
test.describe.configure({ mode: 'serial' })

/** An ISO date `n` days from today (the clone's "until" must be in the future). */
function daysFromNow(n: number): string {
  const d = new Date(Date.now() + n * 86_400_000)
  return d.toISOString().slice(0, 10)
}

test('admin lands on the dashboard, which shows the gateway warning', async ({ page }) => {
  await login(page, seed.owner.phone, seed.owner.pin)
  await expect(page).toHaveURL(/\/admin/)
  // No WAHA in the test stack: the dashboard warns the owner and links to WhatsApp.
  await expect(page.getByTestId('gateway-alert')).toContainText('Buka WhatsApp')
})

test('1 · register and get approved', async ({ page }) => {
  const phone = freshPhone()
  await page.goto('/register')
  await page.locator('input[name="phone"]').fill(phone)
  await page.getByRole('button', { name: 'Kirim kode' }).click()

  const code = await otpFor(phone)
  await page.locator('input[name="code"]').fill(code) // 6th digit verifies

  await page.locator('input[name="name"]').fill('Rina')
  await page.locator('input[name="new-pin"]').fill('1234')
  await page.locator('input[name="repeat-pin"]').fill('1234') // 4th digit submits

  // Step 4: add a Member.
  await expect(page).toHaveURL(/\/register\/members/)
  await page.locator('input[name="name"]').fill('Bima')
  await page.locator('input[name="dateOfBirth"]').fill('2017-03-03')
  await page.getByTestId('gender-male').check()
  await page.locator('input[name="emergencyName"]').fill('Rina')
  await page.locator('input[name="emergencyPhone"]').fill(phone)
  await page.getByTestId('add').click()
  await expect(page.getByTestId('member')).toBeVisible()
})

test('2 · log in, forgot PIN', async ({ page }) => {
  // A wrong PIN is refused (login() waits for the redirect, so fill here directly).
  await page.goto('/login')
  await page.locator('input[name="phone"]').fill(seed.owner.phone)
  await page.locator('input[name="pin"]').fill('0000')
  await expect(page.getByRole('alert')).toBeVisible()

  // Forgot-PIN: prove the number, then set the same PIN back (keeps the seed stable).
  await page.goto('/forgot-pin')
  await page.locator('input[name="phone"]').fill(seed.owner.phone)
  await page.getByRole('button', { name: 'Kirim kode' }).click()
  await page.locator('input[name="code"]').fill(await otpFor(seed.owner.phone))
  await page.locator('input[name="new-pin"]').fill('1234')
  await page.locator('input[name="repeat-pin"]').fill('1234')

  await expect(page).toHaveURL(/\/admin/)
})

test('3 · build a week and clone it', async ({ page }) => {
  await login(page, seed.staff.phone, seed.staff.pin)
  await page.goto('/admin/schedule')
  await expect(page.getByTestId('session').first()).toBeVisible()

  // Pick this week's sessions, then clone weekly into the future.
  await page.getByTestId('select').click()
  await page.getByTestId('session').first().click()
  await page.getByTestId('clone-next').click()
  await expect(page).toHaveURL(/\/admin\/schedule\/clone/)

  await page.locator('input[name="until"]').fill(daysFromNow(21))
  await page.getByTestId('preview').click()
  await page.getByTestId('confirm').click()
  await expect(page.getByTestId('cloned')).toBeVisible()
})

test('4 · coach marks attendance', async ({ page }) => {
  await login(page, seed.coach.phone, seed.coach.pin)
  await page.goto('/coach/schedule')
  // The unmarked session from yesterday is waiting for attendance.
  await page.getByTestId('attendance-take').first().click()
  await page.getByTestId('all-present').click()
  await page.getByTestId('save').click()
  await expect(page.getByTestId('saved')).toBeVisible()
})

test('5 · billing run and mark paid', async ({ page }) => {
  await login(page, seed.owner.phone, seed.owner.pin)
  await page.goto('/admin/billing')
  // The membership assignment generated an unpaid invoice for Ibu Sari.
  const invoice = page.getByTestId('invoice').filter({ hasText: 'Ibu Sari' }).first()
  await expect(invoice).toBeVisible()
  await invoice.click()
  await expect(page).toHaveURL(/\/admin\/billing\/.+/)
  await page.getByTestId('pay-all').click()
  await page.locator('input[name="method"]').fill('Transfer')
  await page.getByTestId('pay').click()
  await expect(page.getByTestId('balance')).toHaveText(/0/)
})

test('6 · holder views progress', async ({ page }) => {
  await login(page, seed.holder.phone, seed.holder.pin)
  await expect(page).toHaveURL(/\//)
  await page.getByTestId('member').first().click()
  await page.getByTestId('progress').click()
  await expect(page.getByTestId('level')).toContainText(/Level 1/)
})
