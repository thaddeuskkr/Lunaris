import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
    plugins: [react(), tailwindcss()],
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
