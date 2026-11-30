import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Missing React root element.');
}

createRoot(root).render(
  <StrictMode>
    <main>
      <h1>TicketFlow</h1>
      <p>Hệ thống đặt vé sự kiện.</p>
      <a href="/health/live">Kiểm tra API</a>
    </main>
  </StrictMode>,
);
