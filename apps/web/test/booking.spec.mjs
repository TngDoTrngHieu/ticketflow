import { expect, test } from '@playwright/test';

const password = 'browser-fixture-password';
const buyer = 'web-buyer@example.test';
const other = 'web-other@example.test';
const admin = 'web-admin@example.test';
const api = 'http://127.0.0.1:15417';
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const seat = (page, number) => button(page.getByRole('group', { name: 'Main · A' }), `A${number}`);

async function signIn(page, email) {
  await page.goto('/');
  await button(page, 'Đăng nhập').click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Mật khẩu').fill(password);
  await button(form, 'Đăng nhập').click();
  await expect(button(page, 'Tài khoản')).toBeVisible();
}

async function openEvent(page, title) {
  await button(page, `Chi tiết ${title}`).click();
  await expect(seat(page, 1)).toBeEnabled();
}

test('buyer retries the same hold, reloads payment, and sees the ticket and notification', async ({ page }) => {
  await signIn(page, buyer);
  await expect(button(page, 'Quản trị')).toHaveCount(0);
  await openEvent(page, 'Booking Browser Fixture');
  await seat(page, 1).focus();
  await seat(page, 1).press('ArrowRight');
  await expect(seat(page, 2)).toBeFocused();
  await seat(page, 2).press('Space');
  await expect(seat(page, 2)).toHaveAttribute('aria-pressed', 'true');

  const keys = [];
  await page.route('**/api/v1/events/*/reservations', async route => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort();
    } else {
      await route.continue();
    }
  });
  await button(page, 'Giữ ghế').click();
  await expect(page.getByRole('alert')).toContainText('Bạn có thể thử lại');
  await button(page, 'Giữ ghế').click();
  await expect(button(page, 'Thanh toán')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);

  await button(page, 'Thanh toán').click();
  await button(page, 'Giả lập thành công').click();
  await expect(page.getByText('Đang chờ xác nhận thanh toán…')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Đặt vé thành công', { exact: true })).toBeVisible({ timeout: 18_000 });
  const code = await page.getByText(/^Mã vé /).textContent();
  await button(page, 'Đóng').click();
  await button(page, 'Vé của tôi').click();
  await expect(page.getByText(code, { exact: true })).toBeVisible();
  await expect(async () => {
    const loaded = page.waitForResponse(response => response.url().endsWith('/me/notifications'));
    await button(page, 'Tải lại').click();
    await loaded;
    await expect(page.getByText(/Đã xác nhận đặt vé ·/)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 8000 });
});

test('a second buyer holding a stale seat sees the conflict and a refreshed map', async ({ page, browser }) => {
  const peer = await browser.newContext();
  try {
    const rival = await peer.newPage();
    await Promise.all([signIn(page, buyer), signIn(rival, other)]);
    await Promise.all([openEvent(page, 'Race Browser Fixture'), openEvent(rival, 'Race Browser Fixture')]);
    await Promise.all([seat(page, 1).click(), seat(rival, 1).click()]);
    await button(page, 'Giữ ghế').click();
    await expect(button(page, 'Thanh toán')).toBeVisible();
    await button(rival, 'Giữ ghế').click();
    await expect(rival.getByRole('alert')).toContainText('Ghế vừa được giữ');
    await expect(seat(rival, 1)).toBeDisabled();
    await expect(button(rival, 'Giữ ghế')).toBeDisabled();
  } finally {
    await peer.close();
  }
});

test('an expired hold disables checkout and allows the released seat to be selected again', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, buyer);
  await openEvent(page, 'Expiry Browser Fixture');
  await seat(page, 1).click();
  await button(page, 'Giữ ghế').click();
  await expect(button(page, 'Thanh toán')).toBeVisible();
  const id = new URL(page.url()).searchParams.get('event');
  const expired = await request.post(`${api}/__web_test/expire/${id}`);
  expect(await expired.json()).toEqual({ rowCount: 1 });
  await button(page, 'Đọc lại trạng thái').click();
  await expect(page.getByText('Lượt giữ đã hết hạn.', { exact: true })).toBeVisible();
  await expect(button(page, 'Thanh toán')).toHaveCount(0);
  await button(page, 'Chọn ghế lại').click();
  await expect(seat(page, 1)).toBeEnabled();
  await seat(page, 1).click();
  await button(page, 'Giữ ghế').click();
  await expect(button(page, 'Thanh toán')).toBeVisible();
});

test('an administrator can publish from the UI while the buyer is forbidden', async ({ page, request }) => {
  const login = await request.post(`${api}/api/v1/auth/login`, { data: { email: buyer, password } });
  expect(login.ok()).toBe(true);
  const { accessToken } = await login.json();
  const forbidden = await request.post(`${api}/api/v1/admin/venues`, {
    headers: { Authorization: `Bearer ${accessToken}` }, data: { name: 'Forbidden browser fixture' },
  });
  expect(forbidden.status()).toBe(403);
  await signIn(page, admin);
  await expect(button(page, 'Vé của tôi')).toHaveCount(0);
  await button(page, 'Quản trị').click();
  await page.getByLabel('Tên địa điểm').fill('Browser Hall');
  await button(page, 'Tạo địa điểm').click();
  await page.getByLabel('Số ghế, cách nhau bằng dấu phẩy').fill('1, 2');
  await button(page, 'Thêm ghế').click();
  await expect(page.getByText('Đã thêm 2 ghế.')).toBeVisible();
  await page.getByLabel('Tên sự kiện').fill('Published from Browser');
  await page.getByLabel('Giá vé (VND)').fill('125000');
  for (const [index, hours] of [-1, 3, 4].entries()) {
    const date = new Date(Date.now() + hours * 3_600_000);
    const local = new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString();
    await page.locator('input[type=date]').nth(index).fill(local.slice(0, 10));
    await page.locator('input[type=time]').nth(index).fill(local.slice(11, 16));
  }
  await button(page, 'Tạo bản nháp').click();
  await button(page, 'Công bố Published from Browser').click();
  await expect(page.getByText('Đã công bố sự kiện.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Chi tiết Published from Browser')).toBeVisible();
});
