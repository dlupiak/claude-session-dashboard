import { defineConfig } from 'vitest/config'
import tsConfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [
    tsConfigPaths(),
  ],
  // packages/core (shared with the Claude Code mod) sits outside this app's root
  server: { fs: { allow: ['../..'] } },
  test: {
    globals: true,
    environment: 'happy-dom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)', '../../packages/core/test/**/*.test.ts'],
    exclude: ['e2e/**', 'node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['lcov', 'text'],
      reportsDirectory: './coverage',
      exclude: [
        'e2e/**',
        'node_modules/**',
        'src/test/**',
        '**/*.d.ts',
        'dist/**',
        '.output/**',
      ],
    },
  },
})
