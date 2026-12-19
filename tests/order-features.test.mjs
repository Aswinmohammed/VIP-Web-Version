import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadModule(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const { isDueTomorrowInProgress, cloneDressMeasurements, ORDER_NOTE_SUGGESTIONS } = await loadModule('utils/orderFeatureUtils.ts');
const { computeBranchManagerSalaryBreakdown } = await loadModule('utils/branchRateUtils.ts');

test('only in progress orders due tomorrow receive the emergency marker', () => {
  const now = new Date(2026, 11, 31, 23, 45);
  assert.equal(isDueTomorrowInProgress({ status: 'In Progress', dueDate: '2027-01-01' }, now), true);
  for (const order of [
    { status: 'Completed', dueDate: '2027-01-01' },
    { status: 'In Progress', dueDate: '2026-12-31' },
    { status: 'In Progress', dueDate: '2027-01-02' },
    { status: 'In Progress', dueDate: '' },
  ]) assert.equal(isDueTomorrowInProgress(order, now), false);
});

test('pasted measurements have independent IDs and leave the source intact', () => {
  const source = [{ id: 'old', name: 'Chest', value: '38½' }];
  const pasted = cloneDressMeasurements(source, () => 'new');
  assert.deepEqual(pasted, [{ id: 'new', name: 'Chest', value: '38½' }]);
  pasted[0].value = '40';
  assert.equal(source[0].value, '38½');
});

test('all requested note suggestions are present', () => {
  assert.deepEqual(ORDER_NOTE_SUGGESTIONS, [
    'Plan Pk', 'Plan No Pk', 'Coller Botton', 'Sholder Box Flit', 'Box Cut Side Opan', 'Box Cut No Opan',
    'V.cut Long', 'V.cut Long Opan', 'Official', 'Long Band', 'Clip-2', 'Botton', 'Cut Model', 'LR',
  ]);
});

test('part 04 counts the manager branch in the active cycle and adds it to salary', () => {
  const manager = { id: 'm', branchId: 'branch-a', salarySourceBranchId: 'branch-b', type: 'BranchEmployee',
    managerOrderRate: 12.5, joinedDate: '2026-12-01', workLogs: [], salaryPayments: [],
    managerSettlements: [{ periodEnd: '2026-12-07', settledAt: '2026-12-07T12:00:00Z' }] };
  const orders = [
    { branchId: 'branch-a', orderDate: '2026-12-08' },
    { branchId: 'branch-a', orderDate: '2026-12-09' },
    { branchId: 'branch-a', orderDate: '2026-12-07' },
    { branchId: 'branch-b', orderDate: '2026-12-09' },
  ];
  const result = computeBranchManagerSalaryBreakdown(manager, [], '2026-12-10', orders);
  assert.equal(result.orderCount, 2);
  assert.equal(result.orderIncentiveTotal, 25);
  assert.equal(result.grossTotal, 25);
});
