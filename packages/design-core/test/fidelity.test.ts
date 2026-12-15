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
