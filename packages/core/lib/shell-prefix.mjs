// Command-wrapper prefix unwrapping (`env`, `sudo`, `command`, `builtin`, `nohup`, `nice`, `time`).
// Internal helper module: imported by shell-sed.mjs / shell.mjs and bundled automatically.

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function baseVerb(word) {
  if (!word) return '';
  const idx = word.lastIndexOf('/');
  return idx === -1 ? word : word.slice(idx + 1);
}

/**
 * Strip leading grouping tokens, env assignments, and command wrappers
 * (`env`, `command`, `builtin`, `nohup`, `nice`, `time`, `sudo`).
 */
export function unwrapCommandPrefix(words) {
  const envAssignments = [];
  let changesCwd = false;
  let opaque = false;
  let idx = 0;

  while (idx < words.length && (words[idx] === '(' || words[idx] === '{' || words[idx] === '!')) {
    idx += 1;
  }

  while (idx < words.length) {
    const tok = words[idx];
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      envAssignments.push(tok.slice(0, tok.indexOf('=')));
      idx += 1;
      continue;
    }
    const v = baseVerb(tok);
    if (v === 'env') {
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (arg === '-') { idx += 1; continue; }
        if (ENV_ASSIGNMENT_RE.test(arg)) {
          envAssignments.push(arg.slice(0, arg.indexOf('=')));
          idx += 1;
          continue;
        }
        if (!arg.startsWith('-')) break;
        if (arg.startsWith('--')) {
          const eqIdx = arg.indexOf('=');
          const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
          const hasEq = eqIdx !== -1;
          if (opt.length >= 3 && '--chdir'.startsWith(opt)) {
            changesCwd = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && '--split-string'.startsWith(opt)) {
            opaque = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && '--unset'.startsWith(opt)) {
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && !hasEq && ('--ignore-environment'.startsWith(opt) || '--null'.startsWith(opt))) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 'i' || ch === '0') continue;
          if (ch === 'C') {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === 'S') {
            opaque = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === 'u') {
            consumedNext = j === arg.length - 1;
            break;
          }
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === 'command' || v === 'builtin' || v === 'time' || v === 'nohup') {
      idx += 1;
      while (idx < words.length && (words[idx] === '-p' || words[idx] === '--')) {
        const stop = words[idx] === '--';
        idx += 1;
        if (stop) break;
      }
      continue;
    }
    if (v === 'nice') {
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        idx += words[idx] === '-n' ? 2 : 1;
      }
      continue;
    }
    if (v === 'sudo') {
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (arg.startsWith('--')) {
          const eqIdx = arg.indexOf('=');
          const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
          const hasEq = eqIdx !== -1;
          if ((opt.length >= 4 && '--chdir'.startsWith(opt)) || (opt.length >= 5 && '--chroot'.startsWith(opt))) {
            changesCwd = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt === '--user' || opt === '--group' || opt === '--host' || opt === '--prompt' || opt === '--close-from' || opt === '--command-timeout') {
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (!hasEq && (opt === '--non-interactive' || opt === '--preserve-env' || opt === '--stdin' || opt === '--background')) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 'D' || ch === 'R') {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === 'u' || ch === 'g' || ch === 'h' || ch === 'p' || ch === 'C' || ch === 'T') {
            consumedNext = j === arg.length - 1;
            break;
          }
          if ('nESbHPiskKA'.includes(ch)) continue;
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    break;
  }

  const rawVerb = words[idx] ?? '';
  return { rawVerb, verb: baseVerb(rawVerb), args: words.slice(idx + 1), envAssignments, changesCwd, opaque };
}
