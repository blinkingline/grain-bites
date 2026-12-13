import { defineConfig } from "vite";

// Served from the domain root at https://grainbites.geeb.us/
export default defineConfig({
  server: { proxy: { "/ws": { target: "http://127.0.0.1:8792", ws: true } } },
});
