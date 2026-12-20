import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Bookmark, BookOpen, ChevronLeft, ChevronRight, Clock3, Eye, EyeOff, Heart, LoaderCircle, RefreshCw, Search, Shield, Star, Trash2, Shuffle, Sparkles } from 'lucide-react';

export type CatalogItem = { id: number; title: string; coverUrl: string | null; pageCount: number; tags: string[] };
export type GalleryDetail = { id: number; title: string; pageUrls: string[]; coverUrl?: string | null; tags?: string[] };
export type ReadingRecord = { id: number; title: string; coverUrl: string | null; page: number; total: number; updatedAt: number };
type CatalogPage = { items: CatalogItem[]; page: number; totalPages: number | null; hasNext: boolean };
type Mode = 'latest' | 'popular' | 'search' | 'categories' | 'favorites' | 'history';
type Sort = 'date' | 'popular' | 'popular-today' | 'popular-week' | 'popular-month';
type Props = {
  adultConfirmed: boolean;
  showCovers: boolean;
  onAdultChange: (confirmed: boolean) => void;
  onCoversChange: (show: boolean) => void;
  favorites: CatalogItem[];
  onToggleFavorite: (item: CatalogItem) => void;
  history: ReadingRecord[];
  onClearHistory: () => void;
  onReadGallery: (gallery: GalleryDetail) => void;
  onRepairHistoryCover: (id: number, coverUrl: string) => void;
  blockedTags: string[];
  onOpenComments: (id:number)=>void;
};
const sorting: { value: Sort; label: string }[] = [
  { value: 'date', label: '最新' },
  { value: 'popular', label: '全部熱門' },
  { value: 'popular-today', label: '今日熱門' },
  { value: 'popular-week', label: '本週熱門' },
  { value: 'popular-month', label: '本月熱門' },
];
const infoForRecord = (r: ReadingRecord): CatalogItem => ({ id: r.id, title: r.title, coverUrl: r.coverUrl, pageCount: r.total, tags: [] });
// A gallery number is an exact ID, not a full-text search term. Only accept
// plain numeric IDs or links on the known nhentai.net /g/ path.
function directNhGalleryId(query: string): number | null {
  const trimmed = query.trim();
  const match = /^(?:#)?([0-9]{1,12})$/.exec(trimmed)
    ?? /^(?:https:\/\/)?(?:www\.)?nhentai\.net\/g\/([0-9]{1,12})\/?(?:[?#].*)?$/.exec(trimmed);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

type CategoryKind = 'language' | 'category' | 'artist' | 'group' | 'character' | 'parody' | 'tag';
type CategoryFilter = { kind: CategoryKind; value: string };
type DirectoryTag = { id: number | null; name: string; count: number | null; type: string };
type TagDirectoryPage = { items: DirectoryTag[]; page: number; totalPages: number | null; hasNext: boolean };
const categoryKinds: { kind: CategoryKind; label: string; hint: string }[] = [
  { kind: 'language', label: '語言', hint: '例如 japanese / english / chinese' },
  { kind: 'category', label: '類型', hint: '例如 manga / doujinshi' },
  { kind: 'tag', label: '標籤', hint: '輸入標籤英文名稱' },
  { kind: 'artist', label: '作者', hint: '輸入作者名稱' },
  { kind: 'group', label: '社團', hint: '輸入社團名稱' },
  { kind: 'character', label: '角色', hint: '輸入角色名稱' },
  { kind: 'parody', label: '原作', hint: '輸入原作名稱' },
];
const categoryPresets: { label: string; kind: CategoryKind; value: string }[] = [
  { label: '日文', kind: 'language', value: 'japanese' },
  { label: '英文', kind: 'language', value: 'english' },
  { label: '中文', kind: 'language', value: 'chinese' },
  { label: '漫畫 Manga', kind: 'category', value: 'manga' },
  { label: '同人誌 Doujinshi', kind: 'category', value: 'doujinshi' },
];
function categoryTerm(filter: CategoryFilter): string {
  // Quoted value is interpreted by the public search API. Never interpolate untrusted URL paths.
  const clean = filter.value.replace(/["\\]/g, '').trim().replace(/\s+/g, ' ');
  return `${filter.kind}:"${clean}"`;
}


// nHentai cover recovery V2: use bounded candidate URLs based on verified
// gallery media IDs. Never query new APIs or accept arbitrary image domains.
const nhCoverStoreKey = 'mangahub-nh-explore-covers-v067';
const nhCoverStoreLimit = 250;
const nhCoverAttemptLimit = 12;
const nhThumbHosts = ['t.nhentai.net', 't2.nhentai.net', 't1.nhentai.net', 't3.nhentai.net'];
const nhCoverPath = /^\/galleries\/(\d+)\/(cover|thumb)\.(jpg|png|webp|avif)$/;

function nhCoverParts(value: string): { url: string; mediaId: string; filename: string; host: string } | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || !/^t(?:[1-9])?\.nhentai\.net$/.test(parsed.hostname)
      || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    const match = parsed.pathname.match(nhCoverPath);
    if (!match) return null;
    return { url: parsed.href, mediaId: match[1], filename: `${match[2]}.${match[3]}`, host: parsed.hostname };
  } catch { return null; }
}
function validNhCover(value: string): boolean { return nhCoverParts(value) !== null; }
function mediaIdFromGallery(gallery: GalleryDetail): string | null {
  // A genuine API page URL identifies the gallery's *media ID*, which is not
  // necessarily equal to its numeric work/gallery ID.
  for (const raw of gallery.pageUrls) {
    try {
      const u = new URL(raw);
      const match = u.pathname.match(/^\/galleries\/(\d+)\/\d+\.(?:jpg|png|webp|gif|avif)$/);
      if (u.protocol === 'https:' && u.hostname === 'i.nhentai.net' && match) return match[1];
    } catch { /* ignore invalid metadata */ }
  }
  return null;
}
function nhCoverCandidates(urls: Array<string | null | undefined>, mediaId: string | null = null, limit = 7): string[] {
  const results: string[] = [];
  const add = (url: string) => {
    if (validNhCover(url) && !results.includes(url) && results.length < limit) results.push(url);
  };
  const sources = urls.map(v => v ? nhCoverParts(v) : null).filter((v): v is NonNullable<typeof v> => !!v);
  // Trust URLs returned by source metadata first, then bounded variations of
  // the same verified media ID. Do not invent a media ID from the work ID.
  sources.forEach(v => add(v.url));
  const baseId = sources[0]?.mediaId ?? (mediaId && /^\d+$/.test(mediaId) ? mediaId : null);
  if (!baseId) return results;
  const original = sources[0];
  const ext = original?.filename.split('.').pop() || 'jpg';
  const primaryHost = original?.host ?? 't.nhentai.net';
  const initialName = original?.filename ?? `cover.${ext}`;
  const pairedName = initialName.startsWith('cover.') ? `thumb.${ext}` : `cover.${ext}`;
  // Nearby variants are common in the public gallery metadata conventions.
  add(`https://${primaryHost}/galleries/${baseId}/${pairedName}`);
  for (const host of nhThumbHosts) add(`https://${host}/galleries/${baseId}/${initialName}`);
  for (const host of nhThumbHosts) add(`https://${host}/galleries/${baseId}/${pairedName}`);
  for (const alternateExt of ['webp', 'jpg', 'png']) {
    if (alternateExt === ext) continue;
    add(`https://${primaryHost}/galleries/${baseId}/cover.${alternateExt}`);
    add(`https://${primaryHost}/galleries/${baseId}/thumb.${alternateExt}`);
  }
  return results;
}
function readNhCoverIndex(): Record<string, string> {
  try {
    const source: unknown = JSON.parse(localStorage.getItem(nhCoverStoreKey) ?? '{}');
    if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
    return Object.fromEntries(Object.entries(source).filter(([id, url]) =>
      /^\d+$/.test(id) && typeof url === 'string' && validNhCover(url)));
  } catch { return {}; }
}
const nhCoverIndex = readNhCoverIndex();
function rememberNhCover(id: number, url: string) {
  if (!Number.isSafeInteger(id) || id < 1 || !validNhCover(url)) return;
  delete nhCoverIndex[id];
  nhCoverIndex[id] = url;
  const keys = Object.keys(nhCoverIndex);
  for (const key of keys.slice(0, Math.max(0, keys.length - nhCoverStoreLimit))) delete nhCoverIndex[key];
  try { localStorage.setItem(nhCoverStoreKey, JSON.stringify(nhCoverIndex)); } catch { /* optional */ }
}
function forgetNhCover(id: number, url: string) {
  if (nhCoverIndex[id] !== url) return;
  delete nhCoverIndex[id];
  try { localStorage.setItem(nhCoverStoreKey, JSON.stringify(nhCoverIndex)); } catch { /* optional */ }
}
const nhCoverTasks: Array<() => void> = [];
let activeNhCoverTasks = 0;
function pumpNhCoverTasks() {
  while (activeNhCoverTasks < 2 && nhCoverTasks.length) {
    const run = nhCoverTasks.shift();
    if (run) { activeNhCoverTasks++; run(); }
  }
}
function queueNhCoverTask<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    nhCoverTasks.push(() => {
      void job().then(resolve, reject).finally(() => { activeNhCoverTasks--; pumpNhCoverTasks(); });
    });
    pumpNhCoverTasks();
  });
}
const nhCoverPending = new Map<number, Promise<GalleryDetail>>();
function lookupNhCoverGallery(id: number): Promise<GalleryDetail> {
  const inFlight = nhCoverPending.get(id);
  if (inFlight) return inFlight;
  const promise = queueNhCoverTask(() => invoke<GalleryDetail>('fetch_nh_gallery', { input: String(id) }))
    .finally(() => { nhCoverPending.delete(id); });
  nhCoverPending.set(id, promise);
  return promise;
}
function NhCatalogCover({ item, enabled, onRecovered, confirmedCover }: {
  item: CatalogItem;
  enabled: boolean;
  onRecovered: (id: number, url: string) => void;
  confirmedCover?: { url: string; revision: number };
}) {
  const [candidates, setCandidates] = useState<string[]>(() =>
    nhCoverCandidates([confirmedCover?.url, nhCoverIndex[item.id], item.coverUrl]));
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(false);
  const container = useRef<HTMLDivElement | null>(null);
  const requestedDetail = useRef(false);
  // Keep the IntersectionObserver visibility state when the cover URL changes.
  // Once visible, the observer disconnects. Resetting visibility on URL updates
  // would permanently strand the card on its placeholder.
  useEffect(() => {
    requestedDetail.current = false;
    setVisible(false);
  }, [item.id]);
  useEffect(() => {
    // Retry candidates after the modal confirms a working image, even if the
    // URL is the same as one previously attempted by this card.
    setCandidates(nhCoverCandidates([confirmedCover?.url, nhCoverIndex[item.id], item.coverUrl]));
    setIndex(0);
  }, [item.id, item.coverUrl, confirmedCover?.url, confirmedCover?.revision]);
  useEffect(() => {
    if (!enabled) return;
    const element = container.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '250px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, item.id]);
  useEffect(() => {
    if (!enabled || !visible || index < candidates.length || requestedDetail.current) return;
    requestedDetail.current = true;
    let cancelled = false;
    void lookupNhCoverGallery(item.id).then(gallery => {
      if (cancelled) return;
      const fromDetail = nhCoverCandidates([gallery.coverUrl], mediaIdFromGallery(gallery), nhCoverAttemptLimit);
      // Never revisit candidates already rejected by the image element.
      setCandidates(previous => [...previous, ...fromDetail.filter(url => !previous.includes(url))]
        .slice(0, nhCoverAttemptLimit));
    }).catch(() => { /* API 403/429: retain the placeholder, no repeated requests */ });
    return () => { cancelled = true; };
  }, [enabled, visible, item.id, candidates, index]);
  const display = enabled && visible ? candidates[index] ?? null : null;
  return <div ref={container} className="catalogCover">
    <BookOpen size={32}/>
    {display && <img key={`${display}|${confirmedCover?.revision ?? 0}`} src={display} alt="" loading="lazy" referrerPolicy="no-referrer"
      onLoad={() => { rememberNhCover(item.id, display); onRecovered(item.id, display); }}
      onError={() => { forgetNhCover(item.id, display); setIndex(current => current + 1); }}/>} 
  </div>;
}

export default function NhCatalog(props: Props) {
  const { adultConfirmed, showCovers, onAdultChange, onCoversChange, favorites, onToggleFavorite, history, onClearHistory, onReadGallery, onRepairHistoryCover, blockedTags, onOpenComments } = props;
  const [mode, setMode] = useState<Mode>('latest');
  const [searchText, setSearchText] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [sort, setSort] = useState<Sort>('date');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<CatalogPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<GalleryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [selection, setSelection] = useState<CatalogItem | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [coverOverrides, setCoverOverrides] = useState<Record<number, string>>({});
  // Only an actual image onLoad can confirm that the detail URL works in WebView.
  // URL metadata alone is not proof; cards can otherwise exhaust their fallback
  // candidates and stay on the placeholder even while the modal image displays.
  const [confirmedDetailCovers, setConfirmedDetailCovers] = useState<Record<number, { url: string; revision: number }>>({});
  const [related, setRelated] = useState<CatalogItem[]>([]);
  const [relatedError, setRelatedError] = useState('');
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [randomLoading, setRandomLoading] = useState(false);
  const [jumpPage, setJumpPage] = useState('');
  const [searchKind, setSearchKind] = useState('');
  const [searchValue, setSearchValue] = useState('');
  const [categoryFilters, setCategoryFilters] = useState<CategoryFilter[]>([]);
  const [categoryKind, setCategoryKind] = useState<CategoryKind>('language');
  const [categoryValue, setCategoryValue] = useState('');
  const [directoryKind, setDirectoryKind] = useState<CategoryKind>('tag');
  const [directoryPage, setDirectoryPage] = useState(1);
  const [directoryData, setDirectoryData] = useState<TagDirectoryPage | null>(null);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState('');
  const [directoryFilter, setDirectoryFilter] = useState('');
  const [directoryRefresh, setDirectoryRefresh] = useState(0);
  const categoryQuery = categoryFilters.map(categoryTerm).join(' ');
  const categoryHasQuery = categoryFilters.length > 0;
  // API-backed directory. Fetch only the selected taxonomy type and one page.
  useEffect(() => {
    if (!adultConfirmed || mode !== 'categories') return;
    let cancelled = false;
    setDirectoryLoading(true); setDirectoryError(''); setDirectoryData(null);
    void invoke<TagDirectoryPage>('list_nh_taxonomy', { kind: directoryKind, page: directoryPage })
      .then(data => { if (!cancelled) setDirectoryData(data); })
      .catch(err => { if (!cancelled) setDirectoryError(String(err)); })
      .finally(() => { if (!cancelled) setDirectoryLoading(false); });
    return () => { cancelled = true; };
  }, [adultConfirmed, mode, directoryKind, directoryPage, directoryRefresh]);
  const visibleDirectoryTags = (directoryData?.items ?? []).filter(tag =>
    tag.name.toLowerCase().includes(directoryFilter.trim().toLowerCase()));
  function toggleCategory(kind: CategoryKind, value: string) {
    const clean = value.replace(/["\\]/g, '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!clean) return;
    setCategoryFilters(prev => prev.some(f => f.kind === kind && f.value.toLowerCase() === clean.toLowerCase())
      ? prev.filter(f => !(f.kind === kind && f.value.toLowerCase() === clean.toLowerCase()))
      : [...prev, { kind, value: clean }].slice(0, 6));
    setPage(1);
    setDetail(null);
  }


  // Search is useful before a keyword is entered: default to the newest public
  // catalog, or today's popular public catalog, without making an invalid
  // /api/v2/search request with an empty query.
  const searchHasQuery = submitted.trim().length > 0;
  const directId = mode === 'search' ? directNhGalleryId(submitted) : null;
  const browseMode: 'latest' | 'popular' | 'search' = mode === 'categories' ? 'search' : mode === 'search' && !searchHasQuery
    ? (sort === 'popular-today' ? 'popular' : 'latest')
    : mode === 'popular' ? 'popular' : mode === 'search' ? 'search' : 'latest';

  useEffect(() => {
    if (!adultConfirmed || mode === 'favorites' || mode === 'history' || (mode === 'categories' && !categoryHasQuery)) {
      if (mode === 'categories' && !categoryHasQuery) { setResult(null); setError(''); setLoading(false); }
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    setResult(null);
    // Fetch an exact Gallery ID directly: the keyword search endpoint does not
    // promise to index gallery numbers, even when a work is on the home page.
    if (directId !== null) {
      void invoke<GalleryDetail>('fetch_nh_gallery', { input: String(directId) })
        .then(gallery => {
          if (cancelled) return;
          setResult({
            items: [{ id: gallery.id, title: gallery.title,
              coverUrl: gallery.coverUrl ?? null,
              pageCount: gallery.pageUrls.length, tags: gallery.tags ?? [] }],
            page: 1, totalPages: 1, hasNext: false,
          });
        })
        .catch(err => { if (!cancelled) setError(`Gallery #${directId} 無法取得：${String(err)}`); })
        .finally(() => { if (!cancelled) setLoading(false); });
      return () => { cancelled = true; };
    }
    void invoke<CatalogPage>('browse_nh_catalog', { mode: browseMode, query: mode === 'categories' ? categoryQuery : submitted, sort, page })
      .then(value => { if (!cancelled) setResult(value); })
      .catch(err => { if (!cancelled) setError(String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [adultConfirmed, mode, browseMode, submitted, sort, page, refresh, categoryQuery, categoryHasQuery, directId]);

  const changeMode = (next: Mode) => {
    setMode(next);
    setPage(1);
    setDetail(null);
    setError('');
    if (next === 'search' && !submitted.trim()) setSort('date');
  };
  const openDetail = useCallback(async (item: CatalogItem) => {
    setSelection(item); setDetail(null); setDetailError(''); setDetailLoading(true); setRelated([]); setRelatedError('');
    try {
      const data = await invoke<GalleryDetail>('fetch_nh_gallery', { input: String(item.id) });
      setDetail(data);
      if (data.coverUrl) {
        setCoverOverrides(prev => ({ ...prev, [data.id]: data.coverUrl! }));
        onRepairHistoryCover(data.id, data.coverUrl);
      }
    } catch (err) { setDetailError(String(err)); }
    finally { setDetailLoading(false); }
    setRelatedLoading(true);
    void invoke<CatalogPage>('related_nh_galleries', { id: item.id })
      .then(data => setRelated(data.items.filter(g => g.id !== item.id).slice(0, 12)))
      .catch(err => setRelatedError(String(err)))
      .finally(() => setRelatedLoading(false));
  }, [onRepairHistoryCover]);
  async function openRandom() {
    setRandomLoading(true);
    try {
      const id = await invoke<number>('random_nh_gallery');
      await openDetail({ id, title: `#${id}`, coverUrl: null, pageCount: 0, tags: [] });
    } catch (err) { setError(String(err)); }
    finally { setRandomLoading(false); }
  }
  function submitAdvancedSearch() {
    const value = searchValue.trim();
    const filter = value && searchKind ? `${searchKind}:${value.includes(' ') ? `"${value.replace(/"/g, '')}"` : value}` : '';
    const query = [searchText.trim(), filter].filter(Boolean).join(' ').trim();
    if (!query) return;
    setMode('search'); setPage(1); setSubmitted(query); setSearchText(query);
  }
  function searchTag(tag: string) {
    const query = `tag:"${tag.replace(/"/g,'')}"`;
    setSearchText(query); setSubmitted(query); setMode('search'); setPage(1); setSelection(null);
  }
  const recordRecoveredCover = useCallback((id: number, url: string) => {
    setCoverOverrides(prev => prev[id] === url ? prev : { ...prev, [id]: url });
    onRepairHistoryCover(id, url);
  }, [onRepairHistoryCover]);
  const confirmDetailCover = useCallback((id: number, url: string) => {
    if (!validNhCover(url)) return;
    rememberNhCover(id, url);
    // Even if the URL is identical, force a fresh card image element after the
    // modal has demonstrated it can load. Avoid unbounded state for other IDs.
    setConfirmedDetailCovers(prev => ({
      ...prev,
      [id]: { url, revision: (prev[id]?.revision ?? 0) + 1 },
    }));
    recordRecoveredCover(id, url);
  }, [recordRecoveredCover]);
  const visibleItems = (mode === 'favorites' ? favorites : mode === 'history' ? history.map(infoForRecord) : (result?.items ?? [])).map(item => coverOverrides[item.id] ? { ...item, coverUrl: coverOverrides[item.id] } : item);
  const excluded = blockedTags.map(x=>x.toLowerCase().trim()).filter(Boolean);
  const filteredItems = visibleItems.filter(item=>!item.tags.some(tag=>excluded.some(b=>tag.toLowerCase()===b)));
  const selected = selection ? favorites.some(f => f.id === selection.id) : false;

  if (!adultConfirmed) return <section className="content">
    <div className="pill">CONTENT SETTINGS</div><h1>內容<span>顯示設定</span></h1>
    <div className="notice"><Shield size={24}/><div><b>成人內容預設關閉</b><p>此來源可能包含成人題材。只有年滿 18 歲且符合所在地法律與網站規定的使用者才能自行啟用。MangaHub 不會預先載入封面或目錄。</p></div></div>
    <label className="cap-consent"><input type="checkbox" checked={adultConfirmed} onChange={e => onAdultChange(e.target.checked)}/> 我已年滿 18 歲，並同意自行遵守網站規定</label>
    <p className="detailNote">此設定保存在目前裝置。不會自動下載作品、圖片或登入帳號。</p>
  </section>;

  return <section className="content catalogPage">
    <div className="pill">SOURCE · NHENTAI · DISCOVER</div>
    <h1>nHentai <span>探索漫畫</span></h1>
    <p className="lead">瀏覽最新、熱門、搜尋與本機書架。封面預設隱藏，只有你允許時才顯示。</p>
    <div className="catalogTabs">
      {([['latest','最新'],['popular','熱門'],['search','搜尋'],['categories','分類'],['favorites','我的收藏'],['history','最近閱讀']] as [Mode,string][]).map(([value,label]) => <button key={value} className={mode === value ? 'on' : ''} onClick={() => changeMode(value)}>{label}</button>)}
    </div>
    <div className="catalogControls">
      <button className="secondaryButton" onClick={() => onCoversChange(!showCovers)}>{showCovers ? <Eye size={17}/> : <EyeOff size={17}/>} {showCovers ? '隱藏封面' : '顯示成人封面'}</button>
      <button className="secondaryButton" onClick={() => onAdultChange(false)}><Shield size={17}/> 關閉成人目錄</button>
      {mode === 'history' && history.length > 0 && <button className="secondaryButton" onClick={() => { if (window.confirm('確定清除這台裝置的閱讀歷史？')) onClearHistory(); }}><Trash2 size={17}/> 清除歷史</button>}
      <button className="secondaryButton" disabled={randomLoading} onClick={() => void openRandom()}><Shuffle size={17}/> {randomLoading ? '選取中…' : '隨機作品'}</button>
      {(mode === 'latest' || mode === 'popular' || mode === 'search') && <button className="secondaryButton" disabled={loading} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={17}/> 重新整理</button>}
    </div>
    {mode === 'search' && <form className="urlbox" onSubmit={e => { e.preventDefault(); setPage(1); setSubmitted(searchText.trim()); }}>
      <Search size={18}/><input aria-label="搜尋標題或標籤" placeholder="搜尋 Gallery ID、作品名稱、作者或標籤" value={searchText} onChange={e => setSearchText(e.target.value)}/>
      <button disabled={loading}>{searchText.trim() ? '搜尋' : '顯示最新'}</button>
    </form>}
    {mode === 'search' && directId !== null && <p className="detailNote">以 Gallery ID #{directId} 精確查詢（不是關鍵字搜尋）。</p>}
    {mode === 'search' && <div className="catalogQueryTools">
      <label>進階條件 <select value={searchKind} onChange={e => setSearchKind(e.target.value)}>
        <option value="">不使用</option><option value="artist">作者</option><option value="language">語言</option><option value="tag">標籤</option><option value="character">角色</option><option value="parody">作品來源</option><option value="group">社團</option>
      </select></label>
      <input aria-label="進階搜尋值" placeholder="作者、語言或標籤" value={searchValue} onChange={e => setSearchValue(e.target.value)}/>
      <button className="secondaryButton" onClick={submitAdvancedSearch}>套用條件</button>
    </div>}
    {mode === 'search' && <div className="catalogSort"><label>排序 <select value={sort} onChange={e => { setSort(e.target.value as Sort); setPage(1); }}>{sorting.map(option => <option key={option.value} value={option.value} disabled={!searchHasQuery && option.value !== 'date' && option.value !== 'popular-today'}>{option.label}{!searchHasQuery && option.value !== 'date' && option.value !== 'popular-today' ? '（需關鍵字）' : ''}</option>)}</select></label>
      {!searchHasQuery && <p className="detailNote">尚未輸入關鍵字：可直接瀏覽「最新」與「今日熱門」。其他熱門排序需要先搜尋作品。</p>}
    </div>}
    {mode === 'categories' && <div className="categoryBrowser">
      <div className="notice"><BookOpen size={19}/><div><b>依分類探索作品 · v0.5.7</b><p>可選多個條件組合查詢。例如「日文 + 漫畫」，或「作者 + 語言」。分類條件透過既有的官方搜尋 API 查詢，並非離線建立的完整標籤目錄。</p></div></div>
      <div className="categoryPresets">
        <strong>快速分類</strong>
        <div className="categoryPresetButtons">{categoryPresets.map(x => {
          const active = categoryFilters.some(f => f.kind === x.kind && f.value === x.value);
          return <button type="button" key={`${x.kind}-${x.value}`} className={active ? 'on' : ''} aria-pressed={active} onClick={() => toggleCategory(x.kind, x.value)}>{x.label}</button>;
        })}</div>
      </div>
      <form className="categoryCustom" onSubmit={e => { e.preventDefault(); toggleCategory(categoryKind, categoryValue); setCategoryValue(''); }}>
        <label>分類欄位 <select value={categoryKind} onChange={e => setCategoryKind(e.target.value as CategoryKind)}>{categoryKinds.map(c => <option key={c.kind} value={c.kind}>{c.label}</option>)}</select></label>
        <input aria-label="分類名稱" value={categoryValue} maxLength={80} onChange={e => setCategoryValue(e.target.value)} placeholder={categoryKinds.find(c => c.kind === categoryKind)?.hint ?? '輸入分類'} />
        <button type="submit" disabled={!categoryValue.trim() || categoryFilters.length >= 6}>加入分類</button>
      </form>
      {categoryFilters.length > 0 && <div className="categoryActiveFilters" aria-label="已選分類條件">
        {categoryFilters.map((filter, i) => <button type="button" key={`${filter.kind}:${filter.value}:${i}`} onClick={() => toggleCategory(filter.kind, filter.value)} title="移除此條件">{categoryKinds.find(k => k.kind === filter.kind)?.label}：{filter.value} ×</button>)}
        <button type="button" onClick={() => { setCategoryFilters([]); setPage(1); }}>清除全部</button>
      </div>}
      <div className="taxonomyDirectory">
        <div className="taxonomyHeader"><div><strong>完整分類索引</strong><p>從來源 API 分頁取得分類名稱，點選後直接加入條件。每次只載入一頁，避免密集請求。</p></div><button type="button" className="secondaryButton" disabled={directoryLoading} onClick={() => setDirectoryRefresh(n => n + 1)}><RefreshCw size={15}/> 重新載入</button></div>
        <div className="taxonomyKinds" role="tablist" aria-label="分類類別">
          {categoryKinds.map(c => <button type="button" key={c.kind} role="tab" aria-selected={directoryKind === c.kind} className={directoryKind === c.kind ? 'on' : ''} onClick={() => { setDirectoryKind(c.kind); setDirectoryPage(1); setDirectoryFilter(''); }}>{c.label}</button>)}
        </div>
        <input className="taxonomyFilter" value={directoryFilter} onChange={e=>setDirectoryFilter(e.target.value)} placeholder="篩選目前載入的分類名稱" aria-label="篩選目前頁面分類"/>
        {directoryLoading && <p className="catalogStatus"><LoaderCircle className="spin" size={17}/> 正在載入分類…</p>}
        {directoryError && <div className="error">分類目錄暫時無法取得：{directoryError}</div>}
        {!directoryLoading && !directoryError && <div className="taxonomyTags">
          {visibleDirectoryTags.map((tag,i) => <button type="button" key={`${tag.id ?? i}-${tag.name}`} onClick={() => toggleCategory(directoryKind, tag.name)} className={categoryFilters.some(f => f.kind === directoryKind && f.value.toLowerCase() === tag.name.toLowerCase()) ? 'on' : ''} title="加入或移除此分類條件">{tag.name}{tag.count !== null && <small>{tag.count.toLocaleString()}</small>}</button>)}
          {!visibleDirectoryTags.length && <p className="detailNote">目前頁面沒有符合的分類；可清除篩選或翻頁。</p>}
        </div>}
        <div className="taxonomyPager"><button type="button" disabled={directoryPage===1 || directoryLoading} onClick={()=>setDirectoryPage(n=>n-1)}>上一頁</button><span>第 {directoryPage} 頁{directoryData?.totalPages ? ` / ${directoryData.totalPages} 頁` : ''}</span><button type="button" disabled={directoryLoading || !directoryData?.hasNext} onClick={()=>setDirectoryPage(n=>n+1)}>下一頁</button></div>
      </div>
      <div className="catalogSort"><label>分類排序 <select value={sort} onChange={e => { setSort(e.target.value as Sort); setPage(1); }}>{sorting.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></div>
      {!categoryHasQuery && <div className="categoryEmpty">請先選擇上面的分類，或輸入作者、社團、角色、原作與標籤。</div>}
    </div>}
    {mode === 'popular' && <div className="notice"><Star size={18}/><div><b>今日熱門</b><p>使用來源 API 的熱門作品端點。若要搜尋「全部熱門／本週熱門」，請到搜尋頁選擇對應排序。</p></div></div>}
    {loading && <div className="catalogStatus"><LoaderCircle className="spin" size={24}/> 正在讀取作品資訊…</div>}
    {error && <div className="error"><strong>無法取得目錄</strong><p>{error}</p><small>遇到 403／429 不會自動重試。請遵守來源站的請求限制。</small></div>}
    {!loading && !error && (mode !== 'categories' || categoryHasQuery) && visibleItems.length === 0 && <div className="empty"><BookOpen size={34}/><h2>目前沒有作品</h2><p>{mode === 'favorites' ? '點選漫畫詳情中的收藏按鈕即可加入。' : mode === 'history' ? '開始閱讀後，作品會出現在這裡。' : '可嘗試其他搜尋關鍵字或稍後重新整理。'}</p></div>}
    {blockedTags.length>0 && <p className="catalogBlockedNotice">已啟用 {blockedTags.length} 個黑名單標籤（僅篩選 API 已提供標籤的作品）</p>}
    <div className="catalogGrid">{filteredItems.map(item => <article key={item.id} className="catalogCard">
      <button className="catalogCardMain" onClick={() => void openDetail(item)} aria-label={`查看 ${item.title}`}>
        <NhCatalogCover item={item} enabled={showCovers} onRecovered={recordRecoveredCover}
          confirmedCover={confirmedDetailCovers[item.id]}/>
        <div className="catalogCardText"><strong title={item.title}>{item.title}</strong><small>#{item.id} · {item.pageCount || '—'} 頁</small>{mode === 'history' && <small><Clock3 size={12}/> 上次第 {history.find(r => r.id === item.id)?.page ?? 1} 頁</small>}{mode === 'history' && !item.coverUrl && <small>封面未儲存，點此更新資料</small>}</div>
      </button>
      <button className="catalogHeart" aria-label={favorites.some(f => f.id === item.id) ? '取消收藏' : '收藏'} onClick={() => onToggleFavorite(item)}><Heart size={18} fill={favorites.some(f => f.id === item.id) ? 'currentColor' : 'none'}/></button>
    </article>)}</div>
    {(mode === 'latest' || mode === 'categories' || (mode === 'search' && browseMode !== 'popular' && directId === null)) && result && <div className="catalogPager">
      <button disabled={page <= 1 || loading} onClick={() => setPage(n => Math.max(1, n - 1))}><ChevronLeft size={18}/> 上一頁</button>
      <span>第 {page} 頁{result.totalPages ? ` / ${result.totalPages} 頁` : ''}</span>
      <form className="catalogPageJump" onSubmit={e => { e.preventDefault(); const n=Number(jumpPage); if(Number.isInteger(n) && n>=1 && n<=Math.min(result.totalPages ?? 1000,1000)) setPage(n); }}>
        <input aria-label="指定頁碼" type="number" min={1} max={Math.min(result.totalPages ?? 1000,1000)} value={jumpPage} onChange={e => setJumpPage(e.target.value)} placeholder="頁碼"/>
        <button disabled={!jumpPage.trim() || loading} type="submit">跳頁</button>
      </form>
      <button disabled={!result.hasNext || loading} onClick={() => setPage(n => n + 1)}>下一頁 <ChevronRight size={18}/></button>
    </div>}
    {selection && <div className="catalogModalShade" role="presentation" onClick={() => setSelection(null)}>
      <section className="catalogModal" role="dialog" aria-modal="true" aria-label="漫畫詳情" onClick={e => e.stopPropagation()}>
        <button className="catalogClose" onClick={() => setSelection(null)} aria-label="關閉">×</button>
        <div className="pill muted">GALLERY · {selection.id}</div><h2>{detail?.title || selection.title}</h2>
        <div className="catalogDetailRow"><div className="catalogDetailCover">{showCovers && (detail?.coverUrl || selection.coverUrl) ? <img src={(detail?.coverUrl || selection.coverUrl)!} alt="作品封面" referrerPolicy="no-referrer"
          onLoad={e => { const url = e.currentTarget.currentSrc || e.currentTarget.src;
            confirmDetailCover(selection.id, url); }}/> : <BookOpen size={44}/>}</div>
          <div className="catalogDetailInfo"><p>頁數：{detail?.pageUrls.length ?? selection.pageCount ?? '—'}</p><p>作品 ID：{selection.id}</p>
            <div className="catalogTags">{(detail?.tags?.length ? detail.tags : selection.tags).map(tag => <button key={tag} title="搜尋此標籤" onClick={() => searchTag(tag)}>{tag}</button>)}</div>
            <button className="secondaryButton" onClick={() => onToggleFavorite(selection)}><Bookmark size={17}/> {selected ? '取消收藏' : '加入收藏'}</button>
            <button className="secondaryButton" onClick={()=>{onOpenComments(selection.id);setSelection(null);}}>查看漫畫留言</button>
            <button className="primary" disabled={!detail || detailLoading || detail.pageUrls.length === 0} onClick={() => { if (detail) { onReadGallery(detail); setSelection(null); } }}><BookOpen size={17}/> 在 MangaHub 閱讀</button>
          </div></div>
        {relatedLoading && <p className="catalogStatus"><Sparkles size={18}/> 正在取得相關作品…</p>}
        {relatedError && <p className="detailNote">相關作品暫不可用：{relatedError}</p>}
        {related.length > 0 && <div className="catalogRelated"><strong>相關作品</strong><div className="catalogRelatedGrid">{related.map(item => <button key={item.id} className="catalogRelatedTile" onClick={() => void openDetail(item)}>{showCovers && item.coverUrl ? <img loading="lazy" src={item.coverUrl} referrerPolicy="no-referrer" alt=""/> : <BookOpen size={25}/>}<span>{item.title}</span></button>)}</div></div>}
        {detailLoading && <p className="catalogStatus"><LoaderCircle className="spin" size={20}/> 載入作品詳情中…</p>}
        {detailError && <div className="error"><strong>作品詳情取得失敗</strong><p>{detailError}</p><button onClick={() => void openDetail(selection)}>重試</button></div>}
        <p className="detailNote">圖片僅在開啟閱讀器後載入。漫畫資料與圖片是否可取得取決於來源 API、CDN 及使用權限。</p>
      </section>
    </div>}
  </section>;
}
