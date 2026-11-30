import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { BookOpen, X } from 'lucide-react'
import './App.css'
import Bookshelf from './Bookshelf'
import OnlineReader from './reader/OnlineReader'
import RouteErrorBoundary from './RouteErrorBoundary'
import { appUpdateReady, subscribeAppUpdates, reloadUpdatedApp } from './appUpdates'
import { assetObjectUrl, revokeBookObjectUrls } from './assetUrls'
import { renameMaterialBook } from './vocabularyStorage'
import { normalizeReaderManifest } from './libraryValidation'
import { assertBookArchiveSize, strFromU8, unzipBookArchive } from './bookArchive'
import { buildTextHotspots, buildOcrHotspots, HOTSPOT_VERSION } from './hotspotExtraction'
import { automaticallyTranslate, invalidateTranslationGlossary, type TranslationResult } from './automaticTranslation'
import { extractVocabularyAppendix, parseVocabularyAppendix, persistAppendixUnits } from './vocabularyExtraction'
import type { DictationContext } from './DictationChooser'
import { navigationTarget, readAppHistory, routeFromUrl, routeKey, writeAppState, writeRouteUrl, type AppRoute } from './AppNavigation'
import { useReaderPlayback } from './reader/useReaderPlayback'
import { importRouteIsCurrent, upsertImportedBook } from './reader/importState'
import type { ReaderItem as Item, ReaderPage as Page, ReaderManifest as Manifest, LocalBook, RemoteBookEntry } from './reader/types'
import { loadRemoteBook, loadRemoteCatalogDetailed, readRemotePage, withRemoteItems, withRemoteTranslation, writeRemotePage, writeRemotePageItems, writeRemoteTranslation } from './remoteBooks'
import { readLastPage, recordPageVisit, useLearningState } from './reader/learningStore'

import { ONLINE_BOOKS, PENDING_ONLINE_BOOKS } from './onlineCatalog'
import { LOCAL_BOOKS_ENABLED } from './features'
import SiteHeader, { textbookSearchEntries, type SearchTextbook, type SiteSection } from './site/SiteHeader'
import { loadPictureCatalogDetailed, readPictureProgress, type PictureCatalogEntry, type PictureMode } from './pictureBooks'
import { shouldReloadForUpdate } from './reloadPolicy'
import { nextPictureInSeries } from './pictureSeries'

// 首屏只加载书架和公共外壳；阅读器、绘本馆、练习中心按路由懒加载，
// 减少大陆高延迟网络下首次打开需要下载的 JS/CSS。
const VocabularyStudio = lazy(() => import('./VocabularyStudio'))
const FollowAlong = lazy(() => import('./FollowAlong'))
const LocalReader = lazy(() => import('./reader/LocalReader'))
const TextbooksPage = lazy(() => import('./site/TextbooksPage'))
const PictureLibrary = lazy(() => import('./site/PictureLibrary'))
const PracticeCenter = lazy(() => import('./site/PracticeCenter'))
const PictureReader = lazy(() => import('./picture/PictureReader'))
const PictureQuiz = lazy(() => import('./picture/PictureQuiz'))

const DB_NAME = 'pep-reader-v1'
// crypto.randomUUID 只在安全上下文可用；局域网 HTTP 导入 PDF 时退回随机串。
function localPdfId() {
  try { if (typeof crypto.randomUUID === 'function') return `local-pdf-${crypto.randomUUID()}` } catch { /* 继续使用备用方案 */ }
  const bytes = new Uint8Array(8)
  try { crypto.getRandomValues(bytes) } catch { for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256) }
  return `local-pdf-${Date.now().toString(36)}-${[...bytes].map(value => value.toString(16).padStart(2, '0')).join('')}`
}
function visibleRoute(route: AppRoute): AppRoute { return !LOCAL_BOOKS_ENABLED && route.kind === 'local' ? { kind: 'shelf' } : route }

// 绘本路由的兜底界面放在 App 里，不依赖按需加载的 PictureReader CSS。
function PictureRouteError({ title, message, onRetry, onBack }: { title: string; message: string; onRetry?: () => void; onBack: () => void }) {
  return <div className="route-error">
    <div className="route-error-card">
      <BookOpen size={30}/>
      <strong>{title}</strong>
      <p>{message}</p>
      <div className="route-error-actions">
        {onRetry && <button type="button" className="route-error-action" onClick={onRetry}>重新读取</button>}
        <button type="button" className="route-error-secondary" onClick={onBack}>返回绘本馆</button>
      </div>
    </div>
  </div>
}

function assetUrl(book: LocalBook | null, path?: string) {
  if (!book || !path) return ''
  const blob = book.assets[path]
  if (!blob) return path
  return assetObjectUrl(book.id, path, blob)
}

function withLocalPageItems(book: LocalBook, pageNumber: number, items: Item[]) {
  return { ...book, manifest: { ...book.manifest, pages: book.manifest.pages.map(page => page.page === pageNumber ? { ...page, items, hotspotVersion: HOTSPOT_VERSION } : page) } }
}

function withItemTranslation(book: LocalBook, itemId: string, translation: string) {
  return { ...book, manifest: { ...book.manifest, pages: book.manifest.pages.map(page => ({ ...page, items: page.items.map(item => item.id === itemId ? { ...item, translation } : item) })) } }
}

function dbOpen() { return new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open(DB_NAME, 2); r.onupgradeneeded = () => { if(!r.result.objectStoreNames.contains('books'))r.result.createObjectStore('books', { keyPath: 'id' }); if(!r.result.objectStoreNames.contains('units'))r.result.createObjectStore('units',{keyPath:'id'}) }; r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) }) }
function mimeType(path: string) { const ext = path.split('.').pop()?.toLowerCase(); return ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg' } as Record<string,string>)[ext ?? ''] ?? 'application/octet-stream' }
async function allBooks(): Promise<LocalBook[]> { const db = await dbOpen(); const out = await new Promise<LocalBook[]>((resolve, reject) => { const r = db.transaction('books').objectStore('books').getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) }); db.close(); return out }
async function putBook(book: LocalBook) { const db = await dbOpen(); try { await new Promise<void>((resolve, reject) => { const tx = db.transaction('books', 'readwrite'); tx.objectStore('books').put(book); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error) }) } finally { db.close() } }
async function updateBook(id: string, update: (book: LocalBook) => LocalBook): Promise<LocalBook> {
  const db = await dbOpen()
  try {
    return await new Promise<LocalBook>((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite')
      const store = tx.objectStore('books')
      const request = store.get(id)
      let result!: LocalBook
      let settled = false
      const fail = (reason: unknown) => {
        if (settled) return
        settled = true
        reject(reason)
      }
      request.onerror = () => fail(request.error ?? new Error('教材读取失败，未保存修改。'))
      request.onsuccess = () => {
        if (!request.result) {
          try { tx.abort() } catch { /* 事务可能已结束 */ }
          fail(new Error('教材已不存在，未保存修改。'))
          return
        }
        try {
          result = update(request.result as LocalBook)
          store.put(result)
        } catch (reason) {
          try { tx.abort() } catch { /* 事务可能已结束 */ }
          fail(reason)
        }
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        resolve(result)
      }
      tx.onerror = () => fail(tx.error ?? new Error('教材保存失败。'))
      tx.onabort = () => fail(tx.error ?? new Error('教材保存已取消。'))
    })
  } finally { db.close() }
}
async function dropBook(id: string) { const db = await dbOpen(); try { await new Promise<void>((resolve, reject) => { const tx = db.transaction('books', 'readwrite'); tx.objectStore('books').delete(id); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error) }) } finally { db.close() } }

export default function App() {
  const updateReady=useSyncExternalStore(subscribeAppUpdates,appUpdateReady)

  const [books, setBooks] = useState<LocalBook[]>([]), [active, setActive] = useState<LocalBook | null>(null), [online, setOnline] = useState(false), [mode,setMode]=useState<'shelf'|'vocab'>('shelf')
  const [pageIdx, setPageIdx] = useState(0), [selected, setSelected] = useState<Item | null>(null)
  const [repeat, setRepeat] = useState(1), [speed, setSpeed] = useState(1), [notice,setNotice] = useState(''), [message, setMessage] = useState(''),[messageKind,setMessageKind]=useState<'success'|'error'|'progress'>('success'), [help, setHelp] = useState(false)
  const [onlineId, setOnlineId] = useState('tape5a_002113'),[dictationContext,setDictationContext]=useState<DictationContext|null>(null)
  const [remoteCatalog,setRemoteCatalog]=useState<RemoteBookEntry[]>([]),[remoteCatalogReady,setRemoteCatalogReady]=useState(false),[remoteCatalogError,setRemoteCatalogError]=useState(''),[remoteCatalogAttempt,setRemoteCatalogAttempt]=useState(0)
  const [pictureCatalog,setPictureCatalog]=useState<PictureCatalogEntry[]>([]),[pictureCatalogReady,setPictureCatalogReady]=useState(false),[pictureCatalogError,setPictureCatalogError]=useState(''),[pictureCatalogCached,setPictureCatalogCached]=useState(false),[pictureCatalogAttempt,setPictureCatalogAttempt]=useState(0)
  // 正在打开的在线教材。除了教材 id 还要记录本次加载的令牌：另一本书的旧请求
  // 结束时不能清掉新请求的标记，否则下一次重渲染会重复下载同一份清单。
  const remoteOpening=useRef<{id:string;token:object}|null>(null)
  const [route,setRoute]=useState<AppRoute>(()=>routeFromUrl(new URL(location.href)))
  const [historyReady,setHistoryReady]=useState(false)
  const historyIndex=useRef(0),booksRef=useRef(books),routeRef=useRef(route),routeRevision=useRef(0),booksMutationRevision=useRef(0),booksHydrated=useRef(false)
  booksRef.current=books
  function updateBooks(update:(current:LocalBook[])=>LocalBook[]){booksMutationRevision.current++;setBooks(update)}
  function refreshBooksAfterMutation(){if(booksHydrated.current)return;const revision=booksMutationRevision.current;void allBooks().then(rows=>{if(booksMutationRevision.current!==revision)return;setBooks(rows);booksHydrated.current=true}).catch(()=>{})}
  function commitRoute(next:AppRoute){routeRevision.current++;routeRef.current=next;setRoute(next)}
  useEffect(()=>{const keyHandler=(event:PopStateEvent)=>{const next=navigationTarget(event);if(!next)return;historyIndex.current=next.idx??0;restoreRoute(next.route??{kind:'shelf'})};window.addEventListener('popstate',keyHandler);const initial=readAppHistory(history.state);historyIndex.current=initial?.idx??0;const firstRoute=visibleRoute(initial?.route??routeFromUrl(new URL(location.href)));commitRoute(firstRoute);if(firstRoute.kind==='vocab'){setMode('vocab');setActive(null);setOnline(false)}else if(firstRoute.kind==='online'){setMode('shelf');setOnlineId(firstRoute.bookId);setOnline(true);setActive(null)}else if(firstRoute.kind==='followalong'){setMode('shelf');setOnlineId(firstRoute.bookId);setOnline(false);setActive(null)}else if(firstRoute.kind==='textbooks'||firstRoute.kind==='library'||firstRoute.kind==='practice'||firstRoute.kind==='picture'||firstRoute.kind==='quiz'){setMode('shelf');setActive(null);setOnline(false)}else if(firstRoute.kind==='shelf'){setMode('shelf');setActive(null);setOnline(false)}history.replaceState(writeAppState(firstRoute,historyIndex.current), '', writeRouteUrl(firstRoute));setHistoryReady(true);return()=>window.removeEventListener('popstate',keyHandler)},[])
  // Apply an app update automatically only when the shelf is idle. Reloading during
  // follow-along practice or a long PDF import would discard the user's work.
  useEffect(()=>{if(shouldReloadForUpdate({updateReady,mode,hasActiveBook:!!active,online,helpOpen:help,routeKind:route.kind,messageKind}))reloadUpdatedApp()},[updateReady,mode,active,online,help,route.kind,messageKind])
  // 离开在线教材路由时清掉“正在打开…”进度提示，避免它永久停在页面上。
  const previousRouteKind=useRef(route.kind)
  useEffect(()=>{
    const previous=previousRouteKind.current
    previousRouteKind.current=route.kind
    if(previous==='remote'&&route.kind!=='remote'&&messageKind==='progress'){setMessage('');setMessageKind('success')}
  },[route.kind,messageKind])
  // 订阅学习库，让书架上的“继续阅读”跟随当前用户切换。
  const learning = useLearningState()
  const playback=useReaderPlayback(active,setSelected,repeat,speed)
  const stop=playback.stop
  const page = active?.manifest.pages[pageIdx]
  // 浏览器标题按页面切换；具体教材/绘本名称由各页清单元数据提供。
  useEffect(()=>{
    const pictureTitle=route.kind==='picture'||route.kind==='quiz'?pictureCatalog.find(item=>item.id===route.bookId)?.title:undefined
    const section=route.kind==='textbooks'?'课本中心':route.kind==='library'?'绘本馆':route.kind==='practice'?'练习中心':route.kind==='picture'?pictureTitle??'绘本阅读':route.kind==='quiz'?`${pictureTitle??'绘本'} · 小测`:undefined
    if(section)document.title=`${section} · 英语阅读`
    // 旧版本导入的教材可能把 title 存成数字或对象；直接 .trim() 会让每次路由
    // 切换都在 effect 里抛错，整个应用被错误边界接管。
    else{const raw=active?.manifest.title;const title=typeof raw==='string'?raw.trim():'';document.title=title?`${title} · 英语阅读`:'英语阅读'}
  },[route,active?.manifest.title,pictureCatalog])
  useEffect(()=>{if(!active||!page||page.hotspotVersion===HOTSPOT_VERSION||!active.assets['source.pdf'])return;let cancelled=false;let task:any;void(async()=>{try{const pdfjs=await import('pdfjs-dist');const worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url');pdfjs.GlobalWorkerOptions.workerSrc=worker.default;task=pdfjs.getDocument({data:await active.assets['source.pdf'].arrayBuffer(),cMapUrl:import.meta.env.BASE_URL+'pdfjs/cmaps/',cMapPacked:true});const doc=await task.promise;const pdfPage=await doc.getPage(page.page);const generated=buildTextHotspots(await pdfPage.getTextContent(),pdfPage.getViewport({scale:1}),page.page);if(cancelled)return;const items=generated.length?generated.map(item=>({...item,translation:page.items.find(old=>old.text===item.text)?.translation})):page.items;let applied=false;const saved=await updateBook(active.id,current=>{const currentPage=current.manifest.pages.find(row=>row.page===page.page);if(!currentPage||currentPage.hotspotVersion===HOTSPOT_VERSION)return current;applied=true;return withLocalPageItems(current,page.page,items)});if(!applied)return;updateBooks(books=>books.map(b=>b.id===saved.id?saved:b));refreshBooksAfterMutation();if(cancelled)return;setActive(saved);setSelected(null)}catch(e){if(!cancelled)console.error('Rebuild hotspots failed',e)}finally{void task?.destroy()}})();return()=>{cancelled=true}},[active?.id,pageIdx,page?.hotspotVersion,page?.items])
  useEffect(() => { if(!LOCAL_BOOKS_ENABLED){setBooks([]);return} let live=true;const initialBooksRevision=booksMutationRevision.current,initialRouteRevision=routeRevision.current;void allBooks().then(items=>{if(!live)return;const libraryUnchanged=booksMutationRevision.current===initialBooksRevision;if(libraryUnchanged){setBooks(items);booksHydrated.current=true}if(!libraryUnchanged||routeRevision.current!==initialRouteRevision)return;const initial=readAppHistory(history.state)?.route??routeFromUrl(new URL(location.href));if(initial.kind==='local'){const book=items.find(item=>item.id===initial.bookId);if(book)openBookState(book,initial.page);else setNotice('本机找不到这本教材，已返回书架。')}}).catch(() => notify('本地存储不可用','error'));return()=>{live=false} }, [])
  useEffect(()=>{let live=true;setRemoteCatalogReady(false);setRemoteCatalogError('');void loadRemoteCatalogDetailed().then(result=>{if(!live)return;setRemoteCatalog(result.entries);setRemoteCatalogError(result.error??'');setRemoteCatalogReady(true)}).catch(error=>{if(!live)return;setRemoteCatalogReady(true);setRemoteCatalogError(error instanceof Error?error.message:'在线教材目录加载失败，请检查网络后重试。')});return()=>{live=false}},[remoteCatalogAttempt])
  useEffect(()=>{let live=true;setPictureCatalogReady(false);setPictureCatalogError('');setPictureCatalogCached(false);void loadPictureCatalogDetailed().then(result=>{if(!live)return;setPictureCatalog(result.entries);setPictureCatalogError(result.error??'');setPictureCatalogCached(Boolean(result.cached));setPictureCatalogReady(true)}).catch(error=>{if(!live)return;setPictureCatalogReady(true);setPictureCatalogError(error instanceof Error?error.message:'绘本目录加载失败，请检查网络后重试。')});return()=>{live=false}},[pictureCatalogAttempt])
  // 在线教材只把清单和进度留在浏览器内存 / localStorage，不写入教材数据库；
  // 音频和页面图片沿清单解析出的 URL 直接读取。
  useEffect(()=>{
    if(route.kind!=='remote'||!remoteCatalogReady)return
    const entry=remoteCatalog.find(item=>item.id===route.bookId)
    if(!entry){notify(remoteCatalogError?`在线教材目录加载失败：${remoteCatalogError}`:'找不到这本在线教材，已返回书架。','error');navigate({kind:'shelf'},true);return}
    if(active?.remote&&active.id===route.bookId){const index=Math.max(0,Math.min(active.manifest.pages.length-1,route.page));if(index!==pageIdx)setPageIdx(index);return}
    if(remoteOpening.current?.id===entry.id)return
    const openingToken={}
    remoteOpening.current={id:entry.id,token:openingToken}
    notify('正在打开在线教材…','progress')
    void loadRemoteBook(entry).then(book=>{if(routeRef.current.kind!=='remote'||routeRef.current.bookId!==book.id)return;const requested=routeRef.current.page;const target=Math.max(0,Math.min(book.manifest.pages.length-1,requested===0&&book.lastPage?book.lastPage:requested));if(target!==requested){const nextRoute:AppRoute={kind:'remote',bookId:book.id,page:target};history.replaceState(writeAppState(nextRoute,historyIndex.current),'',writeRouteUrl(nextRoute));commitRoute(nextRoute)}openBookState(book,target);setMessage('')}).catch(error=>{if(routeRef.current.kind==='remote'&&routeRef.current.bookId===entry.id)notify(error instanceof Error?error.message:'在线教材加载失败，请重试。','error')}).finally(()=>{if(remoteOpening.current?.token===openingToken)remoteOpening.current=null})
  },[route,remoteCatalog,remoteCatalogReady,historyReady,active?.id,active?.remote,pageIdx])
  useEffect(() => { if (!message||messageKind!=='success') return; const id = setTimeout(() => setMessage(''), 3000); return () => clearTimeout(id) }, [message,messageKind])
  function notify(text:string,kind:'success'|'error'|'progress'='success'){setMessage(text);setMessageKind(kind)}
  function navigate(requested:AppRoute,replace=false){if(!historyReady)return;const next=visibleRoute(requested);const index=replace?historyIndex.current:historyIndex.current+1;if(replace)history.replaceState(writeAppState(next,index),'',writeRouteUrl(next));else history.pushState(writeAppState(next,index),'',writeRouteUrl(next));historyIndex.current=index;commitRoute(next);if(next.kind==='shelf'){stop();setSelected(null);setActive(null);setOnline(false);setMode('shelf')}else if(next.kind==='vocab'){stop();setSelected(null);setActive(null);setOnline(false);setMode('vocab')}else if(next.kind==='online'){stop();setSelected(null);setActive(null);setOnlineId(next.bookId);setOnline(true);setMode('shelf')}else if(next.kind==='followalong'){stop();setSelected(null);setActive(null);setOnlineId(next.bookId);setOnline(false);setMode('shelf')}else if(next.kind==='textbooks'||next.kind==='library'||next.kind==='practice'||next.kind==='picture'||next.kind==='quiz'){stop();setSelected(null);setActive(null);setOnline(false);setMode('shelf')}else if(next.kind==='remote'){stop();setSelected(null);setActive(null);setOnline(false);setMode('shelf')}else{const book=booksRef.current.find(item=>item.id===next.bookId);if(book)openBookState(book,next.page);else{setNotice('本机找不到这本教材，已返回书架。');history.replaceState(writeAppState({kind:'shelf'},index),'',writeRouteUrl({kind:'shelf'}));commitRoute({kind:'shelf'});setActive(null);setOnline(false);setMode('shelf')}}}
  function restoreRoute(requested:AppRoute){const next=visibleRoute(requested);if(next.kind==='shelf'&&requested.kind==='local'){history.replaceState(writeAppState(next,historyIndex.current),'',writeRouteUrl(next))}commitRoute(next);if(next.kind==='shelf'){stop();setSelected(null);setActive(null);setOnline(false);setMode('shelf')}else if(next.kind==='vocab'){stop();setSelected(null);setActive(null);setOnline(false);setMode('vocab')}else if(next.kind==='online'){stop();setSelected(null);setActive(null);setOnlineId(next.bookId);setOnline(true);setMode('shelf')}else if(next.kind==='followalong'){stop();setSelected(null);setActive(null);setOnlineId(next.bookId);setOnline(false);setMode('shelf')}else if(next.kind==='textbooks'||next.kind==='library'||next.kind==='practice'||next.kind==='picture'||next.kind==='quiz'){stop();setSelected(null);setActive(null);setOnline(false);setMode('shelf')}else if(next.kind==='remote'){stop();setSelected(null);setActive(null);setOnline(false);setMode('shelf')}else{const book=booksRef.current.find(item=>item.id===next.bookId);if(book){stop();setSelected(null);openBookState(book,next.page)}else{setNotice('本机找不到这本教材，已返回书架。');history.replaceState(writeAppState({kind:'shelf'},historyIndex.current),'',writeRouteUrl({kind:'shelf'}));commitRoute({kind:'shelf'});setActive(null);setOnline(false);setMode('shelf')}}}
  function openBookState(book:LocalBook,page:number){stop();setSelected(null);setActive(book);setOnline(false);setMode('shelf');setPageIdx(Math.max(0,Math.min(book.manifest.pages.length-1,page)))}
  function openBook(book:LocalBook){navigate({kind:'local',bookId:book.id,page:book.lastPage??0})}
  function backToShelf(){if(LOCAL_BOOKS_ENABLED&&mode==='vocab')void allBooks().then(setBooks).catch(()=>setNotice('教材列表刷新失败，请重试'));navigate({kind:'shelf'})}
  function requestBackTarget(next:AppRoute,transition:(done:()=>void)=>void){transition(()=>navigate(next))}
  function openDictation(context?:DictationContext){setDictationContext(context??null);navigate({kind:'vocab'})}
  function goPage(next: number) { if (!active) return; stop();setSelected(null); const index = Math.max(0, Math.min(active.manifest.pages.length - 1, next)); recordPageVisit(active.id,index); setPageIdx(index); const nextRoute:AppRoute=active.remote?{kind:'remote',bookId:active.id,page:index}:{kind:'local',bookId:active.id,page:index};if(history.state?.key===routeKey){history.replaceState(writeAppState(nextRoute,historyIndex.current),'',writeRouteUrl(nextRoute));commitRoute(nextRoute)}setActive(current=>current?.id===active.id?{...current,lastPage:index}:current); if(active.remote){if(!writeRemotePage(active.id,index))notify('阅读进度暂未保存到本机。','error');return} updateBooks(current => current.map(book => book.id === active.id ? {...book,lastPage:index} : book)); void updateBook(active.id,current=>({...current,lastPage:index})).then(()=>refreshBooksAfterMutation()).catch(()=>{notify('阅读进度暂未保存到本机。','error');refreshBooksAfterMutation()}) }
  async function importFile(file?: File, expectedRevision = routeRevision.current) {
    if (!file) return
    const operationRevision = expectedRevision
    notify('正在导入教材…','progress')
    try {
      if(file.type==='application/pdf'||file.name.toLowerCase().endsWith('.pdf')){await importPdf(file,operationRevision);return}
      assertBookArchiveSize(file.size)
      const z = await unzipBookArchive(new Uint8Array(await file.arrayBuffer()))
      const manifestPath = z['book.json'] ? 'book.json' : 'manifest.json'
      let mf: Uint8Array | undefined = z[manifestPath]
      if (!mf) throw new Error('ZIP 根目录缺少 book.json')
      // 区间字段随清单一起导入；老清单没有这两个字段时保持整段播放。
      const manifest = normalizeReaderManifest(JSON.parse(strFromU8(mf)) as Manifest)
      mf = undefined
      delete z[manifestPath]
      if (typeof manifest.bookId !== 'string' || !manifest.bookId.trim() || !Array.isArray(manifest.pages) || !manifest.pages.length || !manifest.pages.every(page => page && typeof page === 'object' && Array.isArray(page.items))) throw new Error('教材包结构不正确：book.json 需要 bookId 和 pages，且每页都要包含 items 热区列表')
      // 标题缺失或被净化时退回 ZIP 文件名，和 PDF 导入保持一致。
      if (typeof manifest.title !== 'string' || !manifest.title.trim()) manifest.title = file.name.replace(/\.zip$/i, '') || manifest.bookId
      const assets: Record<string,Blob> = Object.create(null)
      for (const path of Object.keys(z)) {
        if (path.endsWith('/')) { delete z[path]; continue }
        const bytes = z[path]
        assets[path] = new Blob([bytes], { type: mimeType(path) })
        delete z[path]
      }
      const book = { id: manifest.bookId, manifest, assets }; await putBook(book); updateBooks(current => upsertImportedBook(current, book)); refreshBooksAfterMutation(); if (importRouteIsCurrent(operationRevision, routeRevision.current)) { setActive(book); setOnline(false); setMode('shelf'); setPageIdx(0) } notify('已导入教材，可离线点读','success')
    } catch (e) { notify(e instanceof Error ? e.message : '导入失败','error') }
  }
  async function importPdf(file:File,operationRevision:number){if(importRouteIsCurrent(operationRevision,routeRevision.current))notify('正在读取 PDF…','progress');const pdfjs=await import('pdfjs-dist');const worker=await import('pdfjs-dist/build/pdf.worker.min.mjs?url');pdfjs.GlobalWorkerOptions.workerSrc=worker.default;const source=file.slice(0,file.size,'application/pdf');const doc=await pdfjs.getDocument({iccUrl:import.meta.env.BASE_URL+'pdfjs/iccs/',cMapUrl:import.meta.env.BASE_URL+'pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:import.meta.env.BASE_URL+'pdfjs/standard_fonts/',wasmUrl:import.meta.env.BASE_URL+'pdfjs/wasm/',data:await source.arrayBuffer(),isOffscreenCanvasSupported:false,isImageDecoderSupported:false}).promise;const assets:Record<string,Blob>={'source.pdf':source};const pages:Page[]=[];let ocrWorker:any=null;for(let n=1;n<=doc.numPages;n++){const p=await doc.getPage(n);const base=p.getViewport({scale:1});const scale=Math.min(1.8,1300/base.width);const viewport=p.getViewport({scale});const canvas=document.createElement('canvas');canvas.width=Math.round(viewport.width);canvas.height=Math.round(viewport.height);const ctx=canvas.getContext('2d');if(!ctx)throw new Error('无法创建 PDF 页面画布');await p.render({canvas,canvasContext:ctx,viewport}).promise;const textContent=await p.getTextContent();const items:Item[]=buildTextHotspots(textContent,viewport,n);if(!items.length){try{if(!ocrWorker){const tesseract=await import('tesseract.js');ocrWorker=await tesseract.createWorker('eng')}const result=await ocrWorker.recognize(canvas,{}, {blocks:true});const ocrWords=(result.data.blocks??[]).flatMap((b:any)=>b.paragraphs.flatMap((p:any)=>p.lines.flatMap((l:any)=>l.words)));items.push(...buildOcrHotspots(ocrWords,canvas.width,canvas.height,n))}catch(e){console.warn('OCR unavailable on page',n,e)}}pages.push({page:n,printedPage:n,image:`source.pdf#${n}`,items,hotspotVersion:HOTSPOT_VERSION});canvas.width=0;canvas.height=0;if(importRouteIsCurrent(operationRevision,routeRevision.current))notify(`正在识别 PDF ${n}/${doc.numPages} · 已发现 ${pages.reduce((sum,x)=>sum+x.items.length,0)} 个点读区域…`,'progress')}if(ocrWorker)await ocrWorker.terminate();const title=file.name.replace(/\.pdf$/i,'');const manifest:Manifest={schemaVersion:1,bookId:localPdfId(),title,publisherId:'local',pages};const book={id:manifest.bookId,manifest,assets};await putBook(book);updateBooks(current=>upsertImportedBook(current,book));refreshBooksAfterMutation();if(importRouteIsCurrent(operationRevision,routeRevision.current)){setActive(book);setMode('shelf');setOnline(false);setPageIdx(0)}let appendixSaved=true;let appendixUnitCount=0;try{const appendix=await extractVocabularyAppendix(doc);const autoUnits=parseVocabularyAppendix(appendix.raw,title);appendixUnitCount=autoUnits.length;await persistAppendixUnits(autoUnits,title);invalidateTranslationGlossary(title)}catch{appendixSaved=false}const total=pages.reduce((sum,x)=>sum+x.items.length,0);const result=total?`已导入并生成 ${total} 个英文点读热区；末尾词表与表达已提取 ${appendixUnitCount} 个分组，可进入听写练习。`:'PDF 页面已导入，但未识别到文字；请检查文件是否为扫描版。';notify(appendixSaved?result:`${result} 附录词表未能保存，可重新导入 PDF 重试。`,appendixSaved?'success':'error')}
  async function renameBook(id:string,name:string){const book=books.find(item=>item.id===id);if(!book)throw new Error('教材已不存在。');const title=name.trim();await renameMaterialBook(book.manifest.title,title,id);invalidateTranslationGlossary(book.manifest.title);invalidateTranslationGlossary(title);updateBooks(current=>current.map(item=>item.id===id?{...item,manifest:{...item.manifest,title}}:item));refreshBooksAfterMutation();setActive(current=>current?.id===id?{...current,manifest:{...current.manifest,title}}:current);notify('教材名称已保存，对应听写资料已同步更新','success')}
  async function remove(book: LocalBook) { stop(); await dropBook(book.id); revokeBookObjectUrls(book.id); updateBooks(current=>current.filter(item=>item.id!==book.id)); refreshBooksAfterMutation(); setActive(current=>current?.id===book.id?null:current); setMessage('已移除本机教材') }
  async function tryDemo() { const operationRevision=routeRevision.current;try { const response = await fetch(import.meta.env.BASE_URL+'demo-pep-sample.zip'); if (!response.ok) throw new Error('原创样例尚未生成，请运行 npm run demo:build'); const blob = await response.blob(); await importFile(new File([blob], 'demo-pep-sample.zip'),operationRevision) } catch (e) { setMessage(e instanceof Error ? e.message : '无法载入样例') } }
  const onlineSelection=ONLINE_BOOKS.find(book=>book.id===onlineId)??ONLINE_BOOKS[0]
  const img = assetUrl(active, page?.image)
  const [autoTranslation,setAutoTranslation]=useState<TranslationResult>({}),[translating,setTranslating]=useState(false)
  useEffect(()=>{let cancelled=false;setAutoTranslation({});if(!selected||!active||selected.translation){setTranslating(false);return}setTranslating(true);void automaticallyTranslate(selected.text,active.manifest.title).then(result=>{if(!cancelled){setAutoTranslation(result);setTranslating(false)}}).catch(()=>{if(!cancelled){setAutoTranslation({message:'自动翻译失败，可补充中文翻译'});setTranslating(false)}});return()=>{cancelled=true}},[selected?.id,selected?.text,selected?.translation,active?.id,active?.manifest.title])
  const translated=selected ? selected.translation || autoTranslation.text : undefined
  async function savePageItems(pageNumber:number,items:Item[]){
    const source=active
    if(!source)throw new Error('教材尚未打开')
    if(source.remote){
      const stored=writeRemotePageItems(source.id,pageNumber,items)
      setActive(withRemoteItems(source,pageNumber,items))
      notify(stored?'热区已保存在本机浏览器；导出 JSON 后可长期保留。':'热区已更新，但本机存储不可用，刷新后会丢失。',stored?'success':'error')
      return
    }
    const revision=routeRevision.current
    const saved=await updateBook(source.id,current=>withLocalPageItems(current,pageNumber,items))
    updateBooks(rows=>rows.map(book=>book.id===saved.id?withLocalPageItems(book,pageNumber,items):book))
    refreshBooksAfterMutation()
    if(routeRevision.current===revision&&routeRef.current.kind==='local'&&routeRef.current.bookId===source.id){
      setActive(current=>current?.id===saved.id?withLocalPageItems(current,pageNumber,items):current)
      notify('本页热区已保存到本机教材','success')
    }
  }
  const siteSection:SiteSection=route.kind==='textbooks'?'textbooks':route.kind==='library'||route.kind==='picture'||route.kind==='quiz'?'library':route.kind==='practice'?'practice':'home'
  const showSiteHeader=route.kind==='shelf'||route.kind==='textbooks'||route.kind==='library'||route.kind==='practice'
  const searchTextbooks=textbookSearchEntries(remoteCatalog,ONLINE_BOOKS)
  function goSiteSection(section:SiteSection){if(section==='home')navigate({kind:'shelf'});else if(section==='textbooks')navigate({kind:'textbooks'});else if(section==='library')navigate({kind:'library'});else navigate({kind:'practice'})}
  function openPicture(id:string,page?:number,mode?:'listen'|'self'|'practice'){const saved=readPictureProgress(id,learning.active)?.pageIndex??0;navigate({kind:'picture',bookId:id,page:page??saved,...(mode?{mode}:{})})}
  // 阅读器翻页/切换模式时只替换当前历史记录，让刷新和地址栏分享都指向当前位置；
  // 不更新 App 的 route state，避免把 initialPage 变化当成重新打开绘本。
  function rememberPicturePosition(page:number,mode:PictureMode){
    const current=routeRef.current
    if(current.kind!=='picture'||(current.page===page&&current.mode===mode))return
    const next:AppRoute={kind:'picture',bookId:current.bookId,page,mode}
    routeRef.current=next
    routeRevision.current++
    history.replaceState(writeAppState(next,historyIndex.current),'',writeRouteUrl(next))
  }
  function openSearchTextbook(item:SearchTextbook){if(item.kind==='remote')navigate({kind:'remote',bookId:item.id,page:readLastPage(item.id)??readRemotePage(item.id)});else navigate({kind:'online',bookId:item.id})}
  const pictureEntry=route.kind==='picture'||route.kind==='quiz'?pictureCatalog.find(item=>item.id===route.bookId):undefined
  const nextPictureEntry=pictureEntry?nextPictureInSeries(pictureCatalog,pictureEntry.id):undefined
  async function saveTranslation(text:string){
    const source=active,chosen=selected
    if(!source||!chosen)throw new Error('没有选中的句子')
    const trimmed=text.trim()
    if(source.remote){
      const stored=writeRemoteTranslation(source.id,chosen.id,trimmed)
      setActive(withRemoteTranslation(source,chosen,trimmed))
      setSelected({...chosen,translation:trimmed})
      notify(stored?'中文翻译已保存在本机浏览器':'翻译已更新，但本机存储不可用，刷新后会丢失。',stored?'success':'error')
      return
    }
    const revision=routeRevision.current
    const saved=await updateBook(source.id,current=>withItemTranslation(current,chosen.id,trimmed))
    updateBooks(rows=>rows.map(book=>book.id===saved.id?withItemTranslation(book,chosen.id,trimmed):book))
    refreshBooksAfterMutation()
    if(routeRevision.current===revision&&routeRef.current.kind==='local'&&routeRef.current.bookId===source.id){
      setActive(current=>current?.id===saved.id?withItemTranslation(current,chosen.id,trimmed):current)
      setSelected(current=>current?.id===chosen.id?{...current,translation:trimmed}:current)
      notify('中文翻译已保存，下次点读优先使用此释义','success')
    }
  }
  return <div className={`app-shell ${showSiteHeader?'site-mode':mode==='shelf'&&(active||online)?'reading-mode':'shelf-mode'}`}>
    {showSiteHeader&&<SiteHeader current={siteSection} onNavigate={goSiteSection} textbooks={searchTextbooks} pictures={pictureCatalog} onOpenTextbook={openSearchTextbook} onOpenPicture={entry=>openPicture(entry.id)}/>}
    <main className={`main-area${showSiteHeader?' site-main':''}`}>{!historyReady&&<div className="toast" role="status">正在恢复页面…</div>}{notice&&<div className="toast" role="alert"><span>{notice}</span><button aria-label="关闭提示" onClick={()=>setNotice('')}>关闭</button></div>}<RouteErrorBoundary resetKey={writeRouteUrl(route)}><Suspense fallback={<div className="route-loading" role="status"><span className="route-spinner" aria-hidden="true"/><p>正在加载…</p></div>}>{mode==='vocab'?<VocabularyStudio onNavigate={requestBackTarget} entryContext={dictationContext}/>:route.kind==='followalong'?<FollowAlong key={`followalong:${route.bookId}:${route.unitId}`} bookId={route.bookId} unitId={route.unitId} onBack={backToShelf} onSelectUnit={(nextUnit,options)=>navigate({kind:'followalong',bookId:route.bookId,unitId:nextUnit},options?.replace)} onSelectBook={nextBook=>navigate({kind:'followalong',bookId:nextBook,unitId:''})} onDictation={openDictation} onOpenDictation={()=>openDictation()}/>:route.kind==='textbooks'?<TextbooksPage remoteBooks={remoteCatalog.map(entry=>({...entry,lastPage:readLastPage(entry.id)??readRemotePage(entry.id)}))} catalog={ONLINE_BOOKS} pendingCatalog={PENDING_ONLINE_BOOKS} onRemote={id=>navigate({kind:'remote',bookId:id,page:readLastPage(id)??readRemotePage(id)})} onOnline={id=>navigate({kind:'online',bookId:id})} onPractice={()=>navigate({kind:'practice'})} catalogError={remoteCatalogError} onRetryCatalog={()=>setRemoteCatalogAttempt(value=>value+1)}/>:route.kind==='library'?<PictureLibrary entries={pictureCatalog} ready={pictureCatalogReady} catalogError={pictureCatalogError} catalogCached={pictureCatalogCached} onRetryCatalog={()=>setPictureCatalogAttempt(value=>value+1)} onOpenPicture={openPicture} onOpenTextbooks={()=>navigate({kind:'textbooks'})}/>:route.kind==='practice'?<PracticeCenter pictureBooks={pictureCatalog} catalogError={pictureCatalogError} onRetryCatalog={()=>setPictureCatalogAttempt(value=>value+1)} onFollowAlong={bookId=>navigate({kind:'followalong',bookId,unitId:''})} onDictation={()=>openDictation()} onOpenPicture={openPicture} onQuiz={(bookId,mode)=>navigate({kind:'quiz',bookId,mode})}/>:route.kind==='picture'?(!pictureCatalogReady?<div className="route-loading" role="status"><span className="route-spinner" aria-hidden="true"/><p>正在读取绘本目录…</p></div>:pictureEntry?<PictureReader key={`picture:${pictureEntry.id}`} entry={pictureEntry} initialPage={route.page} initialMode={route.mode} nextEntry={nextPictureEntry} onNextEpisode={()=>{if(nextPictureEntry)openPicture(nextPictureEntry.id)}} onBack={()=>navigate({kind:'library'})} onQuiz={mode=>navigate({kind:'quiz',bookId:pictureEntry.id,mode})} onPositionChange={rememberPicturePosition}/>:<PictureRouteError title={pictureCatalogError?'绘本目录加载失败':'找不到这本绘本'} message={pictureCatalogError||'绘本目录里没有这个条目，可能本地服务器没有启动或资源已移动。'} onRetry={pictureCatalogError?()=>setPictureCatalogAttempt(value=>value+1):undefined} onBack={()=>navigate({kind:'library'})}/>):route.kind==='quiz'?(!pictureCatalogReady?<div className="route-loading" role="status"><span className="route-spinner" aria-hidden="true"/><p>正在读取绘本目录…</p></div>:pictureEntry?<PictureQuiz key={`quiz:${pictureEntry.id}:${route.mode}`} entry={pictureEntry} mode={route.mode} onBack={()=>navigate({kind:'picture',bookId:pictureEntry.id,page:readPictureProgress(pictureEntry.id,learning.active)?.pageIndex??0})} onLibrary={()=>navigate({kind:'library'})}/>:<PictureRouteError title={pictureCatalogError?'绘本目录加载失败':'找不到这本绘本'} message={pictureCatalogError||'无法为这个条目准备小测。'} onRetry={pictureCatalogError?()=>setPictureCatalogAttempt(value=>value+1):undefined} onBack={()=>navigate({kind:'library'})}/>):online?<OnlineReader key="online-reader" catalog={ONLINE_BOOKS} selectedId={onlineSelection.id} onBack={backToShelf} onDictation={()=>openDictation({kind:'online',bookId:onlineSelection.id})} onFollowAlong={()=>navigate({kind:'followalong',bookId:onlineSelection.id,unitId:''})}/>:active?<LocalReader key={active.id} book={active} pageIndex={pageIdx} imageSrc={img} selected={selected} translation={translated} translating={translating} translationMessage={autoTranslation.message} repeat={repeat} speed={speed} playback={playback} onPage={goPage} onRepeat={setRepeat} onSpeed={setSpeed} onBack={backToShelf} onDictation={()=>openDictation({kind:'local',title:active.manifest.title})} onSaveTranslation={saveTranslation} onSaveItems={savePageItems}/>:<Bookshelf pendingCatalog={PENDING_ONLINE_BOOKS} books={books.map(book=>({id:book.id,title:book.manifest.title,pages:book.manifest.pages.length,lastPage:readLastPage(book.id)??book.lastPage??0}))} remoteBooks={remoteCatalog.map(entry=>({...entry,lastPage:readLastPage(entry.id)??readRemotePage(entry.id)}))} catalog={ONLINE_BOOKS} pictureBooks={pictureCatalog} onRename={renameBook} onRead={id=>{const book=books.find(book=>book.id===id);if(book)openBook(book)}} onRemote={id=>{const entry=remoteCatalog.find(book=>book.id===id);if(entry)navigate({kind:'remote',bookId:id,page:readLastPage(id)??readRemotePage(id)})}} onOnline={id=>navigate({kind:'online',bookId:id})} onPicture={id=>openPicture(id)} onLibrary={()=>navigate({kind:'library'})} onTextbooks={()=>navigate({kind:'textbooks'})} onPractice={()=>navigate({kind:'practice'})} onFollowAlong={bookId=>navigate({kind:'followalong',bookId,unitId:''})} onImport={importFile} onRemove={async id=>{const book=books.find(book=>book.id===id);if(book)await remove(book)}} onDictation={()=>openDictation()} onDemo={()=>void tryDemo()} onHelp={()=>setHelp(true)}/>}</Suspense></RouteErrorBoundary></main>
    {help&&<div className="modal-shade" onClick={()=>setHelp(false)}><section className="help-modal" role="dialog" aria-modal="true" aria-labelledby="package-help-title" onClick={e=>e.stopPropagation()}><button className="modal-x" aria-label="关闭教材包说明" onClick={()=>setHelp(false)}><X/></button><span className="edition">LOCAL BOOK PACKAGE</span><h2 id="package-help-title">教材包格式</h2><p>ZIP 根目录放置 <code>book.json</code>，并包含页面图片和音频文件。热区坐标为 0～1 的页面比例。</p><pre>{'{\n  "schemaVersion": 1,\n  "bookId": "my-english-book",\n  "title": "英语教材示例",\n  "publisherId": "demo",\n  "grade": 5, "term": "a",\n  "pages": [{\n    "page": 1, "image": "pages/001.webp",\n    "items": [{ "id": "p001_s001",\n      "text": "Good morning!", "order": 1,\n      "rects": [[0.1,0.2,0.8,0.3]],\n      "audio": "audio/p001_s001.mp3" }]\n  }]\n}'}</pre><button className="primary-button" onClick={()=>setHelp(false)}>知道了</button></section></div>}
    {updateReady&&<button className="app-update-notice" onClick={reloadUpdatedApp}>新版已就绪，点击刷新应用</button>}
    {message&&<div className="toast" role={messageKind==='error'?'alert':'status'} aria-live={messageKind==='progress'?'off':undefined}><span>{message}</span>{messageKind==='error'&&<button aria-label="关闭提示" onClick={()=>setMessage('')}>关闭</button>}</div>}
  </div>
}
