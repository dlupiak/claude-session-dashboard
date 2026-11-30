import { defineConfig } from 'vite'
import tsConfigPaths from 'vite-tsconfig-paths'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ command }) => ({
  server: {
    port: 3000,
    watch: {
      ignored: ['**/routeTree.gen.ts'],
    },
  },
  // Build only: bundle every runtime dependency into dist/server so the published
  // npm package is self-contained (no dependency on transitive TanStack/h3 versions).
  // See #236. Not in dev: Vite's SSR module runner can't execute inlined CJS deps.
  ssr: command === 'build' ? { noExternal: true } : undefined,
  plugins: [
    tsConfigPaths(),
    tanstackStart(),
    viteReact(),
    tailwindcss(),
  ],
  // Test config is in vitest.config.ts (separate from app config to avoid
  // tanstackStart/viteReact plugins interfering with React module resolution in tests)
}))
