import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export const ALLOWED_GATES = new Set([
  'coldstart',
  'flail-detector',
  'gate-manifest',
  'merge-forecast',
  'model-router',
  'parallax',
  'premortem',
  'rails-guard',
  'skill-rot',
  'spec-lint',
]);

export const PROMPT_ONLY_GATES = new Set(['coldstart', 'parallax', 'premortem']);

export const FORBIDDEN_FLAGS = new Set([
  '--append',
  '--attest-unsigned',
  '--authorize',
  '--fix',
  '--lint-command',
  '--llm',
  '--model',
  '--out',
  '--output',
  '--provider',
  '--providers',
  '--record',
  '--record-verdict',
  '--review-cmd',
  '--stamp',
  '--test-cmd',
  '--test-command',
  '--typecheck-command',
  '--unsafe-no-sandbox',
  '--write',
  '--yes',
]);

export function invalid(message) {
  const error = new Error(message);
  error.code = -32602;
  return error;
}

export function assertString(value, label, maxLength = 500) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw invalid(`${label} must be a non-empty string no longer than ${maxLength} characters`);
  }
  if (/[\0\r\n]/.test(value)) throw invalid(`${label} contains a control character`);
  return value;
}

function lstatIfPresent(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw invalid(`cannot safely inspect path: ${path}`);
  }
}

function resolvedThroughExistingAncestor(target, label) {
  let ancestor = target;
  while (lstatIfPresent(ancestor) === null) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  try {
    return resolve(realpathSync(ancestor), relative(ancestor, target));
  } catch {
    throw invalid(`${label} contains an unresolved symlink`);
  }
}

export function isEscapingRelative(rel) {
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel);
}

function assertContainedPath(root, target, label) {
  const canonicalRoot = realpathSync(root);
  const canonicalTarget = resolvedThroughExistingAncestor(target, label);
  const rel = relative(canonicalRoot, canonicalTarget);
  if (isEscapingRelative(rel)) {
    throw invalid(`${label} escapes the repository`);
  }
}

export function safeRelativePath(value, label) {
  const path = assertString(value, label);
  if (isAbsolute(path)) throw invalid(`${label} must be repository-relative`);
  const root = resolve(process.cwd());
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (isEscapingRelative(rel)) throw invalid(`${label} escapes the repository`);
  assertContainedPath(root, target, label);
  return path;
}

export function validateGateArgs(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) {
    throw invalid('args must be an array with at most 32 entries');
  }
  return value.map((arg, index) => {
    const checked = assertString(arg, `args[${index}]`);
    const flag = checked.split('=', 1)[0];
    if (FORBIDDEN_FLAGS.has(flag)) {
      throw invalid(`mutating flag is not allowed through adlc_gate: ${flag}`);
    }
    const candidate = checked.startsWith('--') && checked.includes('=')
      ? checked.slice(checked.indexOf('=') + 1)
      : checked;
    if (
      isAbsolute(candidate)
      || candidate === '..'
      || candidate.startsWith('../')
      || candidate.includes('/../')
      || candidate.endsWith('/..')
      || candidate.startsWith('..\\')
      || candidate.includes('\\..\\')
      || candidate.endsWith('\\..')
    ) throw invalid(`argument escapes the repository: args[${index}]`);
    const target = resolve(process.cwd(), candidate);
    assertContainedPath(process.cwd(), target, `args[${index}]`);
    return checked;
  });
}

export function validateGateInvocation(gate, args) {
  if (gate === 'gate-manifest' && !['show', 'verify'].includes(args[0])) {
    throw invalid('adlc_gate only permits gate-manifest show or verify');
  }
  if (PROMPT_ONLY_GATES.has(gate) && !args.includes('--prompt-only')) {
    throw invalid(`adlc_gate requires --prompt-only for ${gate}`);
  }
}

export function buildToolArgs(name, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('tool arguments must be an object');
  }
  let args;
  if (name === 'adlc_gate') {
    const gate = assertString(input.gate, 'gate', 128);
    if (!ALLOWED_GATES.has(gate)) throw invalid(`gate is not allowlisted: ${gate}`);
    const gateArgs = validateGateArgs(input.args);
    validateGateInvocation(gate, gateArgs);
    args = [gate, ...gateArgs];
  } else if (name === 'adlc_prosecute') {
    const evidence = safeRelativePath(input.input, 'input');
    const ticket = assertString(input.ticket, 'ticket', 128);
    const dir = safeRelativePath(input.dir ?? '.adlc', 'dir');
    args = ['prosecute', '--input', evidence, '--ticket', ticket, '--dir', dir, '--json'];
    if (input.revision !== undefined) {
      args.push('--revision', assertString(input.revision, 'revision', 256));
    }
  } else throw invalid(`unknown tool: ${name}`);
  return args;
}
