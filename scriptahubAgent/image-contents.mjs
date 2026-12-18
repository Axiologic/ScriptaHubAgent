import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// The agent image runs JavaScript skills and one PDF model set. Other model files, Python packages, npm or Debian packages that
// describe themselves as speech software, and known speech programs are unexpected. A program with an unknown name and no
// package record is not recognised; the admission rule refuses speech in any case.
const ROOTS = ['/opt', '/usr/local', '/home', '/srv'];
const MODELS = '/opt/scriptahub/runtime/skills/pdf2html/external/native/models';
const MODEL_FILE = /\.(?:onnx|safetensors|gguf|ggml|tflite|pt|pth|ckpt|flitevox)$/i;
const SPEECH_FILE = /^(?:flite|espeak(?:-ng)?|piper(?:-tts)?|festival|pico2wave|mimic3?|mbrola|voices.*\.bin|lib(?:flite|espeak|piper).*\.so.*)$/i;
const PYTHON = name => name === 'pyvenv.cfg' || name === 'site-packages' || /\.(?:dist|egg)-info$/.test(name);
const SPEECH_PACKAGE = /speech synth|synthes\w* speech|text[- ]to[- ]speech|\btts\b|espeak|\bflite\b|\bfestival\b/i;
// Debian's FFmpeg in the ploinky-node base image links this library. ScriptaHub runs no command that reaches it.
const BASE_IMAGE_PACKAGES = new Set(['libflite1']);

// An npm package that calls itself speech software.
function speechModule(file) {
  try {
    const { name = '', description = '', keywords = [] } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return SPEECH_PACKAGE.test([name, description, ...[keywords].flat()].join('\n'));
  } catch { return false; }
}

// Files and directories below the roots that belong to a speech engine or another unplanned runtime. A directory that cannot
// be read is reported too, so an incomplete check never passes.
export function unexpectedFiles(roots = ROOTS, models = MODELS) {
  const found = [];
  const visit = directory => {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
    catch (error) { if (error.code !== 'ENOENT') found.push(`${directory} (${error.code})`); return; }
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      if (file === models) continue;
      if (PYTHON(entry.name) || (!entry.isDirectory() && (MODEL_FILE.test(entry.name) || SPEECH_FILE.test(entry.name)))
        || (entry.name === 'package.json' && file.includes(`${path.sep}node_modules${path.sep}`) && speechModule(file))) found.push(file);
      else if (entry.isDirectory()) visit(file);
    }
  };
  for (const root of roots) visit(root);
  return found.sort();
}

// `listing` has one "name<TAB>summary" line per installed Debian package.
export function speechPackages(listing = execFileSync('dpkg-query', ['-W', '-f', '${Package}\t${binary:Summary}\n'], { encoding: 'utf8', maxBuffer: 1 << 24 })) {
  const lines = listing.split('\n').filter(Boolean);
  if (!lines.length) throw new Error('No installed packages were listed');
  return lines.filter(line => SPEECH_PACKAGE.test(line)).map(line => line.split('\t')[0]).filter(name => !BASE_IMAGE_PACKAGES.has(name)).sort();
}
