import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/main.ts', 'src/db/migrate-cli.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Internal workspace packages ship TypeScript source, so they are bundled in.
  noExternal: [/^@lens\//],
})
