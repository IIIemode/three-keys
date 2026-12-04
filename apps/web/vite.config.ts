import { defineConfig } from "vite";

export default defineConfig({ publicDir: false, build: { outDir: "public/dist", emptyOutDir: true, chunkSizeWarningLimit: 2500, rollupOptions: { input: "src/client.ts", output: { entryFileNames: "client.js" } } } });
