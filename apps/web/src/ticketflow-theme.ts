import { defineTheme } from '@astryxdesign/core/theme';
import { defaultThemeSlug, themes } from './astryx-themes';

export const ticketflowTheme = defineTheme({
  name: 'TicketFlow',
  extends: themes[defaultThemeSlug],
  tokens: {
    '--color-accent': ['#146647', '#84e4ad'],
    '--color-on-accent': ['#ffffff', '#132c21'],
    '--color-text-accent': ['#0c5e3f', '#9de7bb'],
    '--color-background-body': ['#f6f7f3', '#101b16'],
  },
  localTokens: {
    '--tf-hero-surface': '#091611',
    '--tf-hero-ink': '#0c1712',
    '--tf-hero-muted': '#d4e8de',
    '--tf-hero-action': '#c7f876',
    '--tf-hero-text': '#f9fff9',
    '--tf-card-surface': '#ffffff',
    '--tf-line': '#dfe5de',
    '--tf-ink': '#17271f',
    '--tf-date-tile': '#e9f2e9',
  },
});
