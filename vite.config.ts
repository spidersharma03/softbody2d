import { defineConfig } from 'vite'

export default defineConfig({
  server: { port: 5173, open: false },
  build: {
    target: 'es2022',
    // three pages: the sandbox (index.html) and the two games built on the same engine
    rollupOptions: { input: { main: 'index.html', game: 'game.html', bunny: 'bunny.html' } },
  },
})
