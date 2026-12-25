import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // `npm run dev` in the repo root serves the function here.
  server: { proxy: { '/server/api': 'http://127.0.0.1:3000' } }
});
