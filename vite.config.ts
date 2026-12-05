import { defineConfig } from 'vite'

export default defineConfig({
  server: { port: 5173, open: false },
  build: {
    target: 'es2022',
    // two pages: the sandbox (index.html) and the game built on the same engine
    rollupOptions: { input: { main: 'index.html', game: 'game.html' } },
  },
})
