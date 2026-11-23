import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { parseEnv } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { appHtml } from "./build/app-html.ts";

const bundleBudget = JSON.parse(readFileSync(new URL("./bundle-budget.json", import.meta.url), "utf8"));

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(() => {
  // In development the configuration comes from the root .env, the same one the API and compose read. Only the keys
  // the web needs are taken: Vite's loadEnv, on finding NODE_ENV=development there, also switched `vite build` to
  // React's development build (#455).
  const envFile = `${repoRoot}.env`;
  const rootEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
  const apiOrigin = process.env.API_ORIGIN ?? rootEnv.API_ORIGIN ?? "http://localhost:3000";
  const webPort = Number(process.env.WEB_PORT ?? rootEnv.WEB_PORT ?? 5173);
  // #998: the address the data deletion rule links to. Vite reads VITE_ keys of the process into import.meta.env, and
  // the build writes the value into the bundle, so the image takes it as a build argument (Dockerfile).
  process.env.VITE_SUPPORT_EMAIL = process.env.SUPPORT_EMAIL ?? rootEnv.SUPPORT_EMAIL ?? "support@tryagora.ai";
  // #1232: the version each feedback carries; Railway gives the image's build its commit when the Dockerfile asks. Cut
  // to the 64 characters the feedback's contract takes, or a long version would leave the dialog unable to send.
  process.env.VITE_APP_VERSION = (
    process.env.APP_VERSION?.trim() ||
    rootEnv.APP_VERSION?.trim() ||
    process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ||
    "development"
  ).slice(0, 64);

  return {
    plugins: [react(), tailwindcss(), appHtml()],
    build: {
      chunkSizeWarningLimit: bundleBudget.chunkBytes / 1000,
      rolldownOptions: {
        output: {
          // #1215: the LiveKit client alone and its React components weigh more than one chunk may; it loads only when
          // someone joins a call (call-audio.tsx), so its own chunk leaves the rest as it was.
          codeSplitting: { groups: [{ name: "livekit-client", test: /node_modules[\\/].*livekit-client/ }] },
        },
      },
    },
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: {
      port: webPort,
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
      // Only tests that opt into applyAppStyles load CSS; declarations come from the application's Tailwind build.
      css: { include: /index\.css/ },
      include: ["src/**/*.test.{ts,tsx}", "build/**/*.test.ts"],
      // #467: render-count.ts first, so React finds the hook it reports its commits to when react-dom loads.
      setupFiles: ["./src/testing/render-count.ts", "./src/testing/setup.ts", "../../tests/setup.reset-after-file.ts"],
      // #819: a worker keeps its modules and its jsdom between test files: half the time of a run. What a file leaves in
      // the process goes in tests/reset-after-file.ts, and in the document in src/testing/setup.ts.
      isolate: false,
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
