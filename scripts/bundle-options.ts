import { fileURLToPath } from 'node:url';
import type { BuildOptions, Plugin } from 'esbuild';

export const bundleOptions: BuildOptions = {
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  bundle: true,
  platform: 'node',
  format: 'esm',
  banner: {
    js: [
      // firebase's gRPC dependency is CommonJS and calls require("process")
      "import { createRequire } from 'node:module';",
      "import { fileURLToPath } from 'node:url';",
      'const require = createRequire(import.meta.url);',
      // pdfmake is CommonJS and reads __dirname
      'const __filename = fileURLToPath(import.meta.url);',
      "const __dirname = require('node:path').dirname(__filename);",
    ].join(' '),
  },
  loader: { '.ttf': 'base64' },
  plugins: [embeddedUnicodeTrie()],
};

/** Bundles unicode-properties' base64 trie instead of reading `data.trie` from disk at runtime. */
function embeddedUnicodeTrie(): Plugin {
  return {
    name: 'embedded-unicode-trie',
    setup(build) {
      build.onResolve({ filter: /^#binary-trie$/ }, (args) =>
        build.resolve('./binaryTrie.browser.js', {
          kind: args.kind,
          resolveDir: args.resolveDir,
        }),
      );
    },
  };
}
