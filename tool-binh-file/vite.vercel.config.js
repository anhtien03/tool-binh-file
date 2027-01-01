import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

function dataUriJsPlugin() {
  const prefix = '\0data-js:';
  return {
    name: 'printkit-data-uri-js',
    resolveId(id) {
      if (id.startsWith('data:text/javascript,')) {
        return prefix + id.slice('data:text/javascript,'.length);
      }
      return null;
    },
    load(id) {
      if (id.startsWith(prefix)) {
        return decodeURIComponent(id.slice(prefix.length));
      }
      return null;
    },
  };
}

export const VENDOR_CODE_SPLITTING_GROUPS = [
  {
    name: 'vendor-react',
    test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
    priority: 50,
  },
  {
    name: 'vendor-three',
    test: /node_modules[\\/]three[\\/]/,
    priority: 40,
  },
  {
    name: 'vendor-pdfjs',
    test: /node_modules[\\/]pdfjs-dist[\\/]/,
    priority: 30,
  },
  {
    name: 'vendor-pdflib',
    test: /node_modules[\\/](?:pdf-lib|@pdf-lib)[\\/]/,
    priority: 20,
  },
  {
    name: 'vendor-vdp',
    test: /node_modules[\\/](?:qrcode|read-excel-file)[\\/]/,
    priority: 10,
  },
];

export default defineConfig({
  plugins: [dataUriJsPlugin(), tailwindcss(), react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    minify: true,
    emptyOutDir: true,
    chunkSizeWarningLimit: 1300,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: VENDOR_CODE_SPLITTING_GROUPS,
        },
      },
    },
  },
});
