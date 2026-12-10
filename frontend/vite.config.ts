import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  // Where the dev server proxies /api and /media-files. Defaults to the backend's default port;
  // set API_URL in the environment or in frontend/.env if the backend runs elsewhere.
  const env = loadEnv(mode, ".", ""); // `.` is frontend/: the dev server is always started from here
  const backend = env.API_URL || "http://localhost:3000";
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: { "/api": backend, "/media-files": backend },
    },
    build: { outDir: "dist" },
  };
});
