import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkFidelityContract, parseFidelityContract } from '../src/fidelity.ts';
const stages = ['Blockframe', 'LoFi', 'MidFi', 'HiFi'];
const contract = { id: 'FID-003', version: 3, stages, enforceOnWrite: true, screens: {
  Sample: { sameFrame: true, ordered: ['summary', 'action'], requirements: [
    { id: 'summary', scope: 'main', anchors: Object.fromEntries(stages.map(s => [s, ['Overview']])) },
    { id: 'action', scope: 'main', kind: 'button', anchors: Object.fromEntries(stages.map(s => [s, ['Continue']])) },
  ] },
} };
function fixture(): Map<string, string> {
  const boards: Record<string, object> = {};
  const files = new Map([['fidelity-contract.json', JSON.stringify(contract)]]);
  for (const stage of stages) {
    const file = 'Sample-' + stage + '.dc.html';
    boards[file] = { w: 800, h: 600 };
    files.set(file, '<main><h1>Overview</h1><button>Continue</button></main><script type="text/x-dc" data-props=\'{"$preview":{"width":800,"height":600}}\'></script>');
  }
  files.set('canvas.json', JSON.stringify({ boards }));
  return files;
}
test('no contract means no added findings', () => assert.deepEqual(checkFidelityContract(new Map()), []));
test('valid four-stage contract passes; missing button fails', () => {
  const files = fixture();
  assert.deepEqual(checkFidelityContract(files), []);
  files.set('Sample-MidFi.dc.html', files.get('Sample-MidFi.dc.html')!.replace('<button>Continue</button>', '<span>Continue</span>'));
  assert.ok(checkFidelityContract(files).some(f => f.file === 'Sample-MidFi.dc.html' && f.message.includes('action')));
});
test('scripts and comments are not evidence', () => {
  const files = fixture();
  files.set('Sample-MidFi.dc.html', files.get('Sample-MidFi.dc.html')!.replace('<h1>Overview</h1>', '<!-- Overview --><script>Overview</script>'));
  assert.ok(checkFidelityContract(files).some(f => f.message.includes('summary')));
});
test('reject traversal and non-allowlisted regex control kinds', () => {
  const bad = { ...contract, screens: { '../x': contract.screens.Sample } };
  assert.throws(() => parseFidelityContract(JSON.stringify(bad)));
  const badKind = structuredClone(contract);
  badKind.screens.Sample.requirements[1]!.kind = '.*';
  assert.throws(() => parseFidelityContract(JSON.stringify(badKind)));
});

const LIMIT = 1024 * 1024;
const encoder = new TextEncoder();
const utf8Len = (s: string): number => encoder.encode(s).byteLength;
function paddedCanvas(boards: Record<string, object>, targetUtf8Bytes: number): string {
  const prefix = JSON.stringify({ boards }).slice(0, -1) + ',"pad":"';
  const suffix = '"}';
  const rem = targetUtf8Bytes - utf8Len(prefix + suffix);
  assert.ok(rem >= 0);
  return prefix + '中'.repeat(Math.floor(rem / 3)) + 'a'.repeat(rem % 3) + suffix;
}
function paddedBoard(base: string, targetUtf8Bytes: number): string {
  const prefix = base + '<!--';
  const suffix = '-->';
  const rem = targetUtf8Bytes - utf8Len(prefix + suffix);
  assert.ok(rem >= 0);
  return prefix + '中'.repeat(Math.floor(rem / 3)) + 'a'.repeat(rem % 3) + suffix;
}

test('accepts canvas.json of exact 1 MiB UTF-8 bytes with multibyte characters', () => {
  const files = fixture();
  const boards = (JSON.parse(files.get('canvas.json')!) as { boards: Record<string, object> }).boards;
  const exactCanvas = paddedCanvas(boards, LIMIT);
  assert.equal(utf8Len(exactCanvas), LIMIT);
  assert.ok(exactCanvas.length < LIMIT);
  files.set('canvas.json', exactCanvas);
  assert.deepEqual(checkFidelityContract(files), []);
});

test('rejects multibyte canvas.json over 1 MiB UTF-8 bytes before JSON.parse', () => {
  const files = fixture();
  const prefix = '{';
  const rem = LIMIT + 1 - utf8Len(prefix);
  const oversizedCanvas = prefix + '中'.repeat(Math.floor(rem / 3)) + 'a'.repeat(rem % 3);
  assert.equal(utf8Len(oversizedCanvas), LIMIT + 1);
  assert.ok(oversizedCanvas.length < LIMIT);
  files.set('canvas.json', oversizedCanvas);

  const originalParse = JSON.parse;
  const parsedInputs: string[] = [];
  JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
    parsedInputs.push(text);
    return originalParse(text, reviver);
  }) as typeof JSON.parse;
  let findings;
  try {
    findings = checkFidelityContract(files);
  } finally {
    JSON.parse = originalParse;
  }

  assert.deepEqual(findings, [{
    file: 'canvas.json',
    level: 'error',
    message: 'FID-003: Fidelity input exceeds bounded size limits.',
  }]);
  assert.ok(!parsedInputs.includes(oversizedCanvas));
});

test('counts canvas.json UTF-8 bytes toward the 16 MiB aggregate cap', () => {
  const names = ['S1', 'S2', 'S3', 'S4'];
  const screens = Object.fromEntries(names.map(name => [name, {
    requirements: [{ id: 'title', scope: 'main', anchors: Object.fromEntries(stages.map(s => [s, ['Title']])) }],
  }]));
  const bigContract = JSON.stringify({ id: 'FID-003', version: 3, stages, enforceOnWrite: true, screens });
  const boardBase = '<main>Title</main><script data-props=\'{"$preview":{"width":800,"height":600}}\'></script>';
  const board = paddedBoard(boardBase, 1_000_000);
  assert.equal(utf8Len(board), 1_000_000);
  const files = new Map<string, string>([['fidelity-contract.json', bigContract]]);
  const boards: Record<string, object> = {};
  for (const name of names) {
    for (const stage of stages) {
      const file = name + '-' + stage + '.dc.html';
      boards[file] = { w: 800, h: 600 };
      files.set(file, board);
    }
  }
  const smallCanvas = JSON.stringify({ boards });
  files.set('canvas.json', smallCanvas);
  assert.ok([...files.values()].reduce((sum, s) => sum + utf8Len(s), 0) <= 16 * LIMIT);
  assert.deepEqual(checkFidelityContract(files), []);

  const bigCanvas = paddedCanvas(boards, LIMIT);
  assert.equal(utf8Len(bigCanvas), LIMIT);
  assert.ok(bigCanvas.length < LIMIT);
  files.set('canvas.json', bigCanvas);
  const totalUtf16 = [...files.values()].reduce((sum, s) => sum + s.length, 0);
  const totalUtf8 = [...files.values()].reduce((sum, s) => sum + utf8Len(s), 0);
  assert.ok(totalUtf16 < 16 * LIMIT);
  assert.ok(totalUtf8 > 16 * LIMIT);
  assert.deepEqual(checkFidelityContract(files), [{
    file: 'S4-HiFi.dc.html',
    level: 'error',
    message: 'FID-003: Fidelity input exceeds bounded size limits.',
  }]);
});
