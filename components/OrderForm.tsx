
import React, { useState, useContext, useEffect, useMemo, useRef } from 'react';
import { AppContext } from '../context/AppContext';
import { Order, OrderItem, Measurement, Page, DressType, Payment, Customer, OrderDelivery } from '../types';
import { PlusCircle, Trash2, Save, XCircle, Ruler, Calculator, FileText, Search, ChevronRight, ChevronDown, UserPlus, History, Clock, Scan, Scissors, Phone, Check, Copy, ClipboardPaste, Loader2 } from 'lucide-react';
import CustomerForm from './CustomerForm';
import { calculateOrderTotals } from '../utils/orderUtils';
import { buildDressHierarchy, getDefaultMeasurementsForDress } from '../utils/dressUtils';
import { cloneDressMeasurements, ORDER_NOTE_SUGGESTIONS } from '../utils/orderFeatureUtils';
import { fetchCloudCustomer, fetchCloudCustomerPage, fetchCloudOrder, fetchCloudOrders, fetchOrderDeliveries } from '../utils/cloudApi';
import OrderDeliveryModal from './OrderDeliveryModal';

interface OrderFormProps {
  orderId?: string | null;
  navigate: (page: Page, orderId?: string) => void;
}

interface MeasurementSuggestion {
  id: string;
  value: string;
}

interface MeasurementInputState {
  itemIndex: number;
  measIndex: number;
  isOpen: boolean;
  suggestions: MeasurementSuggestion[];
  selectedIndex: number;
}

function toOrderPrefix(branchCode?: string, isProductionHub?: boolean): string {
  if (isProductionHub) {
    return 'ORD-';
  }

  const normalizedCode = (branchCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  return normalizedCode ? `${normalizedCode}-ORD-` : 'ORD-';
}

function createClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}${crypto.randomUUID()}`;
  }
  return `${prefix}${Date.now()}${Math.random().toString(16).slice(2)}`;
}

function parseFlexibleNumber(value: string): number {
  const normalized = value
    .replace('¼', '.25')
    .replace('½', '.5')
    .replace('¾', '.75')
    .replace('Â¼', '.25')
    .replace('Â½', '.5')
    .replace('Â¾', '.75')
    .trim();
  return parseFloat(normalized) || 0;
}

const OrderForm: React.FC<OrderFormProps> = ({ orderId, navigate }) => {
  const context = useContext(AppContext);
  const { customers, orders, setOrders, inventory, activeBranchId, currentUser, accessToken, currentBranch, saveCustomer, saveOrder, canUseOrderAction, isAllBranchesScope, getBranchName, dressPrices, suggestionCatalog } = context!;
  const dressHierarchy = useMemo(() => buildDressHierarchy(dressPrices), [dressPrices]);
  const canManageProductionStatuses = isAllBranchesScope || currentBranch?.isProductionHub || canUseOrderAction('track_completion');
  const blockedStatusValues: Order['status'][] = ['In Progress', 'Completed', 'Packed'];
  const isSharedInventoryItem = (item: { branchId: string }) => (
    currentUser?.role === 'branch_admin' &&
    Boolean(currentUser.branchId) &&
    item.branchId !== currentUser.branchId
  );


  const persistedOrder = orderId ? orders.find((existing) => existing.id === orderId) || null : null;

  const initialOrderState: Order = {
    id: '',
    branchId: activeBranchId === 'all' ? currentUser?.branchId || '' : activeBranchId,
    customerId: '',
    orderDate: new Date().toISOString().split('T')[0],
    dueDate: '',
    status: 'Pending',
    items: [{ id: createClientId('ITEM'), dressType: '', inventoryItemId: '', clothCode: '', clothName: '', clothSize: 0, stitchFee: 0, quantity: 1, pricePerUnit: 0, measurements: [], note: '' }],
    discount: 0,
    advance: 0,
    payments: [],
    emergency: false
  };

  const [order, setOrder] = useState<Order>(initialOrderState);
  const [savingAction, setSavingAction] = useState<'hold' | 'submit' | null>(null);
  const [deliveries, setDeliveries] = useState<OrderDelivery[]>([]);
  const [deliveryHistoryLoading, setDeliveryHistoryLoading] = useState(false);
  const [deliveryPayment, setDeliveryPayment] = useState<Payment | null>(null);
  const [deliveryLoadError, setDeliveryLoadError] = useState('');
  // Removed showEmergencyDropdown and emergencyType/reason
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerMatches, setCustomerMatches] = useState<Customer[]>([]);
  const [orderMatches, setOrderMatches] = useState<Order[]>([]);
  const [customerSearchError, setCustomerSearchError] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [activeDropdownIndex, setActiveDropdownIndex] = useState<number | null>(null);
  const [activeInventoryDropdownIndex, setActiveInventoryDropdownIndex] = useState<number | null>(null);
  const [inventorySearchTerms, setInventorySearchTerms] = useState<Record<number, string>>({});
  const [scanSuccessIndex, setScanSuccessIndex] = useState<number | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [newPayment, setNewPayment] = useState<{ amount: string, date: string, method: 'Cash' | 'Card' | 'Bank Transfer', subName: string }>({
    amount: '',
    date: new Date().toISOString().split('T')[0],
    method: 'Cash',
    subName: ''
  });
  const [discountMode, setDiscountMode] = useState<'amount' | 'percent'>('amount');
  const [discountInput, setDiscountInput] = useState('0');

  const [historicalMeasurements, setHistoricalMeasurements] = useState<Record<string, { measurements: Measurement[], note?: string }>>({});

  useEffect(() => {
    if (!persistedOrder?.serverId || !accessToken) {
      setDeliveries([]);
      setDeliveryHistoryLoading(false);
      setDeliveryLoadError('');
      return;
    }
    let cancelled = false;
    setDeliveries([]);
    setDeliveryLoadError('');
    setDeliveryHistoryLoading(true);
    fetchOrderDeliveries(accessToken, persistedOrder.serverId)
      .then((loaded) => { if (!cancelled) { setDeliveries(loaded); setDeliveryLoadError(''); } })
      .catch((error) => { if (!cancelled) setDeliveryLoadError(error instanceof Error ? error.message : 'Delivery history could not be loaded.'); })
      .finally(() => { if (!cancelled) setDeliveryHistoryLoading(false); });
    return () => { cancelled = true; };
  }, [persistedOrder?.serverId, accessToken]);

  const [measurementInput, setMeasurementInput] = useState<MeasurementInputState>({
    itemIndex: -1,
    measIndex: -1,
    isOpen: false,
    suggestions: [],
    selectedIndex: 0
  });
  const [copiedDressMeasurements, setCopiedDressMeasurements] = useState<Measurement[] | null>(null);
  const [activeNoteSuggestionsIndex, setActiveNoteSuggestionsIndex] = useState<number | null>(null);
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const measurementSuggestionsRef = useRef<HTMLDivElement>(null);
  const hydratedOrderIdRef = useRef<string | null>(null);
  const isDirtyRef = useRef(false);
  const customerSelectionRef = useRef(0);
  const creationKeyRef = useRef('');
  if (!creationKeyRef.current) creationKeyRef.current = createClientId('');
  const searchBranchId = order.branchId || (activeBranchId === 'all' ? undefined : activeBranchId);

  useEffect(() => {
    if (!showCustomerDropdown || !accessToken) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      const term = customerSearch.trim();
      setCustomerSearchError('');
      setCustomerMatches([]);
      setOrderMatches([]);
      const customerRequest = fetchCloudCustomerPage(accessToken, searchBranchId, term, 0, 50, controller.signal);
      const normalized = term.toLowerCase().replace(/[- ]/g, '');
      const orderRequest = normalized.startsWith('ord')
        ? fetchCloudOrders(accessToken, searchBranchId, { search: term, limit: 8, signal: controller.signal })
        : Promise.resolve([] as Order[]);
      Promise.all([customerRequest, orderRequest]).then(([foundCustomers, foundOrders]) => {
        if (controller.signal.aborted) return;
        setCustomerMatches(foundCustomers);
        setOrderMatches(foundOrders.filter(item => item.id.toLowerCase().replace(/[- ]/g, '').includes(normalized)));
      }).catch(() => {
        if (!controller.signal.aborted) setCustomerSearchError('Customer search failed. Please try again.');
      });
    }, 250);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [showCustomerDropdown, accessToken, customerSearch, searchBranchId]);

  const markDirty = () => {
    isDirtyRef.current = true;
  };

  useEffect(() => {
    if (!orderId) {
      hydratedOrderIdRef.current = null;
      isDirtyRef.current = false;
      return;
    }

    const existingOrder = orders.find(o => o.id === orderId);
    if (!existingOrder) {
      return;
    }

    if (existingOrder.measurementsLoaded === false && existingOrder.serverId && accessToken) {
      let cancelled = false;
      fetchCloudOrder(accessToken, existingOrder.serverId)
        .then((fullOrder) => {
          if (cancelled || isDirtyRef.current) {
            return;
          }
          setOrders((currentOrders) => currentOrders.map((currentOrder) => (
            currentOrder.id === existingOrder.id ? fullOrder : currentOrder
          )));
        })
        .catch((error) => {
          console.error('Failed to load full order details:', error);
        });
      return () => {
        cancelled = true;
      };
    }

    const shouldHydrate = hydratedOrderIdRef.current !== existingOrder.id || !isDirtyRef.current;
    if (!shouldHydrate) {
      return;
    }

    let currentPayments = existingOrder.payments || [];
    if (currentPayments.length === 0 && (existingOrder.advance || 0) > 0) {
      currentPayments = [{
        id: createClientId('PAY'),
        branchId: existingOrder.branchId,
        collectorId: currentUser?.id || 'SYSTEM',
        amount: existingOrder.advance || 0,
        date: existingOrder.orderDate,
        method: 'Cash',
        note: 'Initial Advance (Migrated)'
      }];
    }

    setOrder({
      ...existingOrder,
      discount: existingOrder.discount || 0,
      advance: existingOrder.advance || 0,
      payments: currentPayments
    });
    setDiscountMode('amount');
    setDiscountInput(String(existingOrder.discount || 0));
    hydratedOrderIdRef.current = existingOrder.id;
    isDirtyRef.current = false;

    const cust = customers.find(c => c.id === existingOrder.customerId);
    setCustomerSearch(cust?.name || existingOrder.customerName || '');
  }, [orderId, orders, customers, currentUser, accessToken, setOrders]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowCustomerDropdown(false);
      }
      // Close custom dress type dropdowns
      if (!(event.target as HTMLElement).closest('.dress-type-dropdown')) {
        setActiveDropdownIndex(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (measurementSuggestionsRef.current && !measurementSuggestionsRef.current.contains(event.target as Node)) {
        setMeasurementInput(prev => ({ ...prev, isOpen: false }));
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleOrderChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target;
    if (name === 'status') {
      if (!canManageProductionStatuses && blockedStatusValues.includes(value as Order['status'])) {
        return;
      }
      if (value === 'Delivered' && balance > 0) {
        alert(`Cannot mark order as Delivered while there is an outstanding balance of Rs. ${balance.toFixed(2)}. Please click "Add Payment" to settle the balance first.`);
        return;
      }
    }
    markDirty();
    setOrder(prev => ({
      ...prev,
      [name]: type === 'number' ? parseFloat(value) || 0 : value
    }));
  };

  const getItemsTotal = (items: OrderItem[]) => {
    return items.reduce((sum, item) => sum + (((item.clothSize || 0) * (item.pricePerUnit || 0) * (item.quantity || 1)) + ((item.stitchFee || 0) * (item.quantity || 1))), 0);
  };

  const calculateDiscountAmount = (rawValue: string, mode: 'amount' | 'percent', items: OrderItem[] = order.items) => {
    const numericValue = Math.max(0, parseFloat(rawValue) || 0);
    const itemsTotal = getItemsTotal(items);
    if (mode === 'percent') {
      return Math.min(itemsTotal, (itemsTotal * Math.min(numericValue, 100)) / 100);
    }
    return Math.min(itemsTotal, numericValue);
  };

  const handleDiscountInputChange = (value: string) => {
    setDiscountInput(value);
    markDirty();
    setOrder(prev => ({
      ...prev,
      discount: calculateDiscountAmount(value, discountMode, prev.items)
    }));
  };

  const handleDiscountModeChange = (mode: 'amount' | 'percent') => {
    if (mode === discountMode) {
      return;
    }

    const itemsTotal = getItemsTotal(order.items);
    const currentDiscount = Number(order.discount) || 0;
    const nextInput = mode === 'percent'
      ? itemsTotal > 0
        ? ((currentDiscount / itemsTotal) * 100).toFixed(2).replace(/\.?0+$/, '')
        : '0'
      : currentDiscount.toFixed(2).replace(/\.?0+$/, '');

    setDiscountMode(mode);
    setDiscountInput(nextInput || '0');
    markDirty();
    setOrder(prev => ({
      ...prev,
      discount: calculateDiscountAmount(nextInput || '0', mode, prev.items)
    }));
  };

  const filteredResults = { customers: customerMatches, matchingOrders: orderMatches };

  const loadOrderDetails = async (oldOrder: Order) => {
    let orderWithMeasurements = oldOrder;
    if (oldOrder.measurementsLoaded === false && oldOrder.serverId && accessToken) {
      try {
        orderWithMeasurements = await fetchCloudOrder(accessToken, oldOrder.serverId);
      } catch (error) {
        console.error('Failed to load previous order measurements:', error);
        alert('Unable to load the previous order. Please try again.');
        return;
      }
    }

    let customer = customerMatches.find(c => c.id === oldOrder.customerId) || customers.find(c => c.id === oldOrder.customerId);
    if (!customer && accessToken) {
      try {
        customer = await fetchCloudCustomer(accessToken, oldOrder.customerId);
      } catch (error) {
        alert(error instanceof Error ? error.message : 'Unable to load the customer.');
        return;
      }
    }
    if (!customer) return;

    // Deep clone items with fresh IDs but same measurements, quantities, and prices
    const clonedItems: OrderItem[] = orderWithMeasurements.items.map(item => ({
      ...item,
      id: createClientId('ITEM'),
      measurements: item.measurements.map(m => ({
        ...m,
        id: createClientId('MEAS'),
      })),
      isCut: false,
      completedQuantity: 0,
      completionStatus: 'pending',
      completionData: []
    }));

    markDirty();
    setOrder(prev => ({
      ...prev,
      customerId: orderWithMeasurements.customerId,
      items: clonedItems,
      status: 'Pending', // New order is always Pending
      discount: orderWithMeasurements.discount || 0,
      advance: 0,
      payments: []
    }));
    setDiscountMode('amount');
    setDiscountInput(String(orderWithMeasurements.discount || 0));
    setCustomerSearch(customer.name);
    setShowCustomerDropdown(false);
  };

  const selectCustomer = async (customer: Customer) => {
    const newCustomerId = customer.id;
    markDirty();
    setOrder(prev => ({ ...prev, customerId: newCustomerId }));
    setCustomerSearch(customer.name);
    setShowCustomerDropdown(false);

    const selection = ++customerSelectionRef.current;
    if (!accessToken) return;
    try {
      const previous = await fetchCloudOrders(accessToken, customer.branchId || searchBranchId, {
        customerId: newCustomerId, limit: 1,
      });
      if (selection !== customerSelectionRef.current || !previous.length) return;
      if (window.confirm('This customer has a previous order. Would you like to load its details into this new form for faster processing?')) {
        await loadOrderDetails(previous[0]);
      }
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Unable to check previous orders.');
    }
  };

  const handleSaveCustomer = async (customer: Customer) => {
    try {
      const savedCustomer = await saveCustomer({
        ...customer,
        id: customer.id || createClientId('CUST'),
        branchId: order.branchId || (activeBranchId === 'all' ? currentUser?.branchId || '' : activeBranchId),
      });
      markDirty();
      setOrder(prev => ({ ...prev, customerId: savedCustomer.id }));
      setCustomerSearch(savedCustomer.name);
      setIsCustomerModalOpen(false);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Unable to save customer.');
    }
  };

  const setDressTypeDirectly = (itemIndex: number, type: string) => {
    markDirty();
    const newItems = [...order.items];
    const item = newItems[itemIndex];
    const dressType = type as DressType;
    item.dressType = dressType;
    item.inventoryItemId = '';
    item.clothCode = '';
    item.clothName = '';
    item.clothSize = 0;
    item.stitchFee = 0;
    item.pricePerUnit = 0;

    // Normalize for matching: remove variant in parentheses and lowercase
    const normalize = (str: string) => str.replace(/\s*\(.*\)\s*/, '').toLowerCase();
    const normalizedType = normalize(dressType);
    let matchedKey = Object.keys(historicalMeasurements).find(key => normalize(key) === normalizedType);

    if (matchedKey) {
      const histData = historicalMeasurements[matchedKey];
      item.measurements = histData.measurements.map(m => ({ ...m, id: createClientId('MEAS') }));
      item.note = histData.note || '';
    } else {
      item.measurements = getDefaultMeasurementsForDress(dressType).map(m => ({ ...m, id: createClientId('MEAS') }));
    }

    // Ensure at least 8 measurement boxes
    while (item.measurements.length < 8) {
      item.measurements.push({ id: createClientId('MEAS'), name: '', value: '' });
    }

    setOrder(prev => ({ ...prev, items: newItems }));
    setActiveDropdownIndex(null);
  };

  const handleItemChange = (index: number, e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    markDirty();
    const newItems = [...order.items];
    const item = newItems[index];

    newItems[index] = { ...newItems[index], [name]: value };

    if (name === 'inventoryItemId') {
      const selectedItem = inventory.find(i => i.id === value);
      if (selectedItem) {
        newItems[index].pricePerUnit = selectedItem.wholesalePrice || selectedItem.mrp || selectedItem.unitPrice || 0;
      }
    } else if (name === 'quantity' || name === 'clothSize' || name === 'pricePerUnit' || name === 'stitchFee') {
        // @ts-ignore
        newItems[index][name] = parseFlexibleNumber(value);
    }
    setOrder(prev => ({ ...prev, items: newItems }));
  };

  const handleInventorySearch = (index: number, term: string) => {
    setInventorySearchTerms(prev => ({ ...prev, [index]: term }));
    setActiveInventoryDropdownIndex(index);
  };

  const selectInventoryItem = (index: number, invItem: any) => {
    const newItems = [...order.items];
    newItems[index] = {
      ...newItems[index],
      inventoryItemId: invItem.id,
      clothName: invItem.name,
      pricePerUnit: invItem.wholesalePrice || invItem.mrp || invItem.unitPrice || 0
    };
    setOrder(prev => ({ ...prev, items: newItems }));
    setActiveInventoryDropdownIndex(null);
    setInventorySearchTerms(prev => ({ ...prev, [index]: '' }));
  };

  const handleBarcodeScan = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = e.currentTarget.value.trim().toUpperCase();
      if (!code) return;
      // Search by barcodeValue, itemCode (exact match, case-insensitive)
      const matchedItem = inventory.find(i =>
        i.barcodeValue?.toUpperCase() === code ||
        i.itemCode?.toUpperCase() === code
      );
      if (matchedItem) {
        selectInventoryItem(index, matchedItem);
        // Clear the barcode field and flash success
        e.currentTarget.value = '';
        setScanSuccessIndex(index);
        setTimeout(() => setScanSuccessIndex(null), 1500);
      } else {
        alert(`Item not found: "${code}". Check the item code or barcode value in Inventory.`);
      }
    }
  };

  const handleMeasurementChange = (itemIndex: number, measIndex: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    markDirty();
    const newItems = [...order.items];
    newItems[itemIndex].measurements[measIndex] = { ...newItems[itemIndex].measurements[measIndex], value };
    setOrder(prev => ({ ...prev, items: newItems }));

    if (value && value.trim() !== '') {
      const suggestions = generateMeasurementSuggestions(value);
      if (suggestions.length > 0) {
        setMeasurementInput({ itemIndex, measIndex, isOpen: true, suggestions, selectedIndex: 0 });
      } else {
        setMeasurementInput(prev => ({ ...prev, isOpen: false }));
      }
    } else {
      setMeasurementInput(prev => ({ ...prev, isOpen: false }));
    }
  };

  const handleMeasurementKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, itemIndex: number, measIndex: number) => {
    if (!measurementInput.isOpen) {
      const currentValue = order.items[itemIndex].measurements[measIndex]?.value;
      if (currentValue && e.key !== 'Tab' && e.key !== 'Enter' && e.key !== 'Escape') {
        const suggestions = generateMeasurementSuggestions(currentValue);
        if (suggestions.length > 0) {
          setMeasurementInput({ itemIndex, measIndex, isOpen: true, suggestions, selectedIndex: 0 });
        }
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setMeasurementInput(prev => ({ ...prev, selectedIndex: (prev.selectedIndex + 1) % prev.suggestions.length }));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setMeasurementInput(prev => ({ ...prev, selectedIndex: prev.selectedIndex === 0 ? prev.suggestions.length - 1 : prev.selectedIndex - 1 }));
        break;
      case 'Tab':
      case 'Enter': {
        const suggestion = measurementInput.suggestions[measurementInput.selectedIndex];
        if (suggestion) {
          e.preventDefault();
          markDirty();
          const newItems = [...order.items];
          newItems[itemIndex].measurements[measIndex].value = suggestion.value;
          setOrder(prev => ({ ...prev, items: newItems }));
          setMeasurementInput(prev => ({ ...prev, isOpen: false }));
          const nextInput = document.querySelector(`[data-measurement-input="${itemIndex}-${measIndex + 1}"]`) as HTMLInputElement;
          if (nextInput) setTimeout(() => nextInput.focus(), 10);
        }
        break;
      }
      case 'Escape':
        e.preventDefault();
        setMeasurementInput(prev => ({ ...prev, isOpen: false }));
        break;
    }
  };

  const selectMeasurementSuggestion = (itemIndex: number, measIndex: number, suggestion: MeasurementSuggestion) => {
    markDirty();
    const newItems = [...order.items];
    newItems[itemIndex].measurements[measIndex].value = suggestion.value;
    setOrder(prev => ({ ...prev, items: newItems }));
    setMeasurementInput(prev => ({ ...prev, isOpen: false }));
    const nextInput = document.querySelector(`[data-measurement-input="${itemIndex}-${measIndex + 1}"]`) as HTMLInputElement;
    if (nextInput) setTimeout(() => nextInput.focus(), 10);
  };

  const addItem = () => {
    const nextIndex = order.items.length > 0 ? Math.max(...order.items.map(item => item.itemIndex ?? 0)) + 1 : 0;
    const newItem: OrderItem = { id: createClientId('ITEM'), dressType: '', itemIndex: nextIndex, inventoryItemId: '', clothCode: '', clothName: '', clothSize: 0, stitchFee: 0, quantity: 1, pricePerUnit: 0, measurements: [], note: '' };
    markDirty();
    setOrder(prev => ({ ...prev, items: [...prev.items, newItem] }));
  };

  const removeItem = (index: number) => {
    markDirty();
    setOrder(prev => ({ ...prev, items: prev.items.filter((_, i) => i !== index) }));
  };

  const addMeasurement = (itemIndex: number) => {
    const newMeasurement: Measurement = { id: createClientId('MEAS'), name: '', value: '' };
    const newItems = [...order.items];
    newItems[itemIndex].measurements.push(newMeasurement);
    markDirty();
    setOrder(prev => ({ ...prev, items: newItems }));
  };

  const removeMeasurement = (itemIndex: number, measIndex: number) => {
    const newItems = [...order.items];
    newItems[itemIndex].measurements = newItems[itemIndex].measurements.filter((_, i) => i !== measIndex);
    markDirty();
    setOrder(prev => ({ ...prev, items: newItems }));
  };

  const copyDressMeasurements = async (itemIndex: number) => {
    const measurements = order.items[itemIndex].measurements.map(({ name, value }) => ({ name, value }));
    setCopiedDressMeasurements(measurements.map((measurement) => ({ ...measurement, id: createClientId('MEAS') })));
    const payload = JSON.stringify({ type: 'vip-tailors-dress-measurements', measurements });
    try {
      sessionStorage.setItem('vip-tailors-dress-measurements', payload);
      await navigator.clipboard?.writeText(payload);
    } catch {
      // The in-app copy remains available if browser clipboard access is blocked.
    }
  };

  const pasteDressMeasurements = async (itemIndex: number) => {
    let copied = copiedDressMeasurements;
    if (!copied?.length) {
      try {
        const payload = sessionStorage.getItem('vip-tailors-dress-measurements') || await navigator.clipboard?.readText();
        if (payload) {
          const parsed = JSON.parse(payload);
          if (parsed?.type === 'vip-tailors-dress-measurements' && Array.isArray(parsed.measurements)) {
            copied = parsed.measurements.map((measurement: { name?: string; value?: string }) => ({
              id: createClientId('MEAS'), name: String(measurement.name || ''), value: String(measurement.value || ''),
            }));
          }
        }
      } catch {
        copied = null;
      }
    }
    if (!copied?.length) {
      window.alert('Copy measurements from a dress first.');
      return;
    }
    const newItems = [...order.items];
    newItems[itemIndex] = { ...newItems[itemIndex], measurements: cloneDressMeasurements(copied, () => createClientId('MEAS')) };
    markDirty();
    setOrder((prev) => ({ ...prev, items: newItems }));
  };

  const selectOrderNoteSuggestion = (itemIndex: number, suggestion: string) => {
    const newItems = [...order.items];
    const existingNote = newItems[itemIndex].cutSheetNote || '';
    const lineBreak = existingNote.lastIndexOf('\n');
    const previousLines = lineBreak >= 0 ? existingNote.slice(0, lineBreak) : '';
    newItems[itemIndex] = { ...newItems[itemIndex], cutSheetNote: previousLines ? `${previousLines}\n${suggestion}` : suggestion };
    markDirty();
    setOrder((prev) => ({ ...prev, items: newItems }));
    setActiveNoteSuggestionsIndex(null);
  };

  const generateMeasurementSuggestions = (baseValue: string): MeasurementSuggestion[] => {
    if (!baseValue || !baseValue.trim()) return [];
    const trimmed = baseValue.trim();

    // Check if the input is a whole number (e.g. "45")
    if (/^\d+$/.test(trimmed)) {
      const intVal = parseInt(trimmed, 10);
      if (intVal <= 0) return [];
      return [
        { id: `exact-${intVal}`, value: `${intVal}` },
        { id: `quarter-${intVal}`, value: `${intVal}¼` },
        { id: `half-${intVal}`, value: `${intVal}½` },
        { id: `threequarter-${intVal}`, value: `${intVal}¾` },
      ];
    }

    // If input already has a decimal or fraction
    const num = parseFlexibleNumber(trimmed);
    if (isNaN(num) || num <= 0) return [];

    const intPart = Math.floor(num);
    const fracPart = +(num - intPart).toFixed(2);

    const suggestions: MeasurementSuggestion[] = [
      { id: `actual-${trimmed}`, value: trimmed }
    ];

    if (fracPart === 0.25 || fracPart === 0.2) {
      suggestions.push({ id: `quarter-${intPart}`, value: `${intPart}¼` });
    } else if (fracPart === 0.5) {
      suggestions.push({ id: `half-${intPart}`, value: `${intPart}½` });
    } else if (fracPart === 0.75 || fracPart === 0.7) {
      suggestions.push({ id: `threequarter-${intPart}`, value: `${intPart}¾` });
    } else if (fracPart === 0) {
      suggestions.push(
        { id: `quarter-${intPart}`, value: `${intPart}¼` },
        { id: `half-${intPart}`, value: `${intPart}½` },
        { id: `threequarter-${intPart}`, value: `${intPart}¾` }
      );
    }

    // Deduplicate suggestions by value
    return suggestions.filter((s, idx, arr) => arr.findIndex(x => x.value === s.value) === idx);
  };

  const handleAddPayment = () => {
    const amount = parseFloat(newPayment.amount);
    if (!amount || amount <= 0) return;
    const { balance } = calculateOrderTotals(order);
    if (amount > balance) {
      alert(`Payment cannot exceed the balance due of Rs. ${balance.toFixed(2)}.`);
      return;
    }
    const payment: Payment = {
      id: createClientId('PAY'),
      branchId: order.branchId,
      collectorId: currentUser?.id || 'SYSTEM',
      amount: amount,
      date: newPayment.date,
      method: newPayment.method,
      subName: newPayment.subName || undefined,
    };
    const updatedPayments = [...(order.payments || []), payment];
    const totalPaid = updatedPayments.reduce((sum, p) => sum + p.amount, 0);
    markDirty();
    setOrder(prev => ({ ...prev, payments: updatedPayments, advance: totalPaid }));
    setNewPayment({ amount: '', date: new Date().toISOString().split('T')[0], method: 'Cash', subName: '' });
  };

  const handleRemovePayment = (paymentId: string) => {
    const payment = (order.payments || []).find((current) => current.id === paymentId);
    const protectedPaymentId = payment?.serverId || payment?.id;
    if (protectedPaymentId && deliveries.some((delivery) => delivery.initiatingPaymentId === protectedPaymentId || delivery.paymentAllocations.some((allocation) => allocation.paymentId === protectedPaymentId))) {
      return;
    }
    const updatedPayments = (order.payments || []).filter(p => p.id !== paymentId);
    const totalPaid = updatedPayments.reduce((sum, p) => sum + p.amount, 0);
    markDirty();
    setOrder(prev => ({ ...prev, payments: updatedPayments, advance: totalPaid }));
  };

  const handleHoldSubmit = async () => {
    if (savingAction) return;
    if (!order.customerId) {
      alert("Please select a customer before putting the order on hold.");
      return;
    }

    if (!order.branchId && activeBranchId === 'all' && currentUser?.role === 'master_admin') {
      alert('Select a branch before holding this order.');
      return;
    }

    const finalTotalPaid = (order.payments || []).reduce((sum, p) => sum + p.amount, 0);

    let finalOrder = {
      ...order,
      branchId: order.branchId || (activeBranchId === 'all' ? currentUser?.branchId || '' : activeBranchId),
      items: order.items,
      advance: finalTotalPaid,
      status: 'Hold' as Order['status'],
    };

    if (!orderId) {
      finalOrder = { ...finalOrder, id: '', numberPrefix: toOrderPrefix(currentBranch?.code, currentBranch?.isProductionHub), creationKey: creationKeyRef.current };
    }

    setSavingAction('hold');
    try {
      await saveOrder(finalOrder);
      alert('Order successfully put on Hold!');
      
      if (orderId) {
        navigate('Orders');
      } else {
        creationKeyRef.current = createClientId('');
        setOrder(initialOrderState);
        setDiscountMode('amount');
        setDiscountInput('0');
        setCustomerSearch('');
        setNewPayment({ amount: '', date: new Date().toISOString().split('T')[0], method: 'Cash' });
        isDirtyRef.current = false;
        window.scrollTo(0, 0);
      }
    } catch (error) {
      console.error('Hold order failed:', error);
      const message = error instanceof Error ? error.message : 'Unable to hold order.';
      // Surface the actual server error for debugging
      if (message.includes('500') || message.toLowerCase().includes('internal server error')) {
        alert(`Server Error: The "Hold" status may not be configured in the database. Please contact your administrator to run the Hold migration.\n\nTechnical details: ${message}`);
      } else {
        alert(message);
      }
    } finally {
      setSavingAction(null);
    }
  };


  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingAction) return;
    if (!order.customerId) {
      alert("Please select a customer.");
      return;
    }

    if (!order.branchId && activeBranchId === 'all' && currentUser?.role === 'master_admin') {
      alert('Select a branch before saving this order.');
      return;
    }

    const finalTotalPaid = (order.payments || []).reduce((sum, p) => sum + p.amount, 0);
    const resolvedStatus: Order['status'] =
      !canManageProductionStatuses && blockedStatusValues.includes(order.status)
        ? persistedOrder?.status && blockedStatusValues.includes(persistedOrder.status)
          ? persistedOrder.status
          : 'Pending'
        : order.status;

    let finalOrder = {
      ...order,
      branchId: order.branchId || (activeBranchId === 'all' ? currentUser?.branchId || '' : activeBranchId),
      items: order.items,
      advance: finalTotalPaid,
      status: resolvedStatus,
    };

    if (!orderId) {
      finalOrder = { ...finalOrder, id: '', numberPrefix: toOrderPrefix(currentBranch?.code, currentBranch?.isProductionHub), creationKey: creationKeyRef.current };
    }

    setSavingAction('submit');
    try {
      const savedOrder = await saveOrder(finalOrder);
      sessionStorage.setItem('vip:autoPrintInvoiceOrderId', savedOrder.id);
      navigate('Invoice', savedOrder.id);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Unable to save order.');
    } finally {
      setSavingAction(null);
    }
  };

  const { itemsTotal: grandTotal, finalAmount: roundedFinalAmount, paid: totalPaid, balance } = useMemo(() => {
    return calculateOrderTotals(order);
  }, [order]);

  const orderSubNames = useMemo(() => Array.from(new Set(
    order.items.map((item) => item.subName?.trim()).filter((name): name is string => Boolean(name))
  )), [order.items]);

  const deliveredQuantitiesByItem = useMemo(() => {
    const quantities = new Map<string, number>();
    deliveries.forEach((delivery) => delivery.items.forEach((item) => {
      quantities.set(item.orderItemId, (quantities.get(item.orderItemId) || 0) + item.quantity);
    }));
    return quantities;
  }, [deliveries]);
  const deliveryPaymentIds = useMemo(() => {
    const ids = new Set<string>();
    deliveries.forEach((delivery) => {
      ids.add(delivery.initiatingPaymentId);
      delivery.paymentAllocations.forEach((allocation) => ids.add(allocation.paymentId));
    });
    return ids;
  }, [deliveries]);
  const memberDeliverySummaries = useMemo(() => orderSubNames.map((name) => {
    const memberItems = order.items.filter((item) => item.subName?.trim().toLowerCase() === name.toLowerCase());
    const memberDeliveries = deliveries.filter((delivery) => delivery.subName.toLowerCase() === name.toLowerCase());
    const orderedQuantity = memberItems.reduce((sum, item) => sum + item.quantity, 0);
    const deliveredQuantity = memberItems.reduce((sum, item) => sum + (deliveredQuantitiesByItem.get(item.serverId || item.id) || 0), 0);
    return { name, memberDeliveries, orderedQuantity, deliveredQuantity };
  }), [order.items, orderSubNames, deliveries, deliveredQuantitiesByItem]);

  const availableStatusOptions = useMemo(() => {
    const options: Array<{ value: Order['status']; label: string; disabled?: boolean }> = [
      { value: 'Pending', label: 'Pending' },
      { value: 'Hold', label: 'Hold' },
      { value: 'Due', label: 'Due' },
      {
        value: 'Delivered',
        label: balance > 0 ? 'Delivered (Balance Due)' : 'Delivered',
        disabled: balance > 0,
      },
    ];

    if (canManageProductionStatuses) {
      options.splice(1, 0,
        { value: 'In Progress', label: 'In Progress' },
        { value: 'Completed', label: 'Completed' },
        { value: 'Packed', label: 'Packed' },
      );
    } else if (persistedOrder && blockedStatusValues.includes(persistedOrder.status)) {
      options.splice(1, 0, {
        value: persistedOrder.status,
        label: `${persistedOrder.status} (Main Branch Controlled)`,
        disabled: true,
      });
    }

    return options;
  }, [canManageProductionStatuses, persistedOrder, blockedStatusValues, balance]);

  useEffect(() => {
    setNewPayment((previous) => {
      const amount = balance > 0 ? balance.toFixed(2) : '';
      return previous.amount === amount ? previous : { ...previous, amount };
    });
  }, [balance]);

  useEffect(() => {
    if (discountMode !== 'percent') {
      return;
    }
    const nextDiscount = calculateDiscountAmount(discountInput, 'percent', order.items);
    if (Math.abs(nextDiscount - (Number(order.discount) || 0)) < 0.01) {
      return;
    }
    setOrder(prev => ({ ...prev, discount: nextDiscount }));
  }, [discountMode, discountInput, order.items, order.discount]);

  const totalStitchFee = useMemo(() => {
    return order.items.reduce((sum, item) => sum + ((item.stitchFee || 0) * (item.quantity || 1)), 0);
  }, [order.items]);

  return (
    <div className="p-4 sm:p-6 bg-white rounded-lg shadow-md">
      <div className="mb-4 flex gap-4">
        <button
          type="button"
          className="px-4 py-2 bg-red-600 text-white rounded font-bold shadow hover:bg-red-700 transition-colors"
          onClick={() => {
            markDirty();
            setOrder(prev => ({ ...prev, emergency: !prev.emergency }));
          }}
        >
          {order.emergency ? 'Emergency Order Active' : 'Mark as Emergency'}
        </button>
      </div>
      <h1 className="text-3xl font-bold text-gray-800 mb-6">{orderId ? 'Edit Order' : 'Create New Order'}</h1>
      <form onSubmit={handleSubmit} className="space-y-8">
        <div className="p-6 border rounded-lg space-y-4 bg-gray-50">
          <div className="flex justify-between items-center">
            <h2 className="text-xl font-semibold">Order Details</h2>
            <button
              type="button"
              onClick={() => setIsCustomerModalOpen(true)}
              className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-primary-600 border border-transparent rounded-md shadow-sm hover:bg-primary-700 transition-all hover:scale-105 active:scale-95"
            >
              <UserPlus className="w-5 h-5 mr-2" /> Add Customer
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            <div className="relative" ref={dropdownRef}>
              <label className="block text-sm font-medium text-gray-700">Search Customer</label>
              <div className="relative mt-1">
                <input
                  type="text"
                  value={customerSearch}
                  onChange={e => { customerSelectionRef.current += 1; setCustomerSearch(e.target.value); setShowCustomerDropdown(true); }}
                  onFocus={() => setShowCustomerDropdown(true)}
                  placeholder="Type name or phone..."
                  className="block w-full border border-gray-300 rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-primary-500 focus:border-primary-500"
                />
                <Search className="absolute right-3 top-2.5 text-gray-400" size={18} />
              </div>
              {showCustomerDropdown && (
                <div className="absolute z-10 mt-1 w-full bg-white border border-gray-300 rounded-md shadow-lg max-h-72 overflow-auto shadow-indigo-500/10">
                  {/* Order Results First (Priority) */}
                  {filteredResults.matchingOrders.length > 0 && (
                    <div className="bg-white">
                      {filteredResults.matchingOrders.map(o => (
                        <div key={o.id} className="px-4 py-3 hover:bg-slate-50 cursor-pointer border-b border-slate-100 last:border-0 group flex flex-col" onClick={() => loadOrderDetails(o)}>
                          <div className="flex items-start justify-between">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[#2563eb] text-[15px] tracking-tight">{o.id}</span>
                              <span className="bg-[#dbeafe] text-[#1d4ed8] text-[10px] font-bold px-1.5 py-0.5 rounded uppercase tracking-tighter">ORDER</span>
                            </div>
                            <span className="text-xs text-slate-400 mt-0.5 w-10 text-right leading-tight">{o.orderDate}</span>
                          </div>
                          <p className="text-[13px] text-slate-600 font-bold mt-1">Cust: {o.customerName || customers.find(c => c.id === o.customerId)?.name || 'Unknown'}</p>
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {o.items.slice(0, 3).map((item, idx) => (
                              <span key={idx} className="bg-slate-100 text-slate-500 font-medium text-[11px] px-2 py-0.5 rounded-md border border-slate-200">
                                {(item.dressType as string)?.split(' ')[0] || 'Item'}
                              </span>
                            ))}
                            {o.items.length > 3 && (
                              <span className="text-slate-400 text-[11px] font-medium py-0.5 pl-1">
                                +{o.items.length - 3} more
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {customerSearchError && <p className="p-3 text-sm text-red-700">{customerSearchError}</p>}
                  {/* Customer Results */}
                  {filteredResults.customers.length > 0 ? (
                    <div>
                      {filteredResults.matchingOrders.length > 0 && (
                        <div className="px-4 py-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400 bg-slate-50 border-y border-slate-100">
                          Customers
                        </div>
                      )}
                      {filteredResults.customers.map(c => {

                        return (
                          <div key={c.id} className="px-4 py-2 hover:bg-gray-100 cursor-pointer text-sm border-b border-gray-50 last:border-0" onClick={() => selectCustomer(c)}>
                            <p className="font-bold flex items-center gap-1.5">

                              <span className="text-black">{c.name}</span>
                            </p>
                            <p className="text-xs text-green-600 flex items-center gap-1.5 mt-0.5 font-medium">
                              <Phone size={10} /> {c.phone}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  ) : filteredResults.matchingOrders.length === 0 && (
                    <div className="px-4 py-6 text-center text-sm text-gray-400 italic">No matches found</div>
                  )}
                </div>
              )}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Order Date</label>
              <input type="date" name="orderDate" value={order.orderDate} onChange={handleOrderChange} required className="mt-1 block w-full border border-gray-300 rounded-md shadow-sm py-2 px-3" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Due Date</label>
              <input type="date" name="dueDate" value={order.dueDate} onChange={handleOrderChange} className="mt-1 block w-full border border-gray-300 rounded-md shadow-sm py-2 px-3" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Status</label>
              <select name="status" value={order.status} onChange={handleOrderChange} className="mt-1 block w-full border border-gray-300 rounded-md shadow-sm py-2 px-3">
                {availableStatusOptions.map((statusOption) => (
                  <option key={statusOption.value} value={statusOption.value} disabled={statusOption.disabled}>
                    {statusOption.label}
                  </option>
                ))}
              </select>
              {!canManageProductionStatuses && (
                <p className="mt-2 text-xs font-medium text-amber-600">
                  Production statuses are controlled by the main branch.
                </p>
              )}
            </div>
          </div>
        </div>

        <div>
          <h2 className="text-xl font-semibold mb-4">Items & Measurements</h2>
          <div className="space-y-4">
            {order.items.map((item, itemIndex) => (
              <div key={item.id} className="border border-gray-200 rounded-lg overflow-visible shadow-sm">
                <div className="flex flex-wrap items-center gap-4 p-4 bg-gray-50 border-b border-gray-200">
                  <div className="flex-none font-bold text-gray-500 mr-2">#{itemIndex + 1}</div>

                  {/* Custom Dress Type Dropdown with Hover Sub-menus */}
                  <div className="flex-1 min-w-[200px] relative dress-type-dropdown">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Dress Type</label>
                    <button
                      type="button"
                      onClick={() => setActiveDropdownIndex(activeDropdownIndex === itemIndex ? null : itemIndex)}
                      className="w-full text-left bg-white border border-gray-300 rounded-md py-1.5 px-3 text-sm focus:ring-primary-500 focus:border-primary-500 flex justify-between items-center"
                    >
                      <span className={item.dressType ? 'text-gray-900 font-semibold' : 'text-gray-400 italic'}>
                        {item.dressType || 'Select Dress Type'}
                      </span>
                      <ChevronDown size={14} className="text-gray-400" />
                    </button>

                    {activeDropdownIndex === itemIndex && (
                      <div className="absolute z-50 left-0 top-full mt-1 w-64 bg-white border border-gray-200 rounded-lg shadow-2xl overflow-visible">
                        <div className="py-1">
                          {dressHierarchy.map((cat, catIdx) => (
                            <div key={catIdx} className="relative group">
                              <button
                                type="button"
                                onClick={() => (!cat.variants || cat.selectable) && setDressTypeDirectly(itemIndex, cat.label)}
                                className="w-full flex items-center justify-between px-4 py-2 text-sm font-bold text-gray-700 hover:bg-indigo-50 hover:text-indigo-600 transition-colors"
                              >
                                <span>{cat.label}</span>
                                {cat.variants && cat.variants.length > 0 && <ChevronRight size={14} className="text-gray-400" />}
                              </button>

                              {cat.variants && cat.variants.length > 0 && (
                                <div className="absolute left-full top-0 ml-0.5 w-48 bg-white border border-gray-200 rounded-lg shadow-xl hidden group-hover:block animate-in fade-in slide-in-from-left-2 duration-150">
                                  <div className="py-1">
                                    {cat.variants.map((v, vIdx) => (
                                      <button
                                        key={vIdx}
                                        type="button"
                                        onClick={() => setDressTypeDirectly(itemIndex, v.value)}
                                        className="w-full text-left px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-indigo-50 hover:text-indigo-600 transition-colors"
                                      >
                                        {v.label}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="min-w-[180px] flex-1">
                    <label className="mb-1 block text-xs font-medium text-gray-500">Member / wearer</label>
                    <input
                      type="text"
                      name="subName"
                      value={item.subName || ''}
                      onChange={e => handleItemChange(itemIndex, e)}
                      placeholder="Person wearing this dress"
                      className="block w-full rounded-md border border-gray-300 bg-white py-1.5 px-3 text-sm focus:border-indigo-400 focus:ring-1 focus:ring-indigo-300 focus:outline-none"
                    />
                  </div>

                  {/* Material / Cloth Search + Barcode Scanner */}
                  <div className="min-w-[240px] flex-1 relative inventory-dropdown">
                    <label className="mb-1 block text-xs font-medium text-gray-500">Cloth / Material</label>
                    <div className="flex flex-col gap-1">
                      {/* Barcode Scanner Row */}
                      <div className="relative flex items-center">
                        <span className="absolute left-2 text-gray-400 pointer-events-none">
                          <Scan size={13} />
                        </span>
                        <input
                          type="text"
                          name="barcodeScan"
                          placeholder="Scan barcode & press Enter..."
                          onKeyDown={e => handleBarcodeScan(itemIndex, e)}
                          className={`block w-full rounded-md border py-1 pl-7 pr-3 text-xs transition-all duration-300 focus:outline-none focus:ring-1 ${
                            scanSuccessIndex === itemIndex
                              ? 'border-green-500 bg-green-50 ring-green-400 text-green-700 font-bold'
                              : 'border-gray-300 bg-gray-50 focus:border-indigo-400 focus:ring-indigo-300'
                          }`}
                          title="Focus here, then scan barcode with scanner. Press Enter to confirm."
                        />
                        {scanSuccessIndex === itemIndex && (
                          <span className="absolute right-2 text-green-600 text-xs font-bold animate-pulse">✓ Found!</span>
                        )}
                      </div>
                      {/* Text Search Row */}
                      <div className="relative">
                        <span className="absolute left-2 top-1.5 text-gray-400 pointer-events-none">
                          <Search size={13} />
                        </span>
                        <input
                          type="text"
                          name="clothName"
                          value={activeInventoryDropdownIndex === itemIndex ? (inventorySearchTerms[itemIndex] ?? '') : (item.clothName || '')}
                          onChange={e => {
                            handleItemChange(itemIndex, e);
                            handleInventorySearch(itemIndex, e.target.value);
                          }}
                          onFocus={() => handleInventorySearch(itemIndex, item.clothName || '')}
                          placeholder="Search by name or item code..."
                          className="block w-full rounded-md border border-gray-300 py-1 pl-7 pr-3 text-sm focus:border-indigo-400 focus:ring-1 focus:ring-indigo-300 focus:outline-none"
                          autoComplete="off"
                        />
                      </div>
                    </div>
                    {activeInventoryDropdownIndex === itemIndex && (
                      <div className="absolute z-50 left-0 top-full mt-1 w-full max-h-52 overflow-y-auto bg-white border border-indigo-200 rounded-lg shadow-xl">
                        {(() => {
                          const searchTerm = (inventorySearchTerms[itemIndex] || '').toLowerCase().trim();
                          const filtered = inventory
                            .filter(inv => inv.isActive !== false)
                            .filter(inv => !searchTerm ||
                              inv.name.toLowerCase().includes(searchTerm) ||
                              inv.itemCode?.toLowerCase().includes(searchTerm) ||
                              inv.barcodeValue?.toLowerCase().includes(searchTerm)
                            )
                            .slice(0, 12);
                          if (inventory.length === 0) return (
                            <div className="px-3 py-4 text-center text-xs text-gray-500 italic">No inventory items available. Add items in the Inventory module.</div>
                          );
                          if (filtered.length === 0) return (
                            <div className="px-3 py-4 text-center text-xs text-gray-500 italic">No match for "{searchTerm}"</div>
                          );
                          return filtered.map(inv => (
                            <div
                              key={inv.id}
                              onClick={() => selectInventoryItem(itemIndex, inv)}
                              className="px-3 py-2 cursor-pointer hover:bg-indigo-50 border-b border-gray-50 last:border-0 group"
                            >
                              <div className="text-sm font-bold text-gray-800 group-hover:text-indigo-700">{inv.name}</div>
                              <div className="flex justify-between items-center text-xs text-gray-500 mt-0.5">
                                <span className="font-mono bg-gray-100 px-1.5 py-0.5 rounded text-gray-600">{inv.itemCode || '—'}</span>
                                {isSharedInventoryItem(inv) && (
                                  <span className="font-bold text-slate-500">From {inv.branchName || getBranchName(inv.branchId)}</span>
                                )}
                                <span>Stock: <span className={(inv.quantity || 0) > 0 ? "text-green-600 font-bold" : "text-red-500 font-bold"}>{inv.quantity || 0}</span></span>
                                <span className="font-bold text-indigo-600">Rs. {inv.wholesalePrice || inv.mrp || inv.unitPrice || 0}</span>
                              </div>
                            </div>
                          ));
                        })()}
                      </div>
                    )}
                  </div>

                  <div className="w-24">
                    <label className="mb-1 block text-xs font-medium text-gray-500">Cloth Size</label>
                    <input
                      type="number"
                      name="clothSize"
                      value={item.clothSize || ''}
                      onChange={e => handleItemChange(itemIndex, e)}
                      min="0"
                      step="0.01"
                      className="block w-full rounded-md border border-gray-300 py-1.5 px-3 text-sm font-bold text-indigo-600 focus:border-primary-500 focus:ring-primary-500"
                    />
                  </div>
                  <div className="w-24">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Quantity</label>
                    <input type="number" name="quantity" value={item.quantity} onChange={e => handleItemChange(itemIndex, e)} min="1" required className="block w-full border border-gray-300 rounded-md py-1.5 px-3 text-sm focus:ring-primary-500 focus:border-primary-500" />
                  </div>
                  <div className="w-32">
                    <label className="block text-xs font-medium text-gray-500 mb-1">Price Per Unit</label>
                    <div className="relative rounded-md shadow-sm">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none"><span className="text-gray-500 sm:text-sm">Rs.</span></div>
                      <input type="number" name="pricePerUnit" value={item.pricePerUnit || 0} onChange={e => handleItemChange(itemIndex, e)} min="0" step="0.01" className="block w-full rounded-md border border-gray-300 py-1.5 px-3 pl-9 text-sm font-bold text-slate-700 focus:border-primary-500 focus:ring-primary-500" />
                    </div>
                  </div>
                  {/* Stitching Fee field */}
                  <div className="w-32">
                    <label className="block text-xs font-medium text-gray-500 mb-1 flex items-center gap-1">
                      <Scissors size={11} className="text-purple-400" /> Stitching Fee
                    </label>
                    <div className="relative rounded-md shadow-sm">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none"><span className="text-gray-500 sm:text-sm">Rs.</span></div>
                      <input
                        type="number"
                        name="stitchFee"
                        value={item.stitchFee || 0}
                        onChange={e => handleItemChange(itemIndex, e)}
                        min="0"
                        step="0.01"
                        placeholder="0"
                        className="block w-full rounded-md border border-purple-200 bg-purple-50 py-1.5 px-3 pl-9 text-sm font-bold text-purple-700 focus:border-purple-400 focus:ring-purple-300 focus:ring-1 focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="w-28 text-right">
                    <label className="block text-xs font-medium text-gray-500 mb-2">Subtotal</label>
                    <span className="font-bold text-gray-800">Rs. {(((item.clothSize || 0) * (item.pricePerUnit || 0) * (item.quantity || 1)) + ((item.stitchFee || 0) * (item.quantity || 1))).toFixed(2)}</span>
                  </div>
                  <div className="flex-none ml-auto pt-5">
                    {order.items.length > 1 && (
                      <button type="button" onClick={() => removeItem(itemIndex)} className="text-red-500 hover:text-red-700 bg-white p-2 rounded-full border border-transparent hover:border-red-200 hover:bg-red-50 transition-colors"><Trash2 size={18} /></button>
                    )}
                  </div>
                </div>
                <div className="p-4 bg-white grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div>
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <Ruler className="w-4 h-4 text-gray-400 mr-2" />
                      <h4 className="text-sm font-medium text-gray-600">Measurements</h4>
                      <button type="button" onClick={() => void copyDressMeasurements(itemIndex)} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50" title="Copy this dress's measurements">
                        <Copy size={13} /> Copy
                      </button>
                      <button type="button" onClick={() => void pasteDressMeasurements(itemIndex)} className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100" title="Paste copied measurements into this dress">
                        <ClipboardPaste size={13} /> Paste
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      {item.measurements.map((meas, measIndex) => (
                        <div key={meas.id} className="relative">
                          <div className="flex items-center bg-gray-50 border border-gray-200 rounded-md px-2 py-1 shadow-sm focus-within:border-indigo-400 focus-within:ring-1 focus-within:ring-indigo-300">
                            {/* <span className="text-[10px] font-bold text-gray-400 mr-2 uppercase">{meas.name}:</span> */}
                            <input
                              type="text"
                              name={`meas_val_${itemIndex}_${measIndex}`}
                              placeholder="Value"
                              value={meas.value}
                              autoComplete="off"
                              autoCorrect="off"
                              autoCapitalize="off"
                              spellCheck={false}
                              data-measurement-input={`${itemIndex}-${measIndex}`}
                              onChange={e => handleMeasurementChange(itemIndex, measIndex, e)}
                              onKeyDown={e => handleMeasurementKeyDown(e, itemIndex, measIndex)}
                              onFocus={() => {
                                if (meas.value && meas.value.trim() !== '') {
                                  const suggestions = generateMeasurementSuggestions(meas.value);
                                  if (suggestions.length > 0) {
                                    setMeasurementInput({ itemIndex, measIndex, isOpen: true, suggestions, selectedIndex: 0 });
                                  }
                                }
                              }}
                              className="w-16 bg-white border border-gray-300 rounded px-1.5 py-0.5 text-sm text-gray-900 font-semibold focus:outline-none focus:border-indigo-500"
                            />
                            <button
                              type="button"
                              onClick={() => removeMeasurement(itemIndex, measIndex)}
                              className="ml-1 text-gray-400 hover:text-red-500 transition-colors p-0.5"
                              title="Remove measurement"
                            >
                              <XCircle size={14} />
                            </button>
                          </div>
                          {measurementInput.isOpen && measurementInput.itemIndex === itemIndex && measurementInput.measIndex === measIndex && (
                            <div
                              ref={measurementSuggestionsRef}
                              className="absolute left-0 top-full mt-1.5 z-50 min-w-[140px] bg-white rounded-lg shadow-2xl border border-indigo-200 py-1 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-100"
                            >
                              <div className="px-2.5 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider bg-gray-50 border-b border-gray-100 flex items-center justify-between">
                                <span>Fraction</span>
                                <span className="text-[9px] text-gray-400 font-normal">↵ Select</span>
                              </div>
                              <div className="flex flex-col divide-y divide-gray-50">
                                {measurementInput.suggestions.map((suggestion, idx) => {
                                  const isSelected = idx === measurementInput.selectedIndex;
                                  const isQuarter = suggestion.value.includes('¼');
                                  const isHalf = suggestion.value.includes('½');
                                  const isThreeQuarter = suggestion.value.includes('¾');
                                  const badgeText = isQuarter ? '¼ (.25)' : isHalf ? '½ (.50)' : isThreeQuarter ? '¾ (.75)' : 'Exact';

                                  return (
                                    <button
                                      key={suggestion.id}
                                      type="button"
                                      onMouseDown={(e) => {
                                        e.preventDefault();
                                        selectMeasurementSuggestion(itemIndex, measIndex, suggestion);
                                      }}
                                      className={`w-full text-left px-2.5 py-1.5 text-xs font-semibold transition-colors flex items-center justify-between gap-2 ${
                                        isSelected
                                          ? 'bg-indigo-600 text-white'
                                          : 'text-gray-700 hover:bg-indigo-50 hover:text-indigo-700'
                                      }`}
                                    >
                                      <span className="font-mono text-sm font-bold">{suggestion.value}</span>
                                      <span
                                        className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                          isSelected
                                            ? 'bg-indigo-700 text-indigo-100'
                                            : isQuarter || isHalf || isThreeQuarter
                                            ? 'bg-indigo-50 text-indigo-600 font-bold'
                                            : 'bg-gray-100 text-gray-500'
                                        }`}
                                      >
                                        {badgeText}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => addMeasurement(itemIndex)}
                        className="flex items-center justify-center px-3 py-1 text-xs font-medium text-primary-600 bg-primary-50 border border-dashed border-primary-300 rounded-md hover:bg-primary-100"
                      >
                        <PlusCircle size={14} className="mr-1" /> Add
                      </button>
                    </div>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <label className="mb-2 block text-sm font-medium text-gray-600" htmlFor={`internal-note-${itemIndex}`}>Internal notes</label>
                      <textarea
                        id={`internal-note-${itemIndex}`}
                        name="note"
                        value={item.note || ''}
                        onChange={(e) => handleItemChange(itemIndex, e)}
                        placeholder="Staff notes. These will not appear on the cut sheet."
                        className="h-20 w-full resize-none rounded-md border border-gray-300 p-2 text-sm focus:border-primary-500 focus:ring-primary-500"
                      />
                    </div>
                    <div>
                    <div className="flex items-center mb-2"><FileText className="w-4 h-4 text-gray-400 mr-2" /><label htmlFor={`cut-sheet-note-${itemIndex}`} className="text-sm font-medium text-gray-600">Cut sheet notes</label></div>
                    <div className="relative">
                      <textarea
                        id={`cut-sheet-note-${itemIndex}`}
                        name="cutSheetNote"
                        value={item.cutSheetNote || ''}
                        onChange={(e) => { handleItemChange(itemIndex, e); setActiveNoteSuggestionsIndex(itemIndex); }}
                        onFocus={() => setActiveNoteSuggestionsIndex(itemIndex)}
                        onBlur={() => setActiveNoteSuggestionsIndex((current) => current === itemIndex ? null : current)}
                        placeholder="Instructions to print on the cut sheet..."
                        className="w-full h-20 border border-gray-300 rounded-md p-2 text-sm focus:ring-primary-500 focus:border-primary-500 resize-none"
                      />
                      {activeNoteSuggestionsIndex === itemIndex && (() => {
                        const note = item.cutSheetNote || '';
                        const query = note.slice(note.lastIndexOf('\n') + 1).trim().toLowerCase();
                        const matches = (suggestionCatalog?.quickNotes ?? ORDER_NOTE_SUGGESTIONS).filter((phrase) => !query || phrase.toLowerCase().includes(query));
                        return matches.length > 0 ? (
                          <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-40 overflow-y-auto rounded-lg border border-indigo-200 bg-white p-1 shadow-xl">
                            <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">Quick note suggestions</div>
                            {matches.map((phrase) => (
                              <button key={phrase} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => selectOrderNoteSuggestion(itemIndex, phrase)} className="block w-full rounded-md px-2.5 py-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700">
                                {phrase}
                              </button>
                            ))}
                          </div>
                        ) : null;
                      })()}
                    </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <button type="button" onClick={addItem} className="mt-6 flex items-center justify-center w-full py-3 border-2 border-dashed border-gray-300 rounded-lg text-gray-600 hover:border-primary-500 hover:text-primary-600 transition-colors font-medium"><PlusCircle size={20} className="mr-2" /> Add Another Item</button>
        </div>

        <div className="flex flex-col lg:flex-row gap-8">
          <div className="flex-1 p-6 border rounded-lg bg-gray-50 h-fit">
            <div className="flex items-center mb-4"><Calculator className="w-5 h-5 text-gray-500 mr-2" /><h2 className="text-xl font-semibold">Payment Details</h2></div>
            <div className="mb-6">
              <label className="block text-sm font-medium text-gray-700">Discount ({discountMode === 'percent' ? '%' : 'Rs.'})</label>
              <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                <input
                  type="number"
                  value={discountInput}
                  onChange={(event) => handleDiscountInputChange(event.target.value)}
                  min="0"
                  max={discountMode === 'percent' ? 100 : undefined}
                  step="0.01"
                  className="block w-full border border-gray-300 rounded-md shadow-sm py-2 px-3 focus:ring-primary-500 focus:border-primary-500"
                />
                <div className="inline-flex h-11 shrink-0 overflow-hidden rounded-md border-2 border-slate-900 bg-white">
                  <button
                    type="button"
                    onClick={() => handleDiscountModeChange('amount')}
                    className={`w-16 border-r-2 border-slate-900 text-sm font-black ${discountMode === 'amount' ? 'bg-slate-900 text-white' : 'bg-white text-slate-900 hover:bg-slate-50'}`}
                  >
                    Rs.
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDiscountModeChange('percent')}
                    className={`w-16 text-lg font-black ${discountMode === 'percent' ? 'bg-slate-900 text-white' : 'bg-white text-slate-900 hover:bg-slate-50'}`}
                  >
                    %
                  </button>
                </div>
              </div>
              {discountMode === 'percent' && (
                <p className="mt-2 text-xs font-semibold text-slate-500">
                  Discount calculated: Rs. {(order.discount || 0).toFixed(2)}
                </p>
              )}
            </div>
            <div className="border-t border-gray-200 pt-4">
              <h3 className="text-sm font-medium text-gray-700 mb-3">Payment History</h3>
              <div className="bg-white border rounded-md overflow-hidden mb-4">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Date</th>
                      <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Method</th>
                      <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Amount</th>
                      <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {order.payments && order.payments.length > 0 ? (
                      order.payments.map((p) => (
                        <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                          <td className="px-3 py-2 text-sm text-gray-700 whitespace-nowrap">{p.date}</td>
                          <td className="px-3 py-2 text-sm font-medium">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] uppercase ${p.method === 'Bank Transfer' ? 'bg-purple-100 text-purple-700' :
                                p.method === 'Card' ? 'bg-orange-100 text-orange-700' :
                                  'bg-green-100 text-green-700'
                                }`}>
                                {p.method || 'Cash'}{p.subName ? ` (${p.subName})` : ''}
                              </span>
                              {(p.serverId || p.id) && deliveries
                                .filter((delivery) => delivery.initiatingPaymentId === (p.serverId || p.id) || delivery.paymentAllocations.some((allocation) => allocation.paymentId === (p.serverId || p.id)))
                                .map((delivery) => <span key={delivery.id} className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                                  <Check size={11} />{delivery.initiatingPaymentId === (p.serverId || p.id) ? `Delivered · ${delivery.subName}` : `Applied · ${delivery.subName}`}
                                </span>)}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-sm text-gray-700 text-right font-bold">Rs. {p.amount.toFixed(2)}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              {orderSubNames.length > 0 && persistedOrder?.serverId && accessToken && <button
                                type="button"
                                onClick={() => setDeliveryPayment(p)}
                                disabled={!p.serverId || isDirtyRef.current || deliveryHistoryLoading || Boolean(deliveryLoadError)}
                                title={isDirtyRef.current ? 'Save order changes before recording a handover' : deliveryHistoryLoading ? 'Loading member delivery history' : deliveryLoadError ? 'Delivery history must load before recording a handover' : 'Record delivered dresses or apply this payment to a member balance'}
                                aria-label={`Record delivery or apply payment for ${p.subName || p.date}`}
                                className="rounded p-1 text-emerald-600 transition-colors hover:bg-emerald-50 hover:text-emerald-800 disabled:cursor-not-allowed disabled:opacity-40"
                              ><Check size={17} /></button>}
                              <button
                                type="button"
                                onClick={() => handleRemovePayment(p.id)}
                                disabled={deliveryPaymentIds.has(p.serverId || p.id)}
                                title={deliveryPaymentIds.has(p.serverId || p.id) ? 'Payment is linked to a member delivery and is locked' : 'Remove payment'}
                                className="text-red-400 transition-colors hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-35"
                              >
                              <Trash2 size={16} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-sm text-gray-400 italic">No payments recorded yet.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {deliveryHistoryLoading && <p className="mb-3 text-xs text-slate-500">Loading member delivery history…</p>}
              {deliveryLoadError && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">Member delivery history could not be loaded: {deliveryLoadError}</div>}
              {memberDeliverySummaries.length > 0 && <section className="mb-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div><h4 className="text-sm font-bold text-slate-800">Member delivery & balance</h4><p className="text-xs text-slate-500">Dresses handed over and payments applied to each member.</p></div>
                </div>
                <div className="space-y-3">
                  {memberDeliverySummaries.map(({ name, memberDeliveries, orderedQuantity, deliveredQuantity }) => <div key={name} className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div><span className="font-semibold text-slate-900">{name}</span><span className="ml-2 text-xs text-slate-500">{deliveredQuantity} of {orderedQuantity} dress(es) delivered</span></div>
                      <span className={`rounded-full px-2 py-1 text-[10px] font-bold uppercase ${deliveredQuantity >= orderedQuantity && orderedQuantity > 0 ? 'bg-emerald-100 text-emerald-800' : deliveredQuantity > 0 ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-600'}`}>
                        {deliveredQuantity >= orderedQuantity && orderedQuantity > 0 ? 'All delivered' : deliveredQuantity > 0 ? 'Part delivered' : 'Not delivered'}
                      </span>
                    </div>
                    {memberDeliveries.length > 0 ? <div className="mt-3 space-y-2 border-t border-slate-100 pt-2">
                      {memberDeliveries.map((delivery) => <div key={delivery.id} className="rounded-md bg-slate-50 px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-emerald-800">Delivered {new Date(delivery.deliveredAt).toLocaleString()}</strong><span>Received by: <strong>{delivery.receivedBy}</strong></span></div>
                        <p className="mt-1 text-slate-700">{delivery.items.map((item) => `${item.quantity} × ${item.dressType}`).join(' · ')} · Subtotal {`Rs. ${delivery.subtotalAmount.toFixed(2)}`}</p>
                        {delivery.paymentAllocations.map((allocation) => <p key={`${delivery.id}-${allocation.paymentId}`} className="mt-1 text-slate-600">Paid {new Date(`${allocation.paymentDate}T00:00:00`).toLocaleDateString()} · {allocation.method || 'Payment'}{allocation.payerName ? ` by ${allocation.payerName}` : ''}: Rs. {allocation.amount.toFixed(2)}</p>)}
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-200 pt-1"><span>Responsible for balance: <strong>{delivery.balanceResponsibleSubName || '—'}</strong>{delivery.guarantorName ? ` · Guarantor: ${delivery.guarantorName}${delivery.guarantorPhone ? ` (${delivery.guarantorPhone})` : ''}` : ''}</span><strong className={delivery.balanceDue > 0 ? 'text-amber-800' : 'text-emerald-700'}>{delivery.balanceDue > 0 ? `Balance due Rs. ${delivery.balanceDue.toFixed(2)}` : 'Paid in full'}</strong></div>
                      </div>)}
                    </div> : <p className="mt-2 text-xs text-slate-500">No dresses have been handed over to this member yet.</p>}
                  </div>)}
                </div>
              </section>}

              {/* Enhanced Payment Entry Bar */}
              <div className="bg-[#f0f7ff] p-4 rounded-xl border border-blue-100 shadow-sm space-y-4">
                <div className="flex gap-4 items-end">
                  <div className="flex-1">
                    <div className="flex justify-between items-center mb-1">
                      <label className="block text-sm font-bold text-blue-600">Amount</label>
                      {balance > 0 && (
                        <span className="text-xs font-bold text-amber-700 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full">
                          Auto-filled Balance Due
                        </span>
                      )}
                    </div>
                    <input
                      type="number"
                      value={newPayment.amount}
                      onChange={e => setNewPayment({ ...newPayment, amount: e.target.value })}
                      max={balance}
                      className="block w-full bg-white border-2 border-slate-900 rounded-lg py-2.5 px-3 text-lg font-bold text-slate-800 focus:ring-0 focus:border-blue-600 transition-all outline-none md:max-w-md"
                      placeholder="0.00"
                    />
                  </div>
                  <div className="w-48">
                    <label className="block text-sm font-bold text-blue-600 mb-1">Date</label>
                    <input
                      type="date"
                      value={newPayment.date}
                      onChange={e => setNewPayment({ ...newPayment, date: e.target.value })}
                      className="block w-full bg-white border-2 border-slate-200 rounded-lg py-2.5 px-3 text-sm font-medium text-slate-700 focus:border-blue-500 outline-none transition-all"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddPayment}
                    className="bg-blue-600 text-white px-8 py-3 rounded-lg text-base font-black uppercase tracking-tight hover:bg-blue-700 active:scale-95 transition-all shadow-md h-[50px] flex items-center justify-center whitespace-nowrap"
                  >
                    Add Payment
                  </button>
                </div>

                {/* Payment Method Selector */}
                <div className="flex items-center gap-3 pt-2">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-widest mr-2">Method:</span>
                  {(['Bank Transfer', 'Card', 'Cash'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setNewPayment({ ...newPayment, method: m })}
                      className={`px-4 py-2 rounded-lg text-xs font-black uppercase transition-all border-2 ${newPayment.method === m
                        ? 'bg-slate-900 border-slate-900 text-white shadow-md'
                        : 'bg-white border-slate-200 text-slate-500 hover:border-slate-300'
                        }`}
                    >
                      {m}
                    </button>
                  ))}
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-500">
                    Paid by
                  <select
                    value={newPayment.subName}
                    onChange={e => setNewPayment({ ...newPayment, subName: e.target.value })}
                    className="min-w-[180px] bg-white border-2 border-slate-200 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 focus:border-blue-500 focus:outline-none"
                    aria-label="Person who paid"
                  >
                    <option value="">Payer not specified</option>
                    {orderSubNames.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                  </label>
                </div>
              </div>
            </div>
          </div>
          <div className="w-full lg:w-96 bg-white border border-gray-200 rounded-lg shadow-sm p-6 flex flex-col">
            <h3 className="text-lg font-bold text-slate-800 mb-4 border-b pb-2 flex items-center justify-between">
              Payment Summary
            </h3>
            <div className="space-y-4">
              <div className="flex justify-between items-center text-gray-500 font-medium">
                <span>Material Subtotal</span>
                <span>Rs. {order.items.reduce((s, i) => s + ((i.clothSize || 0) * (i.pricePerUnit || 0) * (i.quantity || 1)), 0).toFixed(2)}</span>
              </div>
              {totalStitchFee > 0 && (
                <div className="flex justify-between items-center text-purple-600 font-medium">
                  <span className="flex items-center gap-1"><Scissors size={13} /> Stitching Fee</span>
                  <span>Rs. {totalStitchFee.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center text-gray-700 font-semibold border-t border-gray-100 pt-2">
                <span>Subtotal</span>
                <span>Rs. {grandTotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between items-center text-gray-500 font-medium">
                <span>Discount</span>
                <span className="text-red-500">- Rs. {(order.discount || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between items-center text-green-600 border-b border-gray-100 pb-4 font-bold">
                <span>Total Paid</span>
                <span>- Rs. {totalPaid.toFixed(2)}</span>
              </div>

              <div className="flex justify-between items-center pt-2">
                <span className="text-lg font-black text-slate-800 uppercase tracking-tighter">Final Amount</span>
                <span className="text-3xl font-black text-indigo-600">Rs. {roundedFinalAmount.toLocaleString()}</span>
              </div>

              <div className={`flex justify-between items-center mt-4 p-4 rounded-xl border-2 transition-all ${balance > 0
                ? 'bg-orange-50 border-orange-200 text-orange-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}>
                <span className="text-sm font-black uppercase tracking-wider">
                  {balance > 0 ? 'Balance Due' : 'Fully Paid'}
                </span>
                <span className="text-xl font-black">
                  Rs. {balance > 0 ? balance.toLocaleString() : '0.00'}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end space-x-4 pt-6 border-t items-center">
          <button
            type="button"
            onClick={handleHoldSubmit}
            disabled={Boolean(savingAction)}
            className={`flex items-center px-6 py-2.5 rounded-md font-bold transition-all border-2 ${order.status === 'Hold' ? 'bg-amber-500 border-amber-500 text-white' : 'bg-white border-amber-500 text-amber-600 hover:bg-amber-50'}`}
          >
            {savingAction === 'hold' ? <><Loader2 aria-hidden="true" className="mr-2 h-4 w-4 motion-safe:animate-spin" /> Saving...</> : 'Hold'}
          </button>
          <button
            type="button"
            onClick={() => {
              markDirty();
              setOrder(prev => ({ ...prev, status: 'Due' }));
            }}
            className={`flex items-center px-6 py-2.5 rounded-md font-bold transition-all border-2 ${order.status === 'Due' ? 'bg-red-600 border-red-600 text-white' : 'bg-white border-red-600 text-red-600 hover:bg-red-50'}`}
          >
            Due
          </button>
          <button
            type="button"
            disabled={balance > 0}
            onClick={() => {
              if (balance > 0) {
                alert(`Cannot deliver order with an outstanding balance of Rs. ${balance.toFixed(2)}. Please click "Add Payment" first.`);
                return;
              }
              markDirty();
              setOrder(prev => ({ ...prev, status: 'Delivered' }));
            }}
            title={balance > 0 ? `Settle the outstanding Rs. ${balance.toFixed(2)} payment before delivering.` : 'Mark order as delivered'}
            className={`flex items-center px-6 py-2.5 rounded-md font-bold transition-all border-2 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 ${order.status === 'Delivered' ? 'bg-green-600 border-green-600 text-white' : 'bg-white border-green-600 text-green-600 hover:bg-green-50'}`}
          >
            Deliver
          </button>
          <div className="w-px h-8 bg-gray-200 mx-2"></div>
          <button type="button" onClick={() => navigate('Orders')} className="flex items-center px-6 py-2.5 text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 shadow-sm font-medium"><XCircle size={20} className="mr-2" /> Cancel</button>
          <button type="submit" disabled={Boolean(savingAction)} className="flex items-center px-6 py-2.5 text-white bg-primary-600 rounded-md hover:bg-primary-700 shadow-sm font-medium disabled:opacity-60">
            {savingAction === 'submit' ? <><Loader2 aria-hidden="true" size={20} className="mr-2 motion-safe:animate-spin" /> Saving...</> : <><Save size={20} className="mr-2" /> {orderId ? 'Update & Print Order' : 'Save & Print Order'}</>}
          </button>
        </div>
      </form>
      {isCustomerModalOpen && (
        <CustomerForm
          onSave={handleSaveCustomer}
          onCancel={() => setIsCustomerModalOpen(false)}
        />
      )}
      {deliveryPayment && accessToken && persistedOrder?.serverId && <OrderDeliveryModal
        order={order}
        payment={deliveryPayment}
        deliveries={deliveries}
        accessToken={accessToken}
        onClose={() => setDeliveryPayment(null)}
        onUpdated={(delivery) => setDeliveries((current) => [delivery, ...current.filter((entry) => entry.id !== delivery.id)])}
      />}
    </div>
  );
};

export default OrderForm;
