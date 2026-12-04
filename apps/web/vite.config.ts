import { defineConfig } from "vite";

export default defineConfig({ build: { outDir: "public/dist", emptyOutDir: true, rollupOptions: { input: "src/client.ts", output: { entryFileNames: "client.js" } } } });
