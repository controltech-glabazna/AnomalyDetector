import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// port webu a adresa backendu jdou změnit proměnnými prostředí
const port = Number(process.env.PORT ?? 5180);
const backendUrl = process.env.BACKEND_URL ?? 'http://127.0.0.1:3100'; // backend poslouchá jen na 127.0.0.1

export default defineConfig({
  plugins: [vue()],
  server: {
    port,
    strictPort: true,
    host: '127.0.0.1', // jen tento počítač
    proxy: {
      '/ws': { target: backendUrl, ws: true },
    },
  },
});
