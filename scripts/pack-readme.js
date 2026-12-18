'use strict';
// Tukar README saat npm pack/publish: tarball dapat README.npm.md
// sebagai README.md, README GitHub di working tree dipulihkan
// sesudahnya (postpack). Kalau pack mati di tengah, backup tertinggal
// dan prepack berikutnya memulihkannya dulu sebelum menukar lagi,
// jadi README GitHub tidak pernah hilang diam-diam.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const README = path.join(ROOT, 'README.md');
const NPM_README = path.join(ROOT, 'README.npm.md');
const BACKUP = path.join(ROOT, '.readme-github-backup.md');

function restore() {
  if (!fs.existsSync(BACKUP)) return false;
  fs.copyFileSync(BACKUP, README);
  fs.unlinkSync(BACKUP);
  return true;
}

function swap() {
  restore(); // sisa pack yang mati di tengah: pulihkan dulu
  if (!fs.existsSync(NPM_README)) {
    console.error('✗ README.npm.md tidak ada, pack dibatalkan');
    process.exit(1);
  }
  fs.copyFileSync(README, BACKUP);
  try {
    fs.copyFileSync(NPM_README, README);
  } catch (e) {
    restore();
    throw e;
  }
}

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'swap') swap();
  else if (cmd === 'restore') restore();
  else {
    console.error('✗ Pakai: node scripts/pack-readme.js swap|restore');
    process.exit(1);
  }
}

module.exports = { swap, restore, README, NPM_README, BACKUP };
