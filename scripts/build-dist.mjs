#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

const PUBLIC_FILES = [
    'favicon.ico',
    'manifest.webmanifest',
    'robots.txt',
    'sitemap.xml',
    'llms.txt',
    'sw.js',
    'integrations/valuon-digital-receipts.zip',
];

const PUBLIC_DIRS = [
    'assets',
    'css',
    'js',
    'i18n',
    'de',
    'es',
    'et',
    'fr',
    'ru',
];

function shouldCopyEntry(srcPath) {
    const base = path.basename(srcPath);
    if (base === '.DS_Store' || base.startsWith('.')) return false;
    return true;
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// Copy all root *.html files
for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.html')) {
        fs.copyFileSync(path.join(ROOT, entry.name), path.join(DIST, entry.name));
    }
}

// Copy explicitly allowlisted static files
for (const rel of PUBLIC_FILES) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) {
        throw new Error(`Missing required public file: ${rel}`);
    }
    const dst = path.join(DIST, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
}

// Copy explicitly allowlisted public directories
for (const dir of PUBLIC_DIRS) {
    const src = path.join(ROOT, dir);
    if (!fs.existsSync(src)) {
        throw new Error(`Missing required public directory: ${dir}`);
    }
    fs.cpSync(src, path.join(DIST, dir), {
        recursive: true,
        filter: shouldCopyEntry,
    });
}

console.log(`Built public dist/ successfully.`);
