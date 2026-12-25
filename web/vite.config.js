import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// the web port and the backend address can be changed with environment variables
const port = Number(process.env.PORT ?? 5180);
const backendUrl = process.env.BACKEND_URL ?? 'http://127.0.0.1:3100'; // the backend listens only on 127.0.0.1

export default defineConfig({
  plugins: [vue()],
  server: {
    port,
    strictPort: true,
    host: '127.0.0.1', // this computer only
    proxy: {
      '/ws': { target: backendUrl, ws: true },
    },
  },
});
