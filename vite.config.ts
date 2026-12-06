import { defineConfig, type PluginOption } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Copy zxing-wasm reader .wasm binary into public/wasm (and dist/wasm) so
 * barcode scanning works offline and on GitHub Pages without external CDN access.
 */
function copyZxingWasmPlugin(): PluginOption {
  const syncToDir = (targetDir: string) => {
    const src = path.resolve(
      process.cwd(),
      'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm'
    );
    const dest = path.join(targetDir, 'zxing_reader.wasm');
    if (fs.existsSync(src)) {
      fs.mkdirSync(targetDir, { recursive: true });
      const needsCopy =
        !fs.existsSync(dest) ||
        fs.statSync(src).size !== fs.statSync(dest).size;
      if (needsCopy) {
        fs.copyFileSync(src, dest);
      }
    }
  };

  return {
    name: 'copy-zxing-wasm',
    configResolved() {
      syncToDir(path.resolve(process.cwd(), 'public/wasm'));
    },
    configureServer() {
      syncToDir(path.resolve(process.cwd(), 'public/wasm'));
    },
    writeBundle() {
      syncToDir(path.resolve(process.cwd(), 'dist/wasm'));
    },
  };
}

export default defineConfig(({ mode }) => {
  const plugins: PluginOption[] = [
    react(),
    tailwindcss(),
    copyZxingWasmPlugin(),
  ];

  if (mode === 'https') {
    plugins.push(basicSsl());
  }

  return {
    base: './',
    plugins,
    optimizeDeps: {
      exclude: ['zxing-wasm'],
    },
    server: {
      host: true,
      port: 5173,
    },
  };
});
