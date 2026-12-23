import { defineConfig, type Plugin } from 'vite';

/** One file: script and style move into index.html, so the whole game is a single HTML file. The script goes last: the loading picture is painted while it is still on its way. */
const single = (): Plugin => ({
  name: 'single-file', enforce: 'post', apply: 'build',
  generateBundle(_, bundle) {
    const page = bundle['index.html'];
    if (page?.type !== 'asset') throw new Error('single-file: no index.html');
    let html = String(page.source), code = '', style = '';
    for (const [name, f] of Object.entries(bundle)) {
      if (f === page) continue;
      if (f.type === 'chunk' && f.isEntry) code += f.code; else if (f.type === 'asset' && name.endsWith('.css')) style += String(f.source); else throw new Error(`single-file: what is ${name}?`);
      delete bundle[name];
    }
    html = html.replace(/\s*<script type="module"[^>]*src=[^>]*><\/script>/g, '').replace(/\s*<link rel="(stylesheet|modulepreload)"[^>]*>/g, '');
    const safe = code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
    page.source = html.replace('</head>', () => `<style>${style}</style>\n  </head>`).replace('</body>', () => `<script type="module">${safe}</script>\n  </body>`);
  },
});

export default defineConfig({
  base: './',
  plugins: [single()],
  server: { host: '127.0.0.1', port: 5190, strictPort: false },
  preview: { host: '127.0.0.1', port: 4190 },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
});
