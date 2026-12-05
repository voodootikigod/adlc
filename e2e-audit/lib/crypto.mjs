// Synthetic Ed25519 / HMAC manifest forest builders using pure node:crypto.
// Zero reliance on real keys or .env.local. Matches @adlc/tickets exact wire format.

import { createHash, createHmac, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort((a, b) =>
    Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')),
  );
  const entries = keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`);
  return `{${entries.join(',')}}`;
}

export function generateSyntheticUlid(timeMs = Date.now()) {
  let t = BigInt(timeMs);
  let timePart = '';
  for (let i = 0; i < 10; i++) {
    timePart = CROCKFORD[Number(t & 31n)] + timePart;
    t >>= 5n;
  }
  const rand = randomBytes(16);
  let randPart = '';
  for (let i = 0; i < 16; i++) {
    randPart += CROCKFORD[rand[i] & 31];
  }
  return timePart + randPart;
}

export function generateSyntheticEd25519() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  const privateKeyEnv = `ed25519-priv:${privDer.toString('base64')}`;
  return {
    publicKey,
    privateKey,
    publicKeyPem: String(publicKeyPem),
    privateKeyEnv,
  };
}

export function generateSyntheticHmacKey() {
  return `synthetic-hmac-${randomBytes(16).toString('hex')}`;
}

export function signEd25519Entry(entry, privateKey) {
  const base = { ...entry, sigVersion: 2, sigAlg: 'ed25519' };
  delete base.sig;
  delete base.segment;
  const payload = canonicalJson(base);
  const sig = cryptoSign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex');
  return { ...base, sig };
}

export function signHmacEntry(entry, hmacSecret, { sigVersion = 2 } = {}) {
  const base = { ...entry };
  delete base.sig;
  delete base.segment;
  delete base.sigAlg;
  if (sigVersion === 2) {
    base.sigVersion = 2;
    const payload = canonicalJson(base);
    const sig = createHmac('sha256', hmacSecret).update(payload).digest('hex');
    return { ...base, sig };
  }
  delete base.sigVersion;
  const v1 = { seq: base.seq, gate: base.gate, ts: base.ts };
  if (base.ticket !== undefined) v1.ticket = base.ticket;
  if (base.data !== undefined) v1.data = base.data;
  v1.files = base.files;
  v1.prev = base.prev;
  const sig = createHmac('sha256', hmacSecret).update(JSON.stringify(v1)).digest('hex');
  return { ...base, sig };
}

/**
 * Build a synthetic manifest forest in `<repoDir>/.adlc/`:
 *  - Optional `.adlc/admin.pub`
 *  - `.adlc/manifest.jsonl` (root entries + cutover tail freezing root)
 *  - `.adlc/manifest.d/.store.json` (`auth: 'keyed'` or `'keyless'`)
 *  - Zero or more `.adlc/manifest.d/<slug>-<ULID>.jsonl` segments
 *
 * Returns { dir, hmacKey, ed25519, rootRawLines, rootAnchor, segments }.
 */
export function createSyntheticForest(repoDir, {
  auth = 'keyed',
  writeAdminPub = true,
  ed25519 = generateSyntheticEd25519(),
  hmacKey = generateSyntheticHmacKey(),
  rootEntries = null,
  rootMode = 'hmac', // 'hmac' | 'ed25519' | 'unsigned'
  includeCutover = true,
  segments = [], // [{ slug, branch, mode: 'ed25519'|'hmac'|'unsigned'|'bogus-hmac', entries: [{ gate, ticket?, data?, files?, ts? }], anchor?: ... }]
} = {}) {
  const dir = join(repoDir, '.adlc');
  const segDir = join(dir, 'manifest.d');
  mkdirSync(segDir, { recursive: true });

  if (writeAdminPub && ed25519) {
    writeFileSync(join(dir, 'admin.pub'), ed25519.publicKeyPem, 'utf8');
  }

  writeFileSync(
    join(segDir, '.store.json'),
    `${JSON.stringify({ format: 'adlc-manifest-segments', version: 1, auth })}\n`,
    'utf8',
  );

  const defaultRoot = rootEntries ?? [
    { gate: 'p0', ticket: 'T1', data: { ok: true }, files: {} },
  ];

  const signByMode = (entry, mode) => {
    if (mode === 'ed25519') return signEd25519Entry(entry, ed25519.privateKey);
    if (mode === 'hmac') return signHmacEntry(entry, hmacKey, { sigVersion: 2 });
    if (mode === 'bogus-hmac') {
      return { ...entry, sigVersion: 2, sig: 'deadbeef'.repeat(8) };
    }
    const copy = { ...entry };
    delete copy.sig;
    delete copy.sigAlg;
    return copy;
  };

  const rootRawLines = [];
  let prevRaw = null;
  let seq = 0;

  for (const spec of defaultRoot) {
    seq += 1;
    const rawEntry = {
      seq,
      gate: spec.gate,
      ts: spec.ts ?? `2026-06-01T00:00:${String(seq).padStart(2, '0')}.000Z`,
      ...(spec.ticket !== undefined ? { ticket: spec.ticket } : {}),
      ...(spec.data !== undefined ? { data: spec.data } : {}),
      files: spec.files ?? {},
      prev: prevRaw ? sha256Hex(prevRaw) : null,
    };
    const signed = signByMode(rawEntry, spec.mode ?? rootMode);
    const line = JSON.stringify(signed);
    rootRawLines.push(line);
    prevRaw = line;
  }

  if (includeCutover) {
    seq += 1;
    const preCutoverBytes = rootRawLines.length > 0 ? `${rootRawLines.join('\n')}\n` : '';
    const cutoverEntry = {
      seq,
      gate: 'manifest-cutover',
      ts: `2026-06-01T00:01:${String(seq).padStart(2, '0')}.000Z`,
      data: {
        reason: 'synthetic test cutover',
        rootLines: rootRawLines.length,
        rootSha256: sha256Hex(preCutoverBytes),
      },
      files: {},
      prev: prevRaw ? sha256Hex(prevRaw) : null,
    };
    const signedCutover = signByMode(cutoverEntry, rootMode);
    const cutoverLine = JSON.stringify(signedCutover);
    rootRawLines.push(cutoverLine);
    prevRaw = cutoverLine;
  }

  writeFileSync(join(dir, 'manifest.jsonl'), `${rootRawLines.join('\n')}\n`, 'utf8');

  const rootAnchor = {
    segment: 'root',
    seq: rootRawLines.length,
    lineHash: sha256Hex(rootRawLines[rootRawLines.length - 1]),
  };

  const writtenSegments = [];
  let ulidTime = Date.now() - 10_000;
  for (const segSpec of segments) {
    ulidTime += 10;
    const slug = segSpec.slug ?? 'main';
    const ulid = segSpec.ulid ?? generateSyntheticUlid(ulidTime);
    const filename = `${slug}-${ulid}.jsonl`;
    const segBranch = segSpec.branch ?? 'main';
    const segMode = segSpec.mode ?? 'ed25519';
    const anchor = segSpec.anchor !== undefined ? segSpec.anchor : rootAnchor;
    const segLines = [];
    let segPrev = null;
    let segSeq = 0;

    for (const item of segSpec.entries ?? []) {
      segSeq += 1;
      const e = {
        seq: segSeq,
        gate: item.gate,
        ts: item.ts ?? `2026-06-02T00:00:${String(segSeq).padStart(2, '0')}.000Z`,
        ...(item.ticket !== undefined ? { ticket: item.ticket } : {}),
        ...(item.data !== undefined ? { data: item.data } : {}),
        files: item.files ?? {},
        prev: segPrev ? sha256Hex(segPrev) : null,
        ...(segSeq === 1 ? { anchor, branch: segBranch } : {}),
      };
      const signed = signByMode(e, item.mode ?? segMode);
      const line = JSON.stringify(signed);
      segLines.push(line);
      segPrev = line;
    }

    const fullPath = join(segDir, filename);
    writeFileSync(fullPath, `${segLines.join('\n')}\n`, 'utf8');
    writtenSegments.push({
      name: filename,
      path: fullPath,
      ulid,
      branch: segBranch,
      rawLines: segLines,
      tailAnchor: segLines.length > 0
        ? { segment: filename, seq: segLines.length, lineHash: sha256Hex(segLines[segLines.length - 1]) }
        : null,
    });
  }

  return {
    dir,
    segDir,
    hmacKey,
    ed25519,
    rootRawLines,
    rootAnchor,
    segments: writtenSegments,
  };
}
