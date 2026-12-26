import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const staticDeploy = mode === 'static'
  return {
    base: staticDeploy ? '/personal-methodology-vault/' : '/',
    plugins: [react()],
    server: {
      port: 4311,
      proxy: {
        '/api': 'http://127.0.0.1:4310',
      },
    },
    build: {
      target: 'es2022',
    },
  }
})
