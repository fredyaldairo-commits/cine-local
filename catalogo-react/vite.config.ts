import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// Builds one script and one stylesheet that Cine Local serves from /catalogo/.
export default defineConfig({
  base: "/catalogo/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: process.env.CINE_WEB ?? "../web/catalogo",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: "src/main.tsx",
      output: { entryFileNames: "catalogo.js", assetFileNames: (a) => (a.names[0]?.endsWith(".css") ? "catalogo.css" : "[name][extname]") },
    },
  },
})
