// Pantalla del sistema (React). `npm run build` la deja en dist/, que sirve el servidor.
// En desarrollo: `npm run dev` (puerto 5173) con el servidor corriendo en el 3000.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const SERVIDOR = 'http://localhost:3000';
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: Object.fromEntries(['/api', '/saldo.html', '/etiquetas.html', '/jornada.html', '/manifest.webmanifest', '/icono.svg', '/sw.js'].map((r) => [r, SERVIDOR])),
  },
});
