import { useState, useEffect, useMemo } from 'react';
import { collection, query, getDocs, limit, doc, getDoc, orderBy, startAfter, where, getCountFromServer } from 'firebase/firestore';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { db, adminModerate } from '../firebase/config';
import { useToast } from '../components/Toast';
import { OVERLAY, NESTED_OVERLAY, PageHeader, StatusBadge } from '../components/ui';

interface ListingData {
  id: string;
  title: string;
  category: string;
  description: string;
  estimated_coins: number;
  condition: string;
  owner_id: string;
  owner_name?: string;
  status: string;
  thumbnail_url: string;
  is_deleted: boolean;
  province: string;
  created_at_string: string;
  updated_at_string: string;
  updated_at_ms: number;
  ai: AiReview | null;
}

/** listings.ai_review, written by the listingScan Cloud Function after posting. */
type AiVerdict = 'normal' | 'unclear' | 'suspicious';
interface AiReview {
  verdict: AiVerdict;
  reason: string;
  failed: boolean;
  previousVerdict: AiVerdict | null;  // set when an admin marked it as checked
}

const AI_LABEL: Record<AiVerdict, { text: string; cls: string }> = {
  normal: { text: 'ปกติ', cls: 'bg-green-50 text-green-700 border-green-200' },
  unclear: { text: 'ไม่ระบุ', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  suspicious: { text: 'ผิดปกติ', cls: 'bg-red-50 text-red-700 border-red-200' },
};

type AiFilter = 'all' | 'flagged' | 'suspicious' | 'unclear' | 'normal' | 'unscanned';
// Filters the server can answer (the field exists); "unscanned" is checked on the loaded page.
const AI_SERVER_FILTER: Partial<Record<AiFilter, AiVerdict[]>> = {
  flagged: ['unclear', 'suspicious'], suspicious: ['suspicious'], unclear: ['unclear'], normal: ['normal'],
};

function AiBadge({ ai }: { ai: AiReview | null }) {
  if (!ai) return <span className="text-xs text-gray-400">ยังไม่สแกน</span>;
  const l = AI_LABEL[ai.verdict];
  return (
    <span title={ai.reason} className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-semibold ${l.cls}`}>
      {l.text}{ai.previousVerdict ? ' (ตรวจแล้ว)' : ''}
    </span>
  );
}

const aiOf = (r: Record<string, unknown> | undefined): AiReview | null => {
  if (!r || !['normal', 'unclear', 'suspicious'].includes(r.verdict as string)) return null;
  const prev = r.previous_verdict as string | undefined;
  return {
    verdict: r.verdict as AiVerdict,
    reason: (r.reason as string) || '',
    failed: r.failed === true,
    previousVerdict: prev === 'unclear' || prev === 'suspicious' || prev === 'normal' ? prev : null,
  };
};

// 🟢 1. เพิ่ม Interface สำหรับเก็บข้อมูล User
interface UserData {
  id: string;
  name: string;
  email: string;
  coins_balance: number;
  status?: string;
  tel?: string;
  bio?: string;
  profile_img_url?: string;
  rating_scores?: number;
  rating_count?: number;
  created_at_string?: string;
  location_name?: string;
}

const LISTINGS_PAGE = 200;
const fmtDateTime = (d: Date) => d.toLocaleDateString('th-TH',
  { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// Must match the app's categories (lib/screens/add_post_screen.dart).
const CATEGORIES = [
  'อุปกรณ์ไอที & แก็ดเจ็ต', 'แฟชั่น & เครื่องแต่งกาย', 'เกม & ของเล่น', 'ของใช้ในบ้าน & เฟอร์นิเจอร์',
  'หนังสือ & เครื่องเขียน', 'กีฬา & กิจกรรมกลางแจ้ง', 'สุขภาพ & ความงาม', 'ดนตรี & ศิลปะ',
  'อุปกรณ์สัตว์เลี้ยง', 'ยานพาหนะ & อะไหล่', 'อื่นๆ (Miscellaneous)',
];

/** One page of listings. Owner names come from the listing itself
 * (owner_name); only listings missing it look the owner up, once each. */
async function loadListingsPage(after: QueryDocumentSnapshot | null, verdicts: AiVerdict[] | null) {
  // Filtering on the AI verdict uses the (ai_review.verdict, created_at) index.
  const q = query(collection(db, 'listings'),
    ...(verdicts ? [where('ai_review.verdict', 'in', verdicts)] : []),
    orderBy('created_at', 'desc'),
    ...(after ? [startAfter(after)] : []),
    limit(LISTINGS_PAGE));
  const snap = await getDocs(q);
  const missing = [...new Set(snap.docs
    .filter((d) => !d.data().owner_name && d.data().owner_id)
    .map((d) => d.data().owner_id as string))];
  const names: Record<string, string> = Object.fromEntries(await Promise.all(missing.map(async (id) => {
    const u = await getDoc(doc(db, 'users', id));
    return [id, (u.exists() && u.data().name) || 'ไม่มีชื่อ'] as const;
  })));
  const items: ListingData[] = snap.docs.map((docSnap) => {
    const data = docSnap.data();
    const created: Date | null = data.created_at?.toDate?.() ?? null;
    const updated: Date | null = data.updated_at?.toDate?.() ?? created;
    return {
      id: docSnap.id,
      title: data.title || 'ไม่มีชื่อสิ่งของ',
      category: data.category || 'ไม่ระบุหมวดหมู่',
      description: data.description || 'ไม่มีคำอธิบาย',
      estimated_coins: data.estimated_coins || 0,
      condition: data.metadata?.condition || data.condition || 'ไม่ระบุสภาพ',
      owner_id: data.owner_id || '',
      owner_name: data.owner_name || names[data.owner_id] || 'ไม่ทราบชื่อ',
      status: data.status || 'active',
      thumbnail_url: data.thumbnail_url || '',
      is_deleted: data.is_deleted || false,
      province: data.location?.province || 'ไม่ระบุพิกัด',
      created_at_string: created ? fmtDateTime(created) : 'ไม่ระบุ',
      updated_at_string: updated ? fmtDateTime(updated) : 'ไม่ระบุ',
      updated_at_ms: updated ? updated.getTime() : 0,
      ai: aiOf(data.ai_review),
    };
  });
  return { items, last: snap.docs[snap.docs.length - 1] ?? null, hasMore: snap.docs.length === LISTINGS_PAGE };
}

// Shown to the owner in the app's My Listings.
const LISTING_BAN_REASONS = ['ของผิดกฎหมายหรือต้องห้าม', 'ของปลอม / ละเมิดลิขสิทธิ์', 'รูปหรือรายละเอียดไม่ตรงกับของจริง', 'หลอกลวง', 'สแปม / ลงซ้ำ', 'ไม่เหมาะสม'];

export default function Listings() {
  const toast = useToast();
  const [listings, setListings] = useState<ListingData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  
  const [selectedItem, setSelectedItem] = useState<ListingData | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  // 🟢 2. State สำหรับแสดงหน้าต่าง User Modal
  const [selectedUser, setSelectedUser] = useState<UserData | null>(null);
  const [isFetchingUser, setIsFetchingUser] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'in_progress' | 'completed' | 'banned'>('all');
  const [filterCategory, setFilterCategory] = useState('all');
  const [aiFilter, setAiFilter] = useState<AiFilter>('all');
  const serverVerdicts = AI_SERVER_FILTER[aiFilter] ?? null;
  const serverKey = serverVerdicts ? serverVerdicts.join(',') : '';
  // Listings the AI flagged that no admin has checked yet, across all listings.
  const [flaggedCount, setFlaggedCount] = useState<number | null>(null);
  const refreshFlagged = () => {
    getCountFromServer(query(collection(db, 'listings'), where('ai_review.verdict', 'in', ['unclear', 'suspicious'])))
      .then((c) => setFlaggedCount(c.data().count))
      .catch((e) => console.error('นับประกาศที่ AI แจ้งไม่สำเร็จ:', e));
  };
  useEffect(refreshFlagged, []);
  // A different server filter means a fresh first page.
  const changeAiFilter = (f: AiFilter) => {
    if ((AI_SERVER_FILTER[f] ?? null)?.join(',') !== serverVerdicts?.join(',')) setIsLoading(true);
    setAiFilter(f);
  };

  const [sortConfig, setSortConfig] = useState<{ key: 'coins' | 'date' | null, direction: 'asc' | 'desc' }>({ 
    key: 'date', 
    direction: 'desc' 
  });

  // Newest first, a page at a time, so listings past the first page aren't
  // silently missing from the table and the search.
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadListingsPage(null, serverKey ? (serverKey.split(',') as AiVerdict[]) : null)
      .then((page) => {
        if (cancelled) return;
        setListings(page.items);
        setLastDoc(page.last);
        setHasMore(page.hasMore);
      })
      .catch((error) => console.error("เกิดข้อผิดพลาดในการดึงข้อมูลสิ่งของ:", error))
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [serverKey]);

  const loadMore = async () => {
    if (!lastDoc) return;
    setIsLoadingMore(true);
    try {
      const page = await loadListingsPage(lastDoc, serverVerdicts);
      setListings((prev) => [...prev, ...page.items]);
      setLastDoc(page.last ?? lastDoc);
      setHasMore(page.hasMore);
    } catch (error) {
      console.error("เกิดข้อผิดพลาดในการดึงข้อมูลสิ่งของ:", error);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const [banReason, setBanReason] = useState(LISTING_BAN_REASONS[0]);

  // Through the adminModerate Cloud Function: records the reason (the owner
  // sees it in the app), closes reports about this listing, logs and notifies.
  const handleUpdateListingStatus = async (listingId: string, newStatus: string) => {
    setIsUpdating(true);
    try {
      await adminModerate(newStatus === 'banned'
        ? { action: 'ban_listing', listingId, reason: banReason, report: { type: 'listing', id: listingId } }
        : { action: 'unban_listing', listingId });
      
      setListings(listings.map(item => item.id === listingId ? { ...item, status: newStatus } : item));
      if (selectedItem) setSelectedItem({ ...selectedItem, status: newStatus });
      toast.success(newStatus === 'banned' ? 'ระงับประกาศแล้ว' : 'ยกเลิกการระงับแล้ว');
    } catch (error) {
      console.error("เกิดข้อผิดพลาด:", error);
      toast.error(`อัปเดตสถานะไม่สำเร็จ: ${(error as Error).message}`);
    } finally {
      setIsUpdating(false);
    }
  };

  // Permanently removes the listing and its photos; pending offers on it are
  // cancelled and the owner is told why (adminModerate "delete_listing").
  const handleDeleteListing = async (item: ListingData) => {
    if (!confirm(`ลบประกาศ "${item.title}" ถาวร?\nรูปจะถูกลบด้วย และกู้คืนไม่ได้`)) return;
    setIsUpdating(true);
    try {
      await adminModerate({ action: 'delete_listing', listingId: item.id, reason: banReason, report: { type: 'listing', id: item.id } });
      setListings((prev) => prev.filter((l) => l.id !== item.id));
      setSelectedItem(null);
      refreshFlagged();
      toast.success('ลบประกาศแล้ว');
    } catch (error) {
      console.error('เกิดข้อผิดพลาด:', error);
      toast.error(`ลบไม่สำเร็จ: ${(error as Error).message}`);
    } finally {
      setIsUpdating(false);
    }
  };

  // The AI flagged it, an admin looked and it's fine.
  const handleClearAi = async (item: ListingData) => {
    setIsUpdating(true);
    try {
      await adminModerate({ action: 'clear_ai_review', listingId: item.id });
      const ai: AiReview | null = item.ai ? { ...item.ai, verdict: 'normal', previousVerdict: item.ai.verdict } : null;
      setListings((prev) => prev.map((l) => (l.id === item.id ? { ...l, ai } : l)));
      setSelectedItem({ ...item, ai });
      refreshFlagged();
      toast.success('บันทึกว่าตรวจแล้ว ปกติ');
    } catch (error) {
      console.error('เกิดข้อผิดพลาด:', error);
      toast.error(`บันทึกไม่สำเร็จ: ${(error as Error).message}`);
    } finally {
      setIsUpdating(false);
    }
  };

  // 🟢 3. ฟังก์ชันดึงข้อมูล User เมื่อถูกกดคลิก
  const handleViewUser = async (userId: string) => {
    setIsFetchingUser(true);
    try {
      const userSnap = await getDoc(doc(db, 'users', userId));
      if (userSnap.exists()) {
        const data = userSnap.data();
        let formattedDate = 'ไม่ระบุ';
        if (data.created_at) {
          formattedDate = data.created_at.toDate().toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric' });
        }
        
        setSelectedUser({
          id: userSnap.id,
          name: data.name || 'ไม่มีชื่อ',
          email: data.email || 'ไม่มีอีเมล',
          coins_balance: data.coins_balance || 0,
          status: data.status || 'active',
          tel: data.tel || '-',
          bio: data.bio || 'ไม่มีคำอธิบายโปรไฟล์',
          profile_img_url: data.profile_img_url || '',
          rating_scores: data.owner_rating_scores || 0,
          rating_count: data.owner_rating_count || 0,
          created_at_string: formattedDate,
          location_name: data.location?.display_name || '-',
        });
      } else {
        toast.error('ไม่พบข้อมูลผู้ใช้นี้ในระบบ');
      }
    } catch (error) {
      console.error(error);
    } finally {
      setIsFetchingUser(false);
    }
  };

  const handleSort = (key: 'coins' | 'date') => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const processedListings = useMemo(() => {
    const result = listings.filter(item => {
      const matchSearch = item.title.toLowerCase().includes(searchTerm.toLowerCase()) || 
                          item.owner_name?.toLowerCase().includes(searchTerm.toLowerCase());
      const matchStatus = filterStatus === 'all' || item.status === filterStatus;
      const matchCategory = filterCategory === 'all' || item.category === filterCategory;
      const matchAi = aiFilter === 'unscanned' ? !item.ai
        : serverVerdicts ? !!item.ai && serverVerdicts.includes(item.ai.verdict) : true;
      return matchSearch && matchStatus && matchCategory && matchAi;
    });

    if (sortConfig.key) {
      result.sort((a, b) => {
        if (sortConfig.key === 'coins') {
          return sortConfig.direction === 'asc' 
            ? a.estimated_coins - b.estimated_coins 
            : b.estimated_coins - a.estimated_coins;
        } else if (sortConfig.key === 'date') {
          return sortConfig.direction === 'asc' 
            ? a.updated_at_ms - b.updated_at_ms 
            : b.updated_at_ms - a.updated_at_ms;
        }
        return 0;
      });
    }

    return result;
  }, [listings, searchTerm, filterStatus, filterCategory, aiFilter, serverVerdicts, sortConfig]);

  const stats = {
    total: listings.length,
    active: listings.filter(i => i.status === 'active').length,
    banned: listings.filter(i => i.status === 'banned').length,
  };

  return (
    <div className="max-w-7xl mx-auto relative">
      <PageHeader title="สิ่งของ" subtitle="ตรวจสอบประกาศและระงับประกาศที่ไม่เหมาะสม" />

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex items-center justify-between">
          <div><p className="text-sm text-gray-500 font-semibold">สิ่งของทั้งหมด</p><p className="text-2xl font-black text-gray-800">{stats.total}</p></div>
          <div className="p-3 bg-blue-50 text-blue-600 rounded-lg text-xl">📦</div>
        </div>
        <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex items-center justify-between">
          <div><p className="text-sm text-gray-500 font-semibold">กำลังเปิดแลก (Active)</p><p className="text-2xl font-black text-green-600">{stats.active}</p></div>
          <div className="p-3 bg-green-50 text-green-600 rounded-lg text-xl">✨</div>
        </div>
        <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex items-center justify-between">
          <div><p className="text-sm text-gray-500 font-semibold">ถูกระงับ (Banned)</p><p className="text-2xl font-black text-red-600">{stats.banned}</p></div>
          <div className="p-3 bg-red-50 text-red-600 rounded-lg text-xl">🚫</div>
        </div>
        <button onClick={() => changeAiFilter('flagged')}
          className="text-left bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex items-center justify-between hover:border-amber-300 transition-colors">
          <div><p className="text-sm text-gray-500 font-semibold">AI ให้ตรวจ</p><p className="text-2xl font-black text-amber-600">{flaggedCount ?? '–'}</p></div>
          <div className="p-3 bg-amber-50 text-amber-600 rounded-lg text-xl">🤖</div>
        </button>
      </div>

      <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 mb-6 flex flex-wrap gap-4 items-center">
        <div className="flex-1 min-w-[200px]">
          <input 
            type="text" 
            placeholder="🔍 ค้นหาชื่อสิ่งของ หรือ ชื่อเจ้าของ..." 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
          />
        </div>
        <select 
          value={filterStatus} 
          onChange={(e) => setFilterStatus(e.target.value as typeof filterStatus)}
          className="px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500"
        >
          <option value="all">ทุกสถานะ</option>
          <option value="active">เปิดแลก (Active)</option>
          <option value="in_progress">ระหว่างดีล (In progress)</option>
          <option value="completed">แลกสำเร็จ (Completed)</option>
          <option value="banned">ถูกระงับ (Banned)</option>
        </select>
        <select 
          value={filterCategory} 
          onChange={(e) => setFilterCategory(e.target.value)}
          className="px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500"
        >
          <option value="all">ทุกหมวดหมู่</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select
          value={aiFilter}
          onChange={(e) => changeAiFilter(e.target.value as AiFilter)}
          className="px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500"
        >
          <option value="all">AI: ทั้งหมด</option>
          <option value="flagged">AI: ให้ตรวจ (ไม่ระบุ + ผิดปกติ)</option>
          <option value="suspicious">AI: ผิดปกติ</option>
          <option value="unclear">AI: ไม่ระบุ</option>
          <option value="normal">AI: ปกติ</option>
          <option value="unscanned">AI: ยังไม่สแกน</option>
        </select>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-gray-600">
            <thead className="bg-gray-50 text-gray-700 font-semibold border-b border-gray-100">
              <tr>
                <th className="px-6 py-4">ข้อมูลสิ่งของ</th>
                <th className="px-6 py-4">หมวดหมู่ & สภาพ</th>
                <th 
                  className="px-6 py-4 cursor-pointer hover:bg-gray-200 transition-colors group"
                  onClick={() => handleSort('coins')}
                >
                  ราคาประเมิน {sortConfig.key === 'coins' ? (sortConfig.direction === 'asc' ? '↑' : '↓') : <span className="text-gray-300 group-hover:text-gray-500">↕</span>}
                </th>
                <th 
                  className="px-6 py-4 cursor-pointer hover:bg-gray-200 transition-colors group"
                  onClick={() => handleSort('date')}
                >
                  อัปเดตล่าสุด {sortConfig.key === 'date' ? (sortConfig.direction === 'asc' ? '↑' : '↓') : <span className="text-gray-300 group-hover:text-gray-500">↕</span>}
                </th>
                <th className="px-6 py-4">สถานะ</th>
                <th className="px-6 py-4">AI</th>
                <th className="px-6 py-4 text-center">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {isLoading ? (
                <tr><td colSpan={7} className="px-6 py-8 text-center text-gray-400">กำลังโหลดข้อมูลสิ่งของ...</td></tr>
              ) : processedListings.length === 0 ? (
                <tr><td colSpan={7} className="px-6 py-8 text-center text-gray-400">ไม่พบสิ่งของที่ตรงกับเงื่อนไข</td></tr>
              ) : (
                processedListings.map((item) => (
                  <tr key={item.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        {item.thumbnail_url ? (
                          <img src={item.thumbnail_url} alt="Item" className="h-12 w-12 rounded-lg object-cover border border-gray-200" />
                        ) : (
                          <div className="h-12 w-12 bg-gray-100 rounded-lg flex items-center justify-center text-gray-400 text-xs">No img</div>
                        )}
                        <div>
                          <p className="font-bold text-gray-900 max-w-[200px] truncate">{item.title}</p>
                          {/* 🟢 4. เพิ่มปุ่มกดให้ที่ชื่อคนลงประกาศ */}
                          <p className="text-xs text-gray-500 mt-0.5">
                            โดย: <span 
                                  onClick={() => handleViewUser(item.owner_id)} 
                                  className="font-medium text-teal-600 hover:text-teal-800 hover:underline cursor-pointer transition-colors"
                                 >
                                   {item.owner_name}
                                 </span>
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <p className="font-medium text-gray-800">{item.category}</p>
                      <p className="text-xs text-gray-500 mt-0.5">สภาพ: {item.condition}</p>
                    </td>
                    <td className="px-6 py-4 font-bold text-yellow-600">{item.estimated_coins} 🪙</td>
                    <td className="px-6 py-4">
                      <span className="text-gray-800">{item.updated_at_string}</span>
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={item.status} />
                    </td>
                    <td className="px-6 py-4">
                      <AiBadge ai={item.ai} />
                    </td>
                    <td className="px-6 py-4 text-center">
                      <button 
                        onClick={() => setSelectedItem(item)}
                        className="text-teal-600 hover:text-teal-800 font-bold text-sm bg-teal-50 px-3 py-1.5 rounded-lg transition-colors"
                      >
                        ตรวจสอบ
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {hasMore && !isLoading && (
          <div className="p-4 border-t border-gray-100 text-center">
            <button onClick={loadMore} disabled={isLoadingMore}
              className="px-4 py-2 text-sm font-semibold text-teal-700 bg-teal-50 rounded-lg hover:bg-teal-100 disabled:opacity-50">
              {isLoadingMore ? 'กำลังโหลด...' : 'โหลดสิ่งของเพิ่ม'}
            </button>
          </div>
        )}
      </div>

      {selectedItem && (
        <div className={OVERLAY}>
          <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-gray-100 overflow-hidden transform transition-all flex flex-col max-h-[90vh]">
            
            <div className="bg-gray-50/80 backdrop-blur-sm px-6 py-4 border-b border-gray-100 flex justify-between items-center">
              <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                🔎 ตรวจสอบสิ่งของ (Item Inspection)
              </h3>
              <button onClick={() => setSelectedItem(null)} className="text-gray-400 hover:text-gray-600 text-lg font-bold">✕</button>
            </div>
            
            <div className="p-6 overflow-y-auto flex-1">
              <div className="flex flex-col md:flex-row gap-6 mb-6">
                <div className="w-full md:w-1/3">
                  {selectedItem.thumbnail_url ? (
                    <img src={selectedItem.thumbnail_url} alt="Thumbnail" className="w-full aspect-square rounded-xl object-cover border border-gray-200 shadow-sm" />
                  ) : (
                    <div className="w-full aspect-square bg-gray-100 rounded-xl flex flex-col items-center justify-center text-gray-400 border border-gray-200">
                      <span className="text-3xl mb-2">📦</span>
                      <span className="text-sm">ไม่มีรูปภาพ</span>
                    </div>
                  )}
                </div>
                <div className="flex-1">
                  <div className="flex justify-between items-start">
                    <h4 className="text-2xl font-bold text-gray-900 mb-2">{selectedItem.title}</h4>
                    <span className="font-black text-xl text-yellow-600 bg-yellow-50 px-3 py-1 rounded-lg border border-yellow-100">{selectedItem.estimated_coins} 🪙</span>
                  </div>
                  
                  <div className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold bg-gray-100 text-gray-600 mb-4">
                    {selectedItem.category}
                  </div>

                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between border-b border-gray-50 pb-2">
                      <span className="text-gray-500">สภาพสินค้า:</span><span className="font-semibold text-gray-800">{selectedItem.condition}</span>
                    </div>
                    <div className="flex justify-between border-b border-gray-50 pb-2">
                      <span className="text-gray-500">พิกัดที่ตั้ง:</span><span className="font-semibold text-gray-800">{selectedItem.province}</span>
                    </div>
                    <div className="flex justify-between border-b border-gray-50 pb-2">
                      <span className="text-gray-500">อัปเดตล่าสุด:</span><span className="font-medium text-gray-800">{selectedItem.updated_at_string}</span>
                    </div>
                    <div className="flex justify-between pb-2">
                      <span className="text-gray-500">เจ้าของโพสต์:</span>
                      {/* 🟢 5. เพิ่มปุ่มกดให้ที่ชื่อคนลงประกาศในหน้าต่าง Modal ด้วย */}
                      <span 
                        onClick={() => handleViewUser(selectedItem.owner_id)}
                        className="font-bold text-teal-600 hover:text-teal-800 hover:underline cursor-pointer"
                      >
                        {selectedItem.owner_name} <span className="text-xs text-gray-400 font-normal">(ID: {selectedItem.owner_id})</span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mb-6">
                <h5 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">ผล AI ตรวจประกาศ</h5>
                {selectedItem.ai ? (
                  <div className={`p-4 rounded-xl border text-sm ${AI_LABEL[selectedItem.ai.verdict].cls}`}>
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-bold">
                        {AI_LABEL[selectedItem.ai.verdict].text}
                        {selectedItem.ai.previousVerdict && ` (แอดมินตรวจแล้ว เดิม AI บอกว่า${AI_LABEL[selectedItem.ai.previousVerdict].text})`}
                      </span>
                      {selectedItem.ai.verdict !== 'normal' && (
                        <button disabled={isUpdating} onClick={() => handleClearAi(selectedItem)}
                          className="shrink-0 px-3 py-1.5 bg-white border border-gray-200 text-gray-700 text-xs font-semibold rounded-lg hover:bg-gray-50 disabled:opacity-50">
                          ตรวจแล้ว ปกติ
                        </button>
                      )}
                    </div>
                    {selectedItem.ai.reason && <p className="mt-1">{selectedItem.ai.reason}</p>}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400">ยังไม่ได้สแกน (สแกนเฉพาะประกาศที่เปิดแลกอยู่ หลังลงหรือแก้ไข)</p>
                )}
              </div>

              <div>
                <h5 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">รายละเอียด (Description)</h5>
                <div className="p-4 bg-gray-50 rounded-xl text-sm text-gray-700 leading-relaxed border border-gray-100 min-h-[100px] whitespace-pre-wrap">
                  {selectedItem.description}
                </div>
              </div>
            </div>

            <div className="p-6 bg-gray-50 border-t border-gray-100">
              <h5 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3">จัดการประกาศ</h5>
              {selectedItem.status === 'in_progress' ? (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 rounded-lg p-3">
                  ประกาศนี้อยู่ระหว่างแลกเปลี่ยน ระงับได้หลังดีลเสร็จหรือถูกยกเลิก
                </p>
              ) : selectedItem.status === 'completed' ? (
                <p className="text-sm text-gray-500">แลกเปลี่ยนเสร็จแล้ว ไม่ต้องจัดการ</p>
              ) : selectedItem.status !== 'banned' ? (
                <div className="flex gap-3">
                  <select value={banReason} onChange={e => setBanReason(e.target.value)}
                    className="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white">
                    {LISTING_BAN_REASONS.map(r => <option key={r} value={r}>เหตุผล: {r}</option>)}
                  </select>
                  <button 
                    disabled={isUpdating}
                    onClick={() => handleUpdateListingStatus(selectedItem.id, 'banned')}
                    className="px-5 py-2.5 bg-red-600 text-white font-semibold rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                  >
                    ระงับประกาศ
                  </button>
                  <button
                    disabled={isUpdating}
                    onClick={() => handleDeleteListing(selectedItem)}
                    className="px-5 py-2.5 bg-white text-red-700 border border-red-200 font-semibold rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
                  >
                    ลบประกาศ
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <button 
                    disabled={isUpdating}
                    onClick={() => handleUpdateListingStatus(selectedItem.id, 'active')}
                    className="w-full py-2.5 bg-green-600 text-white font-semibold rounded-lg hover:bg-green-700 transition-colors disabled:opacity-50"
                  >
                    ยกเลิกการระงับ
                  </button>
                  <div className="flex gap-3">
                    <select value={banReason} onChange={e => setBanReason(e.target.value)}
                      className="flex-1 border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white">
                      {LISTING_BAN_REASONS.map(r => <option key={r} value={r}>เหตุผล: {r}</option>)}
                    </select>
                    <button
                      disabled={isUpdating}
                      onClick={() => handleDeleteListing(selectedItem)}
                      className="px-5 py-2.5 bg-white text-red-700 border border-red-200 font-semibold rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
                    >
                      ลบประกาศ
                    </button>
                  </div>
                </div>
              )}
            </div>

          </div>
        </div>
      )}

      {/* 🟢 6. เพิ่ม User Modal (ซ้อนทับ Modal ด้านบนได้) */}
      {selectedUser && (
        <div className={NESTED_OVERLAY}>
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-gray-100 overflow-hidden transform transition-all">
            
            <div className="bg-gray-50/80 backdrop-blur-sm px-6 py-4 border-b border-gray-100 flex justify-between items-center">
              <h3 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                👤 ข้อมูลผู้ใช้
              </h3>
              <button onClick={() => setSelectedUser(null)} className="text-gray-400 hover:text-gray-600 text-lg font-bold">✕</button>
            </div>
            
            <div className="p-6">
              {isFetchingUser ? (
                <div className="py-10 text-center text-gray-400">กำลังโหลดข้อมูล...</div>
              ) : (
                <div className="space-y-6">
                  <div className="flex items-center gap-4 p-4 bg-slate-50 rounded-xl border border-gray-100">
                    {selectedUser.profile_img_url ? (
                      <img src={selectedUser.profile_img_url} alt="Profile" className="h-16 w-16 rounded-full object-cover border-2 border-teal-500 shadow-sm" />
                    ) : (
                      <div className="h-16 w-16 bg-teal-600 text-white rounded-full flex items-center justify-center text-2xl font-black">
                        {selectedUser.name.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <h4 className="text-xl font-bold text-gray-900 truncate flex items-center gap-1.5">
                        {selectedUser.name}
                      </h4>
                      <p className="text-xs text-gray-400 truncate mt-0.5">UID: {selectedUser.id}</p>
                    </div>
                    <div className="text-right">
                      <div className="flex items-center gap-1 justify-end text-amber-500 font-bold text-sm">
                        ⭐ {(selectedUser.rating_scores ?? 0) > 0 ? (selectedUser.rating_scores ?? 0).toFixed(1) : 'New'}
                      </div>
                      <p className="text-xs text-gray-400 mt-1">
                        {(selectedUser.rating_count ?? 0) > 0 ? `จาก ${selectedUser.rating_count} รีวิว` : 'ยังไม่มีรีวิว'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="p-3 bg-slate-50/50 rounded-xl border border-gray-100">
                      <span className="text-xs text-gray-400 block mb-0.5">อีเมลติดต่อ</span>
                      <span className="text-sm font-semibold text-gray-800 break-all">{selectedUser.email}</span>
                    </div>
                    <div className="p-3 bg-slate-50/50 rounded-xl border border-gray-100">
                      <span className="text-xs text-gray-400 block mb-0.5">เบอร์โทรศัพท์</span>
                      <span className="text-sm font-semibold text-gray-800">{selectedUser.tel}</span>
                    </div>
                    <div className="p-3 bg-yellow-50/40 rounded-xl border border-yellow-100">
                      <span className="text-xs text-yellow-600/80 block mb-0.5">กระเป๋าเงินเหรียญ</span>
                      <span className="text-base font-black text-yellow-600">{selectedUser.coins_balance} 🪙</span>
                    </div>
                    <div className="p-3 bg-blue-50/40 rounded-xl border border-blue-100">
                      <span className="text-xs text-blue-600/80 block mb-0.5">สถานะบัญชี</span>
                      <span className={`text-sm font-bold ${selectedUser.status === 'banned' ? 'text-red-600' : 'text-green-600'}`}>
                        {selectedUser.status === 'banned' ? 'ถูกระงับ (Banned)' : 'ปกติ (Active)'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
            
          </div>
        </div>
      )}
    </div>
  );
}