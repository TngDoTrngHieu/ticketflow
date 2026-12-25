import { expect, test } from '@playwright/test';

test('support chat finds a live event, reads the seat map, and links to booking and tickets', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 680 });
  await page.goto('/');
  const launcher = page.getByRole('button', { name: 'Chat hỗ trợ', exact: true });
  const title = 'Support Browser Fixture';
  await expect(page.getByRole('button', { name: `Chi tiết ${title}` })).toBeVisible();
  await launcher.click();
  const chat = page.getByRole('dialog', { name: 'Hỗ trợ TicketFlow' });
  await expect(chat.getByRole('button', { name: 'Gemini', exact: true })).toBeDisabled();
  const message = chat.getByRole('textbox', { name: 'Tin nhắn' });
  const transcript = chat.getByRole('log');
  await message.fill('Tim su kien Support Browser Fixture');
  await message.press('Enter');
  const suggested = transcript.getByRole('button', { name: `Xem sự kiện ${title}` });
  await expect(suggested).toBeVisible();
  await expect(transcript.getByText(/150\.000.*\/vé/)).toBeVisible();

  await message.fill('Còn bao nhiêu ghế trống?');
  await chat.getByRole('button', { name: 'Gửi', exact: true }).click();
  await expect(transcript.getByText(/hiện có 2 ghế trống/)).toBeVisible();
  await suggested.last().click();
  await expect(chat).toBeHidden();
  const event = page.getByRole('dialog', { name: title });
  await expect(event.getByRole('button', { name: 'A1', exact: true })).toBeEnabled();
  await event.getByRole('button', { name: 'Đóng', exact: true }).last().click();

  await launcher.click();
  await expect(transcript.getByText(/hiện có 2 ghế trống/)).toBeVisible();
  await chat.getByRole('button', { name: 'Mã QR ở đâu?', exact: true }).click();
  await expect(transcript.getByText(/Đăng nhập bằng tài khoản đã mua vé/)).toBeVisible();
  await transcript.getByRole('button', { name: 'Mở Vé của tôi', exact: true }).click();
  const account = page.getByRole('dialog');
  await account.getByLabel('Email').fill('web-buyer@example.test');
  await account.getByLabel('Mật khẩu').fill('browser-fixture-password');
  await account.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Tài khoản', exact: true })).toBeVisible();

  await launcher.click();
  await transcript.getByRole('button', { name: 'Mở Vé của tôi', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Vé của tôi' })).toBeVisible();
});

test('admin adds performers to a published event and customers can find the lineup in chat', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const title = 'Support Browser Fixture';
  const performers = 'Ca sĩ A · Mở màn với phần acoustic\nCa sĩ B · Khách mời song ca';
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:15418' });
  try {
    const administrator = await context.newPage();
    await administrator.goto('/');
    await administrator.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    const account = administrator.getByRole('dialog');
    await account.getByLabel('Email').fill('web-admin@example.test');
    await account.getByLabel('Mật khẩu').fill('browser-fixture-password');
    await account.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await administrator.getByRole('button', { name: 'Quản trị', exact: true }).click();
    await administrator.getByRole('button', { name: `Chọn ${title}`, exact: true }).click();
    await administrator.getByRole('button', { name: 'Sự kiện', exact: true }).click();
    await administrator.getByRole('button', { name: `Chỉnh sửa giới thiệu ${title}`, exact: true }).click();
    await administrator.getByLabel('Ca sĩ tham gia').fill(performers);
    await administrator.getByRole('button', { name: 'Lưu giới thiệu', exact: true }).click();
    await expect(administrator.getByText('Đã cập nhật giới thiệu và ca sĩ tham gia.')).toBeVisible();
  } finally {
    await context.close();
  }

  await page.goto('/');
  await page.getByRole('button', { name: `Chi tiết ${title}` }).click();
  const lineup = page.getByRole('region', { name: 'Ca sĩ tham gia' });
  await expect(lineup.getByText(/Ca sĩ A.*acoustic/)).toBeVisible();
  await expect(lineup.getByText(/Ca sĩ B.*song ca/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Chat hỗ trợ' }).click();
  const chat = page.getByRole('dialog', { name: 'Hỗ trợ TicketFlow' });
  const message = chat.getByRole('textbox', { name: 'Tin nhắn' });
  await message.fill(`Sự kiện ${title} có ca sĩ nào?`);
  await message.press('Enter');
  await expect(chat.getByRole('log').getByText(/Ca sĩ B.*song ca/)).toBeVisible();
});

test('Gemini mode is opt-in and keeps local support available when Google fails', async ({ page }) => {
  let sent = 0;
  await page.route('**/api/v1/support/chat', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true, retrievalEnabled: true, localEnabled: true } });
    if (route.request().postDataJSON().mode === 'local') {
      expect(route.request().postDataJSON().history).toEqual([]);
      return route.fulfill({ json: { answer: 'Đưa mã QR cho nhân viên.', sources: [
        { kind: 'guide', title: 'Vé của tôi và check-in', detail: 'Không chia sẻ mã.' },
      ] } });
    }
    if (route.request().postDataJSON().mode === 'retrieval') {
      return route.fulfill({ json: { answer: 'Kết quả từ TicketFlow', sources: [
        { kind: 'event', title: 'Đêm nhạc', detail: 'Hà Nội' },
      ] } });
    }
    sent += 1;
    if (sent === 1) {
      expect(route.request().postDataJSON().message).toBe('Giải thích cách vào cổng');
      expect(route.request().postDataJSON().history).toEqual([]);
      return route.fulfill({ json: { answer: 'Bạn mở Vé của tôi và đưa mã QR tại cổng.', sources: [
        { kind: 'guide', title: 'Vé của tôi và check-in', detail: 'Không gửi mã vào chat.' },
      ] } });
    }
    return route.fulfill({ status: 503, json: { code: 'SUPPORT_AI_UNAVAILABLE' } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Chat hỗ trợ' }).click();
  const chat = page.getByRole('dialog', { name: 'Hỗ trợ TicketFlow' });
  const message = chat.getByRole('textbox', { name: 'Tin nhắn' });
  await chat.getByRole('button', { name: 'Cách chọn ghế' }).click();
  await expect(chat.getByText(/chọn tối đa 4 ghế/)).toBeVisible();
  expect(sent).toBe(0);
  await chat.getByRole('button', { name: 'AI cục bộ', exact: true }).click();
  await message.fill('Đến cửa cần đưa gì?');
  await message.press('Enter');
  await expect(chat.getByText('Đưa mã QR cho nhân viên.')).toBeVisible();
  await chat.getByRole('button', { name: 'Tra cứu nguồn', exact: true }).click();
  await message.fill('Tìm Đêm nhạc');
  await message.press('Enter');
  await expect(chat.getByText('Kết quả từ TicketFlow')).toBeVisible();
  await chat.getByRole('button', { name: 'Xem nguồn tra cứu (1)' }).last().click();
  await expect(chat.getByText('Sự kiện · Đêm nhạc')).toBeVisible();
  await chat.getByRole('button', { name: 'Ẩn nguồn tra cứu (1)' }).click();
  await chat.getByRole('button', { name: 'Gemini', exact: true }).click();
  await message.fill('Giải thích cách vào cổng');
  await message.press('Enter');
  await expect(chat.getByText('Bạn mở Vé của tôi và đưa mã QR tại cổng.')).toBeVisible();
  await chat.getByRole('button', { name: 'Xem nguồn tra cứu (1)' }).last().press('Enter');
  await expect(chat.getByText('Hướng dẫn · Vé của tôi và check-in')).toBeVisible();
  await expect(chat.getByText('Không gửi mã vào chat.')).toBeVisible();
  await chat.getByRole('button', { name: 'Ẩn nguồn tra cứu (1)' }).click();
  await expect(chat.getByText('Không gửi mã vào chat.')).toHaveCount(0);
  await chat.getByRole('button', { name: 'Mã QR ở đâu?' }).click();
  await expect(chat.getByText(/Gemini tạm thời không phản hồi.*Đăng nhập/)).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Mở Vé của tôi' })).toBeVisible();
});
