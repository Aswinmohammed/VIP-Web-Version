import React from 'react';

const Bar: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`vip-skeleton ${className}`} />
);

const LoadingSkeleton: React.FC<{ variant: 'orders' | 'customers' | 'reports' }> = ({ variant }) => (
  <div role="status" aria-label={`Loading ${variant}`} aria-live="polite" className="space-y-4 print:hidden">
    <span className="sr-only">Loading {variant}...</span>
    {variant === 'reports' ? (
      <>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="space-y-3 rounded-xl bg-white p-6 shadow-sm">
              <Bar className="h-4 w-1/2" /><Bar className="h-8 w-2/3" />
            </div>
          ))}
        </div>
        <div className="space-y-5 rounded-xl bg-white p-6 shadow-sm">
          <Bar className="h-5 w-40" />
          <div className="flex h-48 items-end gap-3">
            {[45, 70, 54, 88, 62, 78, 50, 92, 67, 75].map((height, i) => (
              <div key={i} className="vip-skeleton flex-1" style={{ height: `${height}%` }} />
            ))}
          </div>
        </div>
      </>
    ) : (
      <>
        <div className="space-y-4 md:hidden" aria-hidden="true">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
              <Bar className="h-5 w-32" /><Bar className="h-4 w-44" />
              <div className="grid grid-cols-2 gap-3"><Bar className="h-16" /><Bar className="h-16" /></div>
            </div>
          ))}
        </div>
        <div className="hidden overflow-hidden rounded-xl bg-white shadow-sm md:block" aria-hidden="true">
          <div className="flex gap-6 bg-slate-50 p-5">
            {Array.from({ length: 5 }, (_, i) => <Bar key={i} className="h-4 flex-1" />)}
          </div>
          {Array.from({ length: 6 }, (_, row) => (
            <div key={row} className="flex gap-6 border-t border-slate-100 p-5">
              {Array.from({ length: 5 }, (_, col) => <Bar key={col} className="h-4 flex-1" />)}
            </div>
          ))}
        </div>
      </>
    )}
  </div>
);

export default LoadingSkeleton;
