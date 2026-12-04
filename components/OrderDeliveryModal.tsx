import React, { useEffect, useMemo, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { Order, OrderDelivery, OrderItem, Payment } from '../types';
import { applyPaymentToOrderDelivery, createOrderDelivery } from '../utils/cloudApi';
import { calculateItemTotal } from '../utils/orderUtils';

interface OrderDeliveryModalProps {
  order: Order;
  payment: Payment;
  deliveries: OrderDelivery[];
  accessToken: string;
  onClose: () => void;
  onUpdated: (delivery: OrderDelivery) => void;
}

const currency = (amount: number) => `Rs. ${amount.toFixed(2)}`;

const OrderDeliveryModal: React.FC<OrderDeliveryModalProps> = ({ order, payment, deliveries, accessToken, onClose, onUpdated }) => {
  const memberNames = useMemo(() => Array.from(new Set(
    order.items.map((item) => item.subName?.trim()).filter((name): name is string => Boolean(name)),
  )), [order.items]);
  const paymentServerId = payment.serverId || (payment.id.match(/^[0-9a-f-]{36}$/i) ? payment.id : undefined);
  const allocatedByPayment = useMemo(() => {
    const amounts = new Map<string, number>();
    deliveries.forEach((delivery) => delivery.paymentAllocations.forEach((allocation) => {
      amounts.set(allocation.paymentId, (amounts.get(allocation.paymentId) || 0) + allocation.amount);
    }));
    return amounts;
  }, [deliveries]);
  const paymentAvailable = paymentServerId ? Math.max(0, payment.amount - (allocatedByPayment.get(paymentServerId) || 0)) : 0;
  const openDeliveries = deliveries.filter((delivery) => delivery.balanceDue > 0.009);
  const [mode, setMode] = useState<'handover' | 'balance'>(openDeliveries.length > 0 ? 'handover' : 'handover');
  const [member, setMember] = useState(() => memberNames.find((name) => name.toLowerCase() === payment.subName?.trim().toLowerCase()) || memberNames[0] || '');
  const [receivedBy, setReceivedBy] = useState(() => memberNames.find((name) => name.toLowerCase() === payment.subName?.trim().toLowerCase()) || memberNames[0] || '');
  const [selectedQuantities, setSelectedQuantities] = useState<Record<string, number>>({});
  const [paymentAmount, setPaymentAmount] = useState('');
  const [responsibleName, setResponsibleName] = useState(member);
  const [guarantorName, setGuarantorName] = useState('');
  const [guarantorPhone, setGuarantorPhone] = useState('');
  const [note, setNote] = useState('');
  const [selectedDeliveryId, setSelectedDeliveryId] = useState(openDeliveries[0]?.id || '');
  const [applyAmount, setApplyAmount] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');

  const readyRemaining = (item: OrderItem) => {
    const itemId = item.serverId || item.id;
    const deliveredQuantity = deliveries.flatMap((delivery) => delivery.items)
      .filter((line) => line.orderItemId === itemId)
      .reduce((sum, line) => sum + line.quantity, 0);
    const completedFromChecklist = (item.completionData || []).filter(Boolean).length;
    const ready = ['Completed', 'Packed', 'Delivered'].includes(order.status) || item.completionStatus === 'completed'
      ? item.quantity
      : Math.max(item.completedQuantity || 0, completedFromChecklist);
    return Math.max(0, Math.min(item.quantity, ready) - deliveredQuantity);
  };

  const memberItems = order.items.filter((item) => item.subName?.trim().toLowerCase() === member.trim().toLowerCase());
  const selectedItemLines = memberItems
    .filter((item) => (selectedQuantities[item.serverId || item.id] || 0) > 0)
    .map((item) => ({ item, quantity: selectedQuantities[item.serverId || item.id] }));
  const grossByItem = new Map(order.items.map((item) => [item.serverId || item.id, Math.round(calculateItemTotal(item) * 100) / 100]));
  const grossTotal = Array.from(grossByItem.values()).reduce((sum, amount) => sum + amount, 0);
  const normalizedDiscount = Math.min(Math.max(0, Math.round((order.discount || 0) * 100) / 100), grossTotal);
  const sortedOrderItems = [...order.items].sort((left, right) => (left.itemIndex || 0) - (right.itemIndex || 0) || (left.serverId || left.id).localeCompare(right.serverId || right.id));
  const netByItem = new Map<string, number>();
  sortedOrderItems.forEach((item) => {
    const itemId = item.serverId || item.id;
    const gross = grossByItem.get(itemId) || 0;
    const discountShare = grossTotal > 0 ? Math.round((normalizedDiscount * (gross / grossTotal) + Number.EPSILON) * 100) / 100 : 0;
    netByItem.set(itemId, Math.max(0, gross - discountShare));
  });
  const netAdjustment = Math.round((Math.max(0, grossTotal - normalizedDiscount) - Array.from(netByItem.values()).reduce((sum, amount) => sum + amount, 0)) * 100) / 100;
  const lastItemId = sortedOrderItems.at(-1) ? (sortedOrderItems.at(-1)!.serverId || sortedOrderItems.at(-1)!.id) : undefined;
  if (lastItemId) netByItem.set(lastItemId, Math.max(0, (netByItem.get(lastItemId) || 0) + netAdjustment));
  const selectedSubtotal = selectedItemLines.reduce((sum, line) => {
    const itemId = line.item.serverId || line.item.id;
    const priorQuantity = deliveries.flatMap((delivery) => delivery.items)
      .filter((deliveryItem) => deliveryItem.orderItemId === itemId)
      .reduce((quantity, deliveryItem) => quantity + deliveryItem.quantity, 0);
    const priorSubtotal = deliveries.flatMap((delivery) => delivery.items)
      .filter((deliveryItem) => deliveryItem.orderItemId === itemId)
      .reduce((amount, deliveryItem) => amount + deliveryItem.subtotalAmount, 0);
    const remainingQuantity = Math.max(0, line.item.quantity - priorQuantity);
    const remainingNet = Math.max(0, (netByItem.get(itemId) || 0) - priorSubtotal);
    const lineTotal = line.quantity === remainingQuantity
      ? remainingNet
      : Math.min(remainingNet, Math.round(((netByItem.get(itemId) || 0) * line.quantity / Math.max(1, line.item.quantity) + Number.EPSILON) * 100) / 100);
    return sum + lineTotal;
  }, 0);
  const roundedSubtotal = Math.round((selectedSubtotal + Number.EPSILON) * 100) / 100;
  const enteredAmount = Number(paymentAmount) || 0;
  const deliveryBalance = Math.max(0, roundedSubtotal - enteredAmount);
  const selectedDelivery = openDeliveries.find((delivery) => delivery.id === selectedDeliveryId) || openDeliveries[0];
  const enteredApplyAmount = Number(applyAmount) || 0;
  const applyLimit = selectedDelivery ? Math.min(paymentAvailable, selectedDelivery.balanceDue) : 0;

  useEffect(() => {
    const next: Record<string, number> = {};
    memberItems.forEach((item) => {
      const quantity = readyRemaining(item);
      if (quantity > 0) next[item.serverId || item.id] = quantity;
    });
    setSelectedQuantities(next);
    setReceivedBy(member);
    setResponsibleName(member);
  // Delivery data is a snapshot when the modal opens and after each successful save.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member, deliveries.length]);

  useEffect(() => {
    const amount = Math.min(paymentAvailable, roundedSubtotal);
    setPaymentAmount(amount > 0 ? amount.toFixed(2) : '');
  }, [paymentAvailable, roundedSubtotal]);

  useEffect(() => {
    setApplyAmount(applyLimit > 0 ? applyLimit.toFixed(2) : '');
  }, [applyLimit, selectedDeliveryId]);

  const setLineQuantity = (item: OrderItem, value: number) => {
    const id = item.serverId || item.id;
    const max = readyRemaining(item);
    setSelectedQuantities((current) => ({ ...current, [id]: Math.min(max, Math.max(0, value)) }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (!paymentServerId) {
      setError('Save this payment first, then record the handover.');
      return;
    }
    setIsSaving(true);
    try {
      if (mode === 'handover') {
        if (selectedItemLines.length === 0 || selectedItemLines.some(({ item, quantity }) => quantity > readyRemaining(item))) {
          throw new Error('Select at least one ready dress and check the available quantity.');
        }
        if (!receivedBy.trim()) throw new Error('Enter who received the dresses.');
        if (enteredAmount <= 0 || enteredAmount > paymentAvailable) throw new Error('Enter a payment amount available on this payment record.');
        if (enteredAmount > roundedSubtotal) throw new Error('The allocated payment cannot exceed the delivered dress subtotal.');
        if (deliveryBalance > 0 && !responsibleName) throw new Error('Choose the order member responsible for the remaining balance.');
        const delivery = await createOrderDelivery(accessToken, order.serverId!, {
          initiatingPaymentId: paymentServerId,
          subName: member,
          receivedBy: receivedBy.trim(),
          items: selectedItemLines.map(({ item, quantity }) => ({ orderItemId: item.serverId || item.id, quantity })),
          paymentAllocations: [{ paymentId: paymentServerId, amount: enteredAmount }],
          balanceResponsibleSubName: deliveryBalance > 0 ? responsibleName : undefined,
          guarantorName: guarantorName.trim() || undefined,
          guarantorPhone: guarantorPhone.trim() || undefined,
          note: note.trim() || undefined,
        });
        onUpdated(delivery);
      } else {
        if (!selectedDelivery) throw new Error('Choose a handover with an outstanding balance.');
        if (enteredApplyAmount <= 0 || enteredApplyAmount > paymentAvailable || enteredApplyAmount > selectedDelivery.balanceDue) {
          throw new Error('Enter an amount within this payment and handover balance.');
        }
        const delivery = await applyPaymentToOrderDelivery(accessToken, order.serverId!, selectedDelivery.id, {
          paymentId: paymentServerId,
          amount: enteredApplyAmount,
        });
        onUpdated(delivery);
      }
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save the handover.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 sm:p-5" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !isSaving) onClose(); }}>
      <form onSubmit={handleSubmit} className="max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="delivery-modal-title">
        <div className="sticky top-0 z-10 flex items-start justify-between border-b bg-white px-5 py-4">
          <div>
            <h2 id="delivery-modal-title" className="text-lg font-bold text-slate-900">Record a member handover</h2>
            <p className="mt-1 text-sm text-slate-500">Payment: {payment.method || 'Cash'} · {payment.subName || 'Payer not specified'} · {currency(payment.amount)}</p>
          </div>
          <button type="button" onClick={onClose} disabled={isSaving} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Close"><X size={18} /></button>
        </div>

        <div className="px-5 pt-4">
          <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-sm font-semibold">
            <button type="button" onClick={() => setMode('handover')} className={`rounded-lg px-3 py-2 ${mode === 'handover' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>Record dresses delivered</button>
            <button type="button" onClick={() => setMode('balance')} disabled={openDeliveries.length === 0} className={`rounded-lg px-3 py-2 disabled:opacity-40 ${mode === 'balance' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>Apply payment to balance</button>
          </div>
        </div>

        <div className="space-y-4 px-5 py-5">
          <div className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm">
            <div className="flex justify-between gap-4"><span className="text-blue-900">Unallocated on this payment</span><strong className="text-blue-950">{currency(paymentAvailable)}</strong></div>
          </div>

          {mode === 'handover' ? (
            <>
              <label className="block text-sm font-semibold text-slate-700">Member / wearer
                <select value={member} onChange={(event) => setMember(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 font-normal">
                  {memberNames.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-slate-700">Received by
                <input value={receivedBy} onChange={(event) => setReceivedBy(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2.5 font-normal" placeholder="Person collecting the dresses" />
              </label>
              <section className="overflow-hidden rounded-xl border">
                <div className="flex items-center justify-between border-b bg-slate-50 px-4 py-3">
                  <div><h3 className="text-sm font-bold text-slate-800">Dresses handed over</h3><p className="text-xs text-slate-500">Only ready, not-yet-delivered quantities can be selected.</p></div>
                  <span className="text-xs font-semibold text-slate-500">Subtotal {currency(roundedSubtotal)}</span>
                </div>
                <div className="divide-y">
                  {memberItems.map((item) => {
                    const id = item.serverId || item.id;
                    const max = readyRemaining(item);
                    const qty = selectedQuantities[id] || 0;
                    const unit = item.quantity ? calculateItemTotal(item) / item.quantity : 0;
                    return <div key={id} className="flex items-center gap-3 px-4 py-3">
                      <input type="checkbox" checked={qty > 0} disabled={max === 0} onChange={(event) => setLineQuantity(item, event.target.checked ? max : 0)} className="h-4 w-4 rounded border-slate-300 text-indigo-600" aria-label={`Select ${item.dressType}`} />
                      <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-slate-800">{item.dressType}</p><p className="text-xs text-slate-500">{currency(unit)} each · {max} ready</p></div>
                      <input type="number" min={0} max={max} value={qty} disabled={max === 0} onChange={(event) => setLineQuantity(item, Number(event.target.value))} className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-right text-sm disabled:bg-slate-100" aria-label={`Quantity of ${item.dressType}`} />
                    </div>;
                  })}
                  {memberItems.length === 0 && <p className="px-4 py-5 text-sm text-slate-500">This member has no dresses on the order.</p>}
                  {memberItems.length > 0 && memberItems.every((item) => readyRemaining(item) === 0) && <p className="px-4 py-5 text-sm text-slate-500">No ready, undelivered dresses remain for this member.</p>}
                </div>
              </section>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-semibold text-slate-700">Payment applied
                  <input type="number" min="0.01" max={Math.min(paymentAvailable, roundedSubtotal)} step="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2.5" />
                </label>
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm"><span className="text-amber-900">Remaining after handover</span><p className="mt-1 font-bold text-amber-950">{currency(deliveryBalance)}</p></div>
              </div>
              {deliveryBalance > 0 && <>
                <label className="block text-sm font-semibold text-slate-700">Order member responsible for this balance <span className="text-red-600">*</span>
                  <select required value={responsibleName} onChange={(event) => setResponsibleName(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 font-normal">
                    <option value="">Choose responsible member</option>{memberNames.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
                <details className="rounded-xl border px-4 py-3">
                  <summary className="cursor-pointer text-sm font-semibold text-slate-700">Add a separate guarantor (optional)</summary>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <input value={guarantorName} onChange={(event) => setGuarantorName(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="Guarantor name" />
                    <input value={guarantorPhone} onChange={(event) => setGuarantorPhone(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="Phone (optional)" />
                  </div>
                </details>
              </>}
              <label className="block text-sm font-semibold text-slate-700">Note <span className="font-normal text-slate-400">(optional)</span>
                <input value={note} onChange={(event) => setNote(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2.5 font-normal" placeholder="Handover note" />
              </label>
            </>
          ) : (
            <>
              <label className="block text-sm font-semibold text-slate-700">Member balance
                <select value={selectedDelivery?.id || ''} onChange={(event) => setSelectedDeliveryId(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 font-normal">
                  {openDeliveries.map((delivery) => <option key={delivery.id} value={delivery.id}>{delivery.subName} · due {currency(delivery.balanceDue)} · {new Date(delivery.deliveredAt).toLocaleDateString()}</option>)}
                </select>
              </label>
              {selectedDelivery && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm"><p className="font-semibold text-amber-950">Balance responsible: {selectedDelivery.balanceResponsibleSubName || selectedDelivery.subName}</p><p className="mt-1 text-amber-900">{selectedDelivery.items.map((item) => `${item.quantity} × ${item.dressType}`).join(', ')}</p><p className="mt-1 text-amber-900">Still due: {currency(selectedDelivery.balanceDue)}</p></div>}
              <label className="block text-sm font-semibold text-slate-700">Payment applied
                <input type="number" min="0.01" max={applyLimit} step="0.01" value={applyAmount} onChange={(event) => setApplyAmount(event.target.value)} className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2.5" />
              </label>
              {!selectedDelivery && <p className="text-sm text-slate-500">No member handovers have an outstanding balance.</p>}
            </>
          )}
          {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        </div>

        <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-white px-5 py-4">
          <button type="button" onClick={onClose} disabled={isSaving} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="submit" disabled={isSaving || !paymentServerId || (mode === 'handover' ? paymentAvailable <= 0 : !selectedDelivery || applyLimit <= 0)} className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
            {isSaving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}{isSaving ? 'Saving…' : mode === 'handover' ? 'Save handover' : 'Apply payment'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default OrderDeliveryModal;
