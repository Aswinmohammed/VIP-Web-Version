import type { Measurement, Order } from '../types';

export const ORDER_NOTE_SUGGESTIONS = [
  'Plan Pk', 'Plan No Pk', 'Coller Botton', 'Sholder Box Flit',
  'Box Cut Side Opan', 'Box Cut No Opan', 'V.cut Long', 'V.cut Long Opan',
  'Official', 'Long Band', 'Clip-2', 'Botton', 'Cut Model', 'LR',
];

// Compare local calendar dates, including across daylight saving changes.
export function isDueTomorrowInProgress(order: Pick<Order, 'status' | 'dueDate'>, now = new Date()): boolean {
  if (order.status !== 'In Progress' || !/^\d{4}-\d{2}-\d{2}$/.test(order.dueDate || '')) return false;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const date = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  return order.dueDate === date;
}

export function cloneDressMeasurements(measurements: Pick<Measurement, 'name' | 'value'>[], createId: () => string): Measurement[] {
  return measurements.map(({ name, value }) => ({ id: createId(), name, value }));
}
