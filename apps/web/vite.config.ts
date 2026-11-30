import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const envDir = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, 'API_');
  return {
    plugins: [react()],
    server: {
      proxy: {
        '/health': `http://127.0.0.1:${env.API_PORT ?? '3000'}`,
        '/api/v1': `http://127.0.0.1:${env.API_PORT ?? '3000'}`,
      },
    },
  };
});
