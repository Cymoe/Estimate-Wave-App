import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const inboxDemo = process.env.VERCEL_ENV === 'preview' || process.env.INBOX_DEMO === '1';

// https://vitejs.dev/config/
export default defineConfig({  
  server: {
    port: 3000,
    strictPort: true, // Force port 3000, fail if not available
    proxy: {
      '/blog': {
        target: 'http://127.0.0.1:4321',
        changeOrigin: true,
        ws: true, // Enable WebSocket proxy for HMR
        // Don't rewrite the path since Astro expects /blog
      }
    }
  },
  plugins: [react()],
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      ...(inboxDemo && {
        input: [path.resolve(__dirname, 'index.html'), path.resolve(__dirname, 'communications-preview.html'), path.resolve(__dirname, 'campaigns-preview.html')],
      }),
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
        },
      },
    },
  },
  base: '/',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    },
    extensions: ['.mjs', '.js', '.ts', '.jsx', '.tsx', '.json']
  },
});
