import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ mode }) => {
  // In development the configuration comes from the root .env, the same one the API and compose read.
  const env = { ...loadEnv(mode, repoRoot, ""), ...process.env };
  const apiOrigin = env.API_ORIGIN ?? "http://localhost:3000";

  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: {
      port: Number(env.WEB_PORT ?? 5173),
      strictPort: true,
      watch: { usePolling: true, interval: 750 },
      // The web always calls the API under /api, on the same origin; in the image nginx does the forwarding.
      proxy: {
        "/api": {
          target: apiOrigin,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ""),
          // What nginx does in the image: the client address the login rate limit counts by.
          configure: (proxy) =>
            proxy.on("proxyReq", (request, incoming) =>
              request.setHeader("x-real-ip", incoming.socket.remoteAddress ?? ""),
            ),
        },
      },
    },
    test: {
      name: "web",
      environment: "jsdom",
      include: ["src/**/*.test.{ts,tsx}"],
      setupFiles: ["./src/testing/setup.ts"],
      // Every jsdom test is CPU-bound, and the default (one worker per core but one) left no core for the other
      // worktrees testing on the same machine: under their load a Room took over the 1 s of a findBy to render.
      // Half the cores ended as fast under that load, with the slowest test at 1.7 s instead of 2.1 to 3.2 s.
      maxWorkers: "50%",
      // #340: a screen test is several waits for CPU (src/testing/setup.ts). With the tests pinned to the E-cores at
      // nice 12 beside a busy loop on each, the first test of a file, which also warms up React and jsdom, took up to
      // 8.9 s where the 5 s default failed it; 15 s fits three of the 5 s waits.
      testTimeout: 15_000,
      // A test that stands for a production build stubs `import.meta.env`; the next one starts from the real one.
      unstubEnvs: true,
    },
  };
});
