import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
    plugins: [
        react(),
        tailwindcss(),
        {
            name: 'precompress-ui',
            apply: 'build',
            writeBundle({ dir }, bundle) {
                if (!dir) return;
                for (const name of Object.keys(bundle)) {
                    if (!/\.(js|css)$/.test(name)) continue;
                    const file = join(dir, name);
                    writeFileSync(file + '.gz', gzipSync(readFileSync(file), { level: 9 }));
                }
            },
        },
    ],
    build: {
        rolldownOptions: {
            output: {
                codeSplitting: {
                    groups: [{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }],
                },
            },
        },
    },
    // Keep the browser's host and port for OIDC callbacks and origin checks.
    server: { proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } } },
});
