import { expect, test } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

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

test('wallet pages tickets and notifications independently and retries a failed page', async ({ page }) => {
  await signIn(page, buyer);
  const date = '2030-01-01T00:00:00Z';
  const cursor = 'older+/=';
  let retries = 0;
  for (const resource of ['bookings', 'notifications']) {
    await page.route(`**/api/v1/me/${resource}*`, route => {
      const after = new URL(route.request().url()).searchParams.get('cursor');
      if (after && after !== cursor) return route.fulfill({ status: 400 });
      if (after && resource === 'bookings' && ++retries === 1) return route.fulfill({ status: 503 });
      const id = after ? 'old' : 'new';
      const item = { id, eventId: id, createdAt: date };
      if (resource === 'bookings') Object.assign(item, {
        event: { title: after ? 'Đêm nhạc' : 'Mùa hè', venueName: after ? 'Đà Nẵng' : 'Hà Nội', startsAt: date },
        tickets: after ? [
          { id, code: 'abc-123' },
          { id: 'used', code: 'abc-456', checkedInAt: date },
          { id: 'pending', code: 'abc-789', refundPending: true },
          { id: 'refunded', code: 'abc-000', revokedAt: date },
        ] : [{ id, code: 'xyz-456' }],
      });
      return route.fulfill({ json: { items: [item], nextCursor: after ? null : cursor } });
    });
  }
  await button(page, 'Vé của tôi').click();
  const wallet = page.getByRole('dialog');
  await button(wallet, 'Tải thêm vé').click();
  await expect(wallet.getByText('Chưa tải được vé.')).toBeVisible();
  await expect(wallet.getByRole('article')).toHaveCount(1);
  await button(wallet, 'Tải thêm thông báo').click();
  await expect(wallet.getByText(/^Đã xác nhận đặt vé/)).toHaveCount(2);
  const search = wallet.getByRole('searchbox', { name: 'Tìm theo sự kiện, địa điểm hoặc mã vé' });
  await search.fill('  DEM NHAC  ');
  await expect(wallet.getByText(/Không tìm thấy vé phù hợp.*Tải thêm vé/)).toBeVisible();
  await button(wallet, 'Tải thêm vé').click();
  await expect(wallet.getByRole('article', { name: 'Đêm nhạc' })).toBeVisible();
  await expect(wallet.getByRole('article')).toHaveCount(1);
  await expect(wallet.getByText(/^Đã xác nhận đặt vé/)).toHaveCount(2);
  await search.fill('da nang');
  await expect(wallet.getByText('Mã vé abc-123')).toBeVisible();
  await expect(wallet.getByText(/^Mã vé /)).toHaveCount(4);
  const unchecked = button(wallet, 'Chỉ vé chưa check-in');
  await unchecked.press('Space');
  await expect(unchecked).toHaveAttribute('aria-pressed', 'true');
  await expect(wallet.getByText(/^Mã vé /)).toHaveCount(1);
  await expect(wallet.getByText('Mã vé abc-123')).toBeVisible();
  await search.fill('abc-456');
  await expect(wallet.getByRole('article')).toHaveCount(0);
  await unchecked.click();
  await expect(wallet.getByText('Mã vé abc-456')).toBeVisible();
  await expect(wallet.getByText(/^Mã vé /)).toHaveCount(1);
  await search.fill('XYZ-456');
  await expect(wallet.getByText('Mã vé abc-123')).toHaveCount(0);
  await button(wallet, 'Hiện mã QR').click();
  await expect(wallet.getByRole('img', { name: 'Mã QR vé TicketFlow' })).toBeVisible();
  await search.fill('');
  await expect(wallet.getByRole('img', { name: 'Mã QR vé TicketFlow' })).toHaveCount(0);
  await expect(wallet.getByRole('article')).toHaveCount(2);
  await expect(wallet.getByText(/^Đã xác nhận đặt vé · Đêm nhạc/)).toBeVisible();
  await expect(button(wallet, 'Tải thêm vé')).toHaveCount(0);
  await expect(button(wallet, 'Tải thêm thông báo')).toHaveCount(0);
  await button(wallet.getByRole('article', { name: 'Mùa hè' }), 'Hiện mã QR').click();
  await button(wallet, 'Tải lại').click();
  await expect(wallet.getByRole('article')).toHaveCount(1);
  await expect(wallet.getByText(/^Đã xác nhận đặt vé/)).toHaveCount(1);
  await expect(button(wallet, 'Hiện mã QR')).toBeVisible();
});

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
  const ticket = page.getByRole('article', { name: 'Booking Browser Fixture' });
  await expect(ticket.getByRole('heading', { name: 'Booking Browser Fixture' })).toBeVisible();
  await expect(ticket.getByText(/^Giờ diễn ·/)).toBeVisible();
  await expect(ticket.getByText('Địa điểm · Booking Browser Fixture')).toBeVisible();
  await expect(ticket.getByText('Hàng A · Ghế 2')).toBeVisible();
  await expect(page.getByText(code, { exact: true })).toBeVisible();
  await button(page, 'Hiện mã QR').click();
  const qr = page.getByRole('img', { name: 'Mã QR vé TicketFlow' });
  await expect(qr).toBeVisible();
  const ticketImage = await qr.screenshot();
  await expect(async () => {
    const loaded = page.waitForResponse(response => response.url().endsWith('/me/notifications'));
    await button(page, 'Tải lại').click();
    await loaded;
    await expect(page.getByText(/Đã xác nhận đặt vé ·/)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 8000 });
  const gateContext = await page.context().browser().newContext({ baseURL: new URL(page.url()).origin });
  try {
    const gate = await gateContext.newPage();
    await signIn(gate, admin);
    await button(gate, 'Quản trị').click();
    await button(gate, 'Chọn Booking Browser Fixture').click();
    await button(gate, 'Sự kiện').click();
    await gate.getByRole('button', { name: 'Check-in Booking Browser Fixture' }).click();
    const upload = gate.getByLabel('Ảnh mã QR');
    await upload.setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: ticketImage });
    await expect(gate.getByText('Check-in thành công', { exact: true })).toBeVisible();
    await upload.setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: ticketImage });
    await expect(gate.getByText('Vé đã check-in', { exact: true })).toBeVisible();
    await button(page, 'Tải lại').click();
    await expect(ticket.getByText(/^Đã check-in ·/)).toBeVisible();
  } finally {
    await gateContext.close();
  }
});

test('MoMo return waits for signed IPN and duplicate delivery issues only the selected tickets', async ({ page, request }) => {
  await signIn(page, buyer);
  await openEvent(page, 'MoMo Browser Fixture');
  await seat(page, 1).click();
  await seat(page, 2).click();
  await button(page, 'Giữ ghế').click();
  const gateway = 'https://test-payment.momo.vn/v2/gateway/pay?**';
  await page.route(gateway, route => route.fulfill({ contentType: 'text/html', body: '<title>MoMo fixture</title>' }));
  await button(page, 'Thanh toán bằng MoMo').click();
  await page.waitForURL(gateway);
  const params = new URL(page.url()).searchParams;
  const orderId = params.get('orderId');
  expect(orderId).toBeTruthy();
  expect(params.get('amount')).toBe('300000');
  const returning = new URL(params.get('redirectUrl'));
  expect(returning.origin).toBe('http://127.0.0.1:15418');
  returning.searchParams.set('orderId', orderId);
  returning.searchParams.set('resultCode', '0');
  await page.goto(returning.href);
  await expect(page.getByText('Đang chờ xác nhận thanh toán…', { exact: true })).toBeVisible();
  expect([...new URL(page.url()).searchParams.keys()]).toEqual(['event']);
  await expect(page.getByText(/^Mã vé /)).toHaveCount(0);
  const fields = {
    partnerCode: process.env.MOMO_PARTNER_CODE, orderId, requestId: orderId, amount: 300000,
    extraData: '', message: 'OK', orderInfo: `TicketFlow ${orderId}`, orderType: 'momo_wallet',
    payType: 'qr', responseTime: Date.now(), resultCode: 0, transId: 12345678,
  };
  const signed = { accessKey: process.env.MOMO_ACCESS_KEY, ...fields };
  const source = Object.keys(signed).sort().map(key => `${key}=${signed[key]}`).join('&');
  const signature = createHmac('sha256', process.env.MOMO_SECRET_KEY).update(source).digest('hex');
  const notify = () => request.post(`${api}/api/v1/payments/webhooks/momo`, { data: { ...fields, signature } });
  for (const response of await Promise.all([notify(), notify()])) expect(response.status()).toBe(204);
  await expect(page.getByText('Đặt vé thành công', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Mã vé /)).toHaveCount(2);
});

test('NCB checkout resumes on return and issues the ticket after the signed VNPAY IPN', async ({ page, request }) => {
  const merchant = process.env.VNPAY_TMN_CODE;
  const secret = process.env.VNPAY_HASH_SECRET;
  expect(merchant).toBeTruthy();
  expect(secret).toBeTruthy();

  await signIn(page, buyer);
  await openEvent(page, 'VNPAY Browser Fixture');
  await seat(page, 1).click();
  await button(page, 'Giữ ghế').click();

  const gateway = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
  await page.route(`${gateway}?**`, route => route.fulfill({
    contentType: 'text/html', body: '<html lang="vi"><title>VNPAY sandbox fixture</title></html>',
  }));
  const navigation = page.waitForURL(`${gateway}?**`);
  await button(page, 'NCB qua VNPAY sandbox').click();
  await navigation;
  const { searchParams } = new URL(page.url());
  expect(searchParams.get('vnp_TmnCode')).toBe(merchant);
  expect(searchParams.get('vnp_BankCode')).toBe('NCB');

  const returning = new URL(searchParams.get('vnp_ReturnUrl'));
  expect(returning.origin).toBe('http://127.0.0.1:15418');
  returning.searchParams.set('vnp_ResponseCode', '00');
  returning.searchParams.set('vnp_TransactionStatus', '00');
  await page.goto(returning.href);
  await expect(page.getByText('Đang chờ xác nhận thanh toán…', { exact: true })).toBeVisible();
  expect([...new URL(page.url()).searchParams.keys()]).toEqual(['event']);
  await expect(page.getByText('Đặt vé thành công', { exact: true })).toHaveCount(0);

  const ipn = new URLSearchParams({
    vnp_Amount: searchParams.get('vnp_Amount'), vnp_BankCode: 'NCB', vnp_ResponseCode: '00',
    vnp_TmnCode: merchant, vnp_TransactionNo: '1234567', vnp_TransactionStatus: '00',
    vnp_TxnRef: searchParams.get('vnp_TxnRef'),
  });
  ipn.sort();
  ipn.set('vnp_SecureHash', createHmac('sha512', secret).update(ipn.toString()).digest('hex'));
  const callback = await request.get(`${api}/api/v1/payments/webhooks/vnpay?${ipn}`);
  expect(await callback.json()).toMatchObject({ RspCode: '00' });
  await expect(page.getByText('Đặt vé thành công', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Mã vé /)).toHaveCount(1);
  await button(page, 'Đóng').click();
  await button(page, 'Vé của tôi').click();
  const ticket = page.getByRole('article', { name: 'VNPAY Browser Fixture' });
  await expect(ticket.getByText('Hàng A · Ghế 1')).toBeVisible();
  await button(ticket, 'Hiện mã QR').click();
  await expect(ticket.getByRole('img', { name: 'Mã QR vé TicketFlow' })).toBeVisible();
});

test('admin refunds a ticket and removes a selected unused venue seat', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const title = 'Refund Browser Fixture';
  await signIn(page, buyer);
  await openEvent(page, title);
  await seat(page, 1).click();
  await button(page, 'Bỏ chọn tất cả').click();
  await expect(seat(page, 1)).toHaveAttribute('aria-pressed', 'false');
  await seat(page, 1).click();
  await button(page, 'Giữ ghế').click();
  await button(page, 'Thanh toán').click();
  await button(page, 'Giả lập thành công').click();
  await expect(page.getByText('Đặt vé thành công', { exact: true })).toBeVisible({ timeout: 18_000 });
  const code = (await page.getByText(/^Mã vé /).textContent()).slice('Mã vé '.length);
  await button(page, 'Đóng').click();

  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const gate = await context.newPage();
    await signIn(gate, admin);
    await button(gate, 'Quản trị').click();
    await button(gate, `Chọn ${title}`).click();
    await button(gate, 'Sự kiện').click();
    await button(gate, `Check-in ${title}`).click();
    await gate.getByRole('textbox', { name: 'Mã vé' }).fill(code);
    await button(gate, 'Hủy vé').click();
    await button(gate, 'Xác nhận hủy vé').click();
    await expect(gate.getByText('Đã hoàn tiền và mở lại ghế', { exact: true })).toBeVisible();

    await button(page, 'Vé của tôi').click();
    const ticket = page.getByRole('article', { name: title });
    await expect(ticket.getByText(/Đã hủy và hoàn tiền/)).toBeVisible();
    await expect(button(ticket, 'Hiện mã QR')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await openEvent(page, title);
    await expect(page.getByText('Đơn đã hoàn tiền toàn bộ', { exact: true })).toBeVisible();
    await button(page, 'Đặt vé mới').click();
    await seat(page, 1).click();
    await expect(button(page, 'Giữ ghế')).toBeEnabled();

    await gate.goto('/');
    await button(gate, 'Quản trị').click();
    const adminDialog = gate.getByRole('dialog');
    await adminDialog.getByRole('textbox', { name: 'Tên địa điểm' }).fill('Venue for seat removal');
    await button(adminDialog, 'Tạo địa điểm').click();
    await adminDialog.getByLabel('Hàng ghế').fill('D');
    await button(adminDialog, 'Thêm ghế').click();
    await button(adminDialog, 'Xem ghế đã lưu').click();
    await button(adminDialog, 'Xóa ghế 1, hàng D, Khu chính').click();
    await button(adminDialog, 'Xác nhận xóa').click();
    await expect(adminDialog.getByText('Đã xóa ghế 1, hàng D.')).toBeVisible();
    await expect(button(adminDialog, 'Xóa ghế 1, hàng D, Khu chính')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('admin closes sales while an existing buyer can finish their reservation', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const title = 'Close Sales Browser Fixture';
  await signIn(page, buyer);
  await openEvent(page, title);
  await seat(page, 1).click();
  await button(page, 'Giữ ghế').click();
  await expect(button(page, 'Thanh toán')).toBeVisible();
  const gate = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const adminPage = await gate.newPage();
    await signIn(adminPage, admin);
    await button(adminPage, 'Quản trị').click();
    await button(adminPage, `Chọn ${title}`).click();
    await button(adminPage, 'Sự kiện').click();
    await button(adminPage, `Chỉnh sửa giới thiệu ${title}`).click();
    await button(adminPage, 'Đóng bán vé').click();
    await button(adminPage, 'Xác nhận đóng bán vé').click();
    await expect(adminPage.getByText('Đã đóng bán vé sự kiện.')).toBeVisible();
  } finally {
    await gate.close();
  }
  await button(page, 'Cập nhật sơ đồ').click();
  await expect(page.getByText('Sự kiện đã đóng bán vé.', { exact: true })).toBeVisible();
  await expect(seat(page, 2)).toBeDisabled();
  await button(page, 'Thanh toán').click();
  await button(page, 'Giả lập thành công').click();
  await expect(page.getByText('Đặt vé thành công', { exact: true })).toBeVisible({ timeout: 18_000 });
  await expect(button(page, 'Đặt vé mới')).toHaveCount(0);
  await button(page, 'Đóng').click();
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title }) });
  await page.reload();
  await expect(card.getByText('Đã đóng bán vé', { exact: true })).toBeVisible();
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
  await page.setViewportSize({ width: 640, height: 720 });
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
  await page.getByLabel('Số ghế mỗi hàng').fill('40');
  await button(page, 'Thêm ghế').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Nhập số ghế hợp lệ' })).toBeVisible();
  await page.getByLabel('Số ghế mỗi hàng').fill('2');
  await expect(page.getByText('3 hàng × 2 ghế = 6 ghế')).toBeVisible();
  const saved = page.waitForResponse(response => response.url().endsWith('/seats') && response.request().method() === 'POST');
  await button(page, 'Thêm ghế').click();
  const seats = await saved;
  expect(seats.status()).toBe(201);
  expect((await seats.json()).items.map(({ rowLabel, seatNumber }) => `${rowLabel}${seatNumber}`).sort())
    .toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
  await expect(page.getByText('Đã lưu 6 ghế trong 3 hàng.')).toBeVisible();
  await button(page, 'Nhập từng số').click();
  await page.getByLabel('Hàng ghế').fill('D');
  await page.getByLabel('Danh sách số ghế').fill('VIP-1,');
  await button(page, 'Thêm ghế').click();
  await expect(page.getByText('Đã lưu 1 ghế trong 1 hàng.')).toBeVisible();
  await button(page, 'Tiếp tục tạo sự kiện').click();
  const draftButton = button(page, 'Tạo bản nháp');
  await expect(page.getByText('Quản trị sự kiện', { exact: true })).toBeInViewport();
  await page.getByLabel('Tên sự kiện').fill('Published from Browser');
  await page.getByLabel('Giới thiệu sự kiện').fill('Album mới và một buổi giao lưu cùng khán giả.');
  await page.getByLabel('Giá vé (VND)').fill('125000');
  await button(page, 'Điền lịch mẫu').click();
  await draftButton.click();
  await expect(page.getByText('Đã tạo sự kiện nháp.')).toBeVisible();
  await page.getByLabel('Chọn tệp ảnh sự kiện').setInputFiles(['indie.webp', 'summit.webp'].map(name =>
    fileURLToPath(new URL(`../public/event-art/${name}`, import.meta.url))));
  await expect(page.getByText('Đã lưu ảnh sự kiện.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Ảnh bìa sự kiện' })).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'Quản trị').click();
  await button(page, 'Chọn Browser Hall').click();
  await expect(page.getByText('Browser Hall · 7 ghế đã lưu')).toBeVisible();
  await button(page, 'Xem ghế đã lưu').click();
  await expect(page.getByText('Hàng D · Ghế VIP-1')).toBeVisible();
  await button(page, 'Sự kiện').click();
  await button(page, 'Chỉnh sửa Published from Browser').click();
  await expect(page.getByLabel('Giá vé (VND)')).toHaveValue('125000');
  await expect(page.getByLabel('Giới thiệu sự kiện')).toHaveValue('Album mới và một buổi giao lưu cùng khán giả.');
  await page.getByLabel('Tên sự kiện').fill('Edited and Published');
  await expect(button(page, 'Công bố Published from Browser')).toBeDisabled();
  await button(page, 'Lưu thay đổi').click();
  await button(page, 'Công bố Edited and Published').click();
  await expect(page.getByText('Đã công bố sự kiện.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Chi tiết Edited and Published')).toBeVisible();
  await expect(page.getByText('Album mới và một buổi giao lưu cùng khán giả.')).toBeVisible();
  await button(page, 'Chi tiết Edited and Published').click();
  await button(page, 'Ảnh 2').click();
  await expect(page.getByRole('img', { name: 'Edited and Published · Ảnh 2' })).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'Quản trị').click();
  await button(page, 'Báo cáo bán vé').click();
  await page.getByRole('searchbox', { name: 'Tìm sự kiện hoặc địa điểm', exact: true }).fill('Edited and Published');
  await button(page, 'Tìm kiếm').click();
  await expect(page.getByRole('heading', { name: 'Tổng hợp 1 sự kiện' })).toBeVisible();
  await expect(page.getByText('0/7 vé · 0 check-in')).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await button(page, 'Xuất CSV').click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^ticketflow-sales-.*\.csv$/);
  const lines = (await readFile(await file.path(), 'utf8')).split('\r\n');
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain('\uFEFFMã sự kiện');
  expect(lines[1]).toContain('"Edited and Published"');
  expect(lines[1]).toMatch(/,7,0,0,0,0$/);
});

test('admin CSV retries all filtered pages without saving incomplete results', async ({ page }) => {
  await signIn(page, admin);
  const first = {
    id: '00000000-0000-4000-8000-000000000001', title: ' =1+1', venueName: 'Hà Nội, "A"',
    startsAt: '2030-01-01T07:00:00+07:00', seatCapacity: 3, soldTickets: 2,
    checkedInTickets: 1, confirmedBookings: 1, revenueMinor: '9007199254740993',
  };
  const second = { ...first, id: '00000000-0000-4000-8000-000000000002', title: 'Đêm nhạc' };
  const summary = { events: 2, seatCapacity: 6, soldTickets: 4, checkedInTickets: 2,
    confirmedBookings: 2, revenueMinor: '18014398509481986' };
  let attempts = 0;
  const filters = [];
  const downloads = [];
  page.on('download', file => downloads.push(file));
  await page.route('**/api/v1/admin/sales-reports?*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('limit')) filters.push(params.get('search'));
    if (!params.has('cursor')) return route.fulfill({ json: { summary, items: [first], nextCursor: first.id } });
    if (++attempts === 1) return route.fulfill({ status: 503 });
    if (attempts === 2) return route.fulfill({ json: {
      summary: { ...summary, revenueMinor: '18014398509481987' }, items: [second], nextCursor: null,
    } });
    return route.fulfill({ json: { summary, items: [second], nextCursor: null } });
  });
  await button(page, 'Quản trị').click();
  await button(page, 'Báo cáo bán vé').click();
  const search = page.getByRole('searchbox', { name: 'Tìm sự kiện hoặc địa điểm', exact: true });
  await search.fill('Hà Nội');
  await button(page, 'Tìm kiếm').click();
  await expect(page.getByText(/khớp với “Hà Nội”/)).toBeVisible();
  await search.fill('chưa áp dụng');
  for (const attempt of [1, 2]) {
    await button(page, 'Xuất CSV').click();
    await expect.poll(() => attempts).toBe(attempt);
    await expect(page.getByText(/Không thể xuất đủ dữ liệu/)).toBeVisible();
    expect(downloads).toHaveLength(0);
  }
  const downloaded = page.waitForEvent('download');
  await button(page, 'Xuất CSV').press('Enter');
  const csv = await readFile(await (await downloaded).path(), 'utf8');
  expect(filters).toEqual(Array(6).fill('Hà Nội'));
  expect(csv).toContain(`"' =1+1","Hà Nội, ""A""",2030-01-01T00:00:00.000Z,3,2,1,1,9007199254740993`);
  expect(csv).toContain('"Đêm nhạc"');
  expect(csv.split('\r\n')).toHaveLength(4);
});
