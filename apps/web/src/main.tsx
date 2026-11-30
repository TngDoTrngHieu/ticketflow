import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import { Theme } from '@astryxdesign/core/theme';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ticketflowTheme } from './ticketflow-theme';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Missing React root element.');
}

createRoot(root).render(
  <StrictMode>
    <Theme theme={ticketflowTheme} mode="light">
      <App />
    </Theme>
  </StrictMode>,
);
