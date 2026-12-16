import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Second site: the GraphQL backend console, deployed to its own S3 bucket + CloudFront URL.
export default defineConfig({
  root: 'src/backend-ui',
  plugins: [react()],
  build: { outDir: '../../dist-backend', emptyOutDir: true, sourcemap: false },
});
