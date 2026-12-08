import { defineConfig } from 'vite'

export default defineConfig({
  // relative, so the build also works under a sub-path such as GitHub Pages
  base: './',
  server: { port: 5173, open: false },
  build: {
    target: 'es2022',
    // four pages: the landing page, the sandbox (sandbox.html) and the two games built on the same engine
    rollupOptions: { input: { home: 'index.html', main: 'sandbox.html', game: 'game.html', bunny: 'bunny.html', car: 'car.html' } },
  },
})
