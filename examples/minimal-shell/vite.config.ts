import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Connect, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_DIR = path.resolve(__dirname, '..');

function serveExamples(): Connect.NextHandleFunction {
  return (req, res, next) => {
    const urlPath = (req.url ?? '').split('?')[0] ?? '';
    if (!urlPath.startsWith('/examples/')) return next();
    const file = path.resolve(EXAMPLES_DIR, urlPath.slice('/examples/'.length));
    if (
      !file.startsWith(EXAMPLES_DIR + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    ) {
      return next();
    }
    res.setHeader(
      'Content-Type',
      file.endsWith('.json') ? 'application/json' : 'text/javascript; charset=utf-8',
    );
    fs.createReadStream(file).pipe(res);
  };
}

function localExamplesPlugin(): Plugin {
  return {
    name: 'serve-oaks-examples',
    configureServer(server) {
      server.middlewares.use(serveExamples());
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveExamples());
    },
  };
}

export default defineConfig({
  plugins: [localExamplesPlugin()],
  server: { port: 3001 },
  preview: { port: 3001 },
});
