import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      output: {
        // Separate long-lived vendor chunks so app updates don't invalidate them.
        manualChunks: {
          firebase: ['firebase/app', 'firebase/auth', 'firebase/database'],
          charts: ['recharts'],
          react: ['react', 'react-dom', 'react-router-dom'],
          motion: ['framer-motion'],
        },
      },
    },
  },
});
