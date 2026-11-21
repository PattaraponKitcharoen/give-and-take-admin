// Shared building blocks so every page looks the same.

/** Backdrop for modals; NESTED_OVERLAY is for a modal opened from a modal. */
export const OVERLAY = 'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm px-4';
export const NESTED_OVERLAY = 'fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm px-4';

export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: string; right?: React.ReactNode }) {
  return (
    <div className="flex justify-between items-end mb-6 gap-4">
      <div>
        <h2 className="text-2xl font-bold text-gray-800">{title}</h2>
        {subtitle && <p className="text-sm text-gray-500 mt-1">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

const STATUS: Record<string, { label: string; cls: string }> = {
  // listings
  active: { label: 'เปิดแลก', cls: 'bg-green-100 text-green-800' },
  in_progress: { label: 'ระหว่างดีล', cls: 'bg-amber-100 text-amber-800' },
  completed: { label: 'แลกแล้ว', cls: 'bg-gray-200 text-gray-700' },
  banned: { label: 'ถูกระงับ', cls: 'bg-red-100 text-red-800' },
  // users
  user_active: { label: 'ปกติ', cls: 'bg-green-100 text-green-800' },
  user_banned: { label: 'ถูกระงับ', cls: 'bg-red-100 text-red-800' },
  user_deleted: { label: 'ลบบัญชีแล้ว', cls: 'bg-gray-200 text-gray-600' },
};

/** kind="user" maps active/banned/deleted to the account labels. */
export function StatusBadge({ status, kind = 'listing' }: { status: string; kind?: 'listing' | 'user' }) {
  const s = STATUS[kind === 'user' ? `user_${status}` : status] || { label: status, cls: 'bg-gray-100 text-gray-700' };
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${s.cls}`}>{s.label}</span>;
}
