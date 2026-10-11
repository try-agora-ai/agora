import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // Em desenvolvimento a configuração vem do .env da raiz, o mesmo que a API e o compose leem.
  const env = { ...loadEnv(mode, repoRoot, ""), ...process.env };
  const apiOrigin = env.API_ORIGIN ?? "http://localhost:3000";

  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: {
      port: Number(env.WEB_PORT ?? 5173),
      strictPort: true,
      watch: { usePolling: true, interval: 750 },
      // A web sempre chama a API em /api, na mesma origem; na imagem quem encaminha é o nginx.
      proxy: {
        "/api": { target: apiOrigin, changeOrigin: true, rewrite: (path) => path.replace(/^\/api/, "") },
      },
    },
    test: {
      name: "web",
      environment: "jsdom",
      include: ["src/**/*.test.{ts,tsx}"],
      setupFiles: ["./src/testing/setup.ts"],
    },
  };
});
