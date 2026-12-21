
import React, { useState, useContext, useMemo, useRef, useEffect } from 'react';
import { AppContext } from '../context/AppContext';
import { DEFAULT_WORK_LOG_PRICES, Employee, EmployeeAttendance, ManagerSettlement, WorkLog, SalaryPayment, DRESS_TYPES } from '../types';
import { PlusCircle, Search, User, Phone, DollarSign, Calendar, Clock, Printer, Trash2, ArrowLeft, Save, X, Scissors, List, Filter, CheckCircle2 } from 'lucide-react';
import DressTypeDropdown from './DressTypeDropdown';
import { printTailorLabel } from '../utils/labelPrinter';
import AdminFilterBar from './AdminFilterBar';
import { downloadDataUri } from '../utils/downloads';
import { loadJsPDF } from '../utils/pdfLoaders';
import {
    BRANCH_PIECE_LABEL,
    WORKED_DAY_LABEL,
    computeBranchManagerSalaryBreakdown,
    getBranchEmployeeRateForDate,
    getManagerDailyRateForDate,
    isRecordInActiveManagerCycle,
} from '../utils/branchRateUtils';
import {
    checkInCloudEmployee,
    checkOutCloudEmployee,
    fetchCloudEmployeeAttendanceHistory,
    fetchCloudTodayAttendance,
    setCloudEmployeeHourlyRate,
} from '../utils/cloudApi';
const TEMP_ID_PREFIX = 'EMP';

const EmployeeManagement: React.FC = () => {
    const today = new Date().toISOString().split('T')[0];
    const businessToday = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const context = useContext(AppContext);
    const [view, setView] = useState<'list' | 'detail'>('list');
    const [listSection, setListSection] = useState<'employees' | 'attendance'>('employees');
    const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
    const [searchTerm, setSearchTerm] = useState('');
    const [attendanceRows, setAttendanceRows] = useState<EmployeeAttendance[]>([]);
    const [attendanceHistory, setAttendanceHistory] = useState<Record<string, EmployeeAttendance[]>>({});
    const [expandedAttendanceEmployeeId, setExpandedAttendanceEmployeeId] = useState<string | null>(null);
    const [isAttendanceLoading, setIsAttendanceLoading] = useState(false);
    const [attendanceActionId, setAttendanceActionId] = useState<string | null>(null);
    const [attendanceError, setAttendanceError] = useState<string | null>(null);
    const [attendanceModalState, setAttendanceModalState] = useState<{
        employeeId: string;
        employeeName: string;
        action: 'check-in' | 'check-out';
        date: string;
        time: string;
    } | null>(null);

    // Add Employee Modal State
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [newEmployee, setNewEmployee] = useState<{
        name: string,
        phone: string,
        type: 'CutBase' | 'HourBase' | 'BranchEmployee',
        employeeBranchId: string,
        salarySourceBranchId: string,
        branchPieceRate: string,
        branchPieceRateEffectiveFrom: string,
    }>({
        name: '',
        phone: '',
        type: 'CutBase',
        employeeBranchId: '',
        salarySourceBranchId: '',
        branchPieceRate: '',
        branchPieceRateEffectiveFrom: today,
    });

    // Edit Modal States
    const [editingWorkLog, setEditingWorkLog] = useState<{ logId: string, employeeId: string } | null>(null);
    const [editingPayment, setEditingPayment] = useState<{ payId: string, employeeId: string } | null>(null);



    // Work Entry State
    const [workEntry, setWorkEntry] = useState({
        dressType: 'Hourly Work', // Default for HourBase
        quantity: 0,
        unitPrice: 0,
        startHour: '',
        endHour: '',
        salaryPerHour: 0,
        date: today
    });

    // Payment Entry State
    const [paymentEntry, setPaymentEntry] = useState({
        amount: '',
        date: today,
        note: ''
    });

    const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);

    // Filtering State for Detail View
    const [dateFilter, setDateFilter] = useState({ from: '', to: '' });
    const [isDressBreakdownOpen, setIsDressBreakdownOpen] = useState(false);
    const [managerWorkTab, setManagerWorkTab] = useState<'day' | 'cutbase'>('day');
    const [managerAttendanceDates, setManagerAttendanceDates] = useState<string[]>([]);
    const [isSettleModalOpen, setIsSettleModalOpen] = useState(false);
    const [settleForm, setSettleForm] = useState({ amount: '', date: today, note: 'Weekly Salary Paid' });
    const [isSettlingWeek, setIsSettlingWeek] = useState(false);


    if (!context) return <div>Loading...</div>;
    const {
        employees,
        orders,
        setEmployees,
        saveEmployeeRecord,
        saveEmployeeWorkLog,
        deleteEmployeeWorkLog,
        saveEmployeeSalaryPayment,
        deleteEmployeeSalaryPayment,
        clearEmployeeSalaryDetails,
        deleteEmployeeRecord,
        isAllBranchesScope,
        getBranchName,
        branches,
        activeBranchId,
        currentUser,
        accessToken,
        dressPrices,
        refreshCloudData,
    } = context;

    const dressTypeOptions = useMemo(() => (
        dressPrices.length > 0 ? dressPrices.map((item) => item.name) : DRESS_TYPES
    ), [dressPrices]);

    const dressPriceMap = useMemo(() => {
        const map = new Map<string, number>(Object.entries(DEFAULT_WORK_LOG_PRICES));
        dressPrices.forEach((item) => {
            map.set(item.name, Number(item.unitPrice || 0));
        });
        return map;
    }, [dressPrices]);

    // --- Helpers ---

    const calculateTotalEarnings = (logs: WorkLog[] = []) => (logs || []).reduce((sum, log) => sum + (log.totalAmount || 0), 0);
    const calculateTotalPaid = (payments: SalaryPayment[] = []) => (payments || []).reduce((sum, pay) => sum + (pay.amount || 0), 0);
    const sortSalaryPaymentsNewestFirst = (payments: SalaryPayment[] = []) => [...payments].sort((a, b) => {
        const paymentDateOrder = (b.date || '').localeCompare(a.date || '');
        if (paymentDateOrder !== 0) return paymentDateOrder;
        return (Date.parse(b.timestamp || '') || 0) - (Date.parse(a.timestamp || '') || 0);
    });
    const getInitialPieceRates = () => {
        const rates: Record<string, number> = {};
        dressPriceMap.forEach((price, name) => {
            rates[name] = price;
        });
        return rates;
    };
    const getWritableBranchId = () => activeBranchId === 'all' ? currentUser?.branchId || branches[0]?.id || '' : activeBranchId;
    const isPieceBasedEmployee = (type?: Employee['type']) => !type || type === 'CutBase' || type === 'BranchEmployee';
    const createTempEmployeeId = () => `${TEMP_ID_PREFIX}${Date.now()}${Math.floor(Math.random() * 1000)}`;

    const selectedEmployee = useMemo(() =>
        employees.find(e => e.id === selectedEmployeeId),
        [employees, selectedEmployeeId]);
    const [hourlyRateInput, setHourlyRateInput] = useState('');
    const [savedHourlyRate, setSavedHourlyRate] = useState(0);
    const [hourlyHistoryLoading, setHourlyHistoryLoading] = useState(false);
    const [hourlyRateSaving, setHourlyRateSaving] = useState(false);

    useEffect(() => {
        setHourlyRateInput(selectedEmployee?.type === 'HourBase' && selectedEmployee.hourlyRate
            ? String(selectedEmployee.hourlyRate) : '');
        setSavedHourlyRate(selectedEmployee?.hourlyRate || 0);
    }, [selectedEmployee?.id, selectedEmployee?.type, selectedEmployee?.hourlyRate]);

    useEffect(() => {
        if (view !== 'detail' || selectedEmployee?.type !== 'HourBase' || !accessToken) return;
        const id = selectedEmployee.id;
        let cancelled = false;
        setHourlyHistoryLoading(true);
        setAttendanceError(null);
        fetchCloudEmployeeAttendanceHistory(accessToken, id)
            .then(rows => { if (!cancelled) setAttendanceHistory(current => ({ ...current, [id]: rows })); })
            .catch(error => { if (!cancelled) setAttendanceError(error instanceof Error ? error.message : 'Unable to load attendance'); })
            .finally(() => { if (!cancelled) setHourlyHistoryLoading(false); });
        return () => { cancelled = true; };
    }, [view, selectedEmployee?.id, selectedEmployee?.type, accessToken]);

    useEffect(() => {
        if (view !== 'detail' || !selectedEmployee || selectedEmployee.type !== 'BranchEmployee' || !accessToken) {
            setManagerAttendanceDates([]);
            return;
        }
        let cancelled = false;
        fetchCloudEmployeeAttendanceHistory(accessToken, selectedEmployee.id)
            .then((rows) => {
                if (cancelled) return;
                const checkedInDates = rows
                    .filter((row) => Boolean(row.checkInAt))
                    .map((row) => row.date);
                setManagerAttendanceDates(checkedInDates);
            })
            .catch(() => {
                if (!cancelled) setManagerAttendanceDates([]);
            });
        return () => {
            cancelled = true;
        };
    }, [view, selectedEmployee?.id, selectedEmployee?.type, accessToken]);

    const filteredEmployees = useMemo(() => {
        if (!searchTerm) return employees;
        const lower = searchTerm.toLowerCase();
        return employees.filter(e => e.name.toLowerCase().includes(lower) || e.phone.includes(lower));
    }, [employees, searchTerm]);

    const getScopedBranchQuery = () => activeBranchId && activeBranchId !== 'all' ? activeBranchId : undefined;
    const formatAttendanceTime = (value?: string | null) => {
        if (!value) return '-';
        return new Date(value).toLocaleTimeString('en-LK', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Colombo' });
    };
    const formatAttendanceDate = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString('en-LK', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
    const getAttendanceStatus = (row: EmployeeAttendance) => {
        if (row.checkInAt && row.checkOutAt) return 'Completed';
        if (row.checkInAt) return 'Working';
        return 'Not Checked In';
    };
    const loadAttendanceRows = async () => {
        if (!accessToken) return;
        setIsAttendanceLoading(true);
        setAttendanceError(null);
        try {
            const rows = await fetchCloudTodayAttendance(accessToken, getScopedBranchQuery());
            setAttendanceRows(rows);
        } catch (error) {
            console.error('Failed to load attendance', error);
            setAttendanceError(error instanceof Error ? error.message : 'Failed to load attendance');
        } finally {
            setIsAttendanceLoading(false);
        }
    };
    const updateAttendanceRow = (nextRow: EmployeeAttendance) => {
        setAttendanceRows((current) => current.map((row) => row.employeeId === nextRow.employeeId ? nextRow : row));
    };
    const getLocalDateString = () => {
        const d = new Date();
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    };

    const getLocalTimeString = () => {
        const d = new Date();
        const hours = String(d.getHours()).padStart(2, '0');
        const minutes = String(d.getMinutes()).padStart(2, '0');
        return `${hours}:${minutes}`;
    };

    const recordHourlyAttendance = async (employeeId: string, action: 'check-in' | 'check-out') => {
        if (!accessToken || attendanceActionId) return;
        setAttendanceActionId(`${employeeId}-${action}`);
        setAttendanceError(null);
        try {
            const row = action === 'check-in'
                ? await checkInCloudEmployee(accessToken, employeeId)
                : await checkOutCloudEmployee(accessToken, employeeId);
            setAttendanceHistory(current => ({
                ...current,
                [employeeId]: [row, ...(current[employeeId] || []).filter(entry => entry.date !== row.date)],
            }));
            if (listSection === 'attendance' && view === 'list') void loadAttendanceRows();
            void refreshCloudData({ silent: true });
        } catch (error) {
            setAttendanceError(error instanceof Error ? error.message : 'Unable to record attendance');
        } finally {
            setAttendanceActionId(null);
        }
    };

    const saveHourlyRate = async () => {
        const rate = Number(hourlyRateInput);
        if (!accessToken || !selectedEmployee || !Number.isFinite(rate) || rate <= 0) {
            setAttendanceError('Enter a valid hourly salary rate greater than zero.');
            return;
        }
        setHourlyRateSaving(true);
        setAttendanceError(null);
        try {
            const savedRate = await setCloudEmployeeHourlyRate(accessToken, selectedEmployee.id, rate);
            setSavedHourlyRate(savedRate);
            await refreshCloudData({ silent: true });
        } catch (error) {
            setAttendanceError(error instanceof Error ? error.message : 'Unable to save hourly rate');
        } finally {
            setHourlyRateSaving(false);
        }
    };

    const openAttendanceModal = (employeeId: string, employeeName: string, action: 'check-in' | 'check-out') => {
        if (employees.find(employee => employee.id === employeeId)?.type === 'HourBase') {
            void recordHourlyAttendance(employeeId, action);
            return;
        }
        setAttendanceError(null);
        setAttendanceModalState({
            employeeId,
            employeeName,
            action,
            date: getLocalDateString(),
            time: getLocalTimeString(),
        });
    };

    const handleConfirmAttendanceModal = async () => {
        if (!attendanceModalState || !accessToken) return;
        const { employeeId, action, date, time } = attendanceModalState;
        if (!date || !time) {
            setAttendanceError('Please select both a valid date and time.');
            return;
        }

        setAttendanceActionId(`${employeeId}-${action}`);
        setAttendanceError(null);
        try {
            const [year, month, day] = date.split('-').map(Number);
            const [hours, minutes] = time.split(':').map(Number);
            const selectedDate = new Date(year, month - 1, day, hours, minutes, 0);
            const isoString = selectedDate.toISOString();

            const payload = action === 'check-in'
                ? { attendance_date: date, check_in_at: isoString }
                : { attendance_date: date, check_out_at: isoString };

            const nextRow = action === 'check-in'
                ? await checkInCloudEmployee(accessToken, employeeId, payload)
                : await checkOutCloudEmployee(accessToken, employeeId, payload);

            updateAttendanceRow(nextRow);
            if (expandedAttendanceEmployeeId === employeeId) {
                const history = await fetchCloudEmployeeAttendanceHistory(accessToken, employeeId);
                setAttendanceHistory((current) => ({ ...current, [employeeId]: history }));
            }
            setAttendanceModalState(null);
        } catch (error) {
            console.error('Attendance action failed', error);
            setAttendanceError(error instanceof Error ? error.message : 'Attendance action failed');
        } finally {
            setAttendanceActionId(null);
        }
    };

    const handleAttendanceAction = async (employeeId: string, action: 'check-in' | 'check-out') => {
        const row = attendanceRows.find((r) => r.employeeId === employeeId);
        openAttendanceModal(employeeId, row?.employeeName || '', action);
    };
    const toggleAttendanceHistory = async (employeeId: string) => {
        if (expandedAttendanceEmployeeId === employeeId) {
            setExpandedAttendanceEmployeeId(null);
            return;
        }
        setExpandedAttendanceEmployeeId(employeeId);
        if (!accessToken || attendanceHistory[employeeId]) return;
        setAttendanceActionId(`${employeeId}-history`);
        setAttendanceError(null);
        try {
            const history = await fetchCloudEmployeeAttendanceHistory(accessToken, employeeId);
            setAttendanceHistory((current) => ({ ...current, [employeeId]: history }));
        } catch (error) {
            console.error('Failed to load attendance history', error);
            setAttendanceError(error instanceof Error ? error.message : 'Failed to load attendance history');
        } finally {
            setAttendanceActionId(null);
        }
    };

    useEffect(() => {
        if (view === 'list' && listSection === 'attendance') {
            loadAttendanceRows();
        }
    }, [view, listSection, accessToken, activeBranchId]);

    const updateEmployeePieceRate = (employeeId: string, dressType: string, rate: number) => {
        setEmployees(employees.map((employee) => {
            if (employee.id !== employeeId || employee.type === 'BranchEmployee') {
                return employee;
            }

            const nextPieceRates = {
                ...(employee.pieceRates || {}),
                [dressType]: rate,
            };

            const nextWorkLogs = employee.workLogs.map((log) => {
                if (log.dressType !== dressType || log.salaryPerHour) {
                    return log;
                }

                return {
                    ...log,
                    unitPrice: rate,
                    totalAmount: log.quantity * rate,
                };
            });

            return {
                ...employee,
                pieceRates: nextPieceRates,
                workLogs: nextWorkLogs,
            };
        }));
    };

    // --- Actions ---

    const handleAddEmployee = () => {
        if (!newEmployee.name || !newEmployee.phone) return;
        if (!newEmployee.employeeBranchId) return;
        const normalizedName = newEmployee.name.trim().toLowerCase();
        const normalizedPhone = newEmployee.phone.replace(/\D/g, '');
        if (newEmployee.type === 'BranchEmployee' && !newEmployee.salarySourceBranchId) return;

        const duplicateEmployee = employees.find((employee) => (
            employee.branchId === newEmployee.employeeBranchId &&
            employee.type === newEmployee.type &&
            employee.name.trim().toLowerCase() === normalizedName &&
            employee.phone.replace(/\D/g, '') === normalizedPhone
        ));

        if (duplicateEmployee) {
            window.alert('An employee with the same name, phone, branch, and type already exists.');
            return;
        }

        const employee: Employee = {
            id: createTempEmployeeId(),
            branchId: newEmployee.employeeBranchId,
            name: newEmployee.name.trim(),
            phone: newEmployee.phone.trim(),
            type: newEmployee.type,
            salarySourceBranchId: newEmployee.type === 'BranchEmployee' ? newEmployee.salarySourceBranchId : undefined,
            pieceRates: newEmployee.type === 'CutBase' ? getInitialPieceRates() : {},
            branchPieceRateHistory: [],
            workLogs: [],
            salaryPayments: [],
            joinedDate: today
        };
        setEmployees([...employees, employee]);
        setNewEmployee({ name: '', phone: '', type: 'CutBase', employeeBranchId: '', salarySourceBranchId: '', branchPieceRate: '', branchPieceRateEffectiveFrom: today });
        setIsAddModalOpen(false);
    };



    const handleAddWorkLog = async () => {
        if (!selectedEmployee) return;

        let totalAmount = 0;
        let finalDressType = workEntry.dressType;
        let effectiveUnitPrice = workEntry.unitPrice;

        if (selectedEmployee.type === 'HourBase') {
            if (!workEntry.startHour || !workEntry.endHour || workEntry.salaryPerHour <= 0) return;

            // Calculate duration in hours
            const start = new Date(`1970-01-01T${workEntry.startHour}`);
            const end = new Date(`1970-01-01T${workEntry.endHour}`);
            let duration = (end.getTime() - start.getTime()) / (1000 * 60 * 60);

            if (duration < 0) duration += 24; // Handle overnight shifts if any

            totalAmount = duration * workEntry.salaryPerHour;
            finalDressType = `Hour Based (${workEntry.startHour} - ${workEntry.endHour})`;
        } else if (selectedEmployee.type === 'BranchEmployee') {
            if (managerWorkTab === 'day') {
                const days = workEntry.quantity;
                const dailyRate = getManagerDailyRateForDate(selectedEmployee, workEntry.date || today);
                if (days <= 0 || dailyRate <= 0) {
                    if (dailyRate <= 0) {
                        window.alert('Set Per Day Amount first under Branches & Users -> Price Control Section.');
                    }
                    return;
                }
                effectiveUnitPrice = dailyRate;
                totalAmount = Number((days * dailyRate).toFixed(2));
                finalDressType = WORKED_DAY_LABEL;
            } else {
                if (!workEntry.dressType || workEntry.quantity <= 0) return;
                effectiveUnitPrice = workEntry.unitPrice > 0
                    ? workEntry.unitPrice
                    : (dressPriceMap.get(workEntry.dressType) ?? selectedEmployee.pieceRates?.[workEntry.dressType] ?? 0);
                totalAmount = Number((workEntry.quantity * effectiveUnitPrice).toFixed(2));
                finalDressType = workEntry.dressType;
            }
        } else {
            if (!workEntry.dressType || workEntry.quantity <= 0) return;
            effectiveUnitPrice = workEntry.unitPrice > 0 ? workEntry.unitPrice : (dressPriceMap.get(workEntry.dressType) ?? selectedEmployee.pieceRates?.[workEntry.dressType] ?? 0);
            totalAmount = workEntry.quantity * effectiveUnitPrice;
        }

        const newLog: WorkLog = {
            id: `WORK${Date.now()}`,
            dressType: finalDressType,
            quantity: selectedEmployee.type === 'HourBase' ? 1 : workEntry.quantity,
            unitPrice: selectedEmployee.type === 'HourBase' ? workEntry.salaryPerHour : effectiveUnitPrice,
            totalAmount: totalAmount,
            date: workEntry.date || new Date().toISOString().split('T')[0],
            timestamp: new Date().toISOString(),
            startHour: selectedEmployee.type === 'HourBase' ? workEntry.startHour : undefined,
            endHour: selectedEmployee.type === 'HourBase' ? workEntry.endHour : undefined,
            salaryPerHour: selectedEmployee.type === 'HourBase' ? workEntry.salaryPerHour : undefined,
        };

        void saveEmployeeWorkLog(selectedEmployee.id, newLog);
        setWorkEntry({
            dressType: selectedEmployee.type === 'HourBase' ? 'Hourly Work' : (selectedEmployee.type === 'BranchEmployee' && managerWorkTab === 'day') ? WORKED_DAY_LABEL : '',
            quantity: selectedEmployee.type === 'BranchEmployee' && managerWorkTab === 'day' ? 1 : 0,
            unitPrice: 0,
            startHour: '',
            endHour: '',
            salaryPerHour: 0,
            date: today
        });
    };

    const handleAddPayment = async () => {
        if (!selectedEmployee || !paymentEntry.amount) return;
        const amount = parseFloat(paymentEntry.amount);
        if (isNaN(amount) || amount <= 0) return;

        const newPayment: SalaryPayment = {
            id: `PAY${Date.now()}`,
            amount: amount,
            date: paymentEntry.date || new Date().toISOString().split('T')[0],
            timestamp: new Date().toISOString(),
            note: paymentEntry.note
        };

        void saveEmployeeSalaryPayment(selectedEmployee.id, newPayment);
        setPaymentEntry({
            amount: '',
            date: today,
            note: ''
        });
    };

    const handleDeleteEmployee = (id: string) => {
        if (window.confirm('Are you sure you want to delete this employee?')) {
            void deleteEmployeeRecord(id);
            if (selectedEmployeeId === id) {
                setView('list');
                setSelectedEmployeeId(null);
            }
        }
    };

    const handleDeleteWorkLog = (logId: string) => {
        if (!selectedEmployee || !window.confirm('Delete this work entry?')) return;
        void deleteEmployeeWorkLog(selectedEmployee.id, logId);
    };

    const handleDeletePayment = (payId: string) => {
        if (!selectedEmployee || !window.confirm('Delete this payment entry?')) return;
        void deleteEmployeeSalaryPayment(selectedEmployee.id, payId);
    };

    const handleEditWorkLog = (logId: string, newQty: number, newPrice: number) => {
        if (!selectedEmployee) return;
        const targetLog = selectedEmployee.workLogs.find((log) => log.id === logId);
        if (!targetLog) return;
        void saveEmployeeWorkLog(selectedEmployee.id, {
            ...targetLog,
            quantity: newQty,
            unitPrice: newPrice,
            totalAmount: newQty * newPrice,
        });
        setEditingWorkLog(null);
    };

    const handleEditPayment = (payId: string, newAmount: number) => {
        if (!selectedEmployee) return;
        const targetPayment = selectedEmployee.salaryPayments.find((payment) => payment.id === payId);
        if (!targetPayment) return;
        void saveEmployeeSalaryPayment(selectedEmployee.id, {
            ...targetPayment,
            amount: newAmount,
        });
        setEditingPayment(null);
    };

    const handleEditExistingWorkLog = (log: WorkLog) => {
        if (!selectedEmployee) return;

        if (selectedEmployee.type === 'BranchEmployee' && log.dressType === WORKED_DAY_LABEL) {
            if (log.autoGenerated) return;
            const nQty = prompt('Enter worked day count:', log.quantity.toString());
            if (!nQty) return;
            const nextQuantity = parseInt(nQty, 10);
            if (Number.isNaN(nextQuantity) || nextQuantity <= 0) return;
            const rate = getManagerDailyRateForDate(selectedEmployee, log.date, log.unitPrice);
            handleEditWorkLog(log.id, nextQuantity, rate);
            return;
        }

        if (log.salaryPerHour) {
            const nPrice = prompt('Enter new Salary Per Hour:', log.salaryPerHour.toString());
            if (!nPrice) return;
            const price = parseFloat(nPrice);
            if (Number.isNaN(price) || price < 0) return;

            const duration = log.totalAmount / log.salaryPerHour;
            void saveEmployeeWorkLog(selectedEmployee.id, {
                ...log,
                salaryPerHour: price,
                totalAmount: price * duration,
                unitPrice: price,
            });
            return;
        }

        const nQty = prompt('Enter new Quantity:', log.quantity.toString());
        const nPrice = prompt('Enter new Unit Price:', log.unitPrice.toString());
        if (nQty && nPrice) {
            handleEditWorkLog(log.id, parseInt(nQty, 10), parseFloat(nPrice));
        }
    };

    const handleClearDetails = async () => {
        if (!selectedEmployee) return;
        if (window.confirm(`Are you sure you want to clear ALL salary and work details for ${selectedEmployee.name}? This action cannot be undone.`)) {
            try {
                await clearEmployeeSalaryDetails(selectedEmployee.id);
            } catch (error) {
                console.error(error);
            }
        }
    };

    const handleImportAttendanceDays = async (daysToAdd: number) => {
        if (!selectedEmployee || selectedEmployee.type !== 'BranchEmployee' || daysToAdd <= 0) return;
        const dailyRate = getManagerDailyRateForDate(selectedEmployee, today);
        if (dailyRate <= 0) {
            window.alert('Set Per Day Amount first under Branches & Users -> Price Control Section.');
            return;
        }
        const newLog: WorkLog = {
            id: `WORK${Date.now()}`,
            dressType: WORKED_DAY_LABEL,
            quantity: daysToAdd,
            unitPrice: dailyRate,
            totalAmount: Number((daysToAdd * dailyRate).toFixed(2)),
            date: today,
            timestamp: new Date().toISOString(),
        };
        await saveEmployeeWorkLog(selectedEmployee.id, newLog);
    };

    const handleConfirmWeeklySettlement = async () => {
        if (!selectedEmployee || selectedEmployee.type !== 'BranchEmployee' || isSettlingWeek) return;
        const breakdown = computeBranchManagerSalaryBreakdown(selectedEmployee, employees, today, orders);
        const payoutAmount = Math.max(0, parseFloat(settleForm.amount) || 0);
        const settlementDate = settleForm.date || today;
        const settledAt = new Date().toISOString();
        const noteText = settleForm.note.trim() || 'Weekly Salary Paid';

        setIsSettlingWeek(true);
        try {
            let nextPayments = [...(selectedEmployee.salaryPayments || [])];
            let createdPaymentId: string | undefined;

            if (payoutAmount > 0) {
                const savedPayment = await saveEmployeeSalaryPayment(selectedEmployee.id, {
                    id: `PAY${Date.now()}`,
                    amount: payoutAmount,
                    date: settlementDate,
                    timestamp: settledAt,
                    note: noteText,
                });
                createdPaymentId = savedPayment.id;
                nextPayments = [
                    ...nextPayments.filter((p) => p.id !== savedPayment.id),
                    savedPayment,
                ];
            }

            const newSettlement: ManagerSettlement = {
                id: `SETTLE${Date.now()}`,
                periodStart: breakdown.periodStart,
                periodEnd: settlementDate,
                settledAt,
                workedDays: breakdown.workedDaysCount,
                perDayRate: breakdown.perDayRate,
                maintenanceTotal: breakdown.maintenanceTotal,
                cutbasePieces: breakdown.cutbasePiecesCount,
                cutbaseTotal: breakdown.cutbaseTotal,
                incentivePieces: breakdown.incentivePiecesCount,
                perPieceRate: breakdown.perPieceRate,
                incentiveTotal: breakdown.incentiveTotal,
                orderCount: breakdown.orderCount,
                perOrderRate: breakdown.perOrderRate,
                orderIncentiveTotal: breakdown.orderIncentiveTotal,
                incentiveBreakdown: breakdown.incentiveEmployees,
                grossTotal: breakdown.grossTotal,
                advancesPaid: breakdown.advancesPaid,
                settlementPaid: payoutAmount,
                paymentId: createdPaymentId,
                note: noteText,
            };

            await saveEmployeeRecord({
                ...selectedEmployee,
                salaryPayments: nextPayments,
                managerSettlements: [...(selectedEmployee.managerSettlements || []), newSettlement],
            });

            setIsSettleModalOpen(false);
        } catch (error) {
            window.alert(error instanceof Error ? error.message : 'Unable to settle weekly salary.');
        } finally {
            setIsSettlingWeek(false);
        }
    };

    const handlePrint = () => {
        window.print();
    };

    const formatPhoneNumber = (phone: string) => {
        if (!phone) return '';
        const cleaned = ('' + phone).replace(/\D/g, '');
        const match = cleaned.match(/^(\d{3})(\d{3})(\d{4})$/);
        if (match) return `${match[1]} ${match[2]} ${match[3]}`;
        return phone;
    };

    const handleSaveAsPDF = async () => {
        const element = document.getElementById('print-statement');
        if (!element || !selectedEmployee) return;

        setIsGeneratingPDF(true);
        try {
            const jsPDF = await loadJsPDF();
            const pdf = new jsPDF('p', 'mm', 'a4');
            const pageWidth = pdf.internal.pageSize.getWidth();
            const margin = 10;
            let y = 15;

            // Header
            pdf.setFontSize(18);
            pdf.setFont('helvetica', 'bold');
            pdf.text('VIP TAILORS & FASHION', pageWidth / 2, y, { align: 'center' });
            y += 7;
            pdf.setFontSize(10);
            pdf.setFont('helvetica', 'normal');
            pdf.text('Zahira College Road, Kalmunai.', pageWidth / 2, y, { align: 'center' });
            y += 5;
            pdf.text('Phone: 067 434 1177 | WhatsApp: 0777 77 0811', pageWidth / 2, y, { align: 'center' });
            y += 8;

            pdf.line(margin, y, pageWidth - margin, y);
            y += 8;

            // Employee Details
            pdf.setFontSize(12);
            pdf.setFont('helvetica', 'bold');
            pdf.text(`EMPLOYEE STATEMENT: ${selectedEmployee.name.toUpperCase()}`, margin, y);
            y += 6;
            pdf.setFontSize(10);
            pdf.setFont('helvetica', 'normal');
            pdf.text(`Phone: ${formatPhoneNumber(selectedEmployee.phone)}`, margin, y);
            pdf.text(`Date: ${new Date().toLocaleDateString()}`, pageWidth - margin, y, { align: 'right' });
            y += 6;
            if (dateFilter.from) {
                pdf.text(`Period: ${dateFilter.from} to ${dateFilter.to || 'Present'}`, margin, y);
                y += 6;
            }

            const isManagerPdf = selectedEmployee.type === 'BranchEmployee';
            const managerPdfBreakdown = isManagerPdf
                ? computeBranchManagerSalaryBreakdown(selectedEmployee, employees, today, orders)
                : null;

            // Total Dress Count for Cut Base / Manager 3-part breakdown
            const isPieceBased = isPieceBasedEmployee(selectedEmployee.type);
            if (isManagerPdf && managerPdfBreakdown) {
                pdf.setFont('helvetica', 'bold');
                pdf.text(`Branch Manager Weekly Salary (Cycle since ${managerPdfBreakdown.periodStart})`, margin, y);
                y += 6;
                pdf.setFont('helvetica', 'normal');
                pdf.text(`01. Worked Days (${managerPdfBreakdown.workedDaysCount} x Rs. ${managerPdfBreakdown.perDayRate}): Rs. ${managerPdfBreakdown.maintenanceTotal.toFixed(2)}`, margin, y);
                y += 5;
                pdf.text(`02. Own CutBase (${managerPdfBreakdown.cutbasePiecesCount} pcs): Rs. ${managerPdfBreakdown.cutbaseTotal.toFixed(2)}`, margin, y);
                y += 5;
                pdf.text(`03. Staff Incentive (${managerPdfBreakdown.incentivePiecesCount} pcs x Rs. ${managerPdfBreakdown.perPieceRate}): Rs. ${managerPdfBreakdown.incentiveTotal.toFixed(2)}`, margin, y);
                y += 5;
                pdf.text(`04. Branch Orders (${managerPdfBreakdown.orderCount} x Rs. ${managerPdfBreakdown.perOrderRate}): Rs. ${managerPdfBreakdown.orderIncentiveTotal.toFixed(2)}`, margin, y);
                y += 5;
                managerPdfBreakdown.incentiveEmployees.forEach((empRow) => {
                    pdf.setFontSize(9);
                    pdf.text(`   - ${empRow.employeeName}: ${empRow.pieces} pcs = Rs. ${empRow.amount.toFixed(2)}`, margin, y);
                    y += 4.5;
                });
                pdf.setFontSize(10);
                y += 2;
            } else if (isPieceBased) {
                const totalDressCount = selectedEmployee.workLogs.filter(log => {
                    if (dateFilter.from && log.date < dateFilter.from) return false;
                    if (dateFilter.to && log.date > dateFilter.to) return false;
                    return true;
                }).reduce((sum, log) => sum + log.quantity, 0);
                
                pdf.setFont('helvetica', 'bold');
                pdf.text(`Total Dress Count: ${totalDressCount}`, margin, y);
                y += 6;
                pdf.setFont('helvetica', 'normal');
            }

            pdf.line(margin, y, pageWidth - margin, y);
            y += 10;

            // Work History Table
            pdf.setFont('helvetica', 'bold');
            pdf.text('WORK HISTORY', margin, y);
            y += 6;
            
            const workLogs = selectedEmployee.workLogs.filter(log => {
                if (dateFilter.from && log.date < dateFilter.from) return false;
                if (dateFilter.to && log.date > dateFilter.to) return false;
                return true;
            });

            pdf.setFontSize(9);
            pdf.text('Date', margin + 2, y);
            pdf.text('Description', margin + 30, y);
            pdf.text('Rate/Qty', margin + 120, y);
            pdf.text('Amount', pageWidth - margin - 2, y, { align: 'right' });
            y += 4;
            pdf.line(margin, y, pageWidth - margin, y);
            y += 6;

            pdf.setFont('helvetica', 'normal');
            let totalEarned = 0;
            workLogs.forEach(log => {
                if (y > 270) { pdf.addPage(); y = 20; }
                pdf.text(log.date, margin + 2, y);
                const desc = log.dressType.length > 40 ? log.dressType.substring(0, 37) + '...' : log.dressType;
                pdf.text(desc, margin + 30, y);
                const rate = log.salaryPerHour ? `${log.salaryPerHour}/hr` : `${log.quantity}x${log.unitPrice}`;
                pdf.text(rate, margin + 120, y);
                pdf.text(log.totalAmount.toFixed(2), pageWidth - margin - 2, y, { align: 'right' });
                totalEarned += log.totalAmount;
                y += 6;
            });

            y += 2;
            pdf.line(margin, y, pageWidth - margin, y);
            y += 6;
            pdf.setFont('helvetica', 'bold');
            const effectiveTotalEarned = managerPdfBreakdown ? managerPdfBreakdown.grossTotal : totalEarned;
            pdf.text('TOTAL EARNED:', margin + 120, y);
            pdf.text(effectiveTotalEarned.toFixed(2), pageWidth - margin - 2, y, { align: 'right' });
            y += 12;

            // Payments Table
            if (y > 250) { pdf.addPage(); y = 20; }
            pdf.text('PAYMENTS RECEIVED', margin, y);
            y += 6;
            
            const payments = sortSalaryPaymentsNewestFirst(selectedEmployee.salaryPayments.filter(pay => {
                if (dateFilter.from && pay.date < dateFilter.from) return false;
                if (dateFilter.to && pay.date > dateFilter.to) return false;
                return true;
            }));

            pdf.setFontSize(9);
            pdf.text('Date', margin + 2, y);
            pdf.text('Note', margin + 30, y);
            pdf.text('Amount', pageWidth - margin - 2, y, { align: 'right' });
            y += 4;
            pdf.line(margin, y, pageWidth - margin, y);
            y += 6;

            pdf.setFont('helvetica', 'normal');
            let totalPaid = 0;
            payments.forEach(pay => {
                if (y > 270) { pdf.addPage(); y = 20; }
                pdf.text(pay.date, margin + 2, y);
                pdf.text(pay.note || '-', margin + 30, y);
                pdf.text(pay.amount.toFixed(2), pageWidth - margin - 2, y, { align: 'right' });
                totalPaid += pay.amount;
                y += 6;
            });

            y += 2;
            pdf.line(margin, y, pageWidth - margin, y);
            y += 6;
            pdf.setFont('helvetica', 'bold');
            pdf.text('RECEIVED TOTAL:', margin + 120, y);
            pdf.text(totalPaid.toFixed(2), pageWidth - margin - 2, y, { align: 'right' });
            y += 12;

            // Summary Box
            const effectivePaid = managerPdfBreakdown ? managerPdfBreakdown.advancesPaid : totalPaid;
            const balance = effectiveTotalEarned - effectivePaid;
            pdf.setFillColor(240, 240, 240);
            pdf.rect(margin, y, pageWidth - (margin * 2), 15, 'F');
            pdf.setFontSize(12);
            const label = balance < 0 ? 'EXTRA PAYMENT:' : 'PENDING SALARY:';
            pdf.text(label, margin + 5, y + 10);
            pdf.text(`Rs. ${Math.abs(balance).toLocaleString(undefined, { minimumFractionDigits: 2 })}`, pageWidth - margin - 5, y + 10, { align: 'right' });

            const filename = `Statement_${selectedEmployee.name.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.pdf`;
            const pdfOutput = pdf.output('datauristring');

            downloadDataUri(filename, pdfOutput);
            alert('Statement downloaded successfully.');
        } catch (error) {
            console.error(error);
            alert("Failed to generate PDF.");
        } finally {
            setIsGeneratingPDF(false);
        }
    };

    // --- Render ---

    if (view === 'detail' && selectedEmployee) {
        const workLogs = selectedEmployee.workLogs || [];
        const salaryPayments = sortSalaryPaymentsNewestFirst(selectedEmployee.salaryPayments || []);

        const filteredWorkLogs = workLogs.filter(log => {
            if (dateFilter.from && log.date < dateFilter.from) return false;
            if (dateFilter.to && log.date > dateFilter.to) return false;
            return true;
        });

        const filteredPayments = salaryPayments.filter(pay => {
            if (dateFilter.from && pay.date < dateFilter.from) return false;
            if (dateFilter.to && pay.date > dateFilter.to) return false;
            return true;
        });

        const isBranchManager = selectedEmployee.type === 'BranchEmployee';
        const managerBreakdown = isBranchManager
            ? computeBranchManagerSalaryBreakdown(selectedEmployee, employees, workEntry.date || today, orders)
            : null;
        const managerDailyRate = managerBreakdown?.perDayRate ?? 0;
        const managerPieceRate = managerBreakdown?.perPieceRate ?? 0;

        const attendanceDaysInActiveCycle = isBranchManager
            ? Array.from(
                new Set(
                    managerAttendanceDates.filter((attDate) =>
                        isRecordInActiveManagerCycle(attDate, `${attDate}T23:59:59Z`, selectedEmployee),
                    ),
                ),
            ).length
            : 0;
        const unloggedAttendanceDays = Math.max(
            0,
            attendanceDaysInActiveCycle - (managerBreakdown?.workedDaysCount || 0),
        );

        const filteredEarnings = managerBreakdown
            ? managerBreakdown.grossTotal
            : calculateTotalEarnings(filteredWorkLogs);
        const filteredPaid = managerBreakdown
            ? managerBreakdown.advancesPaid
            : calculateTotalPaid(filteredPayments);
        const pendingAmount = managerBreakdown
            ? managerBreakdown.netPending
            : filteredEarnings - filteredPaid;

        // Dress Count Calculations
        const dressBreakdown: Record<string, number> = {};
        (managerBreakdown ? managerBreakdown.ownCutbaseLogs : filteredWorkLogs).forEach(log => {
            if (isPieceBasedEmployee(selectedEmployee.type) && log.dressType !== WORKED_DAY_LABEL) {
                dressBreakdown[log.dressType] = (dressBreakdown[log.dressType] || 0) + log.quantity;
            }
        });

        const totalDressCount = (Object.values(dressBreakdown) as number[]).reduce((sum, count) => sum + count, 0);

        return (
            <div className="space-y-6">
                <style>{`
          @media print {
            @page { margin: 0; size: 80mm auto; }
            body * { visibility: hidden; }
            #print-statement, #print-statement * { visibility: visible; }
            #print-statement {
              position: absolute !important;
              left: 3mm !important;
              top: 0 !important;
              width: 74mm !important; /* Matches customer invoice width */
              margin: 0 !important;
              padding: 2mm !important;
              background: white !important;
              font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif !important;
              border: none !important;
              box-shadow: none !important;
              color: black !important;
              line-height: 1.5;
              box-sizing: border-box !important;
            }
            .no-print { display: none !important; }
            .solid-line { border-top: 1.5pt solid black; margin: 3mm 0; }
            .thin-line { border-top: 0.5pt solid black; margin: 2mm 0; }
            .bold { font-weight: 800; }
            .text-center { text-align: center; }
            .text-right { text-align: right; }
            .text-xs { font-size: 11px; }
            .text-sm { font-size: 14px; }
            .text-lg { font-size: 18px; }
            .uppercase { text-transform: uppercase; }
            .grand-total-section {
                border: 1.5pt solid black;
                padding: 2mm;
                margin: 2mm 0;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
              }
            .flex { display: flex; }
            .justify-between { justify-content: space-between; }
            #print-statement .statement-split {
              display: grid !important;
              grid-template-columns: minmax(0, 1fr) max-content;
              align-items: start;
              column-gap: 2mm;
              width: 100%;
            }
            #print-statement .statement-split > :first-child {
              min-width: 0;
              overflow-wrap: anywhere;
            }
            #print-statement .statement-split > :last-child {
              max-width: 34mm;
              text-align: right;
            }
            #print-statement .statement-amount {
              white-space: nowrap;
            }
          }
        `}</style>

                <div className="flex items-center justify-between print:hidden">
                    <button onClick={() => setView('list')} className="flex items-center text-gray-600 hover:text-indigo-600 transition-colors font-bold">
                        <ArrowLeft size={20} className="mr-2" /> Back to List
                    </button>
                    <div className="flex items-center gap-4">
                        <div className="flex items-center gap-2 bg-white p-2 rounded-lg border shadow-sm">
                            <span className="text-sm font-semibold text-gray-500">Date Filter:</span>
                            <input type="date" value={dateFilter.from} onChange={e => setDateFilter({ ...dateFilter, from: e.target.value })} className="border rounded px-2 py-1 text-sm" />
                            <span className="text-gray-400">-</span>
                            <input type="date" value={dateFilter.to} onChange={e => setDateFilter({ ...dateFilter, to: e.target.value })} className="border rounded px-2 py-1 text-sm" />
                            {(dateFilter.from || dateFilter.to) && <button onClick={() => setDateFilter({ from: '', to: '' })}><X size={16} className="text-red-500" /></button>}
                        </div>
                        <button 
                            onClick={handleClearDetails}
                            className="flex items-center px-4 py-2 bg-red-50 text-red-600 border border-red-100 rounded-lg font-bold hover:bg-red-100 transition-colors"
                        >
                            <Trash2 size={18} className="mr-2" /> Clear
                        </button>
                        <button onClick={handleSaveAsPDF} disabled={isGeneratingPDF} className="flex items-center px-4 py-2 bg-emerald-600 text-white rounded-lg font-bold hover:bg-emerald-700 transition-colors disabled:opacity-50">
                            {isGeneratingPDF ? <Save size={18} className="mr-2 animate-spin" /> : <Save size={18} className="mr-2" />} Save PDF
                        </button>
                        <button onClick={handlePrint} className="flex items-center px-4 py-2 bg-slate-900 text-white rounded-lg font-bold hover:bg-black transition-colors">
                            <Printer size={18} className="mr-2" /> Print Statement
                        </button>
                    </div>
                </div>

                {/* Employee Header Card */}
                <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 flex justify-between items-center print:hidden">
                    <div>
                        <h1 className="text-3xl font-bold text-gray-900">{selectedEmployee.name}</h1>
                        <p className="text-gray-500 font-medium flex items-center mt-1">
                            <Phone size={16} className="mr-2" /> {selectedEmployee.phone}
                            <span className={`ml-4 px-2 py-0.5 rounded text-xs font-bold ${selectedEmployee.type === 'HourBase' ? 'bg-orange-100 text-orange-600' : isBranchManager ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-600'}`}>
                                {selectedEmployee.type === 'HourBase' ? 'Hour Base' : isBranchManager ? 'Branch Manager' : 'Cut Base'}
                            </span>
                        </p>
                        {isBranchManager && (
                            <p className="mt-2 text-sm font-semibold text-emerald-700">
                                Managed Branch (Cut-Base Incentive Source): {getBranchName(selectedEmployee.salarySourceBranchId || selectedEmployee.branchId)}
                                {managerBreakdown?.lastSettledAt && (
                                    <span className="ml-3 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                                        Current cycle since {managerBreakdown.periodStart}
                                    </span>
                                )}
                            </p>
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-6 text-right">
                        <div>
                            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                                {isBranchManager ? 'Current Week Salary' : 'Filtered Earnings'}
                            </p>
                            <p className="text-2xl font-bold text-gray-900">Rs. {filteredEarnings.toLocaleString()}</p>
                        </div>
                        <div>
                            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                                {isBranchManager ? 'Advances Paid' : 'Filtered Paid'}
                            </p>
                            <p className="text-2xl font-bold text-emerald-600">Rs. {filteredPaid.toLocaleString()}</p>
                        </div>
                        <div>
                            <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                                {isBranchManager ? 'Payable Balance' : 'Filtered Pending'}
                            </p>
                            <p className={`text-3xl font-black ${pendingAmount < 0 ? 'text-red-600' : 'text-indigo-600'}`}>
                                {pendingAmount < 0 ? 'Extra: ' : ''}Rs. {Math.abs(pendingAmount).toLocaleString()}
                            </p>
                        </div>
                        {isPieceBasedEmployee(selectedEmployee.type) && (
                            <button 
                                onClick={() => setIsDressBreakdownOpen(true)}
                                className="flex flex-col items-center justify-center bg-indigo-50 px-4 py-2 rounded-xl border border-indigo-100 hover:bg-indigo-100 transition-all group"
                            >
                                <p className="text-xs font-bold text-indigo-400 uppercase tracking-wider group-hover:text-indigo-600 transition-colors">
                                    {isBranchManager ? 'Own CutBase' : 'Dress Count'}
                                </p>
                                <div className="flex items-center gap-2">
                                    <p className="text-3xl font-black text-indigo-700">{totalDressCount}</p>
                                    <Scissors size={20} className="text-indigo-500" />
                                </div>
                            </button>
                        )}
                    </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 print:hidden">
                    {/* Work Entry Section */}
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="text-lg font-bold flex items-center"><PlusCircle size={20} className="mr-2 text-indigo-500" /> {selectedEmployee.type === 'HourBase' ? 'Hourly Attendance' : 'Add Work Log'}</h2>
                            {selectedEmployee.type !== 'HourBase' && <input
                                type="date" 
                                value={workEntry.date} 
                                onChange={e => setWorkEntry({ ...workEntry, date: e.target.value })} 
                                className="text-xs border rounded px-2 py-1 font-bold text-gray-600"
                            />}
                        </div>
                        <div className="space-y-4">
                            {selectedEmployee.type === 'HourBase' ? (
                                <div className="space-y-4">
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Salary Per Hour (Rs.)</label>
                                        <div className="flex gap-2">
                                            <input type="number" min="0.01" step="0.01" value={hourlyRateInput}
                                                onChange={e => setHourlyRateInput(e.target.value)}
                                                className="min-w-0 flex-1 rounded-lg border px-3 py-2 font-bold text-indigo-600" placeholder="Enter hourly rate" />
                                            <button type="button" disabled={hourlyRateSaving} onClick={() => void saveHourlyRate()}
                                                className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white disabled:opacity-50">
                                                {hourlyRateSaving ? 'Saving...' : 'Save rate'}
                                            </button>
                                        </div>
                                        <p className="mt-1 text-xs text-slate-500">Rate at check-in is used for the whole shift.</p>
                                    </div>
                                    {attendanceError && <p role="alert" className="text-sm font-semibold text-red-700">{attendanceError}</p>}
                                    {(() => {
                                        const rows = attendanceHistory[selectedEmployee.id] || [];
                                        const open = rows.find(row => row.checkInAt && !row.checkOutAt);
                                        const latest = open || rows[0];
                                        const completedToday = rows.some(row => row.date === businessToday && row.checkOutAt);
                                        return <>
                                            <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
                                                {hourlyHistoryLoading ? 'Loading attendance...' : latest
                                                    ? <><p>Date {formatAttendanceDate(latest.date)}</p>
                                                        <p>Check-in {formatAttendanceTime(latest.checkInAt)}</p>
                                                        <p>Check-out {formatAttendanceTime(latest.checkOutAt)}</p></>
                                                    : 'No attendance recorded yet.'}
                                            </div>
                                            <div className="flex gap-3">
                                                <button type="button" disabled={hourlyHistoryLoading || Boolean(attendanceActionId) || Boolean(open) || completedToday || !savedHourlyRate}
                                                    onClick={() => void recordHourlyAttendance(selectedEmployee.id, 'check-in')}
                                                    className="flex-1 rounded-lg bg-emerald-600 px-4 py-3 font-bold text-white disabled:opacity-50">
                                                    {attendanceActionId === `${selectedEmployee.id}-check-in` ? 'Saving...' : 'Check in'}
                                                </button>
                                                <button type="button" disabled={hourlyHistoryLoading || Boolean(attendanceActionId) || !open}
                                                    onClick={() => void recordHourlyAttendance(selectedEmployee.id, 'check-out')}
                                                    className="flex-1 rounded-lg bg-indigo-600 px-4 py-3 font-bold text-white disabled:opacity-50">
                                                    {attendanceActionId === `${selectedEmployee.id}-check-out` ? 'Saving...' : 'Check out'}
                                                </button>
                                            </div>
                                            <p className="text-xs text-slate-500">The current time is recorded automatically. Check-out creates the salary work entry.</p>
                                        </>;
                                    })()}
                                </div>
                            ) : (
                                <>
                                    {isBranchManager ? (
                                        <>
                                            <div className="inline-flex w-full rounded-xl border border-slate-200 bg-slate-50 p-1">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setManagerWorkTab('day');
                                                        setWorkEntry((prev) => ({
                                                            ...prev,
                                                            dressType: WORKED_DAY_LABEL,
                                                            quantity: prev.quantity > 0 ? prev.quantity : 1,
                                                        }));
                                                    }}
                                                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${managerWorkTab === 'day' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-white'}`}
                                                >
                                                    01. Add Worked Day (Per Day)
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setManagerWorkTab('cutbase');
                                                        setWorkEntry((prev) => ({
                                                            ...prev,
                                                            dressType: prev.dressType === WORKED_DAY_LABEL ? '' : prev.dressType,
                                                            quantity: prev.dressType === WORKED_DAY_LABEL ? 0 : prev.quantity,
                                                        }));
                                                    }}
                                                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${managerWorkTab === 'cutbase' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-600 hover:bg-white'}`}
                                                >
                                                    02. Add Own CutBase Work
                                                </button>
                                            </div>

                                            {managerWorkTab === 'day' ? (
                                                <>
                                                    <div className="grid grid-cols-3 gap-4">
                                                        <div>
                                                            <label className="block text-sm font-medium text-gray-700 mb-1">Worked Days</label>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                value={workEntry.quantity || ''}
                                                                onChange={e => setWorkEntry({ ...workEntry, quantity: parseInt(e.target.value, 10) || 0 })}
                                                                className="w-full border rounded-lg px-3 py-2 text-center font-bold"
                                                                placeholder="1"
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className="block text-sm font-medium text-gray-700 mb-1">Per Day Amount</label>
                                                            <div className="w-full rounded-lg border bg-indigo-50 px-3 py-2 text-center font-bold text-indigo-700">
                                                                {managerDailyRate.toFixed(2)}
                                                            </div>
                                                        </div>
                                                        <div>
                                                            <label className="block text-sm font-medium text-gray-700 mb-1">Total</label>
                                                            <div className="w-full bg-gray-50 border rounded-lg px-3 py-2 text-center font-bold text-indigo-600">
                                                                {((workEntry.quantity || 0) * managerDailyRate).toFixed(2)}
                                                            </div>
                                                        </div>
                                                    </div>
                                                    {unloggedAttendanceDays > 0 && (
                                                        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs">
                                                            <span className="font-semibold text-emerald-800">
                                                                {attendanceDaysInActiveCycle} attendance check-in day(s) found ({unloggedAttendanceDays} not logged yet).
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => void handleImportAttendanceDays(unloggedAttendanceDays)}
                                                                className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
                                                            >
                                                                Import +{unloggedAttendanceDays} Day(s)
                                                            </button>
                                                        </div>
                                                    )}
                                                    <p className="text-xs text-slate-500">
                                                        Per Day Amount (Rs. {managerDailyRate.toLocaleString()}) &amp; Per Piece Incentive (Rs. {managerPieceRate.toLocaleString()}) are managed in <span className="font-semibold text-slate-700">Branches &amp; Users &rarr; Price Control Section</span>.
                                                    </p>
                                                </>
                                            ) : (
                                                <>
                                                    <div>
                                                        <label className="block text-sm font-medium text-gray-700 mb-1">Select Dress</label>
                                                        <DressTypeDropdown
                                                            value={workEntry.dressType === WORKED_DAY_LABEL ? '' : workEntry.dressType}
                                                            onChange={(val) => setWorkEntry({
                                                                ...workEntry,
                                                                dressType: val,
                                                                unitPrice: dressPriceMap.get(val) ?? selectedEmployee.pieceRates?.[val] ?? 0
                                                            })}
                                                            dressTypes={dressTypeOptions}
                                                        />
                                                    </div>
                                                    <div className="grid grid-cols-3 gap-4">
                                                        <div>
                                                            <label className="block text-sm font-medium text-gray-700 mb-1">Qty</label>
                                                            <input
                                                                type="number"
                                                                value={workEntry.quantity}
                                                                onChange={e => setWorkEntry({ ...workEntry, quantity: parseInt(e.target.value, 10) || 0 })}
                                                                className="w-full border rounded-lg px-3 py-2 text-center font-bold"
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className="block text-sm font-medium text-gray-700 mb-1">Unit Price</label>
                                                            <input
                                                                type="number"
                                                                value={workEntry.unitPrice}
                                                                onChange={e => setWorkEntry({ ...workEntry, unitPrice: parseFloat(e.target.value) || 0 })}
                                                                className="w-full border rounded-lg px-3 py-2 text-center"
                                                            />
                                                        </div>
                                                        <div>
                                                            <label className="block text-sm font-medium text-gray-700 mb-1">Total</label>
                                                            <div className="w-full bg-gray-50 border rounded-lg px-3 py-2 text-center font-bold text-emerald-700">
                                                                {(workEntry.quantity * workEntry.unitPrice).toFixed(2)}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </>
                                            )}
                                        </>
                                    ) : (
                                        <>
                                            <div>
                                                <label className="block text-sm font-medium text-gray-700 mb-1">Select Dress</label>
                                                <DressTypeDropdown
                                                    value={workEntry.dressType}
                                                    onChange={(val) => setWorkEntry({
                                                        ...workEntry,
                                                        dressType: val,
                                                        unitPrice: dressPriceMap.get(val) ?? selectedEmployee.pieceRates?.[val] ?? 0
                                                    })}
                                                    dressTypes={dressTypeOptions}
                                                />
                                            </div>
                                            <div className="grid grid-cols-3 gap-4">
                                                <div>
                                                    <label className="block text-sm font-medium text-gray-700 mb-1">Qty</label>
                                                    <input
                                                        type="number"
                                                        value={workEntry.quantity}
                                                        onChange={e => setWorkEntry({ ...workEntry, quantity: parseInt(e.target.value) || 0 })}
                                                        className="w-full border rounded-lg px-3 py-2 text-center font-bold"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-sm font-medium text-gray-700 mb-1">Unit Price</label>
                                                    <input
                                                        type="number"
                                                        value={workEntry.unitPrice}
                                                        onChange={e => setWorkEntry({ ...workEntry, unitPrice: parseFloat(e.target.value) || 0 })}
                                                        className="w-full border rounded-lg px-3 py-2 text-center"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-sm font-medium text-gray-700 mb-1">Total</label>
                                                    <div className="w-full bg-gray-50 border rounded-lg px-3 py-2 text-center font-bold text-indigo-600">
                                                        {(workEntry.quantity * workEntry.unitPrice).toFixed(2)}
                                                    </div>
                                                </div>
                                            </div>
                                        </>
                                    )}
                                </>
                            )}
                            {selectedEmployee.type !== 'HourBase' && <button onClick={handleAddWorkLog} className="w-full py-3 bg-indigo-600 text-white rounded-xl font-bold hover:bg-indigo-700 transition-colors">
                                {isBranchManager ? (managerWorkTab === 'day' ? 'Add Worked Day Entry' : 'Add Own CutBase Entry') : 'Add Work Entry'}
                            </button>}
                        </div>
                    </div>

                    {/* Payment Section */}
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                        <h2 className="text-lg font-bold mb-4 flex items-center"><DollarSign size={20} className="mr-2 text-emerald-500" /> Salary Payment</h2>
                        <div className="space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Payment Amount</label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-bold">Rs.</span>
                                    <input
                                        type="number"
                                        value={paymentEntry.amount}
                                        onChange={e => setPaymentEntry({ ...paymentEntry, amount: e.target.value })}
                                        className="w-full border rounded-lg pl-10 pr-4 py-3 text-lg font-bold"
                                        placeholder="0.00"
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Payment Date</label>
                                    <input
                                        type="date"
                                        value={paymentEntry.date}
                                        onChange={e => setPaymentEntry({ ...paymentEntry, date: e.target.value })}
                                        className="w-full border rounded-lg px-3 py-2 text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Note / Reference</label>
                                    <input
                                        type="text"
                                        value={paymentEntry.note}
                                        onChange={e => setPaymentEntry({ ...paymentEntry, note: e.target.value })}
                                        className="w-full border rounded-lg px-3 py-2 text-sm"
                                        placeholder="Advance, etc.."
                                    />
                                </div>
                            </div>
                            <div className="flex flex-col gap-2 sm:flex-row">
                                <button onClick={handleAddPayment} className="flex-1 py-3 bg-emerald-600 text-white rounded-xl font-bold hover:bg-emerald-700 transition-colors">
                                    {isBranchManager ? 'Record Mid-Week Advance' : 'Add Payment'}
                                </button>
                                {isBranchManager && managerBreakdown && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSettleForm({
                                                amount: String(Math.max(0, managerBreakdown.netPending)),
                                                date: today,
                                                note: 'Weekly Salary Paid',
                                            });
                                            setIsSettleModalOpen(true);
                                        }}
                                        className="flex-1 py-3 bg-indigo-600 text-white rounded-xl font-bold hover:bg-indigo-700 transition-colors"
                                    >
                                        Pay &amp; Renew Week
                                    </button>
                                )}
                            </div>
                            <div className="bg-emerald-50 rounded-lg p-4 mt-4">
                                <div className="flex justify-between items-center mb-2">
                                    <span className="text-sm font-bold text-emerald-800">Recent Payment</span>
                                    <span className="text-xs text-emerald-600">{salaryPayments[0]?.date || '-'}</span>
                                </div>
                                <div className="text-2xl font-black text-emerald-700">
                                    Rs. {salaryPayments[0]?.amount.toLocaleString() || '0.00'}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {isBranchManager && managerBreakdown && (
                    <div className="space-y-6 print:hidden">
                        <div className="rounded-2xl border-2 border-slate-800 bg-white p-6 shadow-sm">
                            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                                <div>
                                    <h3 className="text-xl font-black text-slate-900">Branch Manager Weekly Salary Sheet (Active Cycle)</h3>
                                    <p className="text-xs text-slate-500">
                                        {managerBreakdown.lastSettledAt
                                            ? `Active period since last weekly settlement (${managerBreakdown.periodStart})`
                                            : `Active period from ${managerBreakdown.periodStart}`}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSettleForm({
                                            amount: String(Math.max(0, managerBreakdown.netPending)),
                                            date: today,
                                            note: 'Weekly Salary Paid',
                                        });
                                        setIsSettleModalOpen(true);
                                    }}
                                    className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700"
                                >
                                    Pay &amp; Renew Week (Rs. {Math.max(0, managerBreakdown.netPending).toLocaleString()})
                                </button>
                            </div>

                            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                                {/* 01. Per Day Maintenance */}
                                <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-black uppercase tracking-wider text-indigo-600">01. Worked Days (Per Day)</span>
                                        <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-bold text-indigo-700">
                                            Rs. {managerBreakdown.perDayRate.toLocaleString()}/day
                                        </span>
                                    </div>
                                    <div className="mt-3 text-3xl font-black text-slate-900">
                                        Rs. {managerBreakdown.maintenanceTotal.toLocaleString()}
                                    </div>
                                    <p className="mt-1 text-xs font-semibold text-slate-600">
                                        {managerBreakdown.workedDaysCount} day(s) logged &times; Rs. {managerBreakdown.perDayRate.toLocaleString()}
                                    </p>
                                    {managerBreakdown.workedDayLogs.length > 0 && (
                                        <div className="mt-3 space-y-1 border-t border-indigo-100 pt-2 text-xs text-slate-600">
                                            {managerBreakdown.workedDayLogs.map((log) => (
                                                <div key={log.id} className="flex justify-between">
                                                    <span>{log.date} ({log.quantity}d &times; {log.unitPrice})</span>
                                                    <span className="font-bold text-slate-800">Rs. {log.totalAmount.toLocaleString()}</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                {/* 02. Manager Own CutBase */}
                                <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-4">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-black uppercase tracking-wider text-blue-700">02. Own CutBase Salary</span>
                                        <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-bold text-blue-700">
                                            {managerBreakdown.cutbasePiecesCount} pcs
                                        </span>
                                    </div>
                                    <div className="mt-3 text-3xl font-black text-slate-900">
                                        Rs. {managerBreakdown.cutbaseTotal.toLocaleString()}
                                    </div>
                                    <div className="mt-3 space-y-1 border-t border-blue-100 pt-2 text-xs text-slate-700">
                                        {managerBreakdown.ownCutbaseByDress.map((row) => (
                                            <div key={`${row.dressType}-${row.unitPrice}`} className="flex justify-between">
                                                <span>{row.dressType} ({row.unitPrice} &times; {row.quantity})</span>
                                                <span className="font-bold text-slate-900">Rs. {row.totalAmount.toLocaleString()}</span>
                                            </div>
                                        ))}
                                        {managerBreakdown.ownCutbaseByDress.length === 0 && (
                                            <div className="italic text-slate-400">No own CutBase work logged in this cycle yet.</div>
                                        )}
                                    </div>
                                </div>

                                {/* 03. Branch Employees CutBase Incentive */}
                                <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-black uppercase tracking-wider text-emerald-700">03. Branch Staff Incentive</span>
                                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
                                            {managerBreakdown.incentivePiecesCount} pcs &times; Rs. {managerBreakdown.perPieceRate.toLocaleString()}
                                        </span>
                                    </div>
                                    <div className="mt-3 text-3xl font-black text-slate-900">
                                        Rs. {managerBreakdown.incentiveTotal.toLocaleString()}
                                    </div>
                                    <div className="mt-3 space-y-2 border-t border-emerald-100 pt-2 text-xs">
                                        {managerBreakdown.incentiveEmployees.map((empRow) => (
                                            <div key={empRow.employeeId} className="rounded-lg bg-white/80 px-2.5 py-1.5 border border-emerald-100">
                                                <div className="flex justify-between font-bold text-slate-900">
                                                    <span>{empRow.employeeName}</span>
                                                    <span className="text-emerald-700">{empRow.pieces} pcs = Rs. {empRow.amount.toLocaleString()}</span>
                                                </div>
                                                {Object.keys(empRow.byDress).length > 0 && (
                                                    <div className="mt-0.5 text-[11px] text-slate-500">
                                                        {Object.entries(empRow.byDress).map(([d, qty]) => `${d}: ${qty}`).join(', ')}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                        {managerBreakdown.incentiveEmployees.length === 0 && (
                                            <div className="italic text-slate-400">No CutBase staff assigned to {getBranchName(selectedEmployee.salarySourceBranchId || selectedEmployee.branchId)}.</div>
                                        )}
                                    </div>
                                </div>
                            </div>
                            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50/50 p-4">
                                <div className="flex items-center justify-between"><span className="text-xs font-black uppercase tracking-wider text-rose-700">04. Branch Order Incentive</span><span className="text-xs font-bold text-rose-700">{managerBreakdown.orderCount} &times; Rs. {managerBreakdown.perOrderRate.toLocaleString()}</span></div>
                                <div className="mt-3 text-3xl font-black text-slate-900">Rs. {managerBreakdown.orderIncentiveTotal.toLocaleString()}</div>
                                <p className="mt-2 border-t border-rose-100 pt-2 text-xs text-rose-700">Branch orders in this active salary cycle</p>
                            </div>

                            <div className="mt-5 grid grid-cols-2 gap-4 rounded-xl bg-slate-900 px-5 py-4 text-white sm:grid-cols-5">
                                <div>
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">01. Maintenance</p>
                                    <p className="text-lg font-bold">Rs. {managerBreakdown.maintenanceTotal.toLocaleString()}</p>
                                </div>
                                <div>
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">02. Own CutBase</p>
                                    <p className="text-lg font-bold">Rs. {managerBreakdown.cutbaseTotal.toLocaleString()}</p>
                                </div>
                                <div>
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">03. Staff Incentive</p>
                                    <p className="text-lg font-bold">Rs. {managerBreakdown.incentiveTotal.toLocaleString()}</p>
                                </div>
                                <div>
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Gross / Advances</p>
                                    <p className="text-lg font-bold">
                                        Rs. {managerBreakdown.grossTotal.toLocaleString()}
                                        <span className="block text-xs font-normal text-emerald-300">- Adv: Rs. {managerBreakdown.advancesPaid.toLocaleString()}</span>
                                    </p>
                                </div>
                                <div className="text-right">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-amber-300">Net Payable</p>
                                    <p className="text-2xl font-black text-amber-300">Rs. {managerBreakdown.netPending.toLocaleString()}</p>
                                </div>
                            </div>
                        </div>

                        {managerBreakdown.settlements.length > 0 && (
                            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
                                <div className="border-b border-slate-200 bg-slate-50 px-6 py-4">
                                    <h3 className="font-bold text-slate-800">Weekly Salary Settlement History (Marked Paid &amp; Renewed)</h3>
                                </div>
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left text-sm">
                                        <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                                            <tr>
                                                <th className="px-5 py-3">Period</th>
                                                <th className="px-5 py-3 text-right">01. Days</th>
                                                <th className="px-5 py-3 text-right">02. Own CutBase</th>
                                                <th className="px-5 py-3 text-right">03. Incentive</th>
                                                <th className="px-5 py-3 text-right">04. Orders</th>
                                                <th className="px-5 py-3 text-right">Gross Total</th>
                                                <th className="px-5 py-3 text-right">Paid at Settle</th>
                                                <th className="px-5 py-3">Note</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {managerBreakdown.settlements.map((s) => (
                                                <tr key={s.id} className="hover:bg-slate-50">
                                                    <td className="px-5 py-3 font-semibold text-slate-800">{s.periodStart} &rarr; {s.periodEnd}</td>
                                                    <td className="px-5 py-3 text-right">Rs. {s.maintenanceTotal.toLocaleString()} ({s.workedDays}d)</td>
                                                    <td className="px-5 py-3 text-right">Rs. {s.cutbaseTotal.toLocaleString()} ({s.cutbasePieces} pcs)</td>
                                                    <td className="px-5 py-3 text-right text-emerald-700 font-semibold">Rs. {s.incentiveTotal.toLocaleString()} ({s.incentivePieces} pcs)</td>
                                                    <td className="px-5 py-3 text-right text-rose-700 font-semibold">Rs. {(s.orderIncentiveTotal || 0).toLocaleString()} ({s.orderCount || 0} orders)</td>
                                                    <td className="px-5 py-3 text-right font-bold text-slate-900">Rs. {s.grossTotal.toLocaleString()}</td>
                                                    <td className="px-5 py-3 text-right font-black text-indigo-700">Rs. {s.settlementPaid.toLocaleString()}</td>
                                                    <td className="px-5 py-3 text-xs text-slate-500">{s.note || '-'}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Data Tables */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 print:hidden">
                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                        <div className="bg-gray-50 px-6 py-4 border-b border-gray-200">
                            <h3 className="font-bold text-gray-700">Work History</h3>
                        </div>
                        <div className="max-h-[400px] overflow-y-auto">
                            <table className="w-full text-sm text-left">
                                <thead className="text-xs text-gray-500 uppercase bg-gray-50 sticky top-0">
                                    <tr>
                                        <th className="px-6 py-3">Date</th>
                                        <th className="px-6 py-3">Item</th>
                                        <th className="px-6 py-3 text-right">Amount</th>
                                        <th className="px-6 py-3 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                    {filteredWorkLogs.map(log => (
                                        <tr key={log.id} className="hover:bg-gray-50 transition-colors group">
                                            <td className="px-6 py-3 text-gray-500 text-xs">{log.date}</td>
                                            <td className="px-6 py-3">
                                                <div className="font-bold text-gray-800">{log.dressType}</div>
                                                <div className="text-xs text-gray-500">
                                                    {log.salaryPerHour ? (
                                                        <span>Rate: {log.salaryPerHour}/hr</span>
                                                    ) : (
                                                        <span>{log.quantity} x {log.unitPrice}</span>
                                                    )}
                                                </div>
                                                {selectedEmployee.type === 'BranchEmployee' && log.autoGenerated && (
                                                    <div className="mt-1 text-[11px] font-semibold text-emerald-600">Auto from order tracking</div>
                                                )}
                                                {selectedEmployee.type === 'HourBase' && log.autoGenerated && (
                                                    <div className="mt-1 text-[11px] font-semibold text-emerald-600">Auto from attendance</div>
                                                )}
                                            </td>
                                            <td className="px-6 py-3 text-right font-bold text-gray-900">
                                                {log.totalAmount.toLocaleString()}
                                            </td>
                                            <td className="px-6 py-3 text-right">
                                                <div className="flex justify-end gap-1">
                                                    <button
                                                        onClick={() => handleEditExistingWorkLog(log)}
                                                        disabled={selectedEmployee.type === 'BranchEmployee' && log.autoGenerated}
                                                        className="p-1 text-blue-500 hover:bg-blue-50 rounded disabled:cursor-not-allowed disabled:text-gray-300 disabled:hover:bg-transparent"
                                                        title="Edit"
                                                    >
                                                        <Save size={14} />
                                                    </button>
                                                    <button
                                                        onClick={() => handleDeleteWorkLog(log.id)}
                                                        disabled={selectedEmployee.type === 'BranchEmployee' && log.autoGenerated}
                                                        className="p-1 text-red-500 hover:bg-red-50 rounded disabled:cursor-not-allowed disabled:text-gray-300 disabled:hover:bg-transparent"
                                                        title="Delete"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                    {filteredWorkLogs.length === 0 && (
                                        <tr><td colSpan={4} className="px-6 py-10 text-center text-gray-400 italic">No work entries found</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                        <div className="bg-gray-50 px-6 py-4 border-b border-gray-200">
                            <h3 className="font-bold text-gray-700">Payment History</h3>
                        </div>
                        <div className="max-h-[400px] overflow-y-auto">
                            <table className="w-full text-sm text-left">
                                <thead className="text-xs text-gray-500 uppercase bg-gray-50 sticky top-0">
                                    <tr>
                                        <th className="px-6 py-3">Date</th>
                                        <th className="px-6 py-3">Note</th>
                                        <th className="px-6 py-3 text-right">Amount</th>
                                        <th className="px-6 py-3 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                    {filteredPayments.map(pay => (
                                        <tr key={pay.id} className="hover:bg-gray-50 transition-colors group">
                                            <td className="px-6 py-3 text-gray-500 text-xs">{pay.date}</td>
                                            <td className="px-6 py-3 text-xs text-gray-800 font-medium">{pay.note || '-'}</td>
                                            <td className="px-6 py-3 text-right font-bold text-emerald-600">
                                                {pay.amount.toLocaleString()}
                                            </td>
                                            <td className="px-6 py-3 text-right">
                                                <div className="flex justify-end gap-1">
                                                    <button
                                                        onClick={() => {
                                                            const nAmount = prompt('Enter new Amount:', pay.amount.toString());
                                                            if (nAmount) handleEditPayment(pay.id, parseFloat(nAmount));
                                                        }}
                                                        className="p-1 text-blue-500 hover:bg-blue-50 rounded"
                                                        title="Edit"
                                                    >
                                                        <Save size={14} />
                                                    </button>
                                                    <button onClick={() => handleDeletePayment(pay.id)} className="p-1 text-red-500 hover:bg-red-50 rounded" title="Delete">
                                                        <Trash2 size={14} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                    {filteredPayments.length === 0 && (
                                        <tr><td colSpan={4} className="px-6 py-10 text-center text-gray-400 italic">No payments found</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>

                {/* --- 80mm THERMAL PRINT STATEMENT --- */}
                <div id="print-statement" className="hidden print:block bg-white text-black" style={{ width: '80mm' }}>
                    {/* Header */}
                    <div className="text-center">
                        <h1 className="text-lg bold uppercase">VIP Tailors</h1>
                        <p className="text-xs">
                            Zahira College Road, Kalmunai.<br />
                             <span className="bold">☎️: 067 434 1177</span>
                        </p>
                    </div>

                    <div className="solid-line"></div>

                    {/* Employee & Date Info */}
                    <div className="text-sm">
                        <div className="border-b border-black pb-1 mb-1">
                            <span className="bold uppercase" style={{ fontSize: '13px' }}>Employee: {selectedEmployee.name}</span>

                        </div>
                        <div className="flex justify-between text-[10px] mb-1 statement-split">
                            <span>Phone: {selectedEmployee.phone}</span>
                            <span className="statement-amount">Date: {new Date().toLocaleDateString()}</span>
                        </div>
                        {dateFilter.from && (
                            <div className="flex justify-between text-[10px] statement-split">
                                <span className="bold">Period:</span>
                                <span>{dateFilter.from} to {dateFilter.to || 'Now'}</span>
                            </div>
                        )}
                        {isPieceBasedEmployee(selectedEmployee.type) && (
                            <div className="flex justify-between text-[10px] mt-1 pt-1 border-t border-dotted border-black statement-split">
                                <span className="bold uppercase">{isBranchManager ? 'Own CutBase Count:' : 'Total Dress Count:'}</span>
                                <span className="bold statement-amount">{totalDressCount}</span>
                            </div>
                        )}
                    </div>

                    <div className="solid-line"></div>

                    {/* Work Log Summary */}
                    <div className="text-sm">
                        {isBranchManager && managerBreakdown && (
                            <div className="mb-2 text-xs">
                                <div className="bold uppercase mb-1 text-center" style={{ fontSize: '12px' }}>-- Branch Manager Summary --</div>
                                <div className="flex justify-between statement-split">
                                    <span>01. Days ({managerBreakdown.workedDaysCount}x{managerBreakdown.perDayRate})</span>
                                    <span className="bold statement-amount">{managerBreakdown.maintenanceTotal.toFixed(2)}</span>
                                </div>
                                <div className="flex justify-between statement-split">
                                    <span>02. Own CutBase ({managerBreakdown.cutbasePiecesCount} pcs)</span>
                                    <span className="bold statement-amount">{managerBreakdown.cutbaseTotal.toFixed(2)}</span>
                                </div>
                                <div className="flex justify-between statement-split">
                                    <span>03. Staff Incentive ({managerBreakdown.incentivePiecesCount}x{managerBreakdown.perPieceRate})</span>
                                    <span className="bold statement-amount">{managerBreakdown.incentiveTotal.toFixed(2)}</span>
                                </div>
                                <div className="flex justify-between statement-split"><span>04. Branch Orders ({managerBreakdown.orderCount}x{managerBreakdown.perOrderRate})</span><span className="bold statement-amount">{managerBreakdown.orderIncentiveTotal.toFixed(2)}</span></div>
                                {managerBreakdown.incentiveEmployees.map((empRow) => (
                                    <div key={empRow.employeeId} className="flex justify-between text-[10px] pl-2 statement-split">
                                        <span>- {empRow.employeeName} ({empRow.pieces} pcs)</span>
                                        <span>{empRow.amount.toFixed(2)}</span>
                                    </div>
                                ))}
                                <div className="thin-line"></div>
                            </div>
                        )}
                        <div className="bold uppercase mb-2 text-center" style={{ fontSize: '12px' }}>-- Work Log Summary --</div>
                        <div className="flex justify-between bold text-xs uppercase mb-1 statement-split">
                            <span>Description</span>
                            <span>Total</span>
                        </div>
                        {filteredWorkLogs.map(log => (
                            <div key={log.id} className="mb-2">
                                <div className="bold uppercase" style={{ fontSize: '11px' }}>{log.dressType}</div>
                                <div className="flex justify-between text-xs statement-split">
                                    <span>
                                        {log.date} {log.salaryPerHour ? `(Rate: ${log.salaryPerHour})` : `(${log.quantity} x ${log.unitPrice})`}
                                    </span>
                                    <span className="bold statement-amount">{log.totalAmount.toFixed(2)}</span>
                                </div>
                            </div>
                        ))}
                        <div className="thin-line"></div>
                        <div className="flex justify-between bold statement-split">
                            <span>Total Earned:</span>
                            <span className="statement-amount">Rs. {filteredEarnings.toFixed(2)}</span>
                        </div>
                    </div>

                    <div className="solid-line"></div>

                    {/* Payments */}
                    <div className="text-sm">
                        <div className="bold uppercase mb-2 text-center" style={{ fontSize: '12px' }}>-- Payments Received --</div>
                        <div className="flex justify-between bold text-xs uppercase mb-1 statement-split">
                            <span>Date / Note</span>
                            <span>Amount</span>
                        </div>
                        {filteredPayments.map(pay => (
                            <div key={pay.id} className="mb-2">
                                <div className="flex justify-between text-xs statement-split">
                                    <span className="bold">{pay.date}</span>
                                    <span className="bold statement-amount">{pay.amount.toFixed(2)}</span>
                                </div>
                                {pay.note && <div className="text-[10px] italic">{pay.note}</div>}
                            </div>
                        ))}
                        <div className="thin-line"></div>
                        <div className="flex justify-between bold statement-split">
                            <span>Received Total:</span>
                            <span className="statement-amount">Rs. {filteredPaid.toFixed(2)}</span>
                        </div>
                    </div>

                    <div className="solid-line"></div>

                    {/* Grand Total */}
                    <div className="text-sm">
                        <div className="grand-total-section flex justify-between items-center statement-split">
                            <span className="bold uppercase text-sm">{pendingAmount < 0 ? 'Extra Payment:' : 'Pending Salary:'}</span>
                            <span className="bold statement-amount" style={{ fontSize: '13px' }}>Rs. {Math.abs(pendingAmount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                        </div>
                    </div>

                    <div className="solid-line"></div>

                    <div className="text-center text-xs">
                        <p className="mt-4">__________________________</p>
                        <p className="bold">Authorized Signature</p>
                        <p className="mt-2 text-[10px] italic">Software By ARM.ASWIN - 0778514532</p>
                    </div>
                </div>

                {/* Dress Breakdown Modal */}
                {isDressBreakdownOpen && (
                    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 print:hidden">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in duration-200">
                            <div className="bg-indigo-600 p-4 flex justify-between items-center text-white flex-shrink-0">
                                <div className="flex items-center gap-3">
                                    <div className="bg-white/20 p-2 rounded-lg">
                                        <Scissors size={24} />
                                    </div>
                                    <div>
                                        <h2 className="text-xl font-bold">{isBranchManager ? 'Own CutBase Breakdown' : 'Dress Count Breakdown'}</h2>
                                        <p className="text-indigo-100 text-xs">{selectedEmployee.name}</p>
                                    </div>
                                </div>
                                <button onClick={() => setIsDressBreakdownOpen(false)} className="p-2 hover:bg-white/10 rounded-full transition-colors">
                                    <X size={24} />
                                </button>
                            </div>

                            <div className="p-6 overflow-y-auto flex-1 space-y-6">
                                {/* Summary Section */}
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                                    <div className="bg-indigo-50 p-4 rounded-xl border border-indigo-100">
                                        <p className="text-[10px] font-bold text-indigo-400 uppercase tracking-widest">Total Qty</p>
                                        <p className="text-3xl font-black text-indigo-700">{totalDressCount}</p>
                                    </div>
                                    {Object.entries(dressBreakdown).map(([type, count]) => (
                                        <div key={type} className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest truncate" title={type}>
                                                {type}
                                            </p>
                                            <p className="text-xl font-bold text-gray-800">{count}</p>
                                        </div>
                                    ))}
                                </div>

                                {/* List Section */}
                                <div className="border rounded-xl overflow-hidden">
                                    <div className="bg-gray-50 px-4 py-2 border-b flex justify-between items-center">
                                        <h3 className="text-sm font-bold text-gray-700 flex items-center gap-2">
                                            <List size={16} /> Daily Breakdown
                                        </h3>
                                        <div className="text-[10px] font-bold bg-indigo-100 text-indigo-600 px-2 py-1 rounded-full uppercase">
                                            {dateFilter.from ? `${dateFilter.from} to ${dateFilter.to || 'Now'}` : 'All Time'}
                                        </div>
                                    </div>
                                    <div className="max-h-[300px] overflow-y-auto">
                                        <table className="w-full text-sm text-left">
                                            <thead className="text-xs text-gray-500 uppercase bg-gray-50 sticky top-0">
                                                <tr>
                                                    <th className="px-4 py-3">Date</th>
                                                    <th className="px-4 py-3">Dress Type</th>
                                                    <th className="px-4 py-3 text-right">Count</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-100">
                                                {(managerBreakdown ? managerBreakdown.ownCutbaseLogs : filteredWorkLogs)
                                                    .filter((log) => isPieceBasedEmployee(selectedEmployee.type) && log.dressType !== WORKED_DAY_LABEL)
                                                    .map(log => (
                                                        <tr key={log.id} className="hover:bg-gray-50 transition-colors">
                                                            <td className="px-4 py-3 text-gray-500 text-xs font-medium">{log.date}</td>
                                                            <td className="px-4 py-3 font-semibold text-gray-800">{log.dressType}</td>
                                                            <td className="px-4 py-3 text-right font-black text-indigo-600">{log.quantity}</td>
                                                        </tr>
                                                    ))}
                                                {(managerBreakdown ? managerBreakdown.ownCutbaseLogs : filteredWorkLogs).filter((log) => isPieceBasedEmployee(selectedEmployee.type) && log.dressType !== WORKED_DAY_LABEL).length === 0 && (
                                                    <tr>
                                                        <td colSpan={3} className="px-6 py-10 text-center text-gray-400 italic">
                                                            No dress records found for the selected period.
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>

                            {/* Fixed Footer */}
                            <div className="p-4 bg-gray-50 border-t border-gray-100 flex justify-between items-center gap-4 flex-shrink-0">
                                <div className="flex items-center gap-2 text-gray-500">
                                    <Filter size={16} />
                                    <span className="text-xs font-medium italic">Already following the main page filter</span>
                                </div>
                                <button 
                                    onClick={() => setIsDressBreakdownOpen(false)}
                                    className="px-6 py-2 bg-gray-900 text-white rounded-lg font-bold hover:bg-black transition-colors"
                                >
                                    Close
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // --- List View calculations with filter ---
    const getEmployeeSummaryMetrics = (emp: Employee) => {
        if (emp.type === 'BranchEmployee') {
            const breakdown = computeBranchManagerSalaryBreakdown(emp, employees, today, orders);
            return {
                earned: breakdown.grossTotal,
                paid: breakdown.advancesPaid,
                pending: breakdown.netPending,
                dressCount: breakdown.cutbasePiecesCount,
            };
        }
        const empFilteredWorkLogs = emp.workLogs.filter(log => {
            if (dateFilter.from && log.date < dateFilter.from) return false;
            if (dateFilter.to && log.date > dateFilter.to) return false;
            return true;
        });
        const empFilteredPayments = emp.salaryPayments.filter(pay => {
            if (dateFilter.from && pay.date < dateFilter.from) return false;
            if (dateFilter.to && pay.date > dateFilter.to) return false;
            return true;
        });
        const earned = calculateTotalEarnings(empFilteredWorkLogs);
        const paid = calculateTotalPaid(empFilteredPayments);
        const isPieceBased = isPieceBasedEmployee(emp.type);
        const dressCount = isPieceBased ? empFilteredWorkLogs.reduce((sum, log) => sum + log.quantity, 0) : 0;
        return {
            earned,
            paid,
            pending: earned - paid,
            dressCount,
        };
    };

    const allEmployeesMetrics = employees.map(getEmployeeSummaryMetrics);
    const allEmployeesTotalEarnings = allEmployeesMetrics.reduce((sum, m) => sum + m.earned, 0);
    const allEmployeesTotalPaid = allEmployeesMetrics.reduce((sum, m) => sum + m.paid, 0);
    const allEmployeesPending = allEmployeesMetrics.reduce((sum, m) => sum + m.pending, 0);

    return (
        <div className="space-y-6">
            <div className="sm:flex sm:items-center sm:justify-between">
                <h1 className="text-4xl font-bold text-gray-800">Employee Management</h1>
                <div className="mt-4 sm:mt-0">
                    <button onClick={() => { setNewEmployee({ name: '', phone: '', type: 'CutBase', employeeBranchId: '', salarySourceBranchId: '', branchPieceRate: '', branchPieceRateEffectiveFrom: today }); setIsAddModalOpen(true); }} className="inline-flex items-center justify-center px-4 py-2 text-sm font-bold text-white bg-indigo-600 border border-transparent rounded-lg shadow-sm hover:bg-indigo-700 transition-colors">
                        <PlusCircle className="w-5 h-5 mr-2" /> Add Employee
                    </button>
                </div>
            </div>

            <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
                <button
                    onClick={() => setListSection('employees')}
                    className={`px-4 py-2 text-sm font-bold rounded-lg transition-colors ${listSection === 'employees' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50'}`}
                >
                    Employee List
                </button>
                <button
                    onClick={() => setListSection('attendance')}
                    className={`px-4 py-2 text-sm font-bold rounded-lg transition-colors ${listSection === 'attendance' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50'}`}
                >
                    Daily Attendance
                </button>
            </div>

            {listSection === 'employees' && (
                <AdminFilterBar
                    searchTerm={searchTerm}
                    onSearchChange={setSearchTerm}
                    searchPlaceholder="Search employee name or phone..."
                    fromDate={dateFilter.from}
                    toDate={dateFilter.to}
                    onFromDateChange={(value) => setDateFilter((current) => ({ ...current, from: value }))}
                    onToDateChange={(value) => setDateFilter((current) => ({ ...current, to: value }))}
                />
            )}

            {listSection === 'attendance' ? (
                <div className="overflow-hidden rounded-xl bg-white shadow-sm border border-slate-200">
                    <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <h2 className="text-lg font-black text-slate-900">Daily Attendance</h2>
                            <p className="text-sm font-semibold text-slate-500">{formatAttendanceDate(businessToday)}</p>
                        </div>
                        <button
                            onClick={loadAttendanceRows}
                            disabled={isAttendanceLoading}
                            className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                        >
                            <Clock className="mr-2 h-4 w-4" />
                            {isAttendanceLoading ? 'Loading...' : 'Refresh'}
                        </button>
                    </div>
                    {attendanceError && (
                        <div className="mx-5 mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
                            {attendanceError}
                        </div>
                    )}
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wider text-slate-500">
                                <tr>
                                    <th className="px-5 py-4">Employee</th>
                                    <th className="px-5 py-4">Check-In</th>
                                    <th className="px-5 py-4">Check-Out</th>
                                    <th className="px-5 py-4">Status</th>
                                    <th className="px-5 py-4 text-center">Worked Days</th>
                                    {isAllBranchesScope && <th className="px-5 py-4">Branch</th>}
                                    <th className="px-5 py-4 text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {attendanceRows.map((row) => {
                                    const statusLabel = getAttendanceStatus(row);
                                    const isCheckingIn = attendanceActionId === `${row.employeeId}-check-in`;
                                    const isCheckingOut = attendanceActionId === `${row.employeeId}-check-out`;
                                    const isHistoryLoading = attendanceActionId === `${row.employeeId}-history`;
                                    const isExpanded = expandedAttendanceEmployeeId === row.employeeId;
                                    const history = attendanceHistory[row.employeeId] || [];

                                    return (
                                        <React.Fragment key={row.employeeId}>
                                            <tr className="hover:bg-slate-50">
                                                <td className="px-5 py-4 font-bold text-slate-900">{row.employeeName}</td>
                                                <td className="px-5 py-4 font-semibold text-slate-700">{formatAttendanceTime(row.checkInAt)}</td>
                                                <td className="px-5 py-4 font-semibold text-slate-700">{formatAttendanceTime(row.checkOutAt)}</td>
                                                <td className="px-5 py-4">
                                                    <span className={`inline-flex rounded-full px-3 py-1 text-xs font-black uppercase tracking-wider ${statusLabel === 'Completed' ? 'bg-emerald-100 text-emerald-700' : statusLabel === 'Working' ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'}`}>
                                                        {statusLabel}
                                                    </span>
                                                </td>
                                                <td className="px-5 py-4 text-center font-black text-slate-900">{row.workedDays}</td>
                                                {isAllBranchesScope && <td className="px-5 py-4 font-semibold text-slate-600">{getBranchName(row.branchId)}</td>}
                                                <td className="px-5 py-4">
                                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                                        <button
                                                            onClick={() => openAttendanceModal(row.employeeId, row.employeeName, 'check-in')}
                                                            disabled={Boolean(row.checkInAt) || isCheckingIn}
                                                            className="inline-flex items-center rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                                                        >
                                                            <CheckCircle2 className="mr-1.5 h-4 w-4" />
                                                            {isCheckingIn ? 'Saving...' : 'Check-In'}
                                                        </button>
                                                        <button
                                                            onClick={() => openAttendanceModal(row.employeeId, row.employeeName, 'check-out')}
                                                            disabled={!row.checkInAt || Boolean(row.checkOutAt) || isCheckingOut}
                                                            className="inline-flex items-center rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
                                                        >
                                                            <Clock className="mr-1.5 h-4 w-4" />
                                                            {isCheckingOut ? 'Saving...' : 'Check-Out'}
                                                        </button>
                                                        <button
                                                            onClick={() => toggleAttendanceHistory(row.employeeId)}
                                                            disabled={isHistoryLoading}
                                                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                                                        >
                                                            {isExpanded ? 'Hide History' : isHistoryLoading ? 'Loading...' : 'History'}
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                            {isExpanded && (
                                                <tr>
                                                    <td colSpan={isAllBranchesScope ? 7 : 6} className="bg-slate-50 px-5 py-4">
                                                        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                                                            <table className="w-full text-sm">
                                                                <thead className="bg-slate-100 text-xs font-bold uppercase tracking-wider text-slate-500">
                                                                    <tr>
                                                                        <th className="px-4 py-3 text-left">Date</th>
                                                                        <th className="px-4 py-3 text-left">Check-In</th>
                                                                        <th className="px-4 py-3 text-left">Check-Out</th>
                                                                    </tr>
                                                                </thead>
                                                                <tbody className="divide-y divide-slate-100">
                                                                    {history.map((entry) => (
                                                                        <tr key={entry.id || `${entry.employeeId}-${entry.date}`}>
                                                                            <td className="px-4 py-3 font-semibold text-slate-800">{formatAttendanceDate(entry.date)}</td>
                                                                            <td className="px-4 py-3 text-slate-600">{formatAttendanceTime(entry.checkInAt)}</td>
                                                                            <td className="px-4 py-3 text-slate-600">{formatAttendanceTime(entry.checkOutAt)}</td>
                                                                        </tr>
                                                                    ))}
                                                                    {history.length === 0 && (
                                                                        <tr>
                                                                            <td colSpan={3} className="px-4 py-6 text-center italic text-slate-400">No attendance history found.</td>
                                                                        </tr>
                                                                    )}
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </React.Fragment>
                                    );
                                })}
                                {!isAttendanceLoading && attendanceRows.length === 0 && (
                                    <tr>
                                        <td colSpan={isAllBranchesScope ? 7 : 6} className="px-5 py-12 text-center italic text-slate-400">No employees found for today's attendance.</td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : (
                <>
            {/* Stats Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-100">
                    <p className="text-gray-500 text-xs font-bold uppercase tracking-wider">Total Employees</p>
                    <p className="text-3xl font-black text-gray-900 mt-2">{employees.length}</p>
                </div>
                <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-100">
                    <p className="text-gray-500 text-xs font-bold uppercase tracking-wider">{dateFilter.from || dateFilter.to ? 'Filtered Earnings' : 'Total Earnings Logged'}</p>
                    <p className="text-3xl font-black text-indigo-600 mt-2">Rs. {allEmployeesTotalEarnings.toLocaleString()}</p>
                </div>
                <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-100">
                    <p className="text-gray-500 text-xs font-bold uppercase tracking-wider">{dateFilter.from || dateFilter.to ? 'Filtered Paid' : 'Total Paid Salary'}</p>
                    <p className="text-3xl font-black text-emerald-600 mt-2">Rs. {allEmployeesTotalPaid.toLocaleString()}</p>
                </div>
                <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-100">
                    <p className="text-gray-500 text-xs font-bold uppercase tracking-wider">{dateFilter.from || dateFilter.to ? 'Filtered Pending' : 'Total Pending'}</p>
                    <p className="text-3xl font-black text-orange-600 mt-2">Rs. {allEmployeesPending.toLocaleString()}</p>
                </div>
            </div>

            <div className="space-y-4 md:hidden">
                {filteredEmployees.length > 0 ? filteredEmployees.map((emp) => {
                    const { earned, paid, pending, dressCount } = getEmployeeSummaryMetrics(emp);

                    return (
                        <div key={emp.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                            <div className="flex items-start justify-between gap-3">
                                <div>
                                    <p className="text-lg font-bold text-slate-900">{emp.name}</p>
                                    <p className="mt-1 text-sm font-semibold text-slate-600">{emp.phone}</p>
                                </div>
                                <button onClick={() => handleDeleteEmployee(emp.id)} className="rounded-lg bg-red-50 p-2 text-red-600">
                                    <Trash2 size={16} />
                                </button>
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                                <div className="rounded-xl bg-slate-50 p-3">
                                    <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">Dress Count</p>
                                    <p className="mt-1 font-bold text-slate-900">{isPieceBasedEmployee(emp.type) ? dressCount : '-'}</p>
                                </div>
                                <div className="rounded-xl bg-slate-50 p-3">
                                    <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">Pending</p>
                                    <p className="mt-1 font-bold text-orange-600">Rs. {pending.toLocaleString()}</p>
                                </div>
                            </div>
                            {isAllBranchesScope && (
                                <div className="mt-3">
                                    <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-black uppercase tracking-widest text-slate-600">
                                        {getBranchName(emp.branchId)}
                                    </span>
                                </div>
                            )}
                            <div className="mt-4 flex items-center gap-2">
                                <button onClick={() => { setSelectedEmployeeId(emp.id); setView('detail'); }} className="flex-1 rounded-xl bg-indigo-50 px-4 py-2 text-sm font-bold text-indigo-600">View</button>
                                <button onClick={() => printTailorLabel(emp.name)} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white">Label</button>
                            </div>
                        </div>
                    );
                }) : (
                    <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center text-sm italic text-slate-400">
                        No employees found.
                    </div>
                )}
            </div>

            <div className="hidden overflow-hidden rounded-lg bg-white shadow-md md:block">
                <table className="w-full text-sm text-left text-gray-500">
                    <thead className="text-xs text-gray-700 uppercase bg-gray-50 font-bold">
                        <tr>
                            <th className="px-6 py-4">Name</th>
                            <th className="px-6 py-4">Phone</th>
                            <th className="px-6 py-4 text-center">Dress Count</th>
                            <th className="px-6 py-4 text-right">Total Earnings</th>
                            <th className="px-6 py-4 text-right">Paid Amount</th>
                            <th className="px-6 py-4 text-right">Pending</th>
                            {isAllBranchesScope && <th className="px-6 py-4">Branch</th>}
                            <th className="px-6 py-4 text-center">Actions</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {filteredEmployees.map(emp => {
                            const { earned, paid, pending, dressCount: rawDressCount } = getEmployeeSummaryMetrics(emp);
                            const isPieceBased = isPieceBasedEmployee(emp.type);
                            const dressCount = isPieceBased ? rawDressCount : '-';

                            return (
                                <tr key={emp.id} className="hover:bg-gray-50 transition-colors">
                                    <td className="px-6 py-4 font-bold text-gray-900">{emp.name}</td>
                                    <td className="px-6 py-4">{emp.phone}</td>
                                    <td className="px-6 py-4 text-center">
                                        <div className="inline-flex items-center gap-1.5 bg-indigo-50 px-2 py-1 rounded-md text-indigo-700 font-bold border border-indigo-100">
                                            {dressCount}
                                            {isPieceBased && <Scissors size={12} className="text-indigo-400" />}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 text-right font-medium text-indigo-600">{earned.toLocaleString()}</td>
                                    <td className="px-6 py-4 text-right font-medium text-emerald-600">{paid.toLocaleString()}</td>
                                    <td className="px-6 py-4 text-right font-black text-orange-600">{pending.toLocaleString()}</td>
                                    {isAllBranchesScope && <td className="px-6 py-4 font-semibold text-slate-600">{getBranchName(emp.branchId)}</td>}
                                    <td className="px-6 py-4 flex justify-center gap-2">
                                        <button 
                                            onClick={() => { 
                                                setSelectedEmployeeId(emp.id); 
                                                setView('detail'); 
                                                if (isPieceBasedEmployee(emp.type)) setIsDressBreakdownOpen(true);
                                            }} 
                                            className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg font-bold text-xs hover:bg-indigo-100 border border-indigo-200"
                                            title="View Dress Breakdown"
                                        >
                                            <Scissors size={16} />
                                        </button>
                                        <button 
                                            onClick={() => printTailorLabel(emp.name)} 
                                            className="p-1.5 bg-slate-900 text-white rounded-lg font-bold text-xs hover:bg-black border border-black shadow-sm flex items-center gap-1"
                                            title="Print Tailor Label"
                                        >
                                            <Printer size={16} />
                                            <span>Label</span>
                                        </button>
                                        <button onClick={() => { setSelectedEmployeeId(emp.id); setView('detail'); }} className="px-3 py-1.5 bg-indigo-50 text-indigo-600 rounded-lg font-bold text-xs hover:bg-indigo-100 border border-indigo-200">
                                            View
                                        </button>
                                        <button onClick={() => handleDeleteEmployee(emp.id)} className="p-1.5 text-red-400 hover:text-red-600 rounded-md hover:bg-red-50">
                                            <Trash2 size={16} />
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                        {filteredEmployees.length === 0 && (
                            <tr>
                                <td colSpan={isAllBranchesScope ? 8 : 7} className="px-6 py-12 text-center text-gray-500 italic">No employees found. Add one to get started.</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
                </>
            )}

            {isAddModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
                    <div className="bg-white rounded-xl shadow-2xl p-6 w-full max-w-md animate-in fade-in zoom-in duration-200">
                        <h2 className="text-xl font-bold mb-4">Add New Employee</h2>
                        <div className="space-y-4">
                            <div>
                                <label className="block text-sm font-medium text-gray-700">Name</label>
                                <input type="text" value={newEmployee.name} onChange={e => setNewEmployee({ ...newEmployee, name: e.target.value })} className="mt-1 w-full border rounded-md px-3 py-2" placeholder="Full Name" />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700">Phone</label>
                                <input type="text" value={newEmployee.phone} onChange={e => setNewEmployee({ ...newEmployee, phone: e.target.value })} className="mt-1 w-full border rounded-md px-3 py-2" placeholder="Phone Number" />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700">Employee Type</label>
                                <select
                                    value={newEmployee.type}
                                    onChange={e => setNewEmployee({
                                        ...newEmployee,
                                        type: e.target.value as 'CutBase' | 'HourBase' | 'BranchEmployee',
                                        salarySourceBranchId: e.target.value === 'BranchEmployee' ? newEmployee.salarySourceBranchId : '',
                                        branchPieceRate: e.target.value === 'BranchEmployee' ? newEmployee.branchPieceRate : '',
                                        branchPieceRateEffectiveFrom: e.target.value === 'BranchEmployee' ? newEmployee.branchPieceRateEffectiveFrom : today,
                                    })}
                                    className="mt-1 w-full border rounded-md px-3 py-2 bg-white"
                                >
                                    <option value="CutBase">Cut Base Salary (Piece Rate)</option>
                                    <option value="HourBase">Hour Base Salary</option>
                                    <option value="BranchEmployee">Branch Manager</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-gray-700">Employee Branch</label>
                                <select
                                    value={newEmployee.employeeBranchId}
                                    onChange={e => setNewEmployee({ ...newEmployee, employeeBranchId: e.target.value })}
                                    className="mt-1 w-full border rounded-md px-3 py-2 bg-white"
                                >
                                    <option value="">Select Branch</option>
                                    {branches.map((branch) => (
                                        <option key={branch.id} value={branch.id}>{branch.name}</option>
                                    ))}
                                </select>
                            </div>
                            {newEmployee.type === 'BranchEmployee' && (
                                <>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700">Managed Branch (CutBase Incentive Source)</label>
                                        <select
                                            value={newEmployee.salarySourceBranchId}
                                            onChange={e => setNewEmployee({ ...newEmployee, salarySourceBranchId: e.target.value })}
                                            className="mt-1 w-full border rounded-md px-3 py-2 bg-white"
                                        >
                                            <option value="">Select Branch</option>
                                            {branches.map((branch) => (
                                                <option key={branch.id} value={branch.id}>{branch.name}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs text-indigo-800">
                                        <span className="font-bold">Manager Salary Rates:</span> Configure Per Day Amount &amp; Per Piece Incentive under <span className="font-bold">Branches &amp; Users &rarr; Price Control Section</span>.
                                    </div>
                                </>
                            )}
                            <div className="flex justify-end gap-3 pt-4">
                                <button onClick={() => setIsAddModalOpen(false)} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg font-medium">Cancel</button>
                                <button onClick={handleAddEmployee} className="px-4 py-2 bg-indigo-600 text-white rounded-lg font-bold hover:bg-indigo-700">Save Employee</button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {attendanceModalState && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl animate-in fade-in zoom-in duration-200">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-4 mb-4">
                            <div className="flex items-center gap-2.5">
                                <div className={`p-2 rounded-xl ${attendanceModalState.action === 'check-in' ? 'bg-emerald-100 text-emerald-700' : 'bg-indigo-100 text-indigo-700'}`}>
                                    {attendanceModalState.action === 'check-in' ? <CheckCircle2 className="h-5 w-5" /> : <Clock className="h-5 w-5" />}
                                </div>
                                <div>
                                    <h3 className="text-lg font-bold text-slate-900">
                                        {attendanceModalState.action === 'check-in' ? 'Employee Check-In' : 'Employee Check-Out'}
                                    </h3>
                                    <p className="text-xs font-semibold text-slate-500">{attendanceModalState.employeeName}</p>
                                </div>
                            </div>
                            <button
                                onClick={() => setAttendanceModalState(null)}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                            >
                                <X className="h-5 w-5" />
                            </button>
                        </div>

                        <div className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                                    Attendance Date
                                </label>
                                <input
                                    type="date"
                                    value={attendanceModalState.date}
                                    onChange={(e) => setAttendanceModalState({ ...attendanceModalState, date: e.target.value })}
                                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-semibold text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                                    {attendanceModalState.action === 'check-in' ? 'Check-In Time' : 'Check-Out Time'}
                                </label>
                                <input
                                    type="time"
                                    value={attendanceModalState.time}
                                    onChange={(e) => setAttendanceModalState({ ...attendanceModalState, time: e.target.value })}
                                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-semibold text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100"
                                />
                            </div>

                            <div className="flex justify-between items-center pt-1">
                                <button
                                    type="button"
                                    onClick={() => setAttendanceModalState({
                                        ...attendanceModalState,
                                        date: getLocalDateString(),
                                        time: getLocalTimeString(),
                                    })}
                                    className="inline-flex items-center text-xs font-bold text-indigo-600 hover:text-indigo-800 hover:underline"
                                >
                                    <Clock className="mr-1 h-3.5 w-3.5" />
                                    Set to Now (Current Time)
                                </button>
                            </div>

                            {attendanceError && (
                                <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                                    {attendanceError}
                                </div>
                            )}

                            <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setAttendanceModalState(null)}
                                    className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={Boolean(attendanceActionId)}
                                    onClick={handleConfirmAttendanceModal}
                                    className={`inline-flex items-center rounded-xl px-5 py-2.5 text-xs font-bold text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-50 ${
                                        attendanceModalState.action === 'check-in'
                                            ? 'bg-emerald-600 hover:bg-emerald-700'
                                            : 'bg-indigo-600 hover:bg-indigo-700'
                                    }`}
                                >
                                    {attendanceActionId ? 'Saving...' : attendanceModalState.action === 'check-in' ? 'Confirm Check-In' : 'Confirm Check-Out'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {isSettleModalOpen && isBranchManager && managerBreakdown && (
                <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 print:hidden">
                    <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
                        <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
                            <div>
                                <h2 className="text-xl font-bold text-slate-900">Pay &amp; Renew Weekly Salary</h2>
                                <p className="text-xs text-slate-500">
                                    Branch Manager: <span className="font-bold text-slate-700">{selectedEmployee.name}</span>
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsSettleModalOpen(false)}
                                className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
                            <div className="flex justify-between">
                                <span className="text-slate-600">01. Worked Days ({managerBreakdown.workedDaysCount}d &times; Rs. {managerBreakdown.perDayRate})</span>
                                <span className="font-bold text-slate-900">Rs. {managerBreakdown.maintenanceTotal.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-slate-600">02. Own CutBase Salary ({managerBreakdown.cutbasePiecesCount} pcs)</span>
                                <span className="font-bold text-slate-900">Rs. {managerBreakdown.cutbaseTotal.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-slate-600">03. Branch Staff Incentive ({managerBreakdown.incentivePiecesCount} pcs &times; Rs. {managerBreakdown.perPieceRate})</span>
                                <span className="font-bold text-slate-900">Rs. {managerBreakdown.incentiveTotal.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between"><span className="text-slate-600">04. Branch Orders ({managerBreakdown.orderCount} &times; Rs. {managerBreakdown.perOrderRate})</span><span className="font-bold text-slate-900">Rs. {managerBreakdown.orderIncentiveTotal.toLocaleString()}</span></div>
                            <div className="border-t border-slate-200 pt-2 flex justify-between font-bold text-slate-900">
                                <span>Gross Weekly Total</span>
                                <span>Rs. {managerBreakdown.grossTotal.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between text-emerald-700">
                                <span>Less Advances Already Paid</span>
                                <span>- Rs. {managerBreakdown.advancesPaid.toLocaleString()}</span>
                            </div>
                            <div className="border-t border-slate-300 pt-2 flex justify-between text-base font-black text-indigo-700">
                                <span>Net Salary Payable</span>
                                <span>Rs. {managerBreakdown.netPending.toLocaleString()}</span>
                            </div>
                        </div>

                        <div className="mt-4 space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500">Settlement Payout (Rs.)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        value={settleForm.amount}
                                        onChange={(e) => setSettleForm((prev) => ({ ...prev, amount: e.target.value }))}
                                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-indigo-700"
                                    />
                                </div>
                                <div>
                                    <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500">Payment Date</label>
                                    <input
                                        type="date"
                                        value={settleForm.date}
                                        onChange={(e) => setSettleForm((prev) => ({ ...prev, date: e.target.value }))}
                                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500">Note</label>
                                <input
                                    type="text"
                                    value={settleForm.note}
                                    onChange={(e) => setSettleForm((prev) => ({ ...prev, note: e.target.value }))}
                                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                                    placeholder="Weekly Salary Paid"
                                />
                            </div>
                            <p className="text-xs text-slate-500">
                                Confirming marks this week&apos;s salary as paid and resets Worked Days, Own CutBase, and Branch Incentive counters to 0 for the new cycle.
                            </p>
                        </div>

                        <div className="mt-5 flex justify-end gap-3 border-t border-slate-100 pt-4">
                            <button
                                type="button"
                                onClick={() => setIsSettleModalOpen(false)}
                                className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={isSettlingWeek}
                                onClick={() => void handleConfirmWeeklySettlement()}
                                className="rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                            >
                                {isSettlingWeek ? 'Settling...' : 'Confirm Pay & Renew Week'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
};

export default EmployeeManagement;
