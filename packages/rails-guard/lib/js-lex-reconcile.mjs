// js-lex-reconcile.mjs — Layer-1 O(N) post-lex reconciler inside rails-guard
// closing ECMAScript `\r`/`\u2028`/`\u2029` line-comment breaks and
// expression-position `}`-preceded division `/` without editing @adlc/core.

import {
  ASI_STMT_END_SIGS,
  BLOCK_KEYWORDS,
  CTRL_PAREN_KEYWORDS,
  NON_ASI_END_KEYWORDS,
  REGEX_PRECEDING_KEYWORDS,
  RET_TYPE_CONT_WORDS,
  blankPreservingNewlines,
  createSpanCollector,
  hasReconcilableSpan,
  isDigitCode,
  isIdentPart,
  isIdentStart,
  isLineTermCode,
  isWsAt,
  scanBlockComment,
  scanIdentEnd,
  scanLineCommentEnd,
  scanNumberEnd,
  scanRegexEnd,
  scanStringLiteral,
  scanTemplatePiece,
  scanUnicodeEscapeEnd,
} from './js-lex-helpers.mjs';

function rescanReconciledJs(src, isTs) {
  const len = src.length;
  const { pushSpan, flushCode, markCode, finish } = createSpanCollector(src);

  let canStartRegex = true;
  let lastSig = '';
  let afterDot = false;
  let sawNewline = false;
  let lastWord = '';
  let stmtStart = true;
  let idAtStmtStart = false;
  let exportDecl = false;
  let exportDefault = false;
  let asyncWasStmt = false;
  let pendingFn = '';
  let fnAngleDepth = 0;
  let afterFnParen = '';
  let inFnRetType = false;
  let retExpectingType = false;

  const delimStack = [];
  const ternaryStack = [0];
  const casePending = [false];
  const pendingArrow = [0];
  const reclaimCount = [0];
  const parenStack = [];
  const classStack = [];
  const regexCache = { lineEnd: -1, failedOut: null, failedIn: null };

  const pushFrame = (d) => {
    delimStack.push(d);
    ternaryStack.push(0);
    casePending.push(false);
    pendingArrow.push(0);
    reclaimCount.push(0);
  };
  const popFrame = () => {
    if (ternaryStack.length > 1) {
      ternaryStack.pop();
      casePending.pop();
      pendingArrow.pop();
      reclaimCount.pop();
    }
    return delimStack.length > 0 ? delimStack.pop() : 'stmt';
  };

  const inStmtCtx = () => delimStack.length === 0 || delimStack[delimStack.length - 1] === 'stmt';
  const isStmtPosNow = () => inStmtCtx() && (
    stmtStart || exportDecl || exportDefault
    || (sawNewline && (ASI_STMT_END_SIGS.has(lastSig)
      || (lastSig === 'id' && !NON_ASI_END_KEYWORDS.has(lastWord))))
  );

  const setState = (regex, sig, opts = null) => {
    canStartRegex = regex;
    lastSig = sig;
    afterDot = opts?.dot ?? false;
    sawNewline = false;
    lastWord = opts?.word ?? '';
    stmtStart = opts?.stmtStart ?? false;
    idAtStmtStart = opts?.idAtStmtStart ?? false;
    if (!opts?.keepExport) { exportDecl = false; exportDefault = false; }
    if (!opts?.keepPendingFn) { pendingFn = ''; fnAngleDepth = 0; }
    if (!opts?.keepAfterFn) { afterFnParen = ''; inFnRetType = false; retExpectingType = false; }
  };

  const scanTemplateChunk = (startIdx, openedWithBacktick) => {
    const piece = scanTemplatePiece(src, startIdx, openedWithBacktick, len);
    if (piece.kind === 'end') {
      pushSpan('template', startIdx, piece.end, piece.codeText);
      setState(false, '`');
      return piece.end;
    }
    if (piece.kind === 'interp') {
      if (piece.tmplEnd > startIdx) pushSpan('template', startIdx, piece.tmplEnd, piece.codeText);
      pushSpan('code', piece.tmplEnd, piece.end, '${');
      pushFrame('tmpl');
      setState(true, '{');
      return piece.end;
    }
    pushSpan('template', startIdx, len, piece.codeText);
    return len;
  };

  let i = 0;
  if (len >= 2 && src[0] === '#' && src[1] === '!') {
    const end = scanLineCommentEnd(src, 0, len);
    pushSpan('line-comment', 0, end, blankPreservingNewlines(src.slice(0, end)));
    i = end;
  }

  while (i < len) {
    const ch = src[i];
    const code = src.charCodeAt(i);
    const next = src[i + 1] ?? '';

    if (isWsAt(src, i)) {
      markCode(i);
      if (isLineTermCode(code)) sawNewline = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      flushCode(i);
      const end = scanLineCommentEnd(src, i, len);
      pushSpan('line-comment', i, end, blankPreservingNewlines(src.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      flushCode(i);
      const blk = scanBlockComment(src, i, len);
      if (blk.hasLineTerm) sawNewline = true;
      pushSpan('block-comment', i, blk.end, blankPreservingNewlines(src.slice(i, blk.end)));
      i = blk.end;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      flushCode(i);
      const str = scanStringLiteral(src, i, len);
      pushSpan('string', i, str.end, str.codeText);
      const keepRet = inFnRetType;
      if (keepRet) retExpectingType = false;
      setState(false, ch, { keepAfterFn: keepRet, keepPendingFn: fnAngleDepth > 0 });
      i = str.end;
      continue;
    }
    if (ch === '`') { flushCode(i); i = scanTemplateChunk(i, true); continue; }
    if (ch === '/') {
      const isJsxClose = lastSig === '<' && (next === '>' || /^[A-Za-z_$][\w$.:-]*\s*>/.test(src.slice(i + 1, i + 64)));
      if (canStartRegex && !isJsxClose && !(next === '>' && lastSig === '}')) {
        const re = scanRegexEnd(src, i, regexCache);
        if (re !== null) {
          flushCode(i);
          pushSpan('regex', i, re.end, '/' + ' '.repeat(re.bodyEnd - (i + 1)) + src.slice(re.bodyEnd, re.end));
          setState(false, '/');
          i = re.end;
          continue;
        }
      }
      markCode(i);
      setState(true, '/');
      i += 1;
      continue;
    }
    if (ch === '#' && i + 1 < len && isIdentStart(src, i + 1)) {
      markCode(i);
      let j = i + 2;
      while (j < len && isIdentPart(src, j)) j += 1;
      setState(false, 'id');
      i = j;
      continue;
    }
    if (isIdentStart(src, i) || (code === 92 && scanUnicodeEscapeEnd(src, i, len) > 0)) {
      markCode(i);
      const j = scanIdentEnd(src, i, len);
      const word = src.slice(i, j);
      const prevDot = afterDot;
      const prevWord = lastWord;
      const prevNewline = sawNewline;
      const isRegexKw = !prevDot && REGEX_PRECEDING_KEYWORDS.has(word);
      const nextWord = prevDot ? '' : (word === 'await' && prevWord === 'for' ? 'for' : word);

      if (!prevDot && word === 'export' && isStmtPosNow()) {
        setState(false, 'id', { word: nextWord, keepExport: true });
        exportDecl = true;
      } else if (!prevDot && word === 'default' && exportDecl) {
        setState(true, 'id', { word: nextWord, keepExport: true });
        exportDecl = false;
        exportDefault = true;
      } else if (!prevDot && word === 'async') {
        asyncWasStmt = isStmtPosNow();
        setState(false, 'id', { word: nextWord, idAtStmtStart: asyncWasStmt });
      } else if (!prevDot && word === 'function') {
        const fnKind = ((!prevNewline && prevWord === 'async') ? asyncWasStmt : isStmtPosNow()) ? 'stmt' : 'expr';
        setState(false, 'id', { word: nextWord, keepPendingFn: true });
        pendingFn = fnKind;
      } else if (!prevDot && word === 'class') {
        classStack.push({ kind: isStmtPosNow() ? 'stmt' : 'expr', depth: delimStack.length, angleDepth: 0 });
        setState(false, 'id', { word: nextWord });
      } else {
        if (!prevDot && (word === 'case' || word === 'default') && inStmtCtx()) {
          casePending[casePending.length - 1] = true;
        }
        const keepRet = inFnRetType;
        if (keepRet) retExpectingType = RET_TYPE_CONT_WORDS.has(word);
        setState(isRegexKw, 'id', {
          word: nextWord,
          stmtStart: !prevDot && (word === 'else' || word === 'do') && inStmtCtx(),
          idAtStmtStart: !prevDot && !isRegexKw && isStmtPosNow(),
          keepPendingFn: pendingFn !== '',
          keepAfterFn: keepRet,
        });
      }
      i = j;
      continue;
    }
    if (isDigitCode(code) || (ch === '.' && i + 1 < len && isDigitCode(src.charCodeAt(i + 1)))) {
      markCode(i);
      const j = scanNumberEnd(src, i, len);
      setState(false, 'num', { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i = j;
      continue;
    }

    markCode(i);
    if (ch === '{') {
      let kind;
      if (inFnRetType && retExpectingType) kind = 'ret-type';
      else if (afterFnParen !== '') kind = afterFnParen;
      else if (classStack.length > 0 && classStack[classStack.length - 1].depth === delimStack.length
        && classStack[classStack.length - 1].angleDepth === 0) kind = classStack.pop().kind;
      else if (lastSig === '=>' || lastSig === ')') kind = 'stmt';
      else if (!afterDot && BLOCK_KEYWORDS.has(lastWord)) kind = 'stmt';
      else if (!exportDefault && isStmtPosNow()) kind = 'stmt';
      else kind = 'expr';
      pushFrame(kind);
      setState(true, '{', { stmtStart: kind === 'stmt', keepAfterFn: kind === 'ret-type', keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === '}') {
      while (classStack.length > 0 && classStack[classStack.length - 1].depth >= delimStack.length) classStack.pop();
      const popped = popFrame();
      if (popped === 'tmpl') { flushCode(i + 1); i = scanTemplateChunk(i + 1, false); continue; }
      if (popped === 'ret-type') { retExpectingType = false; setState(false, '}', { keepAfterFn: true }); i += 1; continue; }
      const isStmt = popped === 'stmt';
      setState(isStmt, '}', { stmtStart: isStmt, keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === '(' || ch === '[') {
      if (ch === '(') {
        let pk = '';
        if (pendingFn !== '' && fnAngleDepth === 0) pk = pendingFn === 'stmt' ? 'fn-stmt' : 'fn-expr';
        else if (lastWord === 'for') pk = 'for';
        else if (CTRL_PAREN_KEYWORDS.has(lastWord)) pk = 'ctrl';
        parenStack.push(pk);
      }
      pushFrame(ch);
      setState(true, ch, { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === ')' || ch === ']') {
      while (classStack.length > 0 && classStack[classStack.length - 1].depth >= delimStack.length) classStack.pop();
      popFrame();
      const closedKind = ch === ')' ? (parenStack.pop() ?? '') : '';
      const keepRet = inFnRetType;
      if (keepRet) retExpectingType = false;
      const isCtrl = closedKind === 'for' || closedKind === 'ctrl';
      setState(isCtrl, ch, {
        stmtStart: isCtrl,
        keepAfterFn: keepRet || closedKind === 'fn-stmt' || closedKind === 'fn-expr',
        keepPendingFn: fnAngleDepth > 0,
      });
      if (closedKind === 'fn-stmt') afterFnParen = 'stmt';
      else if (closedKind === 'fn-expr') afterFnParen = 'expr';
      i += 1;
      continue;
    }
    if (ch === '=' && next === '>') {
      if (isTs) {
        const top = pendingArrow.length - 1;
        if (pendingArrow[top] > 0) { pendingArrow[top] -= 1; reclaimCount[top] += 1; }
      }
      if (inFnRetType) retExpectingType = true;
      setState(true, '=>', { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i += 2;
      continue;
    }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      afterDot = false; sawNewline = false; lastWord = ''; lastSig = ch + next; idAtStmtStart = false;
      i += 2;
      continue;
    }
    if (ch === '!' && next === '=') { setState(true, '='); i += 2; continue; }
    if (ch === '!') { setState(canStartRegex || sawNewline, '!'); i += 1; continue; }
    if (ch === '.' && next === '.' && src[i + 2] === '.') { setState(true, '...'); i += 3; continue; }
    if (ch === '?' && next === '.' && !isDigitCode(src.charCodeAt(i + 2) || 0)) { setState(false, '.', { dot: true }); i += 2; continue; }
    if (ch === '?' && next === '?') { setState(true, '??'); i += 2; continue; }
    if (ch === '?') {
      ternaryStack[ternaryStack.length - 1] += 1;
      if (inFnRetType) retExpectingType = true;
      setState(true, '?', { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === ':') {
      if (isTs && afterFnParen !== '' && !inFnRetType && lastSig === ')') {
        inFnRetType = true;
        retExpectingType = true;
        setState(true, ':', { keepAfterFn: true });
      } else {
        const top = ternaryStack.length - 1;
        const isArrowCand = isTs && lastSig === ')' && !afterDot;
        let isTern = false;
        if (ternaryStack[top] > 0) {
          ternaryStack[top] -= 1;
          isTern = true;
          if (isArrowCand) pendingArrow[top] += 1;
        } else if (isTs && reclaimCount[top] > 0) {
          reclaimCount[top] -= 1;
          isTern = true;
          if (isArrowCand) pendingArrow[top] += 1;
        }
        const isCaseOrLabel = !isTern && inStmtCtx() && (idAtStmtStart || casePending[top]);
        if (isCaseOrLabel) casePending[top] = false;
        if (inFnRetType) retExpectingType = true;
        setState(true, ':', { stmtStart: isCaseOrLabel, keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      }
      i += 1;
      continue;
    }
    if (ch === ';') {
      while (classStack.length > 0 && classStack[classStack.length - 1].depth === delimStack.length) classStack.pop();
      const top = ternaryStack.length - 1;
      ternaryStack[top] = 0; casePending[top] = false; pendingArrow[top] = 0; reclaimCount[top] = 0;
      setState(true, ';', { stmtStart: inStmtCtx() });
      i += 1;
      continue;
    }
    if (ch === '.') { setState(false, '.', { dot: true, keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 }); i += 1; continue; }
    if (ch === '#') { setState(false, '#', { dot: true }); i += 1; continue; }
    if (ch === '*' && pendingFn !== '' && fnAngleDepth === 0) { setState(true, '*', { keepPendingFn: true }); i += 1; continue; }
    if (isTs && ch === '<' && pendingFn !== '') { fnAngleDepth += 1; setState(true, '<', { keepPendingFn: true }); i += 1; continue; }
    if (isTs && ch === '>' && fnAngleDepth > 0) { fnAngleDepth -= 1; setState(true, '>', { keepPendingFn: true }); i += 1; continue; }
    if (isTs && ch === '<' && !inFnRetType && classStack.length > 0 && classStack[classStack.length - 1].depth === delimStack.length) {
      classStack[classStack.length - 1].angleDepth += 1;
    } else if (isTs && ch === '>' && classStack.length > 0 && classStack[classStack.length - 1].depth === delimStack.length
      && classStack[classStack.length - 1].angleDepth > 0) {
      classStack[classStack.length - 1].angleDepth -= 1;
    }
    if (inFnRetType && (ch === '|' || ch === '&' || ch === '<' || ch === ',')) retExpectingType = true;
    setState(true, ch, { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
    i += 1;
  }

  return finish();
}

/**
 * Reconcile `@adlc/core`'s `scanJsLexemes(src)` output strictly inside
 * `@adlc/rails-guard`. Zero-cost fast path returns `lexed` unmodified whenever
 * no `\r`/`\u2028`/`\u2029`-broken line comment or `}`-preceded regex exists.
 */
export function reconcileLexedJs(src, lexed, isTs = true) {
  if (typeof src !== 'string' || !hasReconcilableSpan(src, lexed)) return lexed;
  return rescanReconciledJs(src, isTs);
}
