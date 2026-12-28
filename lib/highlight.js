'use strict';
const { str: strOrEmpty } = require('./compat');
// Syntax highlighting penuh (v0.20.0) — tokenizer tulis sendiri, zero deps.
// Aturan per bahasa dengan state lintas lines (komentar blok, template
// literal + interpolasi, triple-quote, heredoc, <script> di HTML, dst)
// supaya aman untuk streaming per lines (blok kode markdown) maupun blok
// utuh (diff/preview). Teks TIDAK pernah diubah: strip ANSI hasil selalu
// sama persis dengan teks asli (dijaga test round-trip).
//
// Bahasa tidak dikenal / tanpa label = polos apa adanya (keputusan sadar:
// menebak-nebak warna di teks asing lebih mengganggu daripada membantu).
// Baris > 2000 char = polos demi performa. NO_COLOR / TERM=dumb / pipa /
// KEYA_SYNTAX=0 ditangani pemanggil + opts.color/enabled di sini.

const MAX_LINE = 2000;

// --- Palet per tema: kelas token -> kode SGR ---
// mono = hanya gaya tebal/redup, tanpa warna sama sekali.
const PALETTES = {
  default: {
    keyword: '1;38;5;81', string: '38;5;114', number: '38;5;209',
    comment: '3;38;5;244', function: '38;5;117', type: '38;5;186',
    property: '38;5;147', operator: '38;5;245', builtin: '38;5;80',
    decorator: '38;5;211', tag: '1;38;5;81', selector: '38;5;186',
    key: '38;5;117', variable: '38;5;216', regex: '38;5;210',
  },
  mint: {
    keyword: '1;38;5;86', string: '38;5;159', number: '38;5;216',
    comment: '3;38;5;244', function: '38;5;123', type: '38;5;186',
    property: '38;5;114', operator: '38;5;245', builtin: '38;5;48',
    decorator: '38;5;211', tag: '1;38;5;86', selector: '38;5;186',
    key: '38;5;123', variable: '38;5;216', regex: '38;5;210',
  },
  ungu: {
    keyword: '1;38;5;141', string: '38;5;189', number: '38;5;216',
    comment: '3;38;5;244', function: '38;5;177', type: '38;5;186',
    property: '38;5;147', operator: '38;5;245', builtin: '38;5;135',
    decorator: '38;5;211', tag: '1;38;5;141', selector: '38;5;186',
    key: '38;5;177', variable: '38;5;216', regex: '38;5;210',
  },
  oranye: {
    keyword: '1;38;5;208', string: '38;5;222', number: '38;5;209',
    comment: '3;38;5;244', function: '38;5;214', type: '38;5;186',
    property: '38;5;216', operator: '38;5;245', builtin: '38;5;215',
    decorator: '38;5;211', tag: '1;38;5;208', selector: '38;5;186',
    key: '38;5;214', variable: '38;5;222', regex: '38;5;210',
  },
  'merah-muda': {
    keyword: '1;38;5;211', string: '38;5;225', number: '38;5;216',
    comment: '3;38;5;244', function: '38;5;218', type: '38;5;186',
    property: '38;5;217', operator: '38;5;245', builtin: '38;5;205',
    decorator: '38;5;141', tag: '1;38;5;211', selector: '38;5;186',
    key: '38;5;218', variable: '38;5;216', regex: '38;5;210',
  },
  matrix: {
    keyword: '1;38;5;46', string: '38;5;120', number: '38;5;154',
    comment: '3;38;5;34', function: '38;5;82', type: '38;5;157',
    property: '38;5;77', operator: '38;5;40', builtin: '38;5;49',
    decorator: '38;5;118', tag: '1;38;5;46', selector: '38;5;157',
    key: '38;5;82', variable: '38;5;193', regex: '38;5;120',
  },
  sunset: {
    keyword: '1;38;5;208', string: '38;5;220', number: '38;5;203',
    comment: '3;38;5;137', function: '38;5;214', type: '38;5;223',
    property: '38;5;217', operator: '38;5;173', builtin: '38;5;215',
    decorator: '38;5;204', tag: '1;38;5;208', selector: '38;5;223',
    key: '38;5;214', variable: '38;5;222', regex: '38;5;210',
  },
  mono: {
    keyword: '1', string: '', number: '', comment: '2', function: '',
    type: '1', property: '', operator: '2', builtin: '', decorator: '1',
    tag: '1', selector: '1', key: '1', variable: '', regex: '',
  },
};

// --- Nama bahasa: alias fence + ekstensi file ---
const ALIASES = {
  js: 'javascript', javascript: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', typescript: 'typescript', tsx: 'typescript',
  py: 'python', python: 'python', python3: 'python',
  sh: 'bash', shell: 'bash', bash: 'bash', zsh: 'bash',
  json: 'json', jsonc: 'json',
  html: 'html', htm: 'html', xml: 'html', svg: 'html',
  css: 'css', scss: 'css', less: 'css',
  go: 'go', golang: 'go',
  rs: 'rust', rust: 'rust',
  php: 'php',
  sql: 'sql', mysql: 'sql', postgres: 'sql', postgresql: 'sql', sqlite: 'sql',
  yaml: 'yaml', yml: 'yaml',
  toml: 'toml',
  md: 'markdown', markdown: 'markdown',
  c: 'c', h: 'c',
  cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  java: 'java',
  kt: 'kotlin', kotlin: 'kotlin', kts: 'kotlin',
};
const LANGUAGES = [...new Set(Object.values(ALIASES))];

function normalizeLang(name) {
  if (!name) return null;
  const key = String(name).trim().toLowerCase().replace(/^\./, '');
  return ALIASES[key] || null;
}
function langFromPath(p) {
  if (!p) return null;
  const base = String(p).split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  return normalizeLang(base.slice(dot + 1));
}
function syntaxEnvEnabled(env = process.env) { return env.KEYA_SYNTAX !== '0'; }

// --- Definisi bahasa keluarga kode ---
const set = (s) => new Set(s.split(' '));
const JS_KW = 'const let var function return if else for while do switch case break continue new delete typeof instanceof in of class extends super this import from export default async await yield try catch finally throw void null undefined true false static get set';
const SPECS = {
  javascript: {
    keywords: set(JS_KW), builtins: set('console Math JSON Object Array String Number Boolean Promise Symbol Error Map Set WeakMap WeakSet Reflect Proxy parseInt parseFloat isNaN encodeURIComponent decodeURIComponent setTimeout setInterval clearTimeout clearInterval fetch require module process Buffer globalThis'),
    lineComment: ['//'], blockComment: [['/*', '*/']], template: true, regex: true, jsx: true,
  },
  typescript: {
    keywords: set(JS_KW + ' interface type enum namespace declare abstract readonly private public protected implements keyof infer is as satisfies never unknown any string number boolean object symbol bigint'),
    builtins: set('console Math JSON Object Array String Number Boolean Promise Symbol Error Map Set Record Partial Required Readonly Pick Omit Exclude Extract parseInt parseFloat setTimeout setInterval fetch require process Buffer'),
    lineComment: ['//'], blockComment: [['/*', '*/']], template: true, regex: true, jsx: true,
  },
  python: {
    keywords: set('def return if elif else for while break continue class import from as pass raise try except finally with lambda yield async await global nonlocal assert del in is not and or None True False match case'),
    builtins: set('print len range str int float bool list dict set tuple type isinstance enumerate zip map filter open super object Exception ValueError TypeError KeyError IndexError RuntimeError self cls'),
    lineComment: ['#'], triple: true, decorator: true,
  },
  bash: {
    keywords: set('if then else elif fi for while until do done case esac function select in time coproc'),
    builtins: set('echo printf cd pwd ls cat grep sed awk curl wget git npm npx node python3 pip mkdir rmdir rm cp mv touch chmod chown ln tar unzip zip ssh scp rsync systemctl journalctl docker kubectl export local declare typeset readonly source test read shift set unset return exit eval exec trap kill wait jobs fg bg history alias unalias type hash umask getopts'),
    lineComment: ['#'], shell: true,
  },
  go: {
    keywords: set('func return if else for range switch case default break continue goto fallthrough var const type struct interface map chan go defer select package import'),
    builtins: set('make len cap append panic recover print println new delete copy close complex real imag'),
    types: set('string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 bool bytes rune error any'),
    lineComment: ['//'], blockComment: [['/*', '*/']], rawBacktick: true,
  },
  rust: {
    keywords: set('fn let mut return if else for while loop match break continue struct enum impl trait pub use mod crate self Self super where async await move ref type const static unsafe extern dyn box in as'),
    builtins: set('println print eprintln eprint format vec panic assert assert_eq assert_ne todo unimplemented unreachable dbg'),
    types: set('String Vec Option Result Box HashMap HashSet i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str Some None Ok Err'),
    lineComment: ['//'], blockComment: [['/*', '*/']], rust: true,
  },
  php: {
    keywords: set('function return if else elseif foreach while do switch case break continue class interface trait extends implements public private protected static const new try catch finally throw use namespace as echo print global var abstract final readonly enum match fn yield instanceof clone'),
    builtins: set('array count strlen strpos substr explode implode json_encode json_decode isset empty unset die exit require include require_once include_once sprintf printf var_dump print_r in_array array_map array_filter preg_match preg_replace str_replace trim strtolower strtoupper'),
    lineComment: ['//', '#'], blockComment: [['/*', '*/']], php: true,
  },
  c: {
    keywords: set('int char void float double long short unsigned signed const static struct union enum typedef return if else for while do switch case break continue sizeof extern volatile inline restrict goto'),
    builtins: set('printf fprintf sprintf snprintf malloc calloc realloc free memcpy memset strlen strcpy strcmp fopen fclose fread fwrite exit NULL true false bool size_t FILE'),
    lineComment: ['//'], blockComment: [['/*', '*/']], preproc: true,
  },
  cpp: {
    keywords: set('int char void float double long short unsigned signed const constexpr static struct union enum class namespace template typename typedef using return if else for while do switch case break continue sizeof extern virtual override final public private protected friend inline volatile noexcept nullptr this new delete try catch throw auto'),
    builtins: set('printf malloc free memcpy strlen std cout cin endl string vector map unordered_map set pair shared_ptr unique_ptr make_shared make_unique move forward NULL true false bool size_t'),
    lineComment: ['//'], blockComment: [['/*', '*/']], preproc: true,
  },
  java: {
    keywords: set('class interface enum extends implements public private protected static final abstract void int long short bytes char float double boolean return if else for while do switch case break continue new this super try catch finally throw throws import package instanceof var record sealed permits synchronized volatile transient native'),
    builtins: set('String System Math Object Integer Long Double Boolean StringBuilder List Map Set ArrayList HashMap Optional Stream null true false'),
    lineComment: ['//'], blockComment: [['/*', '*/']], decorator: true, textBlock: true,
  },
  kotlin: {
    keywords: set('fun val var return if else when for while do break continue class interface object companion data sealed enum open abstract final override private protected public internal import package as is in try catch finally throw this super null true false lateinit by lazy suspend inline reified out vararg init constructor get set'),
    builtins: set('println print listOf mapOf setOf mutableListOf mutableMapOf arrayOf String Int Long Double Float Boolean Char Bytes Short Any Unit Nothing Pair Triple Result runCatching let apply also run with'),
    lineComment: ['//'], blockComment: [['/*', '*/']], decorator: true, textBlock: true,
  },
  sql: {
    keywords: set('select from where insert into values update set delete create table drop alter index primary key foreign references not null default join left right inner outer full on group by order having limit offset union all distinct as and or in is like between exists case when then else end begin commit rollback transaction view trigger procedure function return declare if elsif loop while'),
    builtins: set('count sum avg min max coalesce now current_timestamp lower upper length substring trim cast extract row_number rank'),
    lineComment: ['--'], blockComment: [['/*', '*/']], sql: true, ci: true,
  },
};

// --- Tokenizer ---
// Token: { text, cls } cls null = polos. State lintas lines disimpan di
// objek state (stack mode: komentar blok / template / triple / heredoc /
// tag JSX / script HTML / kedalaman kurung CSS).
function createState(lang) {
  return { lang, stack: [], prevWord: null, prevSig: null, cssDepth: 0, heredoc: null };
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*/;
const NUMBER_RE = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z][a-zA-Z0-9]*)?/;

// Pindai string satu lines mulai di i (line[i] = quote). Return indeks
// sesudah penutup, atau akhir lines bila tidak tertutup.
function scanQuoted(line, i, q, escape = true, doubleEscape = false) {
  let j = i + q.length;
  while (j < line.length) {
    if (escape && line[j] === '\\') { j += 2; continue; }
    if (line.startsWith(q, j)) {
      if (doubleEscape && line[j + q.length] === q) { j += q.length * 2; continue; }
      return j + q.length;
    }
    j++;
  }
  return line.length;
}

function classifyIdent(word, spec, state, rest) {
  const w = spec.ci ? word.toLowerCase() : word;
  if (spec.keywords && spec.keywords.has(w)) return 'keyword';
  if (spec.types && spec.types.has(word)) return 'type';
  if (spec.builtins && (spec.builtins.has(word) || spec.builtins.has(w))) return 'builtin';
  const prev = state.prevWord;
  if (prev === 'class' || prev === 'interface' || prev === 'struct' || prev === 'enum' || prev === 'trait' || prev === 'type' || prev === 'namespace' || prev === 'record') return 'type';
  if (prev === 'function' || prev === 'def' || prev === 'func' || prev === 'fn' || prev === 'fun') return 'function';
  if (/^\s*\(/.test(rest)) return 'function';
  if (state.prevSig === '.') return 'property';
  if (/^[A-Z][A-Z0-9_]+$/.test(word) && word.length > 1) return 'type';
  if (/^[A-Z]/.test(word)) return 'type';
  if (/^\s*:(?!:)/.test(rest) && (spec.template || spec.keywords === SPECS.javascript.keywords || spec === SPECS.typescript)) return 'property';
  return null;
}

// Scanner keluarga kode (JS/TS/Python/Bash/Go/Rust/PHP/C/C++/Java/Kotlin/SQL).
function tokenizeCode(line, spec, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let i = 0;
  const top = () => state.stack[state.stack.length - 1];

  // Heredoc bash: lines isi sampai delimiter sendirian.
  if (state.heredoc) {
    if (line.trim() === state.heredoc) { state.heredoc = null; push(line, 'string'); }
    else push(line, 'string');
    return toks;
  }

  while (i < line.length) {
    const t = top();
    // Mode lintas lines: komentar blok / triple / raw / template.
    if (t && (t.type === 'block' || t.type === 'triple' || t.type === 'raw')) {
      const end = line.indexOf(t.end, i);
      if (end < 0) { push(line.slice(i), t.cls); i = line.length; }
      else {
        push(line.slice(i, end + t.end.length), t.cls);
        i = end + t.end.length;
        state.stack.pop();
        state.prevSig = 'x'; state.prevWord = null;
      }
      continue;
    }
    if (t && t.type === 'template') {
      // Isi template sampai backtick penutup atau ${ interpolasi.
      let j = i;
      while (j < line.length) {
        if (line[j] === '\\') { j += 2; continue; }
        if (line[j] === '`' || (line[j] === '$' && line[j + 1] === '{')) break;
        j++;
      }
      if (j > i) { push(line.slice(i, j), 'string'); i = j; continue; }
      if (line[i] === '`') { push('`', 'string'); i++; state.stack.pop(); state.prevSig = 'x'; continue; }
      push('${', 'operator'); i += 2;
      state.stack.push({ type: 'interp', depth: 1 });
      state.prevSig = '('; state.prevWord = null;
      continue;
    }

    const rest = line.slice(i);
    let m;
    // Spasi.
    if ((m = rest.match(/^\s+/))) { push(m[0]); i += m[0].length; continue; }
    // Komentar lines.
    let hitComment = false;
    for (const lc of spec.lineComment || []) {
      if (rest.startsWith(lc)) {
        // SQL: "--" hanya komentar bila diikuti spasi/akhir (a--b bukan).
        if (lc === '--' && rest[2] && !/\s/.test(rest[2])) continue;
        // Bash/Python: # menempel kata (a#b) bukan komentar; sesudah
        // spasi / tanda baca adalah komentar.
        if (lc === '#' && i > 0 && /[\w$]/.test(line[i - 1])) continue;
        push(rest, 'comment'); i = line.length; hitComment = true; break;
      }
    }
    if (hitComment) break;
    // Komentar blok.
    let hitBlock = false;
    for (const [open, close] of spec.blockComment || []) {
      if (rest.startsWith(open)) {
        const end = line.indexOf(close, i + open.length);
        if (end < 0) { push(rest, 'comment'); state.stack.push({ type: 'block', end: close, cls: 'comment' }); i = line.length; }
        else { push(line.slice(i, end + close.length), 'comment'); i = end + close.length; state.prevSig = 'x'; }
        hitBlock = true; break;
      }
    }
    if (hitBlock) continue;
    // Preprocessor C/C++: #include <...> / #define …
    if (spec.preproc && line[i] === '#' && /^\s*$/.test(line.slice(0, i))) {
      if ((m = rest.match(/^#\s*(?:include|import)\s*(<[^>]*>|"[^"]*")/))) {
        push(m[0].slice(0, m[0].length - m[1].length), 'decorator');
        push(m[1], 'string'); i += m[0].length;
      } else if ((m = rest.match(/^#\s*\w+/))) { push(m[0], 'decorator'); i += m[0].length; }
      else { push('#', 'decorator'); i++; }
      state.prevSig = 'x'; continue;
    }
    // Atribut Rust #[...] (selines; lintas lines ditahan sebagai block).
    if (spec.rust && rest.startsWith('#[')) {
      let depth = 0, j = i + 1;
      for (; j < line.length; j++) {
        if (line[j] === '[') depth++;
        else if (line[j] === ']' && --depth === 0) { j++; break; }
      }
      push(line.slice(i, j), 'decorator'); i = j; state.prevSig = 'x'; continue;
    }
    // Dekorator / anotasi @nama (Python/Java/Kotlin/TS).
    if ((spec.decorator || spec.template) && line[i] === '@' && (m = rest.match(/^@[A-Za-z_$][\w$.]*/))) {
      push(m[0], 'decorator'); i += m[0].length; state.prevSig = 'x'; state.prevWord = null; continue;
    }
    // Tag PHP <?php / ?>
    if (spec.php && (rest.startsWith('<?php') || rest.startsWith('?>') || rest.startsWith('<?='))) {
      const tag = rest.startsWith('<?php') ? '<?php' : rest.slice(0, rest.startsWith('<?=') ? 3 : 2);
      push(tag, 'tag'); i += tag.length; state.prevSig = 'x'; continue;
    }
    // Variabel shell/PHP $VAR, ${VAR}, $(...), $1, $@ …
    if ((spec.shell || spec.php) && line[i] === '$') {
      if ((m = rest.match(/^\$\{[^}]*\}/)) || (m = rest.match(/^\$[A-Za-z_][A-Za-z0-9_]*/)) || (m = rest.match(/^\$[0-9@#?$!*_-]/))) {
        push(m[0], 'variable'); i += m[0].length; state.prevSig = 'x'; state.prevWord = null; continue;
      }
      if (rest.startsWith('$(')) { push('$(', 'operator'); i += 2; state.prevSig = '('; continue; }
    }
    // Heredoc bash <<EOF / <<-EOF / <<'EOF'
    if (spec.shell && (m = rest.match(/^<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/))) {
      push(m[0], 'string'); i += m[0].length; state.heredoc = m[2]; state.prevSig = 'x'; continue;
    }
    // String berprefix Python f"…" r'…' b"…" fr"""…"""
    if (spec.triple && (m = rest.match(/^[rbfRBF]{1,2}("""|'''|"|')/))) {
      const q = m[1];
      if (q.length === 3) {
        const end = line.indexOf(q, i + m[0].length);
        if (end < 0) { push(rest, 'string'); state.stack.push({ type: 'triple', end: q, cls: 'string' }); i = line.length; }
        else { push(line.slice(i, end + 3), 'string'); i = end + 3; }
      } else {
        const end = scanQuoted(line, i + m[0].length - 1, q, !/[rR]/.test(m[0]));
        push(line.slice(i, end), 'string'); i = end;
      }
      state.prevSig = 'x'; state.prevWord = null; continue;
    }
    // Triple-quote polos Python / text block Java-Kotlin """.
    if ((spec.triple || spec.textBlock) && (rest.startsWith('"""') || (spec.triple && rest.startsWith("'''")))) {
      const q = rest.slice(0, 3);
      const end = line.indexOf(q, i + 3);
      if (end < 0) { push(rest, 'string'); state.stack.push({ type: 'triple', end: q, cls: 'string' }); i = line.length; }
      else { push(line.slice(i, end + 3), 'string'); i = end + 3; }
      state.prevSig = 'x'; state.prevWord = null; continue;
    }
    // Raw string Rust r"…" r#"…"# dan Go backtick mentah.
    if (spec.rust && (m = rest.match(/^r(#+)"/))) {
      const end = '"' + m[1];
      const idx = line.indexOf(end, i + m[0].length);
      if (idx < 0) { push(rest, 'string'); state.stack.push({ type: 'raw', end, cls: 'string' }); i = line.length; }
      else { push(line.slice(i, idx + end.length), 'string'); i = idx + end.length; }
      state.prevSig = 'x'; continue;
    }
    if (spec.rawBacktick && line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      if (end < 0) { push(rest, 'string'); state.stack.push({ type: 'raw', end: '`', cls: 'string' }); i = line.length; }
      else { push(line.slice(i, end + 1), 'string'); i = end + 1; }
      state.prevSig = 'x'; continue;
    }
    // Template literal JS.
    if (spec.template && line[i] === '`') {
      push('`', 'string'); i++;
      state.stack.push({ type: 'template' });
      continue;
    }
    // String biasa "…" '…' (SQL: '' escape ganda; Bash: '…' tanpa escape).
    if (line[i] === '"' || line[i] === "'") {
      const q = line[i];
      // Lifetime Rust 'a / 'static (bukan char 'a').
      if (spec.rust && q === "'" && (m = rest.match(/^'[A-Za-z_][A-Za-z0-9_]*(?!')/))) {
        push(m[0], 'variable'); i += m[0].length; state.prevSig = 'x'; continue;
      }
      const escape = !(spec.shell && q === "'");
      const end = scanQuoted(line, i, q, escape, !!spec.sql && q === "'");
      push(line.slice(i, end), 'string'); i = end;
      state.prevSig = 'x'; state.prevWord = null; continue;
    }
    // Regex literal JS: /…/flags bila token sebelumnya mengizinkan
    // (bukan sesudah nilai: identifier/angka/string/")"/"]").
    if (spec.regex && line[i] === '/' && !(state.prevSig && /[\w$)\]}]/.test(state.prevSig))) {
      let j = i + 1, inClass = false, ok = false;
      while (j < line.length) {
        const ch = line[j];
        if (ch === '\\') { j += 2; continue; }
        if (ch === '[') inClass = true;
        else if (ch === ']') inClass = false;
        else if (ch === '/' && !inClass) { ok = true; j++; break; }
        else if (ch === '\n') break;
        j++;
      }
      if (ok) {
        const flags = line.slice(j).match(/^[a-z]*/)[0];
        push(line.slice(i, j + flags.length), 'regex');
        i = j + flags.length; state.prevSig = 'x'; state.prevWord = null; continue;
      }
    }
    // JSX: <Tag …> / </Tag> saat posisi ekspresi.
    if (spec.jsx && line[i] === '<' && (m = rest.match(/^<\/?[A-Za-z][\w.-]*/)) &&
        (!state.prevSig || /[(,=:[!&|?{};>]/.test(state.prevSig) || state.prevWord === 'return')) {
      push(m[0], 'tag'); i += m[0].length;
      state.stack.push({ type: 'tag' });
      state.prevSig = 'x'; state.prevWord = null; continue;
    }
    if (t && t.type === 'tag') {
      if (rest.startsWith('/>') || line[i] === '>') {
        const s = rest.startsWith('/>') ? '/>' : '>';
        push(s, 'tag'); i += s.length; state.stack.pop(); state.prevSig = 'x'; continue;
      }
      if ((m = rest.match(/^[A-Za-z_$][\w$-]*/))) {
        push(m[0], /^\s*=/.test(line.slice(i + m[0].length)) ? 'property' : null);
        i += m[0].length; state.prevSig = 'x'; continue;
      }
    }
    // Angka.
    if (/[0-9]/.test(line[i]) || (line[i] === '.' && /[0-9]/.test(line[i + 1] || ''))) {
      m = rest.match(NUMBER_RE);
      if (m && m[0]) { push(m[0], 'number'); i += m[0].length; state.prevSig = 'x'; state.prevWord = null; continue; }
    }
    // Identifier.
    if ((m = rest.match(IDENT_RE))) {
      const word = m[0];
      let cls = classifyIdent(word, spec, state, line.slice(i + word.length));
      // Makro Rust nama! / perintah bash di posisi perintah.
      if (spec.rust && line[i + word.length] === '!' && line[i + word.length + 1] !== '=') cls = 'decorator';
      if (spec.shell && !cls && (!state.prevSig || /[;|&({]/.test(state.prevSig))) cls = 'function';
      if (spec.shell && line[i + word.length] === '(' && /^\s*\)\s*\{/.test(line.slice(i + word.length + 1))) cls = 'function';
      push(word, cls);
      i += word.length;
      state.prevWord = spec.ci ? word.toLowerCase() : word;
      // Sesudah keyword ekspresi, /…/ adalah regex literal, bukan bagi.
      state.prevSig = cls === 'keyword' && /^(?:return|typeof|case|in|of|instanceof|new|delete|void|yield|await|else|do)$/.test(word) ? '(' : 'x';
      continue;
    }
    // Flag bash --panjang / -x di posisi argumen.
    if (spec.shell && (m = rest.match(/^--?[A-Za-z][\w-]*/)) && state.prevSig && /[x[(]/.test(state.prevSig)) {
      push(m[0], 'property'); i += m[0].length; continue;
    }
    // Kurung kurawal: lacak kedalaman interpolasi template.
    if (line[i] === '{' || line[i] === '}') {
      const interp = [...state.stack].reverse().find(s => s.type === 'interp');
      if (interp) {
        if (line[i] === '{') interp.depth++;
        else if (--interp.depth === 0) {
          state.stack.splice(state.stack.lastIndexOf(interp), 1);
          push('}', 'operator'); i++; state.prevSig = '('; continue;
        }
      }
      push(line[i], 'operator'); i++; state.prevSig = line[i - 1]; state.prevWord = null; continue;
    }
    // Operator / tanda baca: run simbol jadi satu token redup.
    if ((m = rest.match(/^(?:=>|->|::|\.\.\.|===|!==|==|!=|<=|>=|&&|\|\||\+\+|--|\+=|-=|\*=|\/=|%=|\?\?|\?\.|[+\-*\/%=<>&|!?:;,.()[\]])/))) {
      push(m[0], 'operator'); i += m[0].length;
      state.prevSig = m[0] === '.' || m[0] === '?.' ? '.' : m[0][m[0].length - 1];
      if (m[0] !== '.') state.prevWord = null;
      continue;
    }
    // Karakter lain apa adanya.
    push(line[i]); state.prevSig = line[i]; i++;
  }
  return toks;
}

// --- Scanner khusus format data / markup ---
function tokenizeJson(line, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    let m;
    if ((m = rest.match(/^\s+/))) { push(m[0]); i += m[0].length; continue; }
    if (rest.startsWith('//')) { push(rest, 'comment'); break; }
    if (rest.startsWith('/*')) {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) { push(rest, 'comment'); state.stack.push({ type: 'block', end: '*/', cls: 'comment' }); break; }
      push(line.slice(i, end + 2), 'comment'); i = end + 2; continue;
    }
    const t = state.stack[state.stack.length - 1];
    if (t && t.type === 'block') {
      const end = line.indexOf(t.end, i);
      if (end < 0) { push(rest, 'comment'); break; }
      push(line.slice(i, end + 2), 'comment'); i = end + 2; state.stack.pop(); continue;
    }
    if (line[i] === '"') {
      const end = scanQuoted(line, i, '"');
      const isKey = /^\s*:/.test(line.slice(end));
      push(line.slice(i, end), isKey ? 'key' : 'string'); i = end; continue;
    }
    if ((m = rest.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/))) { push(m[0], 'number'); i += m[0].length; continue; }
    if ((m = rest.match(/^(?:true|false|null)\b/))) { push(m[0], 'builtin'); i += m[0].length; continue; }
    push(line[i], 'operator'); i++;
  }
  return toks;
}

function tokenizeHtml(line, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const t = state.stack[state.stack.length - 1];
    if (t && t.type === 'block') { // komentar <!-- -->
      const end = line.indexOf(t.end, i);
      if (end < 0) { push(rest, 'comment'); break; }
      push(line.slice(i, end + t.end.length), 'comment'); i = end + t.end.length; state.stack.pop(); continue;
    }
    if (t && t.type === 'embed') { // isi <script>/<style>
      const close = '</' + t.tag;
      const idx = rest.toLowerCase().indexOf(close);
      const seg = idx < 0 ? rest : rest.slice(0, idx);
      if (seg) toks.push(...tokenizeLine(seg, t.lang, t.sub));
      i += seg.length;
      if (idx < 0) break;
      state.stack.pop();
      continue;
    }
    let m;
    if (rest.startsWith('<!--')) {
      const end = line.indexOf('-->', i + 4);
      if (end < 0) { push(rest, 'comment'); state.stack.push({ type: 'block', end: '-->', cls: 'comment' }); break; }
      push(line.slice(i, end + 3), 'comment'); i = end + 3; continue;
    }
    if ((m = rest.match(/^<!DOCTYPE[^>]*>?/i))) { push(m[0], 'decorator'); i += m[0].length; continue; }
    if ((m = rest.match(/^<\/?[A-Za-z][\w:-]*/))) {
      const tagName = m[0].replace(/^<\/?/, '').toLowerCase();
      const closing = m[0].startsWith('</');
      push(m[0], 'tag'); i += m[0].length;
      // Atribut sampai > (string di dalamnya tetap string).
      let selfClose = false;
      while (i < line.length && line[i] !== '>') {
        const r2 = line.slice(i);
        let mm;
        if ((mm = r2.match(/^\s+/))) { push(mm[0]); i += mm[0].length; continue; }
        if (r2.startsWith('/>')) { selfClose = true; break; }
        if ((mm = r2.match(/^[A-Za-z_:][\w:.-]*/))) { push(mm[0], 'property'); i += mm[0].length; continue; }
        if (line[i] === '"' || line[i] === "'") {
          const end = scanQuoted(line, i, line[i]);
          push(line.slice(i, end), 'string'); i = end; continue;
        }
        push(line[i], 'operator'); i++;
      }
      if (selfClose) { push('/>', 'tag'); i += 2; }
      else if (line[i] === '>') { push('>', 'tag'); i++; }
      if (!closing && !selfClose && (tagName === 'script' || tagName === 'style')) {
        const lang = tagName === 'script' ? 'javascript' : 'css';
        state.stack.push({ type: 'embed', tag: tagName, lang, sub: createState(lang) });
      }
      continue;
    }
    // Teks biasa sampai tag berikutnya; entitas &…; sebagai builtin.
    const next = rest.indexOf('<', 1);
    const seg = next < 0 ? rest : rest.slice(0, next);
    const parts = seg.split(/(&[A-Za-z#][A-Za-z0-9#]*;)/g);
    for (const p of parts) push(p, /^&/.test(p) ? 'builtin' : null);
    i += seg.length;
  }
  return toks;
}

function tokenizeCss(line, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const t = state.stack[state.stack.length - 1];
    if (t && t.type === 'block') {
      const end = line.indexOf(t.end, i);
      if (end < 0) { push(rest, 'comment'); break; }
      push(line.slice(i, end + 2), 'comment'); i = end + 2; state.stack.pop(); continue;
    }
    let m;
    if ((m = rest.match(/^\s+/))) { push(m[0]); i += m[0].length; continue; }
    if (rest.startsWith('/*')) {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) { push(rest, 'comment'); state.stack.push({ type: 'block', end: '*/', cls: 'comment' }); break; }
      push(line.slice(i, end + 2), 'comment'); i = end + 2; continue;
    }
    if (line[i] === '"' || line[i] === "'") {
      const end = scanQuoted(line, i, line[i]);
      push(line.slice(i, end), 'string'); i = end; continue;
    }
    if ((m = rest.match(/^@[\w-]+/))) { push(m[0], 'decorator'); i += m[0].length; continue; }
    if ((m = rest.match(/^--[\w-]+/))) { push(m[0], 'property'); i += m[0].length; continue; }
    if ((m = rest.match(/^#[0-9a-fA-F]{3,8}\b/)) && state.cssDepth > 0) { push(m[0], 'number'); i += m[0].length; continue; }
    if (line[i] === '{') { state.cssDepth++; push('{', 'operator'); i++; continue; }
    if (line[i] === '}') { state.cssDepth = Math.max(0, state.cssDepth - 1); push('}', 'operator'); i++; continue; }
    if (state.cssDepth === 0) {
      // Wilayah selector sampai { — .class #id :pseudo ::pseudo [attr] elemen.
      if ((m = rest.match(/^[.#][\w-]+/)) || (m = rest.match(/^::?[\w-]+(?:\([^)]*\))?/)) || (m = rest.match(/^\[[^\]]*\]/)) || (m = rest.match(/^[A-Za-z][\w-]*/)) || (m = rest.match(/^\*/))) {
        push(m[0], 'selector'); i += m[0].length; continue;
      }
      push(line[i], 'operator'); i++; continue;
    }
    // Di dalam blok: properti sebelum :, nilai sesudahnya.
    if ((m = rest.match(/^-?[A-Za-z][\w-]*/))) {
      const after = line.slice(i + m[0].length);
      if (/^\s*:/.test(after)) push(m[0], 'property');
      else if (/^\s*\(/.test(after)) push(m[0], 'function');
      else if (/^(?:inherit|initial|unset|none|auto|normal|bold|italic|flex|grid|block|inline|absolute|relative|fixed|sticky|hidden|visible|center|left|right|solid|dashed|pointer|transparent|currentColor)$/.test(m[0])) push(m[0], 'builtin');
      else push(m[0]);
      i += m[0].length; continue;
    }
    if ((m = rest.match(/^-?(?:\d+\.?\d*|\.\d+)(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch|ex|cm|mm|in|pt|pc)?\b/))) {
      push(m[0], 'number'); i += m[0].length; continue;
    }
    if ((m = rest.match(/^!important\b/))) { push(m[0], 'keyword'); i += m[0].length; continue; }
    push(line[i], 'operator'); i++;
  }
  return toks;
}

function tokenizeYaml(line, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let rest = line;
  // Komentar # (didahului spasi / awal lines, di luar string sederhana).
  let comment = '';
  const cm = rest.match(/(^|\s)#.*$/);
  if (cm && !/["']/.test(rest.slice(0, cm.index))) { comment = cm[0].slice(cm[1].length); rest = rest.slice(0, cm.index + cm[1].length); }
  let m;
  if ((m = rest.match(/^(\s*)(-\s+)?/)) && (m[1] || m[2])) {
    if (m[1]) push(m[1]);
    if (m[2]) push(m[2], 'operator');
    rest = rest.slice(m[0].length);
  }
  if ((m = rest.match(/^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_][\w.-]*)(\s*:)(\s|$)/))) {
    push(m[1], 'key'); push(m[2], 'operator');
    if (m[3]) push(m[3]);
    rest = rest.slice(m[0].length);
  }
  // Nilai.
  while (rest) {
    if ((m = rest.match(/^\s+/))) { push(m[0]); rest = rest.slice(m[0].length); continue; }
    if (rest[0] === '"' || rest[0] === "'") {
      const end = scanQuoted(rest, 0, rest[0], rest[0] === '"');
      push(rest.slice(0, end), 'string'); rest = rest.slice(end); continue;
    }
    if ((m = rest.match(/^[&*][\w-]+/))) { push(m[0], 'decorator'); rest = rest.slice(m[0].length); continue; }
    if ((m = rest.match(/^(?:true|false|null|yes|no|on|off|~)\b/i))) { push(m[0], 'builtin'); rest = rest.slice(m[0].length); continue; }
    if ((m = rest.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/))) { push(m[0], 'number'); rest = rest.slice(m[0].length); continue; }
    if ('[]{},|>'.includes(rest[0])) { push(rest[0], 'operator'); rest = rest.slice(1); continue; }
    m = rest.match(/^[^\s\[\]{},]+/);
    push(m[0], 'string'); rest = rest.slice(m[0].length);
  }
  if (comment) push(comment, 'comment');
  return toks;
}

function tokenizeToml(line, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  const t = state.stack[state.stack.length - 1];
  if (t && t.type === 'triple') {
    const end = line.indexOf(t.end);
    if (end < 0) { push(line, 'string'); return toks; }
    push(line.slice(0, end + 3), 'string'); state.stack.pop();
    toks.push(...tokenizeToml(line.slice(end + 3), state));
    return toks;
  }
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    let m;
    if ((m = rest.match(/^\s+/))) { push(m[0]); i += m[0].length; continue; }
    if (rest[0] === '#') { push(rest, 'comment'); break; }
    if (rest.startsWith('"""') || rest.startsWith("'''")) {
      const q = rest.slice(0, 3);
      const end = line.indexOf(q, i + 3);
      if (end < 0) { push(rest, 'string'); state.stack.push({ type: 'triple', end: q, cls: 'string' }); break; }
      push(line.slice(i, end + 3), 'string'); i = end + 3; continue;
    }
    if ((m = rest.match(/^\[\[?[^\]]*\]\]?/)) && /^\s*$/.test(line.slice(0, i))) {
      push(m[0], 'selector'); i += m[0].length; continue;
    }
    if ((m = rest.match(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?=\s*=)/))) {
      push(m[0], 'key'); i += m[0].length; continue;
    }
    if (line[i] === '"' || line[i] === "'") {
      const end = scanQuoted(line, i, line[i], line[i] === '"');
      push(line.slice(i, end), 'string'); i = end; continue;
    }
    if ((m = rest.match(/^(?:true|false)\b/))) { push(m[0], 'builtin'); i += m[0].length; continue; }
    if ((m = rest.match(/^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?/))) { push(m[0], 'number'); i += m[0].length; continue; }
    if ((m = rest.match(/^[+-]?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|inf|nan)/))) {
      push(m[0], 'number'); i += m[0].length; continue;
    }
    push(line[i], 'operator'); i++;
  }
  return toks;
}

function tokenizeMarkdown(line, state) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let m;
  if ((m = line.match(/^(#{1,6})(\s+)(.*)$/))) {
    push(m[1], 'keyword'); push(m[2]); push(m[3], 'type');
    return toks;
  }
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { push(line, 'operator'); return toks; }
  if ((m = line.match(/^(\s*)(>|[-*+]|\d+[.)])(\s+)(.*)$/))) {
    if (m[1]) push(m[1]);
    push(m[2], 'keyword'); push(m[3]);
    toks.push(...tokenizeMarkdownInline(m[4]));
    return toks;
  }
  return tokenizeMarkdownInline(line);
}
function tokenizeMarkdownInline(s) {
  const toks = [];
  const push = (text, cls) => { if (text) toks.push({ text, cls: cls || null }); };
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    let m;
    if ((m = rest.match(/^`[^`]+`/))) { push(m[0], 'string'); i += m[0].length; continue; }
    if ((m = rest.match(/^\*\*[^*]+\*\*/)) || (m = rest.match(/^__[^_]+__/))) { push(m[0], 'type'); i += m[0].length; continue; }
    if ((m = rest.match(/^\*[^*]+\*/)) || (m = rest.match(/^~~[^~]+~~/))) { push(m[0], 'builtin'); i += m[0].length; continue; }
    if ((m = rest.match(/^(!?\[[^\]]*\])(\([^)]*\))/))) { push(m[1], 'function'); push(m[2], 'string'); i += m[0].length; continue; }
    if ((m = rest.match(/^https?:\/\/\S+/))) { push(m[0], 'string'); i += m[0].length; continue; }
    m = rest.match(/^[^`*_~[!h]+/) || rest.match(/^./);
    push(m[0]); i += m[0].length;
  }
  return toks;
}

const CUSTOM = { json: tokenizeJson, html: tokenizeHtml, css: tokenizeCss, yaml: tokenizeYaml, toml: tokenizeToml, markdown: tokenizeMarkdown };

function tokenizeLine(line, lang, state) {
  const canonical = normalizeLang(lang);
  const text = strOrEmpty(line);
  if (!canonical || text.length > MAX_LINE) return text ? [{ text, cls: null }] : [];
  const st = state || createState(canonical);
  if (CUSTOM[canonical]) return CUSTOM[canonical](text, st);
  return tokenizeCode(text, SPECS[canonical], st);
}

// --- Render token -> ANSI ---
function renderTokens(toks, opts = {}) {
  const palette = PALETTES[opts.theme] || PALETTES.default;
  const bg = opts.bg || null;
  let out = '';
  let lastCls; let open = false;
  const close = () => { if (open) { out += '\x1b[0m'; open = false; lastCls = undefined; } };
  for (const tok of toks) {
    const code = tok.cls ? palette[tok.cls] : '';
    const full = [code, bg].filter(Boolean).join(';');
    if (!full) { close(); out += tok.text; continue; }
    if (!open || lastCls !== full) {
      close();
      out += `\x1b[${full}m`;
      open = true; lastCls = full;
    }
    out += tok.text;
  }
  close();
  return out;
}

// Highlighter stateful untuk streaming per lines.
// opts: { theme, color (default true), enabled (default: env KEYA_SYNTAX),
//         bg (kode latar SGR opsional untuk semua token) }
function createHighlighter(lang, opts = {}) {
  const canonical = normalizeLang(lang);
  const enabled = opts.enabled != null ? !!opts.enabled : syntaxEnvEnabled();
  const color = opts.color != null ? !!opts.color : true;
  const active = enabled && color && !!canonical;
  const state = createState(canonical);
  return {
    lang: canonical,
    active,
    line(text, bgOverride) {
      const s = strOrEmpty(text);
      if (!active) return s;
      const bg = bgOverride !== undefined ? bgOverride : opts.bg;
      if (s.length > MAX_LINE) return bg ? `\x1b[${bg}m${s}\x1b[0m` : s;
      return renderTokens(tokenizeLine(s, canonical, state), { ...opts, bg });
    },
    reset() { state.stack.length = 0; state.prevWord = null; state.prevSig = null; state.cssDepth = 0; state.heredoc = null; },
  };
}

function highlightLine(text, lang, opts = {}) {
  return createHighlighter(lang, opts).line(text);
}
function highlightBlock(text, lang, opts = {}) {
  const hl = createHighlighter(lang, opts);
  return strOrEmpty(text).split('\n').map(l => hl.line(l)).join('\n');
}

module.exports = {
  PALETTES, LANGUAGES, MAX_LINE,
  normalizeLang, langFromPath, syntaxEnvEnabled,
  createState, tokenizeLine, renderTokens,
  createHighlighter, highlightLine, highlightBlock,
};
