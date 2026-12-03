// Runs the whole site on your machine without the Vercel CLI: the static pages
// and the API on one port, with the same URL rewrites as vercel.json.
//   set -a; . ./.env.local; set +a; npm run dev          → http://localhost:3000
// With PLATFORM_DOMAIN=localhost, a store opens at http://<slug>.localhost:3000
// (browsers resolve *.localhost); with STORE_URL_MODE=path it opens at /s/<slug>.
const path = require('path');
const express = require('express');
const app = require('../api/index.js');

const root = path.join(__dirname, '..');
const dev = express();
const page = (file) => (req, res) => res.sendFile(path.join(root, file));
dev.use(['/scripts', '/node_modules', '/api/_lib', '/supabase', '/.git'], (req, res) => res.status(404).end()); // source, not site
dev.get('/admin', page('admin.html'));
dev.get('/platform', page('platform.html'));
dev.get('/setup', page('setup.html'));
dev.get('/products/:slug', page('product.html'));
dev.use(express.static(root, { index: 'index.html', extensions: ['html'], dotfiles: 'ignore',
  setHeaders: (res) => res.set('Cache-Control', 'no-store') }));
dev.use(app); // /api/* and /s/*

const port = Number(process.env.PORT) || 3000;
dev.listen(port, () => console.log(`YouSellUp dev server: http://localhost:${port}`));
