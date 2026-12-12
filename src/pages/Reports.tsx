import { useState, useEffect, useMemo } from 'react';
import { collection, query, where, getDocs, limit, doc, getDoc, Timestamp } from 'firebase/firestore';
import { db, adminModerate } from '../firebase/config';
import { useToast } from '../components/Toast';
import { OVERLAY, PageHeader } from '../components/ui';

// One document per reporter per target (reports/{reporter}_{type}_{target}),
// written by the app; onReportCreated fills target_user_id, target_title
// and snapshot (a copy of the evidence).
interface Report {
  id: string;
  reporter_id: string;
  target_type: 'listing' | 'user' | 'chat';
  target_id: string;
  target_user_id?: string;
  target_title?: string;
  target_missing?: boolean;
  reason: string;
  detail?: string;
  status: 'open' | 'resolved' | 'dismissed';
  created_ms: number;
  snapshot?: Snapshot;
  resolution?: { action: string; reason?: string; note?: string };
}

interface ChatMessage { sender_id: string; type: string; content: string; at: number | null }
interface Snapshot {
  // listing
  title?: string; description?: string; category?: string; condition?: string;
  estimated_coins?: number; thumbnail_url?: string; images?: string[]; owner_name?: string; status?: string;
  // user
  name?: string; bio?: string; profile_img_url?: string; email?: string;
  // chat
  member_names?: Record<string, string>; messages?: ChatMessage[];
}

// All reports about one target, shown as one row.
interface Group {
  key: string;
  type: Report['target_type'];
  targetId: string;
  targetUserId: string;
  title: string;
  reports: Report[];
  latestMs: number;
  snapshot?: Snapshot;
}

const TYPE_LABEL: Record<Report['target_type'], string> = { listing: '📦 ประกาศ', user: '👤 ผู้ใช้', chat: '💬 แชท' };
const ACTION_LABEL: Record<string, string> = {
  dismiss: 'ยกเลิกรายงาน', ban_listing: 'ระงับประกาศ', delete_listing: 'ลบประกาศ', ban_user: 'ระงับบัญชี',
};
const USER_BAN_REASONS = ['ฉ้อโกง / หลอกลวง', 'คุกคาม / ใช้คำหยาบ', 'ของผิดกฎหมายหรือต้องห้าม', 'สแปม / ลงของซ้ำ', 'ไม่มาตามนัดซ้ำหลายครั้ง', 'อื่นๆ'];
const LISTING_BAN_REASONS = ['ของผิดกฎหมายหรือต้องห้าม', 'ของปลอม / ละเมิดลิขสิทธิ์', 'รูปหรือรายละเอียดไม่ตรงกับของจริง', 'หลอกลวง', 'สแปม / ลงซ้ำ', 'ไม่เหมาะสม'];
const DURATIONS: { label: string; days: number | null }[] = [
  { label: '3 วัน', days: 3 }, { label: '7 วัน', days: 7 }, { label: '30 วัน', days: 30 }, { label: 'ถาวร', days: null },
];
const thaiDateTime = (ms: number) =>
  new Date(ms).toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function loadReports(tab: 'open' | 'closed'): Promise<Report[]> {
  const statuses = tab === 'open' ? ['open'] : ['resolved', 'dismissed'];
  const snap = await getDocs(query(collection(db, 'reports'), where('status', 'in', statuses), limit(500)));
  return snap.docs.map((d) => {
    const data = d.data();
    return {
      ...(data as Omit<Report, 'id' | 'created_ms'>),
      id: d.id,
      created_ms: data.created_at instanceof Timestamp ? data.created_at.toMillis() : 0,
    };
  });
}

export default function Reports() {
  const toast = useToast();
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const [reports, setReports] = useState<Report[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selected, setSelected] = useState<Group | null>(null);
  const [reporterNames, setReporterNames] = useState<Record<string, string>>({});
  const [isWorking, setIsWorking] = useState(false);

  // Action form in the detail panel.
  const [mode, setMode] = useState<'none' | 'ban_user' | 'ban_listing' | 'dismiss'>('none');
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [days, setDays] = useState<number | null>(7);

  // Bumped after a moderation action to reload the list.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadReports(tab)
      .then((r) => { if (!cancelled) setReports(r); })
      .catch((error) => console.error('โหลดรายงานไม่สำเร็จ:', error))
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [tab, reloadKey]);

  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const r of reports) {
      const key = `${r.target_type}:${r.target_id}`;
      const g = map.get(key) || {
        key, type: r.target_type, targetId: r.target_id, targetUserId: r.target_user_id || '',
        title: r.target_title || (r.target_missing ? '(ถูกลบไปแล้ว)' : r.target_id), reports: [], latestMs: 0,
      };
      g.reports.push(r);
      if (r.created_ms >= g.latestMs) {
        g.latestMs = r.created_ms;
        if (r.snapshot) g.snapshot = r.snapshot;
      }
      if (!g.snapshot && r.snapshot) g.snapshot = r.snapshot;
      if (!g.targetUserId && r.target_user_id) g.targetUserId = r.target_user_id;
      map.set(key, g);
    }
    // Most-reported first, then most recent.
    return [...map.values()].sort((a, b) => b.reports.length - a.reports.length || b.latestMs - a.latestMs);
  }, [reports]);

  const openGroup = async (g: Group) => {
    setSelected(g);
    setMode('none');
    setDetail('');
    const missing = [...new Set(g.reports.map((r) => r.reporter_id))].filter((id) => !(id in reporterNames));
    if (missing.length === 0) return;
    const entries = await Promise.all(missing.map(async (id) => {
      const u = await getDoc(doc(db, 'users', id));
      return [id, (u.exists() && u.data().name) || id] as const;
    }));
    setReporterNames((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
  };

  const startAction = (m: typeof mode) => {
    setMode(m);
    setDetail('');
    setDays(7);
    setReason(m === 'ban_user' ? USER_BAN_REASONS[0] : m === 'ban_listing' ? LISTING_BAN_REASONS[0] : '');
  };

  const runAction = async () => {
    if (!selected || mode === 'none') return;
    const fullReason = detail.trim() && mode !== 'dismiss' ? `${reason}: ${detail.trim()}` : reason;
    if (mode === 'ban_user' && !selected.targetUserId) { toast.error('ไม่พบผู้ใช้ที่ถูกรายงาน'); return; }
    if (mode === 'ban_user' && days === null &&
        !confirm('ระงับถาวร: ผู้ใช้จะล็อกอินไม่ได้อีก ยืนยันหรือไม่?')) return;
    setIsWorking(true);
    try {
      const report = { type: selected.type, id: selected.targetId };
      const res = await adminModerate(
        mode === 'dismiss' ? { action: 'dismiss', note: detail.trim(), report }
        : mode === 'ban_listing' ? { action: 'ban_listing', listingId: selected.targetId, reason: fullReason, report }
        : { action: 'ban_user', userId: selected.targetUserId, reason: fullReason, days, report });
      toast.success(`${ACTION_LABEL[mode]}แล้ว · ปิดรายงาน ${res.data.reportsClosed} รายการ`);
      setSelected(null);
      setIsLoading(true);
      setReloadKey((k) => k + 1);
    } catch (error) {
      console.error(error);
      toast.error(`ทำรายการไม่สำเร็จ: ${(error as Error).message}`);
    } finally {
      setIsWorking(false);
    }
  };

  const reasonCounts = (g: Group) => {
    const counts: Record<string, number> = {};
    g.reports.forEach((r) => { counts[r.reason] = (counts[r.reason] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  };

  return (
    <div className="max-w-7xl mx-auto relative">
      <PageHeader title="รายงานจากผู้ใช้" subtitle="ตรวจสอบรายงานประกาศ ผู้ใช้ และแชท" right={
        <div className="flex gap-2">
          {(['open', 'closed'] as const).map((t) => (
            <button key={t} onClick={() => { if (t !== tab) { setIsLoading(true); setTab(t); } }}
              className={`px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${tab === t ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>
              {t === 'open' ? 'รอตรวจสอบ' : 'ปิดแล้ว'}
            </button>
          ))}
        </div>
      } />

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        {isLoading ? (
          <div className="p-10 text-center text-gray-400">กำลังโหลด...</div>
        ) : groups.length === 0 ? (
          <div className="p-10 text-center text-gray-400">{tab === 'open' ? 'ไม่มีรายงานรอตรวจสอบ 🎉' : 'ยังไม่มีรายงานที่ปิดแล้ว'}</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-xs uppercase">
              <tr>
                <th className="text-left px-4 py-3">ประเภท</th>
                <th className="text-left px-4 py-3">ถูกรายงาน</th>
                <th className="text-left px-4 py-3">เหตุผล</th>
                <th className="text-center px-4 py-3">จำนวนผู้รายงาน</th>
                <th className="text-left px-4 py-3">ล่าสุด</th>
                {tab === 'closed' && <th className="text-left px-4 py-3">ผลการตรวจ</th>}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key} onClick={() => openGroup(g)} className="border-t border-gray-100 hover:bg-teal-50/40 cursor-pointer">
                  <td className="px-4 py-3 whitespace-nowrap">{TYPE_LABEL[g.type]}</td>
                  <td className="px-4 py-3 font-semibold text-gray-800 max-w-xs truncate">{g.title}</td>
                  <td className="px-4 py-3 text-gray-600">{reasonCounts(g).map(([r, n]) => `${r}${n > 1 ? ` ×${n}` : ''}`).join(', ')}</td>
                  <td className="px-4 py-3 text-center">
                    <span className={`px-2 py-0.5 rounded-full font-bold ${g.reports.length >= 3 ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-700'}`}>{g.reports.length}</span>
                  </td>
                  <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{g.latestMs ? thaiDateTime(g.latestMs) : '-'}</td>
                  {tab === 'closed' && (
                    <td className="px-4 py-3 text-gray-600">{ACTION_LABEL[g.reports[0].resolution?.action || ''] || g.reports[0].status}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className={OVERLAY} onClick={() => setSelected(null)}>
          <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center px-6 py-4 border-b border-gray-100 sticky top-0 bg-white">
              <h3 className="font-bold text-gray-800">{TYPE_LABEL[selected.type]} · {selected.title}</h3>
              <button onClick={() => setSelected(null)} className="text-gray-400 hover:text-gray-600 text-lg font-bold">✕</button>
            </div>

            <div className="p-6 space-y-6">
              {/* Evidence copied when the (latest) report was made */}
              <section>
                <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">หลักฐาน (ณ เวลาที่รายงาน)</h4>
                <Evidence group={selected} />
              </section>

              <section>
                <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">รายงาน {selected.reports.length} รายการ</h4>
                <div className="space-y-2">
                  {selected.reports.sort((a, b) => b.created_ms - a.created_ms).map((r) => (
                    <div key={r.id} className="rounded-xl border border-gray-100 p-3 text-sm">
                      <div className="flex justify-between">
                        <span className="font-semibold text-gray-800">{r.reason}</span>
                        <span className="text-gray-400 text-xs">{r.created_ms ? thaiDateTime(r.created_ms) : ''}</span>
                      </div>
                      {r.detail && <p className="text-gray-600 mt-1">{r.detail}</p>}
                      <p className="text-gray-400 text-xs mt-1">โดย {reporterNames[r.reporter_id] || r.reporter_id}</p>
                      {r.resolution && (
                        <p className="text-xs mt-1 text-teal-700">ผล: {ACTION_LABEL[r.resolution.action] || r.resolution.action}{r.resolution.reason ? ` — ${r.resolution.reason}` : ''}{r.resolution.note ? ` (${r.resolution.note})` : ''}</p>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {tab === 'open' && (
                <section className="pt-4 border-t border-gray-100">
                  <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3">จัดการ</h4>
                  <div className="flex gap-2 flex-wrap">
                    <button onClick={() => startAction('dismiss')}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold border ${mode === 'dismiss' ? 'bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-700 border-gray-200'}`}>
                      ✓ ไม่พบความผิด (ยกเลิกรายงาน)
                    </button>
                    {selected.type === 'listing' && !selected.reports[0].target_missing && (
                      <button onClick={() => startAction('ban_listing')}
                        className={`px-4 py-2 rounded-lg text-sm font-semibold border ${mode === 'ban_listing' ? 'bg-red-600 text-white border-red-600' : 'bg-red-50 text-red-700 border-red-200'}`}>
                        🚫 ระงับประกาศ
                      </button>
                    )}
                    {selected.targetUserId && (
                      <button onClick={() => startAction('ban_user')}
                        className={`px-4 py-2 rounded-lg text-sm font-semibold border ${mode === 'ban_user' ? 'bg-red-600 text-white border-red-600' : 'bg-red-50 text-red-700 border-red-200'}`}>
                        ⛔ ระงับบัญชีผู้ถูกรายงาน
                      </button>
                    )}
                  </div>

                  {mode !== 'none' && (
                    <div className="mt-4 rounded-xl border border-gray-200 p-4 space-y-3">
                      {mode !== 'dismiss' && (
                        <div>
                          <label className="text-xs font-bold text-gray-500">เหตุผล (เจ้าของจะเห็นข้อความนี้)</label>
                          <select value={reason} onChange={(e) => setReason(e.target.value)}
                            className="mt-1 w-full border border-gray-200 rounded-lg px-3 py-2 text-sm">
                            {(mode === 'ban_user' ? USER_BAN_REASONS : LISTING_BAN_REASONS).map((r) => <option key={r} value={r}>{r}</option>)}
                          </select>
                        </div>
                      )}
                      <input value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={200}
                        placeholder={mode === 'dismiss' ? 'บันทึกภายใน (ไม่บังคับ)' : 'รายละเอียดเพิ่มเติม (ไม่บังคับ)'}
                        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                      {mode === 'ban_user' && (
                        <div className="flex gap-2">
                          {DURATIONS.map((d) => (
                            <button key={d.label} type="button" onClick={() => setDays(d.days)}
                              className={`flex-1 py-1.5 rounded-lg text-sm font-semibold border ${days === d.days ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-600 border-gray-200'}`}>
                              {d.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <p className="text-xs text-gray-500">
                        {mode === 'dismiss' && 'ปิดรายงานทั้งหมดของเป้าหมายนี้ ผู้รายงานจะได้รับแจ้งว่าตรวจสอบแล้ว'}
                        {mode === 'ban_listing' && 'ซ่อนประกาศและแจ้งเหตุผลกับเจ้าของ ปิดรายงานของประกาศนี้'}
                        {mode === 'ban_user' && 'ระงับบัญชี ซ่อนประกาศทั้งหมดของผู้ใช้ และปิดทุกรายงานที่เกี่ยวกับผู้ใช้นี้'}
                      </p>
                      <button disabled={isWorking} onClick={runAction}
                        className={`w-full py-2.5 rounded-lg text-sm font-bold text-white ${mode === 'dismiss' ? 'bg-gray-800' : 'bg-red-600'} disabled:opacity-50`}>
                        {isWorking ? 'กำลังดำเนินการ...' : `ยืนยัน${ACTION_LABEL[mode]}`}
                      </button>
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Evidence({ group }: { group: Group }) {
  const s = group.snapshot;
  if (!s) return <p className="text-sm text-gray-400">ยังไม่มีหลักฐาน (ระบบกำลังบันทึก หรือเป้าหมายถูกลบไปแล้ว)</p>;

  if (group.type === 'listing') {
    const imgs = s.images && s.images.length ? s.images : s.thumbnail_url ? [s.thumbnail_url] : [];
    return (
      <div className="rounded-xl border border-gray-100 p-4 text-sm space-y-2">
        <div className="flex gap-2 overflow-x-auto">
          {imgs.map((u) => <img key={u} src={u} className="w-24 h-24 object-cover rounded-lg border border-gray-100" />)}
        </div>
        <p className="font-bold text-gray-800">{s.title}</p>
        <p className="text-gray-500">{s.category} · {s.condition} · {s.estimated_coins} เหรียญ · โดย {s.owner_name}</p>
        <p className="text-gray-700 whitespace-pre-wrap">{s.description}</p>
      </div>
    );
  }

  if (group.type === 'user') {
    return (
      <div className="rounded-xl border border-gray-100 p-4 text-sm flex gap-4">
        {s.profile_img_url
          ? <img src={s.profile_img_url} className="w-16 h-16 rounded-full object-cover" />
          : <div className="w-16 h-16 rounded-full bg-gray-100" />}
        <div>
          <p className="font-bold text-gray-800">{s.name}</p>
          <p className="text-gray-500">{s.email}</p>
          <p className="text-gray-700 mt-1">{s.bio || 'ไม่มีไบโอ'}</p>
        </div>
      </div>
    );
  }

  // Chat: the reported member's messages on the left, the reporter's on the right.
  const names = s.member_names || {};
  return (
    <div className="rounded-xl border border-gray-100 p-4 space-y-2 max-h-96 overflow-y-auto bg-gray-50">
      {(s.messages || []).map((m, i) => {
        const reported = m.sender_id === group.targetUserId;
        const system = m.sender_id === 'system';
        return (
          <div key={i} className={`flex ${system ? 'justify-center' : reported ? 'justify-start' : 'justify-end'}`}>
            <div className={`max-w-[75%] rounded-xl px-3 py-2 text-sm ${system ? 'bg-gray-200 text-gray-600 text-xs' : reported ? 'bg-red-50 border border-red-100 text-gray-800' : 'bg-white border border-gray-100 text-gray-800'}`}>
              {!system && <p className="text-[11px] font-bold text-gray-400">{names[m.sender_id] || m.sender_id}{reported ? ' (ถูกรายงาน)' : ''}</p>}
              <p className="whitespace-pre-wrap">{m.type === 'image' ? '[รูปภาพ]' : m.content}</p>
              {m.at && <p className="text-[10px] text-gray-400 mt-0.5">{thaiDateTime(m.at)}</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
