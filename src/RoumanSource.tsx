import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDownAZ, ArrowUpAZ, BookOpen, Check, ChevronLeft, ChevronRight,
  Clock3, Heart, LoaderCircle, Play, RefreshCw, Search, X, Tag, History,
} from 'lucide-react';

export type RoumanChapter = {
  bookId: string; bookTitle: string; chapterId: string; chapterTitle: string;
  chapterIndex: number; chapterCount: number; pageUrls: string[]; url: string; visitedAt?: number;
};
type Card = { id: string; title: string; url: string; coverUrl: string | null; section: string; tags?: string[] };
type Catalog = { mode: string; page: number; books: Card[]; hasNext: boolean };
type ChapterLink = { index: number; name: string; url: string };
type BookDetail = { id: string; title: string; coverUrl: string | null; description: string; chapters: ChapterLink[]; tags?: string[] };
type Mode = 'home' | 'new' | 'all' | 'ongoing' | 'completed' | 'search';
type Order = 'site' | 'az' | 'za';
type NhReading = { id: number; title: string; page: number; total: number; updatedAt: number };
type PageProgress = Record<string, { page: number; total: number; updatedAt: number }>;
type Props = { onRead: (chapter: RoumanChapter) => void; active: boolean; nhHistory: NhReading[]; onOpenNh: (id: number) => void; pageProgress: PageProgress };
const starter = 'https://rouman5.com/books/cmegn4syy019ved077i2841wl/0';
const recentKey = 'mangahub-rouman-recent-v058';
const favKey = 'mangahub-rouman-favorites-v059';
const preferenceKey = 'mangahub-rouman-ui-v060';
function saved<T>(key: string, fallback: T): T {
  try { const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null'); return value === null ? fallback : value as T; }
  catch { return fallback; }
}
function chapterUrl(id: string, index: number) { return `https://rouman5.com/books/${id}/${index}`; }
function chapterNumber(index: number) { return `第 ${index + 1} 話`; }
function progressOf(c: RoumanChapter, records: PageProgress) { return records[`${c.bookId}:${c.chapterId || c.chapterIndex}`]; }
function pageText(c: RoumanChapter, records: PageProgress) { const p = progressOf(c, records); return p ? `${c.chapterTitle} · 第 ${p.page} / ${p.total} 頁` : c.chapterTitle; }
function displayTitle(title: string) { return title.trim() || '未命名作品'; }

// Keep catalog cover fallbacks separate from favorites and reading progress.
const coverStoreKey = 'mangahub-rouman-catalog-cover-v067';
const coverStoreLimit = 250;
type CoverIndex = Record<string, string>;
function readCoverIndex(): CoverIndex {
  const value = saved<unknown>(coverStoreKey, {});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const index: CoverIndex = {};
  for (const [id, url] of Object.entries(value)) {
    if (/^[a-zA-Z0-9-]{8,80}$/.test(id) && typeof url === 'string' && isHttpsCover(url)) index[id] = url;
  }
  return index;
}
function isHttpsCover(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; }
  catch { return false; }
}
const coverIndex = readCoverIndex();
function rememberCover(id: string, url: string): void {
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id) || !isHttpsCover(url)) return;
  delete coverIndex[id];
  coverIndex[id] = url;
  const all = Object.entries(coverIndex);
  if (all.length > coverStoreLimit) {
    for (const [oldId] of all.slice(0, all.length - coverStoreLimit)) delete coverIndex[oldId];
  }
  try { localStorage.setItem(coverStoreKey, JSON.stringify(coverIndex)); } catch { /* storage may be full or unavailable */ }
}
// Limit metadata lookups when several missing covers become visible together.
const coverTasks: Array<() => void> = [];
let activeCoverTasks = 0;
function pumpCoverTasks(): void {
  while (activeCoverTasks < 2 && coverTasks.length) {
    const task = coverTasks.shift();
    if (task) { activeCoverTasks++; task(); }
  }
}
function enqueueCoverTask<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    coverTasks.push(() => { void job().then(resolve, reject).finally(() => { activeCoverTasks--; pumpCoverTasks(); }); });
    pumpCoverTasks();
  });
}
const pendingCoverLookups = new Map<string, Promise<string | null>>();
function lookupBookCover(id: string): Promise<string | null> {
  const cached = coverIndex[id];
  if (cached) return Promise.resolve(cached);
  const pending = pendingCoverLookups.get(id);
  if (pending) return pending;
  const promise = enqueueCoverTask(async () => {
    const detail = await invoke<BookDetail>('inspect_rouman_book', { bookId: id });
    const url = detail.coverUrl;
    if (url && isHttpsCover(url)) { rememberCover(id, url); return url; }
    return null;
  }).finally(() => { pendingCoverLookups.delete(id); });
  pendingCoverLookups.set(id, promise);
  return promise;
}

function CatalogCover({ card, enabled, open, disabled }: {
  card: Card; enabled: boolean; open: () => void; disabled: boolean;
}) {
  const [source, setSource] = useState<string | null>(() => coverIndex[card.id] ?? card.coverUrl);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [inView, setInView] = useState(false);
  const containerRef = useRef<HTMLButtonElement | null>(null);
  const lookupAttemptRef = useRef(false);
  useEffect(() => {
    lookupAttemptRef.current = false;
    setFailedUrl(null);
    setSource(coverIndex[card.id] ?? card.coverUrl);
  }, [card.id, card.coverUrl]);
  useEffect(() => {
    if (!enabled) return;
    const element = containerRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setInView(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setInView(true); observer.disconnect(); }
    }, { rootMargin: '250px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, card.id]);
  useEffect(() => {
    if (!enabled || !inView || lookupAttemptRef.current) return;
    if (source && failedUrl !== source) return;
    lookupAttemptRef.current = true;
    let cancelled = false;
    void lookupBookCover(card.id).then(url => {
      if (!cancelled && url && url !== failedUrl) { setSource(url); setFailedUrl(null); }
    }).catch(() => { /* fallback icon remains; do not block catalog */ });
    return () => { cancelled = true; };
  }, [enabled, inView, card.id, source, failedUrl]);
  const displaySource = enabled && source && failedUrl !== source ? source : null;
  return <button ref={containerRef} className="roumanCoverButton" disabled={disabled} onClick={open} aria-label={`查看 ${card.title}`}>
    {displaySource ? <img src={displaySource} loading="lazy" alt="" onLoad={() => rememberCover(card.id, displaySource)} onError={() => {
      // Do not cache an invalid catalog URL, and retry via the detail page once.
      if (coverIndex[card.id] === displaySource) { delete coverIndex[card.id]; try { localStorage.setItem(coverStoreKey, JSON.stringify(coverIndex)); } catch { /* ignore */ } }
      setFailedUrl(displaySource);
    }}/> : <BookOpen size={30}/>}
  </button>;
}

export default function RoumanSource({ onRead, active, nhHistory, onOpenNh, pageProgress }: Props) {
  const [mode, setMode] = useState<Mode>('home');
  const [page, setPage] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [query, setQuery] = useState('');
  const [globalTerm, setGlobalTerm] = useState('');
  const [searchedTerm, setSearchedTerm] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [order, setOrder] = useState<Order>(() => saved<Order>(preferenceKey + '-order', 'site'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState(starter);
  const [chapter, setChapter] = useState<RoumanChapter | null>(null);
  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [chapterSearch, setChapterSearch] = useState('');
  const [chaptersDescending, setChaptersDescending] = useState(() => saved<boolean>(preferenceKey + '-chapters-desc', true));
  const [favorites, setFavorites] = useState<Card[]>(() => saved<Card[]>(favKey, []));
  const [recent, setRecent] = useState<RoumanChapter[]>(() => saved<RoumanChapter[]>(recentKey, []));
  const [showFavorites, setShowFavorites] = useState(false);
  const [showCovers, setShowCovers] = useState(() => saved<boolean>('mh-v05-show-covers', false));
  const [sectionFilter, setSectionFilter] = useState('all');
  // Save the catalog position while a book is open; do not reset it on Reader return.
  const catalogScrollRef = useRef(0);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const pendingDetailFocusRef = useRef<string | null>(null);
  const pendingCatalogRestoreRef = useRef(false);

  useLayoutEffect(() => {
    if (detail && pendingDetailFocusRef.current === detail.id) {
      pendingDetailFocusRef.current = null;
      const element = detailRef.current;
      if (element) {
        // Scroll the actual document, since the catalog and detail share the same page.
        const y = window.scrollY + element.getBoundingClientRect().top - 16;
        window.scrollTo({ top: Math.max(0, y), behavior: 'instant' });
      }
    } else if (!detail && pendingCatalogRestoreRef.current) {
      pendingCatalogRestoreRef.current = false;
      window.scrollTo({ top: catalogScrollRef.current, behavior: 'instant' });
    }
  }, [detail]);

  function returnToCatalog() {
    pendingDetailFocusRef.current = null;
    pendingCatalogRestoreRef.current = true;
    setDetail(null); setChapter(null); setError('');
  }

  useEffect(() => {
    const update = (event: Event) => {
      const items = (event as CustomEvent<Card[]>).detail;
      if (Array.isArray(items)) setFavorites(items);
    };
    window.addEventListener('mangahub-rouman-favorites-updated', update);
    return () => window.removeEventListener('mangahub-rouman-favorites-updated', update);
  }, []);
  useEffect(() => { localStorage.setItem(favKey, JSON.stringify(favorites)); }, [favorites]);
  // The App owns chapter visit writes; keep this hidden/mounted source page in sync.
  // Do not re-save an old snapshot when it becomes visible again.
  useEffect(() => {
    const sync = (event:Event) => {
      const entries=(event as CustomEvent<RoumanChapter[]>).detail;
      if(Array.isArray(entries)) setRecent(entries);
    };
    window.addEventListener('mangahub-rouman-recent-updated',sync);
    return () => window.removeEventListener('mangahub-rouman-recent-updated',sync);
  },[]);
  useEffect(() => { localStorage.setItem('mh-v05-show-covers', JSON.stringify(showCovers)); }, [showCovers]);
  useEffect(() => { localStorage.setItem(preferenceKey + '-order', JSON.stringify(order)); }, [order]);
  useEffect(() => { localStorage.setItem(preferenceKey + '-chapters-desc', JSON.stringify(chaptersDescending)); }, [chaptersDescending]);

  async function runSearch(term: string, nextPage = 0) {
    const clean = term.trim();
    if (!clean) { setError('請輸入全站搜尋關鍵字'); return; }
    setBusy(true); setError(''); setDetail(null); setChapter(null); setShowFavorites(false); setShowHistory(false);
    try {
      const result = await invoke<Catalog>('search_rouman_catalog', { term: clean, page: nextPage });
      setCatalog(result); setMode('search'); setPage(nextPage); setSearchedTerm(clean); setGlobalTerm(clean); setQuery(''); setTagFilter('');
    } catch(e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function loadCatalog(target: Mode, nextPage: number) {
    setBusy(true); setError(''); setDetail(null); setChapter(null); setShowFavorites(false); setShowHistory(false); setTagFilter(''); setSectionFilter('all');
    try {
      const data = await invoke<Catalog>('browse_rouman_catalog', { mode: target, page: nextPage });
      setCatalog(data); setMode(target); setPage(nextPage);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (active && !catalog) void loadCatalog('home', 0); }, [active]);

  useEffect(() => {
    const onBook = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)) void openBook(id);
    };
    window.addEventListener('mangahub-open-rouman-book', onBook);
    return () => window.removeEventListener('mangahub-open-rouman-book', onBook);
  }, []);
  async function openBook(id: string) {
    if (!detail) catalogScrollRef.current = window.scrollY;
    pendingDetailFocusRef.current = id;
    setBusy(true); setError(''); setChapterSearch('');
    try {
      const book = await invoke<BookDetail>('inspect_rouman_book', { bookId: id });
      if (book.coverUrl) rememberCover(book.id, book.coverUrl);
      setDetail(book); setChapter(null);
      // Keep the existing catalog mounted: returning to it won't reset filters or pagination.
    } catch (e) { pendingDetailFocusRef.current = null; setError(String(e)); }
    finally { setBusy(false); }
  }
  async function inspect(url: string) {
    setBusy(true); setError('');
    try {
      const data = await invoke<RoumanChapter>('inspect_rouman_chapter', { url: url.trim() });
      setChapter(data); setInput(data.url);
      return data;
    } catch (e) { setError(String(e)); return null; }
    finally { setBusy(false); }
  }
  async function startChapter(url: string) {
    const data = await inspect(url);
    if (data) onRead(data);
  }
  function changeFavorite(card: Card) {
    setFavorites(prev => prev.some(f => f.id === card.id) ? prev.filter(f => f.id !== card.id) : [card, ...prev].slice(0, 500));
  }

  const visible = useMemo(() => {
    const list = showFavorites ? favorites : catalog?.books ?? [];
    const needle = query.toLocaleLowerCase().trim();
    const filtered = list.filter(item => item.title.toLocaleLowerCase().includes(needle) &&
      (!tagFilter || (item.tags ?? []).includes(tagFilter)) &&
      (mode !== 'home' || showFavorites || sectionFilter === 'all' || item.section === sectionFilter));
    if (order === 'site') return filtered;
    return [...filtered].sort((a, b) => (order === 'az' ? 1 : -1) * a.title.localeCompare(b.title));
  }, [showFavorites, favorites, catalog, query, mode, sectionFilter, order, tagFilter]);
  const sections = useMemo(() => [...new Set((catalog?.books ?? []).map(x => x.section))], [catalog]);
  const groupNames = mode === 'home' && !showFavorites && order === 'site' ? [...new Set(visible.map(x => x.section))] : [showFavorites ? '我的收藏' : '作品清單'];
  const activeCard: Card | null = detail ? {
    id: detail.id, title: detail.title, url: `https://rouman5.com/books/${detail.id}`,
    coverUrl: detail.coverUrl ?? catalog?.books.find(x => x.id === detail.id)?.coverUrl ?? null,
    section: '作品詳情',
  } : null;
  const activeRecent = detail ? recent.find(x => x.bookId === detail.id) : undefined;
  const chapterLinks = useMemo(() => {
    const needle = chapterSearch.trim().toLocaleLowerCase();
    if (!detail) return [];
    return detail.chapters.filter(c => c.name.toLocaleLowerCase().includes(needle) ||
      String(c.index + 1) === needle).sort((a, b) => chaptersDescending ? b.index - a.index : a.index - b.index);
  }, [detail, chapterSearch, chaptersDescending]);
  const tags = useMemo(() => [...new Set((catalog?.books ?? []).flatMap(x => x.tags ?? []))].sort((a,b) => a.localeCompare(b)), [catalog]);
  const showList = !detail && !chapter;
  const combinedHistory = useMemo(() => [
    ...recent.map((r, index) => ({ key: 'rouman:' + r.url, source: 'Rouman5', name: r.bookTitle, detail: pageText(r, pageProgress), at: r.visitedAt ?? (Date.now() - index), open: () => void startChapter(r.url) })),
    ...nhHistory.map(h => ({ key: 'nh:' + h.id, source: 'nHentai', name: h.title, detail: `${h.page}/${h.total} 頁`, at: h.updatedAt, open: () => onOpenNh(h.id) })),
  ].sort((a,b) => b.at - a.at), [recent, nhHistory, onOpenNh, pageProgress]);
  const isSaved = (id: string) => favorites.some(f => f.id === id);
  return <section className="content roumanPage roumanExplore">
    <div className="roumanHeading">
      <div><div className="pill">SOURCE · ROUMAN5 · v0.6.1 · NEW</div>
        <h1>Rouman5 <span>探索漫畫</span></h1>
        <p className="lead">依公開目錄探索作品、查看章節與接續閱讀。漫畫內容由原站提供。</p></div>
      {recent.length > 0 && showList && <button className="roumanResume" disabled={busy} onClick={() => void startChapter(recent[0].url)}>
        <Clock3 size={18}/><span><strong>接續上次閱讀</strong><small>{recent[0].bookTitle} · {pageText(recent[0], pageProgress)}</small></span><ChevronRight size={16}/>
      </button>}
    </div>
    <form className="roumanGlobalSearch" onSubmit={e => {e.preventDefault(); void runSearch(globalTerm);}}>
      <Search size={19}/><input value={globalTerm} onChange={e => setGlobalTerm(e.target.value)} placeholder="全站搜尋漫畫標題或作者" aria-label="Rouman5 全站搜尋" maxLength={100}/>
      <button className="primary" disabled={busy || !globalTerm.trim()} type="submit">全站搜尋</button>
    </form>
    <div className="roumanToolbar" role="navigation" aria-label="Rouman5 作品目錄">
      {([['home','熱門首頁'],['new','新上架'],['all','全部漫畫'],['ongoing','連載'],['completed','完結']] as const).map(([key,label]) =>
        <button key={key} className={mode === key && !showFavorites ? 'toggle on' : 'toggle'} disabled={busy} onClick={() => void loadCatalog(key, 0)}>{label}</button>)}
      <button className={showFavorites ? 'toggle on' : 'toggle'} onClick={() => { setShowFavorites(true); setShowHistory(false); setDetail(null); setChapter(null); setError(''); }}><Heart size={15}/> 我的收藏 ({favorites.length})</button>
      <button className={showHistory ? 'toggle on' : 'toggle'} onClick={() => { setShowHistory(true); setShowFavorites(false); setDetail(null); setChapter(null); setError(''); }}><History size={15}/> 跨來源閱讀紀錄 ({combinedHistory.length})</button>
      <button className="toggle" disabled={busy} onClick={() => mode === 'search' ? void runSearch(searchedTerm, page) : void loadCatalog(mode, page)}><RefreshCw size={15}/> 重新整理</button>
      <button className="toggle" aria-pressed={showCovers} onClick={() => setShowCovers(v => !v)}>{showCovers ? '隱藏封面' : '顯示封面'}</button>
    </div>
    {showHistory && showList && <div className="roumanHistory"><h2>跨來源閱讀紀錄</h2><p className="detailNote">同時顯示 Rouman5 與 nHentai 的本機閱讀紀錄；不會上傳至伺服器。</p><div className="roumanHistoryGrid">{combinedHistory.map(item => <button key={item.key} onClick={item.open}><span className="pill">{item.source}</span><strong>{item.name}</strong><small>{item.detail}</small><ChevronRight size={16}/></button>)}</div>{combinedHistory.length === 0 && <p>還沒有閱讀紀錄。</p>}</div>}
    {showList && !showHistory && <>
      {mode === 'home' && !showFavorites && sections.length > 1 && <div className="roumanSectionTabs" aria-label="首頁排行分類">
        <button className={sectionFilter === 'all' ? 'active' : ''} onClick={() => setSectionFilter('all')}>全部排行</button>
        {sections.map(s => <button key={s} className={sectionFilter === s ? 'active' : ''} onClick={() => setSectionFilter(s)}>{s}</button>)}
      </div>}
      {tags.length > 0 && <div className="roumanTaxonomy"><div className="roumanTaxonomyLabel"><Tag size={15}/> 本頁題材／標籤（{tags.length}）</div><div className="roumanTagChips"><button className={!tagFilter ? 'active' : ''} onClick={() => setTagFilter('')}>全部</button>{tags.map(tag => <button key={tag} className={tagFilter === tag ? 'active' : ''} onClick={() => setTagFilter(tag)}>{tag}</button>)}</div></div>}
      {mode === 'search' && !showFavorites && <div className="roumanListMeta"><b>全站搜尋：{searchedTerm}</b><button className="toggle" onClick={() => void loadCatalog('all', 0)}>返回全部漫畫</button></div>}
      <div className="roumanBrowseTools"><div className="roumanFilter"><Search size={18}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜尋目前已載入的作品" aria-label="搜尋目前目錄"/>
        {query && <button aria-label="清除搜尋" className="roumanClear" onClick={() => setQuery('')}><X size={16}/></button>}</div>
        <label className="roumanSort">顯示順序<select value={order} onChange={e => setOrder(e.target.value as Order)}><option value="site">原站排序</option><option value="az">標題 A → Z</option><option value="za">標題 Z → A</option></select></label>
      </div>
      <div className="roumanListMeta"><span>{showFavorites ? '我的收藏' : mode === 'home' ? '首頁排行' : mode === 'new' ? '新上架' : mode === 'all' ? '全部漫畫' : mode === 'ongoing' ? '連載中' : mode === 'search' ? '全站搜尋結果' : '已完結'} · {visible.length} 部作品</span><small>上方是全站搜尋；此處僅篩選目前這一頁</small></div>
    </>}
    {error && <div className="error" role="alert"><b>載入失敗</b><p>{error}</p><button className="secondaryButton" disabled={busy} onClick={() => { setError(''); if (detail) void openBook(detail.id); else if (mode === 'search') void runSearch(searchedTerm, page); else void loadCatalog(mode, page); }}>重試</button></div>}
    {busy && <div className="notice" role="status"><LoaderCircle className="spin" size={18}/><div>正在讀取來源公開頁面…</div></div>}
    {showList && !showHistory && (visible.length === 0 && !busy ? <div className="roumanEmpty"><Search size={28}/><h3>沒有符合的作品</h3><p>試著清除搜尋條件，或切換其他分類。</p><button className="toggle" onClick={() => {setQuery('');setSectionFilter('all');}}>清除篩選</button></div>
      : groupNames.map(group => {
      const cards = visible.filter(card => (mode !== 'home' || showFavorites || order !== 'site') || card.section === group);
      return <div key={group} className="roumanSection"><h2>{group} <small>{cards.length} 部</small></h2>
        <div className="roumanGrid">{cards.map((card, i) => <article className="roumanCard" key={`${group}:${card.id}:${i}`}>
          <CatalogCover card={card} enabled={showCovers} disabled={busy} open={() => void openBook(card.id)}/>
          <div className="roumanCardInfo"><button className="roumanTitle" title={card.title} onClick={() => void openBook(card.id)}>{displayTitle(card.title)}</button>
            <div className="roumanCardBottom"><small>{card.section}</small><button aria-label={isSaved(card.id) ? '取消收藏' : '收藏作品'} aria-pressed={isSaved(card.id)} className="roumanHeart" onClick={() => changeFavorite(card)}><Heart size={17} fill={isSaved(card.id) ? 'currentColor' : 'none'}/></button></div></div>
        </article>)}</div></div>;
    }))}
    {showList && !showFavorites && !showHistory && mode !== 'home' && mode !== 'new' && <div className="roumanPager">
      <button className="toggle" disabled={busy || page <= 0} onClick={() => mode === 'search' ? void runSearch(searchedTerm, page - 1) : void loadCatalog(mode, page - 1)}><ChevronLeft size={15}/> 上一頁</button><span>第 {page + 1} 頁</span>
      <button className="toggle" disabled={busy || !catalog?.hasNext} onClick={() => mode === 'search' ? void runSearch(searchedTerm, page + 1) : void loadCatalog(mode, page + 1)}>下一頁 <ChevronRight size={15}/></button>
    </div>}
    {detail && <div className="roumanDetail" ref={detailRef}>
      <button className="roumanBack" onClick={returnToCatalog}><ChevronLeft size={16}/> 返回原本作品列表</button>
      <div className="roumanDetailHero"><div className="roumanDetailCover">{showCovers && activeCard?.coverUrl ? <img src={activeCard.coverUrl} alt="作品封面" onError={e => { e.currentTarget.style.visibility = 'hidden'; }}/> : <BookOpen size={42}/>}</div>
        <div className="roumanDetailBody"><h2>{displayTitle(detail.title)}</h2><p className="detailNote">{detail.description || '來源未提供作品介紹。'}</p>
          <div className="roumanDetailActions"><span><BookOpen size={15}/>{detail.chapters.length} 個章節</span>
            {activeCard && <button className="secondaryButton" onClick={() => changeFavorite(activeCard)}><Heart size={16} fill={isSaved(detail.id) ? 'currentColor' : 'none'}/>{isSaved(detail.id) ? '取消收藏' : '加入收藏'}</button>}
            {activeRecent && <button className="primary" disabled={busy} onClick={() => void startChapter(activeRecent.url)}><Play size={16}/> 繼續閱讀 {chapterNumber(activeRecent.chapterIndex)}{progressOf(activeRecent, pageProgress) ? ` · 第 ${progressOf(activeRecent, pageProgress)?.page} 頁` : ''}</button>}
            {!activeRecent && detail.chapters.length > 0 && <button className="primary" disabled={busy} onClick={() => void startChapter(detail.chapters[0].url)}><Play size={16}/> 開始閱讀</button>}
          </div></div>
      </div>
      {(detail.tags ?? []).length > 0 && <div className="roumanTaxonomy"><div className="roumanTaxonomyLabel"><Tag size={15}/> 作品題材</div><div className="roumanTagChips">{detail.tags?.map(tag => <button key={tag} onClick={() => {setDetail(null); setChapter(null); setTagFilter(tag);}}>{tag}</button>)}</div></div>}
      <div className="roumanChaptersHeader"><div><h3>章節目錄</h3><small>共 {detail.chapters.length} 話，點選即可閱讀</small></div>
        <div className="roumanChapterTools"><label className="roumanChapterSearch"><Search size={15}/><input value={chapterSearch} onChange={e => setChapterSearch(e.target.value)} placeholder="搜尋章節或話數" aria-label="搜尋章節"/></label>
          <button className="toggle" aria-label="切換章節排序" onClick={() => setChaptersDescending(v => !v)}>{chaptersDescending ? <ArrowDownAZ size={16}/> : <ArrowUpAZ size={16}/>} {chaptersDescending ? '新到舊' : '舊到新'}</button>
        </div></div>
      <div className="roumanChapterGrid">{chapterLinks.map(link => <button className={activeRecent?.chapterIndex === link.index ? 'roumanChapterItem last' : 'roumanChapterItem'} key={link.index} disabled={busy} onClick={() => void startChapter(link.url)}><span>{link.name || chapterNumber(link.index)}</span>{activeRecent?.chapterIndex === link.index ? <small><Check size={13}/> {progressOf(activeRecent, pageProgress) ? `讀至第 ${progressOf(activeRecent, pageProgress)?.page} 頁` : '上次閱讀'}</small> : <ChevronRight size={16}/>}</button>)}</div>
      {chapterLinks.length === 0 && <div className="roumanEmpty">沒有符合的章節，請調整搜尋內容。</div>}
    </div>}
    {chapter && <div className="roumanResult"><div className="resultTop"><div><h3>{chapter.bookTitle}</h3><p>{chapter.chapterTitle} · {chapter.pageUrls.length} 張圖片</p></div>
      <button className="primary" onClick={() => onRead(chapter)}><BookOpen size={17}/> 繼續閱讀</button></div>
      <div className="diagnosticActions"><button className="secondaryButton" onClick={() => {setChapter(null);}}>返回章節目錄</button>
      <button className="secondaryButton" disabled={chapter.chapterIndex===0 || busy} onClick={() => void startChapter(chapterUrl(chapter.bookId, chapter.chapterIndex-1))}>上一話</button>
      <button className="secondaryButton" disabled={busy || (chapter.chapterCount > 0 && chapter.chapterIndex + 1 >= chapter.chapterCount)} onClick={() => void startChapter(chapterUrl(chapter.bookId, chapter.chapterIndex+1))}>下一話</button></div></div>}
    <details className="roumanManual"><summary>貼上章節網址（進階）</summary><form className="urlbox" onSubmit={e=>{e.preventDefault();void startChapter(input);}}><input value={input} onChange={e => setInput(e.target.value)} placeholder={starter}/><button disabled={busy}>解析並閱讀</button></form></details>
    {recent.length>0 && <details className="roumanRecent"><summary>最近閱讀章節 ({recent.length})</summary><div className="chapterList">{recent.map(r=><button key={r.url} onClick={()=>void startChapter(r.url)}>{r.bookTitle} · {pageText(r, pageProgress)}<ChevronRight size={16}/></button>)}</div></details>}
  </section>;
}
