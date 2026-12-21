import React, { useContext, useEffect, useMemo, useState } from 'react';
import { AppContext } from '../context/AppContext';
import SuggestionSettings from './SuggestionSettings';
import { ACCESS_AREAS, AccessArea, Branch, BranchPieceRate, DressCatalogItem, Employee, ORDER_ACTIONS, OrderAction, TenantUser } from '../types';
import { createCloudBranch, createCloudUser, deleteCloudBranch, deleteCloudUser, fetchCloudUsers, updateCloudBranch, updateCloudUser } from '../utils/cloudApi';
import {
  getBranchEmployeeRateForDate,
  getManagerDailyRateForDate,
  getSortedBranchRateHistory,
  getSortedManagerDailyRateHistory,
  recalculateBranchManagerWorkedDayLogs,
} from '../utils/branchRateUtils';
import { Building2, Check, Coins, Loader2, Pencil, PlusCircle, Shield, Trash2, UserCog, Users, X } from 'lucide-react';

const emptyBranchForm = {
  code: '',
  name: '',
  address: '',
  phone: '',
  isActive: true,
  isProductionHub: false,
  accessAreas: ['dashboard', 'customers', 'orders', 'add_order', 'inventory', 'material_sales', 'suppliers', 'employees', 'expenses', 'reports'] as AccessArea[],
  orderActions: ['cut_sheet', 'track_completion', 'invoice', 'edit', 'delete'] as OrderAction[],
};

const emptyUserForm = {
  username: '',
  password: '',
  role: 'branch_admin' as 'master_admin' | 'branch_admin',
  branchId: '',
  isActive: true,
};

const UserManagement: React.FC = () => {
  const context = useContext(AppContext);
  const today = new Date().toISOString().split('T')[0];
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingBranch, setIsSavingBranch] = useState(false);
  const [isSavingUser, setIsSavingUser] = useState(false);
  const [editingBranchId, setEditingBranchId] = useState<string | null>(null);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [branchForm, setBranchForm] = useState(emptyBranchForm);
  const [userForm, setUserForm] = useState(emptyUserForm);

  // Price Control Section states
  const [isAddDressOpen, setIsAddDressOpen] = useState(false);
  const [newDressForm, setNewDressForm] = useState({ name: '', unitPrice: '' });
  const [editingDressId, setEditingDressId] = useState<string | null>(null);
  const [editDressForm, setEditDressForm] = useState({ name: '', unitPrice: '' });
  const [isSavingDress, setIsSavingDress] = useState(false);
  const [selectedBranchEmployeeId, setSelectedBranchEmployeeId] = useState<string>('');
  const [branchRateForm, setBranchRateForm] = useState<{ id: string | null; rate: string; effectiveFrom: string; note: string }>({
    id: null,
    rate: '',
    effectiveFrom: today,
    note: '',
  });
  const [dailyRateForm, setDailyRateForm] = useState<{ id: string | null; rate: string; effectiveFrom: string; note: string }>({
    id: null,
    rate: '',
    effectiveFrom: today,
    note: '',
  });
  const [isSavingBranchRate, setIsSavingBranchRate] = useState(false);

  if (!context) {
    return <div>Loading...</div>;
  }

  const {
    accessToken,
    currentUser,
    branches,
    refreshCloudData,
    activeBranchId,
    setActiveBranchId,
    dressPrices,
    saveDressPrice,
    deleteDressPrice,
    employees,
    saveEmployeeRecord,
  } = context;

  const branchEmployees = useMemo(
    () => employees.filter((emp) => emp.type === 'BranchEmployee'),
    [employees],
  );

  useEffect(() => {
    if (branchEmployees.length === 0) {
      if (selectedBranchEmployeeId) setSelectedBranchEmployeeId('');
      return;
    }
    if (!branchEmployees.some((emp) => emp.id === selectedBranchEmployeeId)) {
      setSelectedBranchEmployeeId(branchEmployees[0].id);
    }
  }, [branchEmployees, selectedBranchEmployeeId]);

  const selectedBranchEmployee = useMemo(
    () => branchEmployees.find((emp) => emp.id === selectedBranchEmployeeId) || null,
    [branchEmployees, selectedBranchEmployeeId],
  );

  const branchNameById = useMemo(() => {
    return new Map(branches.map((branch) => [branch.id, branch.name]));
  }, [branches]);

  const accessAreaLabels: Record<AccessArea, string> = {
    dashboard: 'Dashboard',
    customers: 'Customer',
    orders: 'Order',
    add_order: 'Add Order',
    inventory: 'Inventory',
    material_sales: 'Material Sales',
    suppliers: 'Supplier',
    employees: 'Employee',
    expenses: 'Expenses',
    reports: 'Report',
  };

  const orderActionLabels: Record<OrderAction, string> = {
    cut_sheet: 'Cut Sheet',
    track_completion: 'Track Dress Completion',
    invoice: 'Invoice',
    edit: 'Edit',
    delete: 'Delete',
  };

  const loadUsers = async () => {
    if (!accessToken || currentUser?.role !== 'master_admin') {
      return;
    }
    setIsLoading(true);
    try {
      const loadedUsers = await fetchCloudUsers(accessToken);
      setUsers(loadedUsers);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadUsers();
  }, [accessToken, currentUser?.role]);

  const resetUserForm = () => {
    setUserForm(emptyUserForm);
    setEditingUserId(null);
  };

  const resetBranchForm = () => {
    setBranchForm(emptyBranchForm);
    setEditingBranchId(null);
  };

  const toggleBranchAccessArea = (area: AccessArea) => {
    setBranchForm((current) => {
      const nextAreas = current.accessAreas.includes(area)
        ? current.accessAreas.filter((currentArea) => currentArea !== area)
        : [...current.accessAreas, area];

      const mustClearOrderActions = !nextAreas.includes('orders');
      return {
        ...current,
        accessAreas: nextAreas,
        orderActions: mustClearOrderActions ? [] : current.orderActions,
      };
    });
  };

  const toggleBranchOrderAction = (action: OrderAction) => {
    setBranchForm((current) => ({
      ...current,
      orderActions: current.orderActions.includes(action)
        ? current.orderActions.filter((currentAction) => currentAction !== action)
        : [...current.orderActions, action],
    }));
  };

  const startEditBranch = (branch: Branch) => {
    setEditingBranchId(branch.id);
    setBranchForm({
      code: branch.code,
      name: branch.name,
      address: branch.address || '',
      phone: branch.phone || '',
      isActive: branch.isActive,
      isProductionHub: branch.isProductionHub,
      accessAreas: branch.accessAreas.length > 0 ? branch.accessAreas : emptyBranchForm.accessAreas,
      orderActions: branch.orderActions.length > 0 ? branch.orderActions : emptyBranchForm.orderActions,
    });
  };

  const handleCreateBranch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!accessToken) {
      return;
    }
    setIsSavingBranch(true);
    try {
      const branchPayload = {
        code: branchForm.code.trim().toUpperCase(),
        name: branchForm.name.trim(),
        address: branchForm.address.trim(),
        phone: branchForm.phone.trim(),
        isActive: branchForm.isActive,
        isProductionHub: branchForm.isProductionHub,
        accessAreas: branchForm.accessAreas,
        orderActions: branchForm.accessAreas.includes('orders') ? branchForm.orderActions : [],
      };

      if (editingBranchId) {
        await updateCloudBranch(accessToken, editingBranchId, branchPayload);
      } else {
        await createCloudBranch(accessToken, branchPayload);
      }
      resetBranchForm();
      await refreshCloudData();
      window.alert(editingBranchId ? 'Branch updated successfully.' : 'Branch created successfully.');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save branch.');
    } finally {
      setIsSavingBranch(false);
    }
  };

  const handleSaveUser = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!accessToken) {
      return;
    }
    if (userForm.role === 'branch_admin' && !userForm.branchId) {
      window.alert('Select a branch for the branch admin.');
      return;
    }
    if (!editingUserId && userForm.password.trim().length < 8) {
      window.alert('Password must be at least 8 characters.');
      return;
    }

    setIsSavingUser(true);
    try {
      if (editingUserId) {
        await updateCloudUser(accessToken, editingUserId, {
          username: userForm.username.trim(),
          password: userForm.password.trim() || undefined,
          role: userForm.role,
          branchId: userForm.role === 'branch_admin' ? userForm.branchId : null,
          isActive: userForm.isActive,
        });
      } else {
        await createCloudUser(accessToken, {
          username: userForm.username.trim(),
          password: userForm.password.trim(),
          role: userForm.role,
          branchId: userForm.role === 'branch_admin' ? userForm.branchId : null,
          isActive: userForm.isActive,
        });
      }

      resetUserForm();
      await loadUsers();
      window.alert(editingUserId ? 'User updated successfully.' : 'User created successfully.');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save user.');
    } finally {
      setIsSavingUser(false);
    }
  };

  const startEditUser = (user: TenantUser) => {
    setEditingUserId(user.id);
    setUserForm({
      username: user.username,
      password: '',
      role: user.role,
      branchId: user.branchId || '',
      isActive: user.isActive,
    });
  };

  const handleDeleteUser = async (user: TenantUser) => {
    if (!accessToken) {
      return;
    }
    if (!window.confirm(`Delete user "${user.username}"?`)) {
      return;
    }
    try {
      await deleteCloudUser(accessToken, user.id);
      await loadUsers();
      window.alert('User deleted successfully.');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to delete user.');
    }
  };

  const handleDeleteBranch = async (branch: Branch) => {
    if (!accessToken) {
      return;
    }
    const confirmMessage = `Delete branch "${branch.name}"?\n\nThis will remove the branch from Configured Branches and Branch Scope. Orders, customers, inventory, expenses, material sales, employees, and suppliers linked to this branch will also be removed from the ERP database.`;
    if (!window.confirm(confirmMessage)) {
      return;
    }

    try {
      await deleteCloudBranch(accessToken, branch.id);
      if (editingBranchId === branch.id) {
        resetBranchForm();
      }
      if (activeBranchId === branch.id) {
        setActiveBranchId('all');
      }
      await refreshCloudData();
      await loadUsers();
      window.alert('Branch deleted successfully.');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to delete branch.');
    }
  };

  const handleAddDressSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = newDressForm.name.trim();
    const parsedPrice = Number(newDressForm.unitPrice);
    if (!trimmedName) {
      window.alert('Enter a dress name.');
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      window.alert('Enter a valid non-negative unit price.');
      return;
    }

    setIsSavingDress(true);
    try {
      await saveDressPrice({
        name: trimmedName,
        unitPrice: parsedPrice,
      });
      setNewDressForm({ name: '', unitPrice: '' });
      setIsAddDressOpen(false);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to save dress price.');
    } finally {
      setIsSavingDress(false);
    }
  };

  const startEditDress = (item: DressCatalogItem) => {
    setEditingDressId(item.id);
    setEditDressForm({
      name: item.name,
      unitPrice: String(item.unitPrice),
    });
  };

  const handleUpdateDressSubmit = async (itemId: string) => {
    const trimmedName = editDressForm.name.trim();
    const parsedPrice = Number(editDressForm.unitPrice);
    if (!trimmedName) {
      window.alert('Dress name cannot be blank.');
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      window.alert('Enter a valid non-negative unit price.');
      return;
    }

    setIsSavingDress(true);
    try {
      await saveDressPrice({
        id: itemId,
        name: trimmedName,
        unitPrice: parsedPrice,
      });
      setEditingDressId(null);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to update dress price.');
    } finally {
      setIsSavingDress(false);
    }
  };

  const handleDeleteDress = async (item: DressCatalogItem) => {
    if (!window.confirm(`Delete "${item.name}" from Dress Types & Price Control?`)) {
      return;
    }
    setIsSavingDress(true);
    try {
      await deleteDressPrice(item.id);
      if (editingDressId === item.id) {
        setEditingDressId(null);
      }
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to delete dress price.');
    } finally {
      setIsSavingDress(false);
    }
  };

  const resetBranchRateForm = () => {
    setBranchRateForm({ id: null, rate: '', effectiveFrom: today, note: '' });
  };

  const resetDailyRateForm = () => {
    setDailyRateForm({ id: null, rate: '', effectiveFrom: today, note: '' });
  };

  const resetAllRateForms = () => {
    resetBranchRateForm();
    resetDailyRateForm();
  };

  const saveManagerRateEntry = async (
    kind: 'daily' | 'piece',
    event?: React.FormEvent,
  ) => {
    event?.preventDefault();
    if (!selectedBranchEmployee) {
      window.alert('Select a Branch Manager first.');
      return;
    }

    const formState = kind === 'daily' ? dailyRateForm : branchRateForm;
    const parsedRate = parseFloat(formState.rate);
    const label = kind === 'daily' ? 'Per Day Amount' : 'Per Piece Incentive Amount';
    if (!formState.effectiveFrom || !Number.isFinite(parsedRate) || parsedRate < 0) {
      window.alert(`Enter a valid Effective From date and non-negative ${label}.`);
      return;
    }

    const currentHistory =
      kind === 'daily'
        ? (selectedBranchEmployee.managerDailyRateHistory || [])
        : (selectedBranchEmployee.branchPieceRateHistory || []);
    const previousEntry = currentHistory.find((entry) => entry.id === formState.id);
    const idPrefix = kind === 'daily' ? 'MGRDAY' : 'BRRATE';
    const nextEntry: BranchPieceRate = {
      id: formState.id || `${idPrefix}${Date.now()}${Math.floor(Math.random() * 1000)}`,
      rate: parsedRate,
      effectiveFrom: formState.effectiveFrom,
      note: formState.note.trim() || undefined,
      createdAt: previousEntry?.createdAt || new Date().toISOString(),
    };

    const nextHistory = [
      ...currentHistory.filter((entry) => entry.id !== nextEntry.id),
      nextEntry,
    ].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

    const candidateEmployee: Employee = {
      ...selectedBranchEmployee,
      ...(kind === 'daily'
        ? { managerDailyRateHistory: nextHistory }
        : { branchPieceRateHistory: nextHistory }),
    };

    const updatedEmployee =
      kind === 'daily' ? recalculateBranchManagerWorkedDayLogs(candidateEmployee) : candidateEmployee;

    setIsSavingBranchRate(true);
    try {
      await saveEmployeeRecord(updatedEmployee);
      if (kind === 'daily') resetDailyRateForm();
      else resetBranchRateForm();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : `Unable to save ${label}.`);
    } finally {
      setIsSavingBranchRate(false);
    }
  };

  const deleteManagerRateEntry = async (kind: 'daily' | 'piece', entryId: string) => {
    if (!selectedBranchEmployee) return;
    const label = kind === 'daily' ? 'Per Day Amount' : 'Per Piece Incentive Amount';
    if (!window.confirm(`Delete this ${label} entry?`)) return;

    const currentHistory =
      kind === 'daily'
        ? (selectedBranchEmployee.managerDailyRateHistory || [])
        : (selectedBranchEmployee.branchPieceRateHistory || []);
    const nextHistory = currentHistory.filter((entry) => entry.id !== entryId);

    const candidateEmployee: Employee = {
      ...selectedBranchEmployee,
      ...(kind === 'daily'
        ? { managerDailyRateHistory: nextHistory }
        : { branchPieceRateHistory: nextHistory }),
    };

    const updatedEmployee =
      kind === 'daily' ? recalculateBranchManagerWorkedDayLogs(candidateEmployee) : candidateEmployee;

    setIsSavingBranchRate(true);
    try {
      await saveEmployeeRecord(updatedEmployee);
      if (kind === 'daily' && dailyRateForm.id === entryId) resetDailyRateForm();
      if (kind === 'piece' && branchRateForm.id === entryId) resetBranchRateForm();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : `Unable to delete ${label}.`);
    } finally {
      setIsSavingBranchRate(false);
    }
  };

  if (currentUser?.role !== 'master_admin') {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-slate-500">
        This section is available only to the master admin.
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-slate-900">Branches & Users</h1>
          <p className="mt-2 text-sm text-slate-500">Create branches and assign branch admin accounts for each shop.</p>
        </div>
        <div className="rounded-xl bg-indigo-50 px-4 py-3 text-right">
          <p className="text-xs font-black uppercase tracking-widest text-indigo-500">Tenant Admin</p>
          <p className="text-sm font-semibold text-indigo-900">{currentUser.username}</p>
        </div>
      </div>

      <SuggestionSettings />

      <div className="grid gap-8 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-3">
            <div className="rounded-full bg-blue-100 p-3 text-blue-600">
              <Building2 size={20} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">{editingBranchId ? 'Edit Branch Access' : 'Create Branch'}</h2>
              <p className="text-sm text-slate-500">Define which modules and order actions that branch can use.</p>
            </div>
          </div>
          <form className="space-y-4" onSubmit={handleCreateBranch}>
            <div className="grid gap-4 sm:grid-cols-2">
              <input
                value={branchForm.code}
                onChange={(event) => setBranchForm((current) => ({ ...current, code: event.target.value }))}
                placeholder="Branch code"
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-blue-500"
                required
              />
              <input
                value={branchForm.name}
                onChange={(event) => setBranchForm((current) => ({ ...current, name: event.target.value }))}
                placeholder="Branch name"
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-blue-500"
                required
              />
            </div>
            <input
              value={branchForm.address}
              onChange={(event) => setBranchForm((current) => ({ ...current, address: event.target.value }))}
              placeholder="Address"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-blue-500"
            />
            <input
              value={branchForm.phone}
              onChange={(event) => setBranchForm((current) => ({ ...current, phone: event.target.value }))}
              placeholder="Phone"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-blue-500"
            />
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-3">
                <h3 className="text-sm font-black uppercase tracking-widest text-slate-700">Access Area</h3>
                <p className="mt-1 text-xs text-slate-500">Choose the screens this branch can see in the ERP.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {ACCESS_AREAS.map((area) => (
                  <label key={area} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={branchForm.accessAreas.includes(area)}
                      onChange={() => toggleBranchAccessArea(area)}
                    />
                    {accessAreaLabels[area]}
                  </label>
                ))}
              </div>
            </div>
            <div className={`rounded-2xl border p-4 ${branchForm.accessAreas.includes('orders') ? 'border-indigo-200 bg-indigo-50' : 'border-slate-200 bg-slate-50 opacity-70'}`}>
              <div className="mb-3">
                <h3 className="text-sm font-black uppercase tracking-widest text-slate-700">Order Actions</h3>
                <p className="mt-1 text-xs text-slate-500">These actions appear inside the Orders screen for this branch.</p>
              </div>
              <div className="space-y-3">
                {ORDER_ACTIONS.map((action) => (
                  <label key={action} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={branchForm.orderActions.includes(action)}
                      onChange={() => toggleBranchOrderAction(action)}
                      disabled={!branchForm.accessAreas.includes('orders')}
                    />
                    {orderActionLabels[action]}
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                checked={branchForm.isActive}
                onChange={(event) => setBranchForm((current) => ({ ...current, isActive: event.target.checked }))}
              />
              Branch is active
            </label>
            <label className="flex items-center gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
              <input
                type="checkbox"
                checked={branchForm.isProductionHub}
                onChange={(event) => setBranchForm((current) => ({ ...current, isProductionHub: event.target.checked }))}
              />
              This branch is the main production hub
            </label>
            <div className="flex gap-3">
              <button
                type="submit"
                disabled={isSavingBranch}
                className="inline-flex items-center rounded-xl bg-blue-600 px-5 py-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {isSavingBranch ? <Loader2 className="mr-2 animate-spin" size={18} /> : <PlusCircle className="mr-2" size={18} />}
                {editingBranchId ? 'Update Branch' : 'Create Branch'}
              </button>
              {editingBranchId && (
                <button
                  type="button"
                  onClick={resetBranchForm}
                  className="rounded-xl border border-slate-300 px-5 py-3 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancel Edit
                </button>
              )}
            </div>
          </form>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-3">
            <div className="rounded-full bg-indigo-100 p-3 text-indigo-600">
              <UserCog size={20} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">{editingUserId ? 'Edit User' : 'Create Branch Admin'}</h2>
              <p className="text-sm text-slate-500">Set branch access and login credentials for staff management.</p>
            </div>
          </div>
          <form className="space-y-4" onSubmit={handleSaveUser}>
            <div className="grid gap-4 sm:grid-cols-2">
              <input
                value={userForm.username}
                onChange={(event) => setUserForm((current) => ({ ...current, username: event.target.value }))}
                placeholder="Username"
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-indigo-500"
                required
              />
              <input
                value={userForm.password}
                onChange={(event) => setUserForm((current) => ({ ...current, password: event.target.value }))}
                placeholder={editingUserId ? 'New password (optional)' : 'Password'}
                type="password"
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-indigo-500"
                required={!editingUserId}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <select
                value={userForm.role}
                onChange={(event) => setUserForm((current) => ({ ...current, role: event.target.value as 'master_admin' | 'branch_admin', branchId: event.target.value === 'master_admin' ? '' : current.branchId }))}
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-indigo-500"
              >
                <option value="branch_admin">Branch Admin</option>
                <option value="master_admin">Master Admin</option>
              </select>
              <select
                value={userForm.branchId}
                onChange={(event) => setUserForm((current) => ({ ...current, branchId: event.target.value }))}
                disabled={userForm.role !== 'branch_admin'}
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm outline-none focus:border-indigo-500 disabled:bg-slate-100"
              >
                <option value="">Select branch</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                checked={userForm.isActive}
                onChange={(event) => setUserForm((current) => ({ ...current, isActive: event.target.checked }))}
              />
              User is active
            </label>
            <div className="flex gap-3">
              <button
                type="submit"
                disabled={isSavingUser}
                className="inline-flex items-center rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {isSavingUser ? <Loader2 className="mr-2 animate-spin" size={18} /> : <Shield className="mr-2" size={18} />}
                {editingUserId ? 'Update User' : 'Create User'}
              </button>
              {editingUserId && (
                <button
                  type="button"
                  onClick={resetUserForm}
                  className="rounded-xl border border-slate-300 px-5 py-3 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancel Edit
                </button>
              )}
            </div>
          </form>
        </section>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-3">
          <div className="rounded-full bg-blue-50 p-3 text-blue-600">
            <Building2 size={20} />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Configured Branches</h2>
            <p className="text-sm text-slate-500">Review and tune each branch to match your client workflow.</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-widest text-slate-500">
              <tr>
                <th className="px-4 py-3">Branch</th>
                <th className="px-4 py-3">Access Areas</th>
                <th className="px-4 py-3">Order Actions</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {branches.map((branch) => (
                <tr key={branch.id} className="border-b border-slate-100 align-top">
                  <td className="px-4 py-4">
                    <div className="font-semibold text-slate-900">{branch.name}</div>
                    <div className="text-xs uppercase tracking-widest text-slate-400">{branch.code}</div>
                  </td>
                  <td className="px-4 py-4 text-slate-600">
                    <div className="flex flex-wrap gap-2">
                      {(branch.accessAreas.length > 0 ? branch.accessAreas : emptyBranchForm.accessAreas).map((area) => (
                        <span key={area} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">
                          {accessAreaLabels[area]}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-4 text-slate-600">
                    <div className="flex flex-wrap gap-2">
                      {(branch.orderActions.length > 0 ? branch.orderActions : []).map((action) => (
                        <span key={action} className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-bold text-indigo-700">
                          {orderActionLabels[action]}
                        </span>
                      ))}
                      {branch.orderActions.length === 0 && <span className="text-xs text-slate-400">No order actions</span>}
                    </div>
                  </td>
                  <td className="px-4 py-4">
                    <div className="flex flex-wrap gap-2">
                      <span className={`rounded-full px-3 py-1 text-xs font-bold ${branch.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                        {branch.isActive ? 'Active' : 'Inactive'}
                      </span>
                      {branch.isProductionHub && (
                        <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">
                          Production Hub
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-4 text-right">
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => startEditBranch(branch)}
                        className="inline-flex items-center rounded-lg bg-blue-50 px-3 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100"
                      >
                        <Pencil className="mr-1" size={14} />
                        Edit Branch
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBranch(branch)}
                        className="inline-flex items-center rounded-lg bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
                      >
                        <Trash2 className="mr-1" size={14} />
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-3">
          <div className="rounded-full bg-slate-100 p-3 text-slate-700">
            <Users size={20} />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">Tenant Users</h2>
            <p className="text-sm text-slate-500">Review existing accounts and which branch they can access.</p>
          </div>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-16 text-slate-500">
            <Loader2 className="mr-3 animate-spin" size={20} />
            Loading users...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase tracking-widest text-slate-500">
                <tr>
                  <th className="px-4 py-3">Username</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Branch</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id} className="border-b border-slate-100">
                    <td className="px-4 py-4 font-semibold text-slate-900">{user.username}</td>
                    <td className="px-4 py-4">
                      <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-bold text-indigo-700">
                        {user.role.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-4 text-slate-600">{user.branchId ? branchNameById.get(user.branchId) || user.branchId : 'All branches'}</td>
                    <td className="px-4 py-4">
                      <span className={`rounded-full px-3 py-1 text-xs font-bold ${user.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                        {user.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => startEditUser(user)}
                          className="rounded-lg bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteUser(user)}
                          disabled={user.id === currentUser.id}
                          className="inline-flex items-center rounded-lg bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Trash2 className="mr-1" size={14} />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-slate-500">
                      No tenant users found yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="rounded-full bg-emerald-100 p-3 text-emerald-700">
              <Coins size={20} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">Price Control Section</h2>
              <p className="text-sm text-slate-500">
                Manage Order Dress Types, Cut-Base Employee Unit Prices, and Branch Manager Per-Day &amp; Per-Piece Amounts.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsAddDressOpen((current) => !current)}
            className="inline-flex items-center justify-center rounded-full border-2 border-slate-900 bg-white px-5 py-2.5 text-sm font-bold text-slate-900 shadow-sm transition-colors hover:bg-slate-900 hover:text-white"
          >
            <PlusCircle className="mr-2" size={16} />
            Add Dress and Price
          </button>
        </div>

        {isAddDressOpen && (
          <form
            onSubmit={handleAddDressSubmit}
            className="mb-6 grid gap-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 sm:grid-cols-3 sm:items-end"
          >
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">Dress Name</label>
              <input
                type="text"
                value={newDressForm.name}
                onChange={(e) => setNewDressForm((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="e.g. Shirt (Full Sleeve) or Safari Suit"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-emerald-600"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-600">Cut-Base Unit Price (Rs.)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={newDressForm.unitPrice}
                onChange={(e) => setNewDressForm((prev) => ({ ...prev, unitPrice: e.target.value }))}
                placeholder="360"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-900 outline-none focus:border-emerald-600"
                required
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={isSavingDress}
                className="inline-flex flex-1 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {isSavingDress ? <Loader2 className="mr-2 animate-spin" size={16} /> : <Check className="mr-2" size={16} />}
                Save Dress
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsAddDressOpen(false);
                  setNewDressForm({ name: '', unitPrice: '' });
                }}
                className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto rounded-xl border-2 border-slate-800">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b-2 border-slate-800 bg-slate-50 text-slate-900">
                <th className="border-r-2 border-slate-800 px-5 py-3.5 text-base font-bold">Dress</th>
                <th className="px-5 py-3.5 text-center text-base font-bold">Unit Price</th>
                <th className="w-40 px-5 py-3.5 text-right text-xs font-bold uppercase tracking-wider text-slate-500">Actions</th>
              </tr>
            </thead>
            <tbody>
              {dressPrices.map((item) => {
                const isEditing = editingDressId === item.id;
                return (
                  <tr key={item.id} className="border-b border-slate-300 last:border-b-0 hover:bg-slate-50/70">
                    <td className="border-r-2 border-slate-800 px-5 py-3 font-semibold text-slate-900">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editDressForm.name}
                          onChange={(e) => setEditDressForm((prev) => ({ ...prev, name: e.target.value }))}
                          className="w-full rounded-lg border border-blue-400 px-3 py-1.5 text-sm font-semibold outline-none"
                        />
                      ) : (
                        item.name
                      )}
                    </td>
                    <td className="px-5 py-3 text-center font-bold text-slate-900">
                      {isEditing ? (
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={editDressForm.unitPrice}
                          onChange={(e) => setEditDressForm((prev) => ({ ...prev, unitPrice: e.target.value }))}
                          className="mx-auto w-32 rounded-lg border border-blue-400 px-3 py-1.5 text-center text-sm font-bold outline-none"
                        />
                      ) : (
                        `Rs. ${Number(item.unitPrice || 0).toLocaleString()}`
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex justify-end gap-2">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              disabled={isSavingDress}
                              onClick={() => void handleUpdateDressSubmit(item.id)}
                              className="inline-flex items-center rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <Check className="mr-1" size={13} />
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingDressId(null)}
                              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
                            >
                              <X size={13} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => startEditDress(item)}
                              className="inline-flex items-center rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100"
                            >
                              <Pencil className="mr-1" size={13} />
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={isSavingDress}
                              onClick={() => void handleDeleteDress(item)}
                              className="inline-flex items-center rounded-lg bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                            >
                              <Trash2 className="mr-1" size={13} />
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {dressPrices.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-5 py-10 text-center text-sm text-slate-500">
                    No dress prices configured yet. Click &ldquo;Add Dress and Price&rdquo; to add your first item.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-8 rounded-2xl border border-slate-200 bg-slate-50 p-5">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Branch Managers — Per Day &amp; Per Piece Incentive Rates</h3>
              <p className="text-xs text-slate-500">
                Configure (01) Per Day, (03) Branch Staff Piece, and (04) Branch Order Incentive rates.
              </p>
            </div>
            {branchEmployees.length > 0 && (
              <div className="sm:w-72">
                <select
                  value={selectedBranchEmployeeId}
                  onChange={(e) => {
                    setSelectedBranchEmployeeId(e.target.value);
                    resetAllRateForms();
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 outline-none focus:border-emerald-600"
                >
                  {branchEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name} ({emp.branchId ? branchNameById.get(emp.branchId) || 'Branch' : 'No Branch'})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {branchEmployees.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
              No Branch Managers found yet. Add a Branch Manager in Employee Management first, then configure their Per Day and Per Piece rates here.
            </div>
          ) : (
            <div className="space-y-5">
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Branch Manager</th>
                      <th className="px-4 py-3">Manager Branch</th>
                      <th className="px-4 py-3">Incentive Source Branch</th>
                      <th className="px-4 py-3 text-right">Per Day Amount</th>
                      <th className="px-4 py-3 text-right">Per Piece Incentive</th>
                      <th className="px-4 py-3 text-right">Per Order Incentive</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {branchEmployees.map((emp) => {
                      const activeDailyRate = getManagerDailyRateForDate(emp, today);
                      const activePieceRate = getBranchEmployeeRateForDate(emp, today);
                      const isSelected = selectedBranchEmployee?.id === emp.id;
                      return (
                        <tr
                          key={emp.id}
                          className={`border-b border-slate-100 last:border-b-0 ${isSelected ? 'bg-emerald-50/60' : 'hover:bg-slate-50'}`}
                        >
                          <td className="px-4 py-3 font-semibold text-slate-900">{emp.name}</td>
                          <td className="px-4 py-3 text-slate-600">{emp.branchId ? branchNameById.get(emp.branchId) || '—' : '—'}</td>
                          <td className="px-4 py-3 text-slate-600">{emp.salarySourceBranchId ? branchNameById.get(emp.salarySourceBranchId) || '—' : '—'}</td>
                          <td className="px-4 py-3 text-right font-bold text-indigo-700">Rs. {activeDailyRate.toLocaleString()}/day</td>
                          <td className="px-4 py-3 text-right font-bold text-emerald-700">Rs. {activePieceRate.toLocaleString()}/pc</td>
                          <td className="px-4 py-3 text-right">
                            <button type="button" className="font-bold text-rose-700 hover:underline" title="Set Part 04 per-order incentive" onClick={async () => {
                              const raw = window.prompt(`Set Part 04 amount per branch order for ${emp.name} (Rs.):`, String(emp.managerOrderRate || 0));
                              if (raw === null) return;
                              const rate = Number(raw);
                              if (!Number.isFinite(rate) || rate < 0) { window.alert('Enter a valid non-negative amount.'); return; }
                              try { await saveEmployeeRecord({ ...emp, managerOrderRate: rate }); }
                              catch (error) { window.alert(error instanceof Error ? error.message : 'Unable to save order incentive rate.'); }
                            }}>Rs. {(emp.managerOrderRate || 0).toLocaleString()}/order · Edit</button>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedBranchEmployeeId(emp.id);
                                resetAllRateForms();
                              }}
                              className={`rounded-lg px-3 py-1.5 text-xs font-bold ${isSelected ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
                            >
                              {isSelected ? 'Selected' : 'Manage Rates'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {selectedBranchEmployee && (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  {[
                    {
                      kind: 'daily' as const,
                      title: '01. Per Day Amount (Worked Day Allowance)',
                      subtitle: `Daily rate for ${selectedBranchEmployee.name} (e.g. Rs. 1,000 / day)`,
                      unitLabel: 'per day',
                      inputLabel: 'Per Day Amount (Rs.)',
                      form: dailyRateForm,
                      setForm: setDailyRateForm,
                      reset: resetDailyRateForm,
                      history: getSortedManagerDailyRateHistory(selectedBranchEmployee),
                      accentBtn: 'bg-indigo-600 hover:bg-indigo-700',
                      accentText: 'text-indigo-700',
                    },
                    {
                      kind: 'piece' as const,
                      title: '03. Per Piece Incentive Amount (Cut-Base Staff)',
                      subtitle: `Incentive per Cut-Base piece in ${selectedBranchEmployee.salarySourceBranchId ? branchNameById.get(selectedBranchEmployee.salarySourceBranchId) || 'branch' : 'branch'} (e.g. Rs. 50 / pc)`,
                      unitLabel: 'per piece',
                      inputLabel: 'Per Piece Amount (Rs.)',
                      form: branchRateForm,
                      setForm: setBranchRateForm,
                      reset: resetBranchRateForm,
                      history: getSortedBranchRateHistory(selectedBranchEmployee),
                      accentBtn: 'bg-emerald-600 hover:bg-emerald-700',
                      accentText: 'text-emerald-700',
                    },
                  ].map((panel) => (
                    <div key={panel.kind} className="rounded-xl border border-slate-200 bg-white p-4">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-bold text-slate-900">{panel.title}</h4>
                          <p className="text-xs text-slate-500">{panel.subtitle}</p>
                        </div>
                        {panel.form.id && (
                          <button
                            type="button"
                            onClick={panel.reset}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
                          >
                            Cancel Edit
                          </button>
                        )}
                      </div>

                      <form onSubmit={(e) => void saveManagerRateEntry(panel.kind, e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500">Effective From</label>
                          <input
                            type="date"
                            value={panel.form.effectiveFrom}
                            onChange={(e) => panel.setForm((prev) => ({ ...prev, effectiveFrom: e.target.value }))}
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                            required
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500">{panel.inputLabel}</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={panel.form.rate}
                            onChange={(e) => panel.setForm((prev) => ({ ...prev, rate: e.target.value }))}
                            placeholder="0.00"
                            className={`w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold ${panel.accentText}`}
                            required
                          />
                        </div>
                        <div className="sm:col-span-2 flex gap-2">
                          <input
                            type="text"
                            value={panel.form.note}
                            onChange={(e) => panel.setForm((prev) => ({ ...prev, note: e.target.value }))}
                            placeholder="Optional note"
                            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                          <button
                            type="submit"
                            disabled={isSavingBranchRate}
                            className={`rounded-lg px-4 py-2 text-sm font-bold text-white disabled:opacity-50 ${panel.accentBtn}`}
                          >
                            {isSavingBranchRate ? 'Saving...' : panel.form.id ? 'Update Rate' : 'Add Rate'}
                          </button>
                        </div>
                      </form>

                      <div className="mt-4 space-y-2">
                        {panel.history.map((entry) => (
                          <div key={entry.id} className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                            <div>
                              <div className="text-sm font-bold text-slate-800">
                                Rs. {entry.rate.toLocaleString()} {panel.unitLabel}
                              </div>
                              <div className="text-xs text-slate-500">
                                From {entry.effectiveFrom}{entry.note ? ` • ${entry.note}` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  panel.setForm({
                                    id: entry.id,
                                    rate: entry.rate.toString(),
                                    effectiveFrom: entry.effectiveFrom,
                                    note: entry.note || '',
                                  })
                                }
                                className="rounded-md bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-600 hover:bg-blue-100"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={isSavingBranchRate}
                                onClick={() => void deleteManagerRateEntry(panel.kind, entry.id)}
                                className="rounded-md bg-red-50 px-3 py-1.5 text-xs font-bold text-red-600 hover:bg-red-100 disabled:opacity-50"
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        ))}
                        {panel.history.length === 0 && (
                          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-4 text-center text-xs italic text-slate-400">
                            No {panel.inputLabel.toLowerCase()} set yet for {selectedBranchEmployee.name}.
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

export default UserManagement;
