import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base so the same build works on GitHub Pages under /cookie-skills/,
// under a custom domain, and from a local `vite preview` — no path rewriting.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    // everything the page needs ships in the bundle: no runtime fetch of fonts,
    // icons or scripts from any CDN (the project forbids external requests).
    assetsInlineLimit: 4096,
    sourcemap: false,
  },
});
