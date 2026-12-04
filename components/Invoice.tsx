import React, { useContext, useEffect, useRef, useState } from 'react';
import { AppContext } from '../context/AppContext';
import { OrderCollection, Page } from '../types';
import { Printer, Download, ArrowLeft, Loader2 } from 'lucide-react';
import { downloadDataUri } from '../utils/downloads';
import { calculateOrderTotals, calculateItemTotal } from '../utils/orderUtils';
import { loadHtml2Canvas, loadJsPDF } from '../utils/pdfLoaders';
import { fetchOrderCollections } from '../utils/cloudApi';

interface InvoiceProps {
    orderId: string;
    navigate: (page: Page) => void;
}

const Invoice: React.FC<InvoiceProps> = ({ orderId, navigate }) => {
    const context = useContext(AppContext);
    const [isSaving, setIsSaving] = useState(false);
    const [collections, setCollections] = useState<OrderCollection[]>([]);
    const [isCollectionsLoading, setIsCollectionsLoading] = useState(true);
    const [collectionsError, setCollectionsError] = useState('');
    const [collectionLoadAttempt, setCollectionLoadAttempt] = useState(0);
    const hasAutoPrintedRef = useRef(false);

    const order = context?.orders.find(o => o.id === orderId);

    useEffect(() => {
        if (!context?.accessToken || !order?.serverId) {
            setCollections([]);
            setCollectionsError('');
            setIsCollectionsLoading(false);
            return;
        }
        let active = true;
        setIsCollectionsLoading(true);
        setCollectionsError('');
        void fetchOrderCollections(context.accessToken, order.serverId).then((history) => {
            if (active) setCollections(history);
        }).catch((error) => {
            console.error('Unable to load order collection history:', error);
            if (active) {
                setCollections([]);
                setCollectionsError('Collection history could not be loaded. Retry before printing so the invoice includes every handover and payment.');
            }
        }).finally(() => {
            if (active) setIsCollectionsLoading(false);
        });
        return () => { active = false; };
    }, [context?.accessToken, order?.serverId, collectionLoadAttempt]);

    if (!context) return <div>Loading...</div>;
    const { customers, branches, inventory, isCloudMode, accessToken, getInvoiceUrl } = context;

    if (!order) return <div className="p-8 text-center text-red-500 font-bold text-lg">Order not found.</div>;

    const customer = customers.find(c => c.id === order.customerId);
    const resolvedCustomerName = order.customerName || customer?.name || 'Walk-in';
    const resolvedCustomerPhone = order.customerPhone || customer?.phone || '';
    const orderBranch = branches.find(branch => branch.id === order.branchId);
    const invoiceBranchAddress = order.branchAddress || orderBranch?.address || 'Zahira College Road, Kalmunai.';
    const invoiceBranchPhone = order.branchPhone || orderBranch?.phone || '067 434 1177';
    
    const formatPhoneNumber = (phone: string) => {
        if (!phone) return '';
        const cleaned = ('' + phone).replace(/\D/g, '');
        const match = cleaned.match(/^(\d{3})(\d{3})(\d{4})$/);
        if (match) return `${match[1]} ${match[2]} ${match[3]}`;
        return phone;
    };

    const totals = calculateOrderTotals(order);
    const itemsTotal = totals.itemsTotal;
    const discount = totals.discount;
    const grandTotal = totals.finalAmount;
    const totalPaid = totals.paid;
    const balance = totals.balance;

    const handlePrint = () => {
        window.print();
    };

    useEffect(() => {
        if (hasAutoPrintedRef.current) {
            return;
        }

        const pendingAutoPrintOrderId = sessionStorage.getItem('vip:autoPrintInvoiceOrderId');
        if (pendingAutoPrintOrderId !== order.id || isCollectionsLoading || collectionsError) {
            return;
        }

        hasAutoPrintedRef.current = true;
        sessionStorage.removeItem('vip:autoPrintInvoiceOrderId');

        const printTimer = window.setTimeout(() => {
            window.print();
        }, 0);

        return () => window.clearTimeout(printTimer);
    }, [order.id, isCollectionsLoading, collectionsError]);

    const handleDownloadPDF = async () => {
        const cloudInvoiceUrl = getInvoiceUrl(order.id);
        if (isCloudMode && cloudInvoiceUrl && accessToken) {
            setIsSaving(true);
            try {
                const response = await fetch(cloudInvoiceUrl, {
                    headers: { Authorization: `Bearer ${accessToken}` }
                });

                if (!response.ok) {
                    throw new Error('Unable to download invoice PDF.');
                }

                const blob = await response.blob();
                const blobUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = blobUrl;
                link.download = `${order.id}.pdf`;
                link.click();
                URL.revokeObjectURL(blobUrl);
                return;
            } catch (error) {
                console.warn('Falling back to client-side invoice download:', error);
            } finally {
                setIsSaving(false);
            }
        }

        const element = document.getElementById('thermal-receipt');
        if (!element || isSaving) return;

        setIsSaving(true);
        try {
            const [html2canvas, jsPDF] = await Promise.all([loadHtml2Canvas(), loadJsPDF()]);
            const canvas = await html2canvas(element, {
                scale: 3,
                useCORS: true,
                logging: false,
                backgroundColor: '#ffffff'
            });

            const imgData = canvas.toDataURL('image/png');
            const pdfWidth = 80;
            const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
            const pdf = new jsPDF('p', 'mm', [pdfWidth, pdfHeight]);

            pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight);
            const safeName = resolvedCustomerName.replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'customer';
            const filename = `${safeName}_receipt_${order.id}.pdf`;
            const pdfOutput = pdf.output('datauristring');

            downloadDataUri(filename, pdfOutput);
            alert('Receipt downloaded successfully.');
        } catch (error) {
            alert("Failed to generate PDF.");
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="pb-12 bg-gray-100 min-h-screen pt-6">
            <div className="mb-6 flex justify-between items-center print:hidden px-4 max-w-[80mm] mx-auto">
                <button onClick={() => navigate('Orders')} className="flex items-center text-gray-600 hover:text-indigo-600 transition-colors font-bold">
                    <ArrowLeft size={20} className="mr-2" /> Back
                </button>
                <div className="flex space-x-3">
                    <button
                        onClick={handleDownloadPDF}
                        disabled={isSaving || isCollectionsLoading || Boolean(collectionsError)}
                        className="flex items-center px-4 py-2 text-sm font-bold text-gray-700 bg-white border border-gray-300 rounded-lg shadow-sm disabled:opacity-50"
                    >
                        {isSaving ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                    </button>
                    <button onClick={handlePrint} disabled={isCollectionsLoading || Boolean(collectionsError)} className="flex items-center px-6 py-2 text-sm font-bold text-white bg-slate-900 rounded-lg shadow-md hover:bg-black disabled:opacity-50">
                        <Printer size={16} className="mr-2" /> PRINT
                    </button>
                </div>
            </div>

            {collectionsError && (
                <div role="alert" className="mx-auto mb-4 flex max-w-[80mm] items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 print:hidden">
                    <span>{collectionsError}</span>
                    <button onClick={() => setCollectionLoadAttempt((attempt) => attempt + 1)} className="shrink-0 rounded-md border border-amber-400 px-3 py-1 font-bold hover:bg-amber-100">
                        Retry
                    </button>
                </div>
            )}

            <div id="thermal-receipt" className="receipt-container mx-auto shadow-sm">
                <style>{`
                @media print {
                    @page { margin: 0; size: 80mm auto; }
                    body * { visibility: hidden; }
                    .receipt-container, .receipt-container * { visibility: visible; }
                    .receipt-container {
                        width: 74mm !important; /* Adjusted for 80mm printer margins */
                        margin: 0 auto !important;
                        padding: 2mm !important;
                        border: none !important;
                        box-shadow: none !important;
                        box-sizing: border-box !important;
                    }
                }

                .receipt-container {
                    width: 72mm; /* Matches print width */
                    background: white;
                    color: black;
                    font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
                    border: 1px solid #eee;
                    padding: 2mm;
                    line-height: 1.5;
                    box-sizing: border-box;
                    margin: 0 auto;
                }
                
                .solid-line { border-top: 1.5pt solid black; margin: 3mm 0; }
                .thin-line { border-top: 0.5pt solid black; margin: 2mm 0; }
                .bold { font-weight: 800; }
                .text-center { text-align: center; }
                .text-right { text-align: right; }
                .text-xs { font-size: 11px; }
                .text-sm { font-size: 14px; }
                .text-lg { font-size: 18px; }
                .text-xl { font-size: 20px; }
                .text-2xl { font-size: 24px; }
                .text-md { font-size: 16px; }
                .company-name { font-size: 15px; white-space: nowrap; letter-spacing: -0.2px; }
                .uppercase { text-transform: uppercase; }
                .flex { display: flex; }
                .flex-col { flex-direction: column; }
                .justify-between { justify-content: space-between; }
                .justify-center { justify-content: center; }
                .items-center { align-items: center; }
                .block { display: block; }
                .mt-1 { margin-top: 1mm; }
                .mt-2 { margin-top: 2mm; }
                .my-4 { margin-top: 4mm; margin-bottom: 4mm; }
                .w-25 { width: 25mm; }
                .h-25 { height: 25mm; }
                .object-contain { object-fit: contain; }
                .grand-total-section {
                    border: 1.5pt solid black;
                    padding: 2mm;
                    margin: 2mm 0;
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }
                .invoice-detail-row {
                    display: grid !important;
                    grid-template-columns: minmax(0, 1fr) auto;
                    column-gap: 2mm;
                    align-items: start;
                }
                .invoice-detail-row > :first-child {
                    min-width: 0;
                    overflow-wrap: anywhere;
                }
                .invoice-detail-row > :last-child {
                    text-align: right;
                    white-space: nowrap;
                }
            `}</style>

                {/* Receipt Header */}
                <div className="text-center">
                    <h1 className="company-name bold">VIP Tailors & Fashion (PVT) LTD</h1>
                    <p className="text-xs mt-1">
                        {invoiceBranchAddress}<br />
                        <span className="bold block mt-1">Phone: {invoiceBranchPhone}</span>
                    </p>
                </div>

                <div className="solid-line"></div>

                {/* Order/Customer Info */}
                <div className="text-sm">
                    <div className="flex items-center justify-center mb-2 border-2 border-black p-1 bg-gray-50 rounded-sm">
                        <span className="bold text-2xl tracking-tighter">
                            {order.id.startsWith('ORD') && !order.id.includes('-') 
                                ? `ORD - ${order.id.substring(3)}` 
                                : order.id}
                        </span>
                    </div>
                    <div className="flex justify-between">
                        <span className="bold">Date:</span>
                        <span>{order.orderDate}</span>
                    </div>
                    {order.dueDate && (
                        <div className="flex justify-between">
                            <span className="bold uppercase">Due Date:</span>
                            <span className="bold">{order.dueDate}</span>
                        </div>
                    )}

                    <div className="thin-line"></div>

                    <div className="flex justify-between">
                        <span className="bold">Customer:</span>
                        <span className="uppercase">{resolvedCustomerName}</span>
                    </div>
                    {resolvedCustomerPhone && (
                        <div className="flex justify-between">
                            <span className="bold">Phone:</span>
                            <span>{formatPhoneNumber(resolvedCustomerPhone)}</span>
                        </div>
                    )}
                </div>

                <div className="solid-line"></div>

                {/* Items List */}
                <div className="text-sm">
                    <div className="flex justify-between bold text-xs uppercase mb-1">
                        <span>Item Description</span>
                        <span>Total</span>
                    </div>
                    {order.items.map((item) => {
                        const invItem = item.inventoryItemId
                            ? inventory.find(i => i.id === item.inventoryItemId)
                            : undefined;
                        const barcodeDisplay = invItem?.barcodeValue || invItem?.itemCode || null;
                        return (
                            <div key={item.id} className="mb-2">
                                <div className="bold uppercase" style={{ fontSize: '12px' }}>{item.dressType} {item.clothName ? `(${item.clothName})` : ''}</div>
                                {barcodeDisplay && (
                                    <div className="bold" style={{ fontSize: '11px', letterSpacing: '0.5px' }}>
                                        Barcode: {barcodeDisplay}
                                    </div>
                                )}
                                {item.subName?.trim() && (
                                    <div className="text-xs" style={{ fontSize: '10px' }}>
                                        Sub-name: {item.subName.trim()}
                                    </div>
                                )}
                                <div className="flex justify-between text-xs invoice-detail-row">
                                    <span>{item.quantity} x {calculateItemTotal({ ...item, quantity: 1 }).toFixed(2)}</span>
                                    <span className="bold">{calculateItemTotal(item).toFixed(2)}</span>
                                </div>
                            </div>
                        );
                    })}
                </div>

                <div className="solid-line"></div>

                {/* Totals Section */}
                <div className="text-sm">
                    <div className="flex justify-between">
                        <span>Subtotal:</span>
                        <span>{itemsTotal.toFixed(2)}</span>
                    </div>
                    {discount > 0 && (
                        <div className="flex justify-between">
                            <span>
                                Discount
                                {(() => {
                                    const pct = (discount / itemsTotal) * 100;
                                    const isExactPct = Math.abs(pct - Math.round(pct)) < 0.01;
                                    return isExactPct && Math.round(pct) > 0 ? ` (${Math.round(pct)}%)` : '';
                                })()}
                                :
                            </span>
                            <span>-{discount.toFixed(2)}</span>
                        </div>
                    )}

                    <div className="grand-total-section flex justify-between items-center">
                        <span className="bold uppercase text-sm">Net Total:</span>
                        <span className="bold text-lg">Rs. {grandTotal.toFixed(2)}</span>
                    </div>

                    <div className="space-y-1 mt-1">
                        {order.payments && order.payments.length > 0 ? (
                            order.payments.map((p) => (
                                <div key={p.id} className="flex justify-between text-xs invoice-detail-row">
                                    <span>
                                        Paid ({p.date}):{p.method ? ` ${p.method}` : ''}{p.subName?.trim() ? ` — ${p.subName.trim()}` : ''}
                                    </span>
                                    <span>{p.amount.toFixed(2)}</span>
                                </div>
                            ))
                        ) : (
                            (order.advance || 0) > 0 && (
                                <div className="flex justify-between text-xs">
                                    <span>Paid Advance:</span>
                                    <span>{(order.advance || 0).toFixed(2)}</span>
                                </div>
                            )
                        )}
                        <div className="flex justify-between font-bold text-xs pt-1 border-t border-dashed border-gray-400">
                            <span>Total Received:</span>
                            <span>{totalPaid.toFixed(2)}</span>
                        </div>
                    </div>

                    {collections.length > 0 && (
                        <div className="mt-2 border-t border-dashed border-gray-400 pt-2 text-xs">
                            <div className="mb-1 text-center font-bold uppercase">Dress Collection History</div>
                            {collections.map((collection) => (
                                <div key={collection.id} className="mb-2 border-b border-dotted border-gray-300 pb-1">
                                    <div className="font-bold">{new Date(collection.collectedAt).toLocaleString()}</div>
                                    <div>Received by: {collection.receivedBy}</div>
                                    {collection.items.map((collectedItem) => (
                                        <div key={collectedItem.orderItemId}>
                                            {collectedItem.subName ? `${collectedItem.subName} · ` : ''}{collectedItem.dressType} × {collectedItem.quantity}
                                        </div>
                                    ))}
                                    {collection.payments.map((payment) => (
                                        <div key={payment.id}>
                                            Paid {payment.date} · {payment.method || 'Payment'}{payment.subName ? ` by ${payment.subName}` : ''}: Rs. {payment.amount.toFixed(2)}
                                        </div>
                                    ))}
                                    {collection.note && <div>Note: {collection.note}</div>}
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="flex justify-between bold border-t border-black pt-1 mt-2 text-md uppercase">
                        <span>Balance Due:</span>
                        <span>RS. {balance.toFixed(2)}</span>
                    </div>
                </div>

                <div className="solid-line"></div>

                <div className="text-center text-xs">
                    <p className="bold mt-2">Software By ARM.ASWIN - 0778514532</p>
                </div>
            </div>
        </div>
    );
};

export default Invoice;
