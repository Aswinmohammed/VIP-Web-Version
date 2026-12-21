import React, { useContext, useState } from 'react';
import { PlusCircle, Trash2 } from 'lucide-react';
import { AppContext } from '../context/AppContext';
import { SuggestionKind } from '../types';

const SuggestionList: React.FC<{ kind: SuggestionKind; title: string; values: string[] }> = ({ kind, title, values }) => {
  const context = useContext(AppContext);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!context) return null;

  const change = async (text: string, remove = false) => {
    if (busy || !text.trim()) return;
    if (remove && !window.confirm(`Remove "${text}" from suggestions?`)) return;
    setBusy(true);
    setError('');
    try {
      await context.changeSuggestion(kind, text.trim(), remove);
      if (!remove) setValue('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update suggestions.');
    } finally {
      setBusy(false);
    }
  };

  return <div className="rounded-xl border border-slate-200 p-4">
    <h3 className="mb-3 font-bold text-slate-800">{title}</h3>
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void change(value); }}>
      <input value={value} onChange={event => setValue(event.target.value)} maxLength={120}
        placeholder={kind === 'quick-notes' ? 'Enter a note phrase' : 'Enter a location'}
        aria-label={title} className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <button disabled={busy || !value.trim()} className="inline-flex items-center rounded-lg bg-indigo-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
        <PlusCircle size={16} className="mr-1" /> Add
      </button>
    </form>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    <div className="mt-4 flex flex-wrap gap-2">
      {values.map(item => <span key={item} className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-700">
        {item}
        <button type="button" disabled={busy} aria-label={`Remove ${item}`} onClick={() => void change(item, true)}
          className="text-slate-500 hover:text-red-600 disabled:opacity-40"><Trash2 size={14} /></button>
      </span>)}
      {!values.length && <p className="text-sm text-slate-500">No suggestions yet.</p>}
    </div>
  </div>;
};

const SuggestionSettings: React.FC = () => {
  const context = useContext(AppContext);
  const [error, setError] = useState('');
  if (!context) return null;
  const catalog = context.suggestionCatalog;
  return <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <div>
      <h2 className="text-xl font-bold text-slate-900">Note and location suggestions</h2>
      <p className="mt-1 text-sm text-slate-500">Manage suggestions shared across your branches. Removing a suggestion keeps existing orders and customers unchanged.</p>
    </div>
    {catalog ? <div className="grid gap-4 lg:grid-cols-2">
      <SuggestionList kind="quick-notes" title="Quick note suggestions" values={catalog.quickNotes} />
      <SuggestionList kind="customer-locations" title="Customer locations" values={catalog.customerLocations} />
    </div> : <p className="text-sm text-slate-600">
      {error || 'Suggestions are loading or unavailable.'}{' '}
      <button type="button" className="font-bold text-indigo-600 underline" onClick={() => {
        setError('');
        void context.reloadSuggestions().catch(err => setError(err instanceof Error ? err.message : 'Unable to load suggestions.'));
      }}>Retry</button>
    </p>}
  </section>;
};

export default SuggestionSettings;
