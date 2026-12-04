import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, PackageCheck, Printer, X } from 'lucide-react';
import { createOrderCollection, fetchOrderCollections } from '../utils/cloudApi';
import { Order, OrderCollection } from '../types';

interface OrderCollectionsModalProps {
  order: Order;
  token: string;
  onClose: () => void;
  onSaved: (collection: OrderCollection) => void;
}

const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const getReadyQuantity = (order: Order, item: Order['items'][number]) => {
  if (item.completionStatus === 'completed') return item.quantity;
  if (item.completionData?.length) {
    const checkedCount = item.completionData.filter(Boolean).length;
    return Math.min(item.quantity, Math.max(item.completedQuantity || 0, checkedCount));
  }
  if (['Completed', 'Packed', 'Delivered'].includes(order.status) && !item.completedQuantity) return item.quantity;
  return Math.min(item.quantity, Math.max(0, item.completedQuantity || 0));
};

const OrderCollectionsModal: React.FC<OrderCollectionsModalProps> = ({ order, token, onClose, onSaved }) => {
  const [collections, setCollections] = useState<OrderCollection[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [receivedBy, setReceivedBy] = useState('');
  const [note, setNote] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [recordPayment, setRecordPayment] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(localDate);
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'Card' | 'Bank Transfer' | 'Cheque'>('Cash');
  const [payerName, setPayerName] = useState('');
  const [printingCollection, setPrintingCollection] = useState<OrderCollection | null>(null);

  useEffect(() => {
    let active = true;
    void fetchOrderCollections(token, order.serverId || '').then((rows) => {
      if (active) setCollections(rows);
    }).catch((loadError) => {
      if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load collection history.');
    }).finally(() => {
      if (active) setIsLoading(false);
    });
    return () => { active = false; };
  }, [order.serverId, token]);

  const collectedByItem = useMemo(() => {
    const totals = new Map<string, number>();
    collections.forEach((collection) => collection.items.forEach((item) => {
      totals.set(item.orderItemId, (totals.get(item.orderItemId) || 0) + item.quantity);
    }));
    return totals;
  }, [collections]);

  const selectableItems = useMemo(() => order.items.map((item) => {
    const ready = getReadyQuantity(order, item);
    const collected = collectedByItem.get(item.serverId || '') || 0;
    return { item, ready, collected, available: Math.max(0, ready - collected) };
  }), [collectedByItem, order]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!order.serverId) {
      setError('This order has not synced to the server yet. Refresh the order and try again.');
      return;
    }
    const pickedItems = selectableItems.flatMap(({ item, available }) => {
      const quantity = Number.parseInt(quantities[item.id] || '0', 10);
      return Number.isInteger(quantity) && quantity > 0 && quantity <= available
        ? [{ order_item_id: item.serverId || item.id, quantity }]
        : [];
    });
    if (!receivedBy.trim()) {
      setError('Enter the name of the person receiving the dresses.');
      return;
    }
    if (!pickedItems.length) {
      setError('Enter a collection quantity for at least one ready item.');
      return;
    }
    if (selectableItems.some(({ item, available }) => {
      const raw = quantities[item.id];
      if (!raw) return false;
      const quantity = Number(raw);
      return !Number.isInteger(quantity) || quantity < 0 || quantity > available;
    })) {
      setError('A collection quantity is outside the remaining ready quantity.');
      return;
    }
    const amount = recordPayment ? Number(paymentAmount) : 0;
    if (recordPayment && (!Number.isFinite(amount) || amount <= 0)) {
      setError('Enter a payment amount greater than zero, or turn off payment recording.');
      return;
    }
    if (recordPayment && !payerName.trim()) {
      setError('Enter who paid for this collection payment.');
      return;
    }

    setIsSaving(true);
    setError('');
    try {
      const saved = await createOrderCollection(token, order.serverId, {
        received_by: receivedBy.trim(),
        note: note.trim() || undefined,
        items: pickedItems,
        payments: recordPayment ? [{
          amount,
          payment_date: paymentDate,
          method: paymentMethod,
          payer_name: payerName.trim(),
        }] : [],
      });
      setCollections((current) => [saved, ...current]);
      setQuantities({});
      setReceivedBy('');
      setNote('');
      setRecordPayment(false);
      setPaymentAmount('');
      setPayerName('');
      onSaved(saved);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save the collection.');
    } finally {
      setIsSaving(false);
    }
  };

  const printReceipt = (collection: OrderCollection) => {
    setPrintingCollection(collection);
    window.setTimeout(() => window.print(), 100);
  };

  return (
    <>
      <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/70 p-4 print:hidden">
        <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-black text-slate-900"><PackageCheck size={20} className="text-indigo-600" /> Record dress collection</h2>
              <p className="mt-1 text-sm text-slate-500">Order {order.id} · Collection progress is tracked separately from order status.</p>
            </div>
            <button onClick={onClose} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Close"><X size={20} /></button>
          </div>

          <div className="overflow-y-auto p-6">
            {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
            <form onSubmit={handleSave} className="space-y-5">
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="font-bold text-slate-800">Ready dresses</h3>
                  <span className="text-xs text-slate-500">Enter how many are handed over now</span>
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  {selectableItems.map(({ item, ready, collected, available }) => (
                    <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-slate-100 p-3 last:border-b-0">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{item.dressType}</p>
                        <p className="text-sm text-slate-600">Member / wearer: <span className="font-semibold">{item.subName?.trim() || 'Not specified'}</span></p>
                        <p className="mt-0.5 text-xs text-slate-500">Ready {ready} · Collected {collected} · Remaining {available}</p>
                      </div>
                      <label className="text-xs font-semibold text-slate-600">
                        Collect
                        <input
                          type="number"
                          min="0"
                          max={available}
                          step="1"
                          disabled={available === 0}
                          value={quantities[item.id] || ''}
                          onChange={(event) => setQuantities((current) => ({ ...current, [item.id]: event.target.value }))}
                          className="mt-1 block w-24 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100"
                        />
                      </label>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-semibold text-slate-700">Received by
                  <input required maxLength={255} value={receivedBy} onChange={(event) => setReceivedBy(event.target.value)} placeholder="Person taking the dresses" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
                </label>
                <label className="text-sm font-semibold text-slate-700">Collection note
                  <input maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional note" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
                </label>
              </div>

              <div className="rounded-xl border border-slate-200 p-4">
                <label className="flex items-center gap-2 font-bold text-slate-800">
                  <input type="checkbox" checked={recordPayment} onChange={(event) => setRecordPayment(event.target.checked)} className="h-4 w-4 accent-indigo-600" />
                  Record a payment with this collection
                </label>
                {recordPayment && (
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <label className="text-sm font-semibold text-slate-700">Amount (Rs.)
                      <input required type="number" min="0.01" step="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
                    </label>
                    <label className="text-sm font-semibold text-slate-700">Payment date
                      <input required type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
                    </label>
                    <label className="text-sm font-semibold text-slate-700">Method
                      <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal">
                        <option>Cash</option><option>Card</option><option>Bank Transfer</option><option>Cheque</option>
                      </select>
                    </label>
                    <label className="text-sm font-semibold text-slate-700">Paid by
                      <input required maxLength={255} value={payerName} onChange={(event) => setPayerName(event.target.value)} placeholder="Payer name" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
                    </label>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-3">
                <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700">Close</button>
                <button type="submit" disabled={isSaving || isLoading} className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white disabled:opacity-60">
                  {isSaving || isLoading ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />}
                  Save collection
                </button>
              </div>
            </form>

            <section className="mt-8 border-t border-slate-200 pt-6">
              <h3 className="mb-3 font-bold text-slate-800">Collection history</h3>
              {isLoading ? <p className="text-sm text-slate-500">Loading history…</p> : collections.length === 0 ? <p className="text-sm text-slate-500">No dresses have been collected yet.</p> : (
                <div className="space-y-3">
                  {collections.map((collection) => (
                    <article key={collection.id} className="rounded-xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="font-bold text-slate-900">{new Date(collection.collectedAt).toLocaleString()}</p>
                          <p className="text-sm text-slate-600">Received by {collection.receivedBy}</p>
                          {collection.recordedByUsername && <p className="text-xs text-slate-500">Recorded by {collection.recordedByUsername}</p>}
                        </div>
                        <button type="button" onClick={() => printReceipt(collection)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"><Printer size={15} /> Print receipt</button>
                      </div>
                      <ul className="mt-3 space-y-1 text-sm text-slate-700">
                        {collection.items.map((item) => <li key={item.orderItemId}>{item.subName ? `${item.subName} · ` : ''}{item.dressType} × {item.quantity}</li>)}
                      </ul>
                      {collection.payments.length > 0 && <ul className="mt-3 border-t border-dashed border-slate-200 pt-2 text-sm text-emerald-800">
                        {collection.payments.map((payment) => <li key={payment.id}>{payment.date} · {payment.method || 'Payment'}{payment.subName ? ` by ${payment.subName}` : ''} · Rs. {payment.amount.toFixed(2)}</li>)}
                      </ul>}
                      {collection.note && <p className="mt-2 text-sm italic text-slate-500">{collection.note}</p>}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      {printingCollection && <>
        <style>{`
          @media print {
            @page { size: 80mm auto; margin: 0; }
            body * { visibility: hidden !important; }
            #collection-print, #collection-print * { visibility: visible !important; }
            #collection-print { display: block !important; position: absolute !important; left: 3mm !important; top: 0 !important; width: 74mm !important; padding: 2mm !important; color: #000 !important; background: #fff !important; font: 12px Arial, sans-serif !important; box-sizing: border-box !important; }
          }
        `}</style>
        <div id="collection-print" className="hidden print:block">
          <div style={{ textAlign: 'center', fontWeight: 700 }}>VIP TAILORS</div>
          <div style={{ textAlign: 'center' }}>Collection receipt · {order.id}</div>
          <hr />
          <div>Collected: {new Date(printingCollection.collectedAt).toLocaleString()}</div>
          <div>Received by: {printingCollection.receivedBy}</div>
          {printingCollection.recordedByUsername && <div>Recorded by: {printingCollection.recordedByUsername}</div>}
          <hr />
          {printingCollection.items.map((item) => <div key={item.orderItemId} style={{ marginBottom: 5 }}>
            <div>{item.subName ? `${item.subName} · ` : ''}{item.dressType}</div>
            <div>Quantity: {item.quantity}</div>
          </div>)}
          {printingCollection.payments.map((payment) => <div key={payment.id} style={{ borderTop: '1px dashed #555', paddingTop: 4 }}>
            Paid: {payment.date} · {payment.method || 'Payment'}{payment.subName ? ` · ${payment.subName}` : ''} · Rs. {payment.amount.toFixed(2)}
          </div>)}
          {printingCollection.note && <div>Note: {printingCollection.note}</div>}
          <hr />
          <div style={{ textAlign: 'center' }}>Recorded by VIP Tailors</div>
        </div>
      </>}
    </>
  );
};

export default OrderCollectionsModal;
