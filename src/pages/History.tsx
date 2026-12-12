import { useEffect, useState } from 'react';
import { collection, query, orderBy, limit, getDocs, getDoc, doc, startAfter } from 'firebase/firestore';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import { PageHeader } from '../components/ui';

// admin_actions, written by the adminModerate Cloud Function only.
interface Action {
  id: string;
  admin_id: string;
  action: string;
  reason: string;
  note: string;
  days: number | null;
  listing_id: string | null;
  target_user_id: string | null;
  reports_closed: string[];
  created_ms: number;
}

const PAGE = 50;
const LABEL: Record<string, { text: string; cls: string }> = {
  ban_user: { text: 'ระงับบัญชี', cls: 'bg-red-100 text-red-800' },
  unban_user: { text: 'ปลดระงับบัญชี', cls: 'bg-green-100 text-green-800' },
  ban_listing: { text: 'ระงับประกาศ', cls: 'bg-red-100 text-red-800' },
  unban_listing: { text: 'ปลดระงับประกาศ', cls: 'bg-green-100 text-green-800' },
  delete_listing: { text: 'ลบประกาศ', cls: 'bg-red-100 text-red-800' },
  clear_ai_review: { text: 'ตรวจแล้ว AI แจ้งผิด', cls: 'bg-gray-100 text-gray-700' },
  dismiss: { text: 'ยกเลิกรายงาน', cls: 'bg-gray-100 text-gray-700' },
  verify_email: { text: 'ยืนยันอีเมลแทน', cls: 'bg-blue-100 text-blue-800' },
};
const fmt = (ms: number) => new Date(ms).toLocaleDateString('th-TH',
  { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function loadPage(after: QueryDocumentSnapshot | null) {
  const q = after
    ? query(collection(db, 'admin_actions'), orderBy('created_at', 'desc'), startAfter(after), limit(PAGE))
    : query(collection(db, 'admin_actions'), orderBy('created_at', 'desc'), limit(PAGE));
  const snap = await getDocs(q);
  const actions: Action[] = snap.docs.map((d) => {
    const a = d.data();
    return {
      id: d.id, admin_id: a.admin_id || '', action: a.action || '', reason: a.reason || '', note: a.note || '',
      days: a.days ?? null, listing_id: a.listing_id || null, target_user_id: a.target_user_id || null,
      reports_closed: a.reports_closed || [], created_ms: a.created_at?.toMillis?.() ?? 0,
    };
  });
  return { actions, last: snap.docs[snap.docs.length - 1] ?? null, hasMore: snap.docs.length === PAGE };
}

/** Names for user ids and titles for listing ids, each looked up once. */
async function lookUp(ids: string[], col: 'users' | 'listings', known: Record<string, string>) {
  const missing = [...new Set(ids)].filter((id) => id && !(id in known));
  const entries = await Promise.all(missing.map(async (id) => {
    const s = await getDoc(doc(db, col, id));
    return [id, s.exists() ? (col === 'users' ? s.data().name : s.data().title) || id : '(ถูกลบแล้ว)'] as const;
  }));
  return Object.fromEntries(entries);
}

export default function History() {
  const [actions, setActions] = useState<Action[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [last, setLast] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const append = async (after: QueryDocumentSnapshot | null) => {
    const page = await loadPage(after);
    const [n, t] = await Promise.all([
      lookUp(page.actions.flatMap((a) => [a.admin_id, a.target_user_id || '']), 'users', names),
      lookUp(page.actions.map((a) => a.listing_id || ''), 'listings', titles),
    ]);
    return { page, n, t };
  };

  useEffect(() => {
    let cancelled = false;
    append(null)
      .then(({ page, n, t }) => {
        if (cancelled) return;
        setActions(page.actions);
        setNames(n);
        setTitles(t);
        setLast(page.last);
        setHasMore(page.hasMore);
      })
      .catch((e) => console.error('โหลดประวัติไม่สำเร็จ:', e))
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMore = async () => {
    const { page, n, t } = await append(last);
    setActions((prev) => [...prev, ...page.actions]);
    setNames((prev) => ({ ...prev, ...n }));
    setTitles((prev) => ({ ...prev, ...t }));
    setLast(page.last ?? last);
    setHasMore(page.hasMore);
  };

  return (
    <div className="max-w-6xl mx-auto">
      <PageHeader title="ประวัติการจัดการ" subtitle="ทุกการระงับ ปลดระงับ และการตัดสินรายงานโดยผู้ดูแลระบบ" />
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <table className="w-full text-sm text-left">
          <thead className="bg-gray-50 text-gray-600 font-semibold border-b border-gray-100">
            <tr>
              <th className="px-5 py-3">เวลา</th>
              <th className="px-5 py-3">ผู้ดูแล</th>
              <th className="px-5 py-3">การกระทำ</th>
              <th className="px-5 py-3">เป้าหมาย</th>
              <th className="px-5 py-3">เหตุผล / บันทึก</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {isLoading ? (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-gray-400">กำลังโหลด...</td></tr>
            ) : actions.length === 0 ? (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-gray-400">ยังไม่มีประวัติ</td></tr>
            ) : actions.map((a) => {
              const l = LABEL[a.action] || { text: a.action, cls: 'bg-gray-100 text-gray-700' };
              return (
                <tr key={a.id} className="align-top">
                  <td className="px-5 py-3 text-gray-500 whitespace-nowrap">{a.created_ms ? fmt(a.created_ms) : '-'}</td>
                  <td className="px-5 py-3 text-gray-800">{names[a.admin_id] || a.admin_id}</td>
                  <td className="px-5 py-3">
                    <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-semibold ${l.cls}`}>{l.text}</span>
                    {a.action === 'ban_user' && <div className="text-xs text-gray-500 mt-1">{a.days ? `${a.days} วัน` : 'ถาวร'}</div>}
                  </td>
                  <td className="px-5 py-3 text-gray-800">
                    {a.listing_id && <div>📦 {titles[a.listing_id] || a.listing_id}</div>}
                    {a.target_user_id && <div className="text-gray-500">👤 {names[a.target_user_id] || a.target_user_id}</div>}
                    {a.reports_closed.length > 0 && <div className="text-xs text-gray-400 mt-0.5">ปิดรายงาน {a.reports_closed.length} รายการ</div>}
                  </td>
                  <td className="px-5 py-3 text-gray-700">
                    {a.reason && <div>{a.reason}</div>}
                    {a.note && <div className="text-xs text-gray-500">{a.note}</div>}
                    {!a.reason && !a.note && <span className="text-gray-300">-</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {hasMore && !isLoading && (
          <div className="p-4 border-t border-gray-100 text-center">
            <button onClick={loadMore} className="px-4 py-2 text-sm font-semibold text-teal-700 bg-teal-50 rounded-lg hover:bg-teal-100">
              โหลดเพิ่ม
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
