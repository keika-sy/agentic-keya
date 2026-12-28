# Development

Way running test and konvensi project. Back to [README](../README.md).
Path kontribusi ringkasnya exists in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Test

```sh
npm test
npm run lint
npm run test:coverage   # opsional, Node modern saja (zero-deps)
```

Suite `node:test` default Node — without framework extra.
`test:coverage` use `--experimental-test-coverage` default
Node modern (unavailable in Node 13, not gate CI). Cakupannya
among others guard path & symlink, undo/revert + konflik, config, diff,
`@file`, hardening (abort, timeout, regex katastrofik, limit size file),
box & tree, wizard/menu provider, markdown, animasi writing, and
konsistensi dokumentasi (versi, key config, example command, claim
Node in `install.sh` kept terhadap code). Test use folder temp
and mock provider local; not menyentuh `~/.keya` asli and not
needs network.

Node 13 not has `node:test`, so suite that same run
via runner special that mengarahkan `node:test` to shim pengumpul
and running each file test in process child yourself:

```sh
/path/ke/node13/bin/node scripts/test-node13.js            # semua
/path/ke/node13/bin/node scripts/test-node13.js consistency  # filter nama file
```

CI running keduanya: suite modern in Node 18/20/22 and suite
full in Node 13 via runner that. Changes that only green in
Node modern not yet done.

`npm run lint` is lint light zero-dependencies
(`scripts/lint.js`): `node --check` for all file in `bin/`,
`lib/`, `scripts/`, `test/`, plus aturan sederhana that indeed
kept repo this (`'use strict';` in start file, newline final file,
without tab, without spasi menggantung, without pernyataan debug).
Not formatter — gaya code mengikuti file in sekitarnya.

## Node 13 support

Syarat Node ≥ 13 kept shim `lib/compat.js` (fetch,
AbortController, UUID, `rmSync` if default missing) and runner
test above. Kriteria when support this may ended (sunset)
written in [docs/roadmap.md](roadmap.md#node-13-sunset-criteria):
while still exists user real, shim still enough, and CI Node 13
green without exception. Menaikkan syarat Node is changes
breaking and must menyentuh `engines`, `install.sh`, README, and
CHANGELOG in rilis that same.

## Commit messages

History commit shown publik, so msgsnya mengikuti conventional
commits: `<type>: <deskripsi jelas>` or `<type>(<scope>): ...`
if scope membantu. Type used: `feat`, `fix`, `docs`,
`refactor`, `test`, `chore`, `perf`, `style`. Deskripsi Bahasa
Indonesia, spesifik names changes — not judul kasual, not
list feature dipisah point comma, without nomor version and count suite
(that its place changelog). Badan commit 2–5 kalimat reason/impact
if need, its length mengikuti large changes.

Examples:

```text
feat: dukungan Node.js 13 dengan shim fetch
feat(models): picker lintas provider
fix(trust): pemberitahuan awal diringkas satu lines
docs: README landing page dan dokumentasi terpisah
```

That dihindari: judul santai that not menjelaskan content
("Button back up kebanyakan"), patterns templated
"vX.Y.Z — list feature; suite N", kata sifat promosi, and frasa
generik that can ditempel to project what even.
