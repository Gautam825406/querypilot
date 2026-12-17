import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api, getStoredUser } from './api'
import { AuthPage, Landing } from './Public'
import { BarChart, Chart, COMPARE, HBarList, SERIES, Sparkline, StackBar, TrendChart, fmtLabel, fmtValue } from './charts'

const API_BASE = (import.meta as any).env?.VITE_API_URL || 'http://localhost:8000'

const SUGGESTED: { label: string; questions: string[] }[] = [
  { label: 'Revenue', questions: ['What is total revenue?', 'What is total revenue by month?', 'What is total revenue by region?', 'What is total revenue by channel?', 'What is total revenue in March?', 'What is total revenue and total orders by month?'] },
  { label: 'Products', questions: ['What are the top products by revenue?', 'What are the top product categories by revenue?'] },
  { label: 'Orders & customers', questions: ['How many orders were there?', 'What is the average order value?', 'What is the average order value by region?', 'How many active customers do we have?'] },
  { label: 'Retention', questions: ['What is the monthly churn rate?', 'Show churn by month.'] },
]

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MON3 = MONTHS.map((m) => m.slice(0, 3))

function resolveClarifying(run: any, option: string): string {
  for (const m of MONTHS) if (option.startsWith(m)) return `What is total revenue in ${m}?`
  if (/^Q[1-4]/.test(option)) return `What is total revenue in ${option}?`
  if (option.startsWith('Last month')) return 'What is the monthly churn rate in December?'
  if (option.startsWith('Last 3 months')) return 'What is the monthly churn rate in the last 3 months?'
  if (option.startsWith('All months')) return 'Show churn by month.'
  if (option === 'Total (all time)') return `What is ${(run.metric || 'total_revenue').replace(/_/g, ' ')}?`
  if (option === 'By month') return `What is ${(run.metric || 'total_revenue').replace(/_/g, ' ')} by month?`
  if (option === 'By region') return `What is ${(run.metric || 'total_revenue').replace(/_/g, ' ')} by region?`
  return option
}

const pretty = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

function timeAgo(ts: number | undefined): string {
  if (!ts) return '—'
  const s = Math.max(0, Date.now() / 1000 - ts)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/* ---------- icons (stroke, 16px) ---------- */
const I = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
const ICON: Record<string, React.ReactNode> = {
  overview: <I><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="16" width="7" height="5" rx="1" /></I>,
  ask: <I><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></I>,
  history: <I><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></I>,
  semantic: <I><path d="m12 3 9 5-9 5-9-5 9-5z" /><path d="m3 13 9 5 9-5" /></I>,
  data: <I><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></I>,
  insights: <I><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></I>,
  eval: <I><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="m9 12 2 2 4-4" /></I>,
  search: <I><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></I>,
  refresh: <I><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12A9 9 0 0 1 18.5 5.8L21 8" /><path d="M21 3v5h-5" /><path d="M3 21v-5h5" /></I>,
  arrow: <I><path d="M7 17 17 7" /><path d="M8 7h9v9" /></I>,
  code: <I><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></I>,
  menu: <I><path d="M4 6h16M4 12h16M4 18h16" /></I>,
  upload: <I><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" /></I>,
}

type AppPage = 'overview' | 'ask' | 'history' | 'semantic' | 'data' | 'insights' | 'eval'
type Page = AppPage | 'home' | 'login' | 'signup'
const NAV: { group: string; items: { id: AppPage; label: string }[] }[] = [
  { group: 'Analytics', items: [{ id: 'overview', label: 'Overview' }, { id: 'ask', label: 'Ask' }, { id: 'history', label: 'Query history' }] },
  { group: 'Model', items: [{ id: 'semantic', label: 'Semantic layer' }, { id: 'data', label: 'Datasets' }] },
  { group: 'Operations', items: [{ id: 'insights', label: 'Scheduled insights' }, { id: 'eval', label: 'Evaluation' }] },
]
const TITLES: Record<AppPage, [string, string]> = {
  overview: ['Overview', 'Store performance across revenue, orders, customers and retention.'],
  ask: ['Ask', 'Plain-English questions, answered with validated read-only SQL.'],
  history: ['Query history', 'Every question asked in this workspace, with its SQL and cost.'],
  semantic: ['Semantic layer', 'The metrics, dimensions and joins the planner is allowed to use.'],
  data: ['Datasets', 'Upload a CSV and query it with the same validator and executor.'],
  insights: ['Scheduled insights', 'Saved questions that re-run on a cadence and alert on thresholds.'],
  eval: ['Evaluation', 'Golden-set accuracy, safety suite and ablation from a live run.'],
}

/* ---------- small building blocks ---------- */
function Panel({ title, sub, actions, children, sql, className = '', flush }: {
  title?: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode
  sql?: string; className?: string; flush?: boolean
}) {
  const [showSql, setShowSql] = useState(false)
  return (
    <section className={`panel ${className}`}>
      {(title || actions || sql) && (
        <header className="panel-head">
          <div className="panel-titles">
            {title && <h3>{title}</h3>}
            {sub && <p>{sub}</p>}
          </div>
          <div className="panel-actions">
            {actions}
            {sql && (
              <button className={`icon-btn ${showSql ? 'on' : ''}`} onClick={() => setShowSql((v) => !v)} title="Show the validated SQL behind this panel" aria-pressed={showSql}>
                {ICON.code}
              </button>
            )}
          </div>
        </header>
      )}
      {showSql && sql && <pre className="panel-sql">{sql}</pre>}
      <div className={flush ? 'panel-body flush' : 'panel-body'}>{children}</div>
    </section>
  )
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} className={value === o.value ? 'on' : ''} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  )
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = { executed: 'ok', blocked: 'warn', refused: 'warn', clarifying: 'info', failed: 'bad', active: 'ok', paused: 'warn', paused_on_schema_change: 'warn' }
  return <span className={`badge ${map[status] || ''}`}><i />{pretty(status)}</span>
}

function Delta({ cur, prev, invert, label }: { cur: number | null; prev: number | null; invert?: boolean; label: string }) {
  if (cur == null || prev == null || prev === 0) return <span className="delta flat">{label}</span>
  const pct = ((cur - prev) / Math.abs(prev)) * 100
  const up = pct >= 0
  const good = invert ? !up : up
  return (
    <span className={`delta ${Math.abs(pct) < 0.05 ? 'flat' : good ? 'good' : 'bad'}`}>
      {up ? '▲' : '▼'} {Math.abs(pct).toFixed(1)}% <span className="delta-vs">{label}</span>
    </span>
  )
}

/* ======================================================================= */

const PUBLIC: Page[] = ['home', 'login', 'signup']
const PAGES = [...Object.keys(TITLES), ...PUBLIC] as Page[]
const history_push = (hash: string) => window.history.pushState(null, '', hash)
function pageFromHash(): Page {
  const h = window.location.hash.replace(/^#\/?/, '')
  if (!h) return 'home'
  if (h.startsWith('run/')) return 'ask'
  return (PAGES as string[]).includes(h) ? (h as Page) : 'overview'
}

export default function App() {
  const [page, setPageState] = useState<Page>(pageFromHash)
  const [navOpen, setNavOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [quick, setQuick] = useState('')
  const [workspace, setWorkspace] = useState('demo')
  const [run, setRun] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [health, setHealth] = useState<any>(null)
  const [history, setHistory] = useState<any[]>([])
  const [historyFilter, setHistoryFilter] = useState<'all' | 'executed' | 'blocked' | 'clarifying'>('all')
  const [metrics, setMetrics] = useState<any[]>([])
  const [models, setModels] = useState<any>(null)
  const [insights, setInsights] = useState<any[]>([])
  const [insightRuns, setInsightRuns] = useState<Record<string, any>>({})
  const [evalResult, setEvalResult] = useState<any>(null)
  const [evalRunning, setEvalRunning] = useState(false)
  const [followUp, setFollowUp] = useState('')
  const [overview, setOverview] = useState<any>(null)
  const [ovYear, setOvYear] = useState<'2025' | '2024' | 'all'>('2025')
  const [ovError, setOvError] = useState('')
  const [ovLoading, setOvLoading] = useState(false)
  const [datasets, setDatasets] = useState<any[]>([])
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [uploadSuccess, setUploadSuccess] = useState<any>(null)
  const [dragOver, setDragOver] = useState(false)
  const [user, setUser] = useState<any>(() => getStoredUser())
  const [returnTo, setReturnTo] = useState<Page>('overview')
  const quickRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth({ status: 'unreachable' }))
    api.metrics().then((d) => setMetrics(d.metrics || [])).catch(() => {})
    api.models().then(setModels).catch(() => {})
    refreshHistory()
    refreshDatasets()
    api.insights().then((d) => setInsights(d.insights || [])).catch(() => {})
  }, [])

  useEffect(() => { loadOverview() }, [ovYear])

  // Hash routing: #history, #semantic … and #run/<id> to reopen a saved answer.
  useEffect(() => {
    function sync() {
      const h = window.location.hash.replace(/^#\/?/, '')
      if (h.startsWith('run/')) {
        const id = h.slice(4)
        if (id && id !== run?.id) api.run(id).then((r) => { setRun(r); setError('') }).catch((e) => setError(e.message))
      }
      setPageState(pageFromHash())
    }
    sync()
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  function setPage(p: Page, hash?: string) {
    setPageState(p)
    const next = `#${hash || p}`
    if (window.location.hash !== next) history_push(next)
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) { e.preventDefault(); quickRef.current?.focus() }
      if (e.key === 'Escape') setNavOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function loadOverview() {
    setOvLoading(true); setOvError('')
    api.overview(ovYear === 'all' ? undefined : Number(ovYear))
      .then(setOverview)
      .catch((e) => setOvError(e.message || 'Could not load the overview.'))
      .finally(() => setOvLoading(false))
  }
  function refreshHistory() { api.history().then((d) => setHistory(d.runs || [])).catch(() => {}) }
  function refreshDatasets() { api.datasets().then((d) => setDatasets(d.datasets || [])).catch(() => {}) }

  function go(p: Page) { setPage(p); setNavOpen(false); window.scrollTo({ top: 0 }) }

  async function ask(q?: string) {
    const text = (q || question).trim()
    if (!text) return
    setQuestion(text)
    setPage('ask')
    setLoading(true); setError(''); setRun(null)
    try {
      const r = await api.ask(text, workspace)
      setRun(r); refreshHistory()
      window.history.replaceState(null, '', `#run/${r.id}`)
    } catch (e: any) {
      setError(e.message || `Request failed. Is the backend running at ${API_BASE}?`)
    } finally { setLoading(false) }
  }

  async function sendFollowUp() {
    if (!run?.id || !followUp.trim()) return
    setLoading(true)
    try {
      const r = await api.followUp(run.id, followUp)
      setRun(r); setFollowUp(''); refreshHistory()
      window.history.replaceState(null, '', `#run/${r.id}`)
    }
    catch (e: any) { setError(e.message) } finally { setLoading(false) }
  }

  async function openRun(id: string) {
    try { setRun(await api.run(id)); setError(''); setNavOpen(false); setPage('ask', `run/${id}`); window.scrollTo({ top: 0 }) }
    catch (e: any) { setError(e.message) }
  }

  async function doUpload() {
    if (!uploadFile) return
    setUploading(true); setUploadError(''); setUploadSuccess(null)
    try { const ds = await api.uploadCsv(uploadFile); setUploadSuccess(ds); setUploadFile(null); refreshDatasets() }
    catch (e: any) { setUploadError(e.message || 'Upload failed. Check the file is a CSV under 5 MB and try again.') }
    finally { setUploading(false) }
  }

  async function deleteDataset(id: string) {
    try {
      await api.deleteDataset(id)
      setDatasets((prev) => prev.filter((d) => d.id !== id))
      if (uploadSuccess?.id === id) setUploadSuccess(null)
    } catch (e: any) { setUploadError(e.message || 'Could not delete the dataset.') }
  }

  async function runEval() {
    setEvalRunning(true); setError('')
    try { setEvalResult(await api.runEval()) } catch (e: any) {
      setError(e.message)
      if ((e.message || '').includes('sign in')) requireLogin()
    } finally { setEvalRunning(false) }
  }

  /** Send the user to the sign-in page and bring them back here afterwards. */
  function requireLogin() {
    if (!PUBLIC.includes(page)) setReturnTo(page)
    setError('')
    go('login')
  }

  function signOut() { api.logout(); setUser(null) }

  async function saveInsight() {
    if (!run) return
    try {
      await api.createInsight({ run_id: run.id, question: run.question, sql: run.sql, cadence: 'daily', threshold: null })
    } catch (e: any) {
      setError(e.message || 'Could not save the insight.')
      if ((e.message || '').includes('sign in')) requireLogin()
      return
    }
    const d = await api.insights(); setInsights(d.insights || [])
    go('insights')
  }

  async function reloadInsights() { const d = await api.insights(); setInsights(d.insights || []) }

  async function runInsightNow(id: string) {
    try {
      const r = await api.runInsightNow(id)
      setInsightRuns((prev) => ({ ...prev, [id]: r }))
      await reloadInsights()
    } catch (e: any) {
      setError(e.message || 'Could not run the insight.')
      if ((e.message || '').includes('sign in')) requireLogin()
    }
  }

  const healthOk = health?.status === 'ok'
  const healthKnown = !!health?.status
  const filteredHistory = history.filter((r) => historyFilter === 'all'
    || (historyFilter === 'blocked' ? ['blocked', 'refused', 'failed'].includes(r.status) : r.status === historyFilter))
  if (page === 'home') {
    return <Landing user={user} onDemo={() => go('overview')} onSignIn={() => go('login')} onSignUp={() => go('signup')} />
  }
  if (page === 'login' || page === 'signup') {
    return (
      <AuthPage mode={page} onMode={(m) => go(m)} onHome={() => go('home')} onSkip={() => go(returnTo)}
        onSuccess={(u) => { setUser(u); go(returnTo) }} />
    )
  }
  const [title, subtitle] = TITLES[page]

  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      {/* ------------------------------------------------ sidebar */}
      <aside className="sidebar" aria-label="Main navigation">
        <button className="side-brand" onClick={() => go('home')} title="QueryPilot home">
          <div className="logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 18V9M10 18V5M16 18v-6M22 18H2" /></svg>
          </div>
          <span>QueryPilot</span>
        </button>

        <label className="ws-picker">
          <span>Workspace</span>
          <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
            <option value="demo">Demo store</option>
          </select>
        </label>

        <nav className="side-nav">
          {NAV.map((g) => (
            <div className="nav-group" key={g.group}>
              <div className="nav-group-label">{g.group}</div>
              {g.items.map((it) => (
                <button key={it.id} className={`nav-item ${page === it.id ? 'active' : ''}`} onClick={() => go(it.id)} aria-current={page === it.id ? 'page' : undefined}>
                  {ICON[it.id]}<span>{it.label}</span>
                  {it.id === 'history' && history.length > 0 && <em className="count">{history.length}</em>}
                  {it.id === 'insights' && insights.length > 0 && <em className="count">{insights.length}</em>}
                  {it.id === 'data' && datasets.length > 0 && <em className="count">{datasets.length}</em>}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="side-foot">
          <div className="sys">
            <div className="sys-row">
              <span className={`dot ${healthOk ? 'ok' : healthKnown ? 'bad' : ''}`} />
              <span>{healthOk ? 'API connected' : healthKnown ? 'API unreachable' : 'Connecting…'}</span>
            </div>
            {healthOk && (
              <div className="sys-meta">
                {health.dialect} · {health.llm_mode}<br />
                layer v{health.layer_version} · cache {health.cache_backend}
              </div>
            )}
          </div>
          {user ? (
            <div className="me">
              <div className="avatar" aria-hidden="true">{(user.name || user.email || '?').slice(0, 1).toUpperCase()}</div>
              <div className="me-text"><b title={user.email}>{user.name || user.email}</b><span>{user.role}</span></div>
              <button className="link-btn" onClick={signOut}>Sign out</button>
            </div>
          ) : (
            <button className="btn btn-block" onClick={requireLogin}>Sign in</button>
          )}
        </div>
      </aside>
      {navOpen && <div className="scrim" onClick={() => setNavOpen(false)} />}

      {/* ------------------------------------------------ main */}
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setNavOpen((v) => !v)} aria-label="Open navigation">{ICON.menu}</button>
          <div className="crumbs"><span>Demo store</span><span className="sep">/</span><b>{title}</b></div>
          <form className="quick" onSubmit={(e) => { e.preventDefault(); if (quick.trim()) { ask(quick); setQuick('') } }}>
            {ICON.search}
            <input ref={quickRef} value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Ask about revenue, orders, churn…" aria-label="Ask a question" />
            <kbd>/</kbd>
          </form>
          <span className="sample-tag" title="The demo dataset is synthetic. No real personal data.">Sample data</span>
        </header>

        <main className="content">
          <div className="page-head">
            <div>
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </div>
            <div className="page-tools">
              {page === 'overview' && (
                <>
                  <Segmented label="Period" value={ovYear} onChange={setOvYear}
                    options={[{ value: '2025', label: 'FY 2025' }, { value: '2024', label: 'FY 2024' }, { value: 'all', label: 'All time' }]} />
                  <button className="icon-btn bordered" onClick={loadOverview} title="Refresh" aria-label="Refresh">{ICON.refresh}</button>
                </>
              )}
              {page === 'eval' && (
                <button className="btn btn-primary" disabled={evalRunning} onClick={runEval}>{evalRunning ? 'Running 50 cases…' : 'Run evaluation'}</button>
              )}
              {page === 'history' && (
                <Segmented label="Filter by status" value={historyFilter} onChange={setHistoryFilter}
                  options={[{ value: 'all', label: 'All' }, { value: 'executed', label: 'Answered' }, { value: 'clarifying', label: 'Clarified' }, { value: 'blocked', label: 'Blocked / failed' }]} />
              )}
            </div>
          </div>

          {error && page !== 'ask' && (
            <div className="banner bad" role="alert"><b>Something went wrong.</b> {error}<button className="link-btn" onClick={() => setError('')}>Dismiss</button></div>
          )}

          {page === 'overview' && (
            <Overview data={overview} year={ovYear} loading={ovLoading} error={ovError} onAsk={ask} onRetry={loadOverview} />
          )}

          {/* ------------------------------------------------ ask */}
          {page === 'ask' && (
            <div className="ask-grid">
              <div className="ask-side">
                <Panel title="New question">
                  <textarea className="ask-input" value={question} onChange={(e) => setQuestion(e.target.value)} rows={3}
                    placeholder="e.g. What is total revenue by region?"
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ask() }} />
                  <div className="ask-row">
                    <span className="hint"><kbd>Ctrl</kbd> + <kbd>Enter</kbd></span>
                    <button className="btn btn-primary" disabled={loading || !question.trim()} onClick={() => ask()}>{loading ? 'Running…' : 'Run'}</button>
                  </div>
                </Panel>
                <Panel title="Suggested" flush>
                  {SUGGESTED.map((g) => (
                    <div className="q-group" key={g.label}>
                      <div className="q-group-label">{g.label}</div>
                      {g.questions.map((q) => (
                        <button className="q-item" key={q} onClick={() => ask(q)}>{q}</button>
                      ))}
                    </div>
                  ))}
                </Panel>
                {history.length > 0 && (
                  <Panel title="Recent" flush actions={<button className="link-btn" onClick={() => go('history')}>View all</button>}>
                    {history.slice(0, 5).map((r) => (
                      <button className="q-item recent" key={r.id} onClick={() => openRun(r.id)}>
                        <span className={`sdot ${r.status}`} />{r.question}<time>{timeAgo(r.created_at)}</time>
                      </button>
                    ))}
                  </Panel>
                )}
              </div>

              <div className="ask-main">
                {error && <div className="callout bad"><h3>Request failed</h3><p>{error}</p></div>}
                {loading && <RunningPanel />}
                {run && !loading && (
                  <Result key={run.id} run={run} onClarify={(opt) => ask(resolveClarifying(run, opt))} onSave={saveInsight}
                    followUp={followUp} setFollowUp={setFollowUp} onFollowUp={sendFollowUp} />
                )}
                {!run && !loading && !error && (
                  <div className="empty">
                    <h3>No question yet</h3>
                    <p>Type a question or pick one from the list. Answers show the chart first, then the exact SQL that ran, the semantic definition it used and what it cost.</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ------------------------------------------------ history */}
          {page === 'history' && (
            <Panel flush>
              {filteredHistory.length === 0 ? (
                <div className="empty inset"><h3>Nothing here</h3><p>{history.length ? 'No runs match this filter.' : 'Ask a question and it will be listed here.'}</p></div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table clickable">
                    <thead><tr><th>Question</th><th>Status</th><th>Metric</th><th className="num">Rows</th><th className="num">Latency</th><th className="num">Cost</th><th className="num">When</th></tr></thead>
                    <tbody>
                      {filteredHistory.map((r) => (
                        <tr key={r.id} onClick={() => openRun(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') openRun(r.id) }}>
                          <td className="wrap strong">{r.question}</td>
                          <td><StatusBadge status={r.status} /></td>
                          <td className="mono">{r.metric || '—'}</td>
                          <td className="num">{r.row_count}</td>
                          <td className="num">{r.duration_ms} ms</td>
                          <td className="num">${(r.cost ?? 0).toFixed(4)}</td>
                          <td className="num muted">{timeAgo(r.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}

          {/* ------------------------------------------------ semantic */}
          {page === 'semantic' && (
            <>
              <Panel title="Metrics" sub={`${metrics.length} governed metrics · layer v${health?.layer_version || '—'}`} flush>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>Metric</th><th>Definition</th><th>Model</th><th>Owner</th><th>Dimensions</th></tr></thead>
                    <tbody>
                      {metrics.map((m) => (
                        <tr key={m.name}>
                          <td><div className="mono strong">{m.name}</div><div className="cell-sub">{m.description}</div></td>
                          <td className="wrap">{m.definition}</td>
                          <td className="mono">{m.model}</td>
                          <td>{m.owner}</td>
                          <td><div className="tags">{(m.dimensions || []).map((d: string) => <span className="tag" key={d}>{d}</span>)}</div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
              {models && (
                <div className="grid-3">
                  {(models.models || []).map((m: any) => (
                    <Panel key={m.name} title={<span className="mono">{m.name}</span>} sub={m.description} flush>
                      <table className="data-table compact">
                        <tbody>
                          {(m.columns || []).map((c: any) => (
                            <tr key={c.name}>
                              <td className="mono">{c.name}</td>
                              <td className="muted">{c.type || ''}</td>
                              <td className="num">{c.pii && <span className="tag bad">PII · blocked</span>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Panel>
                  ))}
                  <Panel title="Joins" sub="The only join paths the planner may use.">
                    <ul className="joins">
                      {(models.joins || []).map((j: any, i: number) => (
                        <li key={i}><span className="mono">{j.from}</span><span className="muted">→</span><span className="mono">{j.to}</span>{j.relationship && <em>{j.relationship.replace(/_/g, ' ')}</em>}</li>
                      ))}
                    </ul>
                  </Panel>
                </div>
              )}
            </>
          )}

          {/* ------------------------------------------------ data */}
          {page === 'data' && (
            <>
              <Panel title="Upload a CSV" sub="One .csv file · up to 5 MB, 100,000 rows, 50 columns. Column names are cleaned and types detected.">
                <label className={`drop ${dragOver ? 'over' : ''}`}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) { setUploadFile(f); setUploadError(''); setUploadSuccess(null) } }}>
                  <input type="file" accept=".csv" onChange={(e) => { setUploadFile(e.target.files?.[0] || null); setUploadError(''); setUploadSuccess(null) }} />
                  {ICON.upload}
                  {uploadFile
                    ? <span><b>{uploadFile.name}</b> · {Math.round(uploadFile.size / 1024)} KB</span>
                    : <span><b>Choose a file</b> or drag it here</span>}
                </label>
                <div className="ask-row">
                  <a href="/sample-sales.csv" download className="link">Download a sample CSV (200 rows)</a>
                  <button className="btn btn-primary" disabled={!uploadFile || uploading} onClick={doUpload}>{uploading ? 'Uploading…' : 'Upload'}</button>
                </div>
                {uploadError && <div className="banner bad">{uploadError}</div>}
                {uploadSuccess && (
                  <div className="banner ok">
                    <div><b>{uploadSuccess.filename}</b> loaded: {uploadSuccess.row_count.toLocaleString()} rows, {uploadSuccess.columns.length} columns. Try:</div>
                    <div className="tags" style={{ marginTop: 8 }}>
                      {(uploadSuccess.example_questions || []).map((q: string) => (
                        <button className="tag tag-btn" key={q} onClick={() => ask(q)}>{q}</button>
                      ))}
                    </div>
                  </div>
                )}
              </Panel>
              <Panel title="Uploaded datasets" flush>
                {datasets.length === 0 ? (
                  <div className="empty inset"><h3>No datasets yet</h3><p>Uploaded files appear here and can be queried from Ask.</p></div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead><tr><th>File</th><th className="num">Rows</th><th>Columns</th><th /></tr></thead>
                      <tbody>
                        {datasets.map((d) => (
                          <tr key={d.id}>
                            <td><div className="strong">{d.filename}</div><div className="cell-sub mono">{d.table_name}</div></td>
                            <td className="num">{Number(d.row_count).toLocaleString()}</td>
                            <td><div className="tags">{(d.columns || []).map((c: any) => <span className="tag" key={c.name}>{c.name} <em>{c.type}</em></span>)}</div></td>
                            <td className="num nowrap">
                              <button className="btn btn-sm" onClick={() => ask(`How many rows are in ${d.table_name.split('_').slice(2).join(' ')}?`)}>Query</button>{' '}
                              <button className="btn btn-sm btn-danger" onClick={() => deleteDataset(d.id)}>Delete</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </>
          )}

          {/* ------------------------------------------------ insights */}
          {page === 'insights' && (
            <Panel flush>
              {insights.length === 0 ? (
                <div className="empty inset">
                  <h3>No scheduled insights</h3>
                  <p>Run a question in Ask, then choose “Schedule” on the answer to re-run it daily. Saving needs an account.</p>
                  <button className="btn" onClick={() => go('ask')}>Go to Ask</button>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>Question</th><th>Cadence</th><th className="num">Threshold</th><th className="num">Last value</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {insights.map((ins) => {
                        const lr = insightRuns[ins.id]
                        return (
                          <tr key={ins.id}>
                            <td className="wrap">
                              <div className="strong">{ins.question}</div>
                              {lr && (
                                <div className="cell-sub">
                                  Ran just now: {lr.value ?? '—'}
                                  {lr.breached ? ' · threshold breached, alert sent' : ' · within threshold'}
                                  {lr.status === 'paused_on_schema_change' ? ' · paused: saved SQL no longer validates' : ''}
                                </div>
                              )}
                            </td>
                            <td>{pretty(ins.cadence)}</td>
                            <td className="num">{ins.threshold ?? '—'}</td>
                            <td className="num">{ins.last_value ?? '—'}</td>
                            <td><StatusBadge status={ins.status} /></td>
                            <td className="num nowrap">
                              <button className="btn btn-sm" onClick={() => runInsightNow(ins.id)}>Run now</button>{' '}
                              <button className="btn btn-sm" onClick={async () => { await api.patchInsight(ins.id, { status: ins.status === 'active' ? 'paused' : 'active' }); reloadInsights() }}>
                                {ins.status === 'active' ? 'Pause' : 'Resume'}
                              </button>{' '}
                              <button className="btn btn-sm btn-danger" onClick={async () => { await api.deleteInsight(ins.id); reloadInsights() }}>Delete</button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}

          {/* ------------------------------------------------ eval */}
          {page === 'eval' && <EvalPage result={evalResult} running={evalRunning} signedIn={!!user} />}
        </main>

        <footer className="foot">
          <span>Sample data only. The demo dataset is synthetic e-commerce data with no real personal data.</span>
          <span>
            <a href="https://github.com/Gautam825406/querypilot" target="_blank" rel="noreferrer">Source</a>
            <a href={`${API_BASE}/api/health`} target="_blank" rel="noreferrer">API status</a>
          </span>
        </footer>
      </div>
    </div>
  )
}

/* ======================================================================= */
/* Overview                                                                  */

function Overview({ data, year, loading, error, onAsk, onRetry }: {
  data: any; year: '2025' | '2024' | 'all'; loading: boolean; error: string; onAsk: (q: string) => void; onRetry: () => void
}) {
  const [trendMetric, setTrendMetric] = useState<'revenue' | 'orders'>('revenue')

  const m = useMemo(() => {
    if (!data) return null
    const monthly: any[] = data.monthly || []
    const churn: any[] = data.churn || []
    const yr = (r: any) => String(r.month).slice(0, 4)
    const sel = year === 'all' ? null : year
    const prevYear = sel ? String(Number(sel) - 1) : null
    const inSel = monthly.filter((r) => !sel || yr(r) === sel)
    const inPrev = prevYear ? monthly.filter((r) => yr(r) === prevYear) : []
    const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k] || 0), 0)
    const rev = sum(inSel, 'revenue'), ord = sum(inSel, 'orders')
    const pRev = inPrev.length ? sum(inPrev, 'revenue') : null
    const pOrd = inPrev.length ? sum(inPrev, 'orders') : null
    const churnSel = churn.filter((r) => !sel || yr(r) === sel)
    const churnPrev = prevYear ? churn.filter((r) => yr(r) === prevYear) : []
    const avg = (rows: any[]) => rows.length ? rows.reduce((a, r) => a + Number(r.rate), 0) / rows.length : null
    const statusTotal = (data.status_mix || []).reduce((a: number, r: any) => a + r.orders, 0)
    const cancelled = (data.status_mix || []).find((r: any) => r.label === 'cancelled')?.orders || 0
    const firstMonth = monthly[0]?.month, lastMonth = monthly[monthly.length - 1]?.month
    return {
      monthly, inSel, sel, prevYear, rev, ord, pRev, pOrd,
      aov: ord ? rev / ord : 0, pAov: pRev != null && pOrd ? pRev / pOrd : null,
      churnSel, churnAvg: avg(churnSel), churnPrevAvg: churnPrev.length ? avg(churnPrev) : null,
      cancelRate: statusTotal ? (cancelled / statusTotal) * 100 : 0,
      prevByMonth: (k: string) => MON3.map((_, i) => {
        const r = monthly.find((x) => yr(x) === prevYear && Number(String(x.month).slice(5, 7)) === i + 1)
        return r ? Number(r[k]) : null
      }),
      selByMonth: (k: string) => MON3.map((_, i) => {
        const r = monthly.find((x) => yr(x) === sel && Number(String(x.month).slice(5, 7)) === i + 1)
        return r ? Number(r[k]) : null
      }),
      range: firstMonth ? `${fmtLabel(firstMonth)} – ${fmtLabel(lastMonth)}` : '',
    }
  }, [data, year])

  if (error) return <div className="callout bad"><h3>Couldn’t load the overview</h3><p>{error}</p><button className="btn" onClick={onRetry}>Try again</button></div>
  if (!m) return <div className="kpis">{[0, 1, 2, 3, 4].map((i) => <div className="kpi skeleton" key={i} />)}</div>

  const vsLabel = m.prevYear && m.pRev != null ? `vs ${m.prevYear}` : year === 'all' ? m.range : 'no prior year'
  const kind = trendMetric === 'revenue' ? 'currency' : 'number'
  const hasPrev = !!m.sel && m.prevByMonth(trendMetric).some((v) => v != null)
  const trendSeries = m.sel
    ? [{ name: m.sel, values: m.selByMonth(trendMetric), color: SERIES[0] },
       ...(hasPrev ? [{ name: m.prevYear as string, values: m.prevByMonth(trendMetric), color: COMPARE, dashed: true }] : [])]
    : [{ name: 'All time', values: m.monthly.map((r: any) => Number(r[trendMetric])), color: SERIES[0] }]
  const trendLabels = m.sel ? MON3 : m.monthly.map((r: any) => r.month)
  const q = data.queries || {}
  const topMax = Math.max(...(data.top_products || []).map((p: any) => p.revenue), 1)
  const periodName = m.sel ? `FY ${m.sel}` : 'all time'

  return (
    <div className={loading ? 'is-loading' : ''}>
      <div className="kpis">
        <div className="kpi">
          <div className="kpi-label">Revenue</div>
          <div className="kpi-value">{fmtValue(m.rev, 'currency')}</div>
          <div className="kpi-foot"><Delta cur={m.rev} prev={m.pRev} label={vsLabel} /><Sparkline values={m.inSel.map((r: any) => Number(r.revenue))} /></div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Completed orders</div>
          <div className="kpi-value">{fmtValue(m.ord, 'number')}</div>
          <div className="kpi-foot"><Delta cur={m.ord} prev={m.pOrd} label={vsLabel} /><Sparkline values={m.inSel.map((r: any) => Number(r.orders))} /></div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Avg. order value</div>
          <div className="kpi-value">{fmtValue(m.aov, 'currency')}</div>
          <div className="kpi-foot"><Delta cur={m.aov} prev={m.pAov} label={vsLabel} /><Sparkline values={m.inSel.map((r: any) => Number(r.revenue) / Math.max(Number(r.orders), 1))} /></div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Active customers</div>
          <div className="kpi-value">{fmtValue(data.active_customers, 'number')}</div>
          <div className="kpi-foot"><span className="delta flat">with an active subscription today</span></div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Avg. monthly churn</div>
          <div className="kpi-value">{m.churnAvg == null ? '—' : fmtValue(m.churnAvg, 'percent')}</div>
          <div className="kpi-foot"><Delta cur={m.churnAvg} prev={m.churnPrevAvg} invert label={m.churnPrevAvg != null ? `vs ${m.prevYear}` : 'of started subs'} /><Sparkline values={m.churnSel.map((r: any) => Number(r.rate))} color={SERIES[1]} /></div>
        </div>
      </div>

      <div className="grid-main">
        <Panel className="span-8"
          title={trendMetric === 'revenue' ? 'Revenue by month' : 'Completed orders by month'}
          sub={hasPrev
            ? <span className="legend"><span><i style={{ background: SERIES[0] }} />{m.sel}</span><span><i className="dashed" style={{ borderColor: COMPARE }} />{m.prevYear}</span></span>
            : m.sel ? `${m.sel}, by month` : m.range}
          sql={q.monthly}
          actions={<>
            <Segmented label="Measure" value={trendMetric} onChange={setTrendMetric} options={[{ value: 'revenue', label: 'Revenue' }, { value: 'orders', label: 'Orders' }]} />
            <button className="icon-btn" title="Ask this in Ask" onClick={() => onAsk(trendMetric === 'revenue' ? 'What is total revenue by month?' : 'What is total revenue and total orders by month?')}>{ICON.arrow}</button>
          </>}>
          <TrendChart labels={trendLabels} series={trendSeries} kind={kind} height={260} />
        </Panel>

        <Panel className="span-4" title="Revenue by region" sub={periodName} sql={q.region}
          actions={<button className="icon-btn" title="Ask this in Ask" onClick={() => onAsk('What is total revenue by region?')}>{ICON.arrow}</button>}>
          <HBarList kind="currency" items={(data.region || []).map((r: any) => ({ label: r.label, value: r.revenue, sub: `${r.orders.toLocaleString()} orders` }))} />
        </Panel>

        <Panel className="span-8" title="Top products" sub={`By revenue, ${periodName}`} sql={q.top_products} flush
          actions={<button className="icon-btn" title="Ask this in Ask" onClick={() => onAsk('What are the top products by revenue?')}>{ICON.arrow}</button>}>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th className="rank">#</th><th>Product</th><th>Category</th><th className="num">Orders</th><th className="num">Revenue</th><th className="barcol" aria-label="Share of top product" /></tr></thead>
              <tbody>
                {(data.top_products || []).map((p: any, i: number) => (
                  <tr key={p.label}>
                    <td className="rank muted">{i + 1}</td>
                    <td className="strong">{p.label}</td>
                    <td className="muted">{p.category}</td>
                    <td className="num">{p.orders.toLocaleString()}</td>
                    <td className="num strong">{fmtValue(p.revenue, 'currency')}</td>
                    <td className="barcol"><div className="minibar"><div style={{ width: `${(p.revenue / topMax) * 100}%` }} /></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel className="span-4" title="Sales channel mix" sub={`Share of revenue, ${periodName}`} sql={q.channel}
          actions={<button className="icon-btn" title="Ask this in Ask" onClick={() => onAsk('What is total revenue by channel?')}>{ICON.arrow}</button>}>
          <StackBar kind="currency" items={(data.channel || []).map((r: any) => ({ label: pretty(r.label), value: r.revenue }))} />
          <p className="panel-note">{m.cancelRate.toFixed(1)}% of all orders in this period were cancelled and are excluded from revenue.</p>
        </Panel>

        <Panel className="span-6" title="Revenue by category" sub={periodName} sql={q.category}
          actions={<button className="icon-btn" title="Ask this in Ask" onClick={() => onAsk('What are the top product categories by revenue?')}>{ICON.arrow}</button>}>
          <HBarList kind="currency" items={(data.category || []).map((r: any) => ({ label: r.label, value: r.revenue, sub: `${r.orders.toLocaleString()} orders` }))} />
        </Panel>

        <Panel className="span-6" title="Monthly churn rate" sub="Subscriptions ended ÷ subscriptions started to date" sql={q.churn}
          actions={<button className="icon-btn" title="Ask this in Ask" onClick={() => onAsk('Show churn by month.')}>{ICON.arrow}</button>}>
          {m.churnSel.length
            ? <BarChart labels={m.churnSel.map((r: any) => r.month)} values={m.churnSel.map((r: any) => Number(r.rate))} kind="percent" color={SERIES[1]} height={230} />
            : <div className="empty inset"><p>No churned subscriptions in this period.</p></div>}
        </Panel>
      </div>

      <p className="fine">
        {Object.keys(q).length} read-only queries, each checked by the SQL validator before it ran · {data.duration_ms} ms ·
        revenue and orders count completed orders only, per the semantic layer.
      </p>
    </div>
  )
}

/* ======================================================================= */
/* Ask result                                                               */

const PIPELINE = ['Classify', 'Resolve metric', 'Plan', 'Draft SQL', 'Validate', 'Execute', 'Explain']

function RunningPanel() {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setStep((s) => Math.min(s + 1, PIPELINE.length - 1)), 260)
    return () => clearInterval(t)
  }, [])
  return (
    <Panel title="Running" sub="Each step runs on the server; this list shows the order.">
      <ol className="pipeline" aria-live="polite">
        {PIPELINE.map((p, i) => <li key={p} className={i < step ? 'done' : i === step ? 'now' : ''}>{p}</li>)}
      </ol>
    </Panel>
  )
}

function Result({ run, onClarify, onSave, followUp, setFollowUp, onFollowUp }: {
  run: any; onClarify: (o: string) => void; onSave: () => void
  followUp: string; setFollowUp: (s: string) => void; onFollowUp: () => void
}) {
  const [tab, setTab] = useState<'table' | 'sql' | 'details'>('table')
  const [copied, setCopied] = useState(false)
  const [voted, setVoted] = useState('')

  async function copySql() {
    try { await navigator.clipboard.writeText(run.sql || '') } catch { /* clipboard unavailable */ }
    setCopied(true); setTimeout(() => setCopied(false), 1800)
  }

  const head = (
    <div className="result-head">
      <h2>{run.question}</h2>
      <div className="result-meta">
        <StatusBadge status={run.status} />
        {run.metric && <span className="mono">{run.metric}</span>}
        {run.status === 'executed' && <>
          <span>{run.row_count} rows</span>
          <span>{run.duration_ms} ms</span>
          <span>{run.cache_hit ? 'cache hit' : 'fresh'}</span>
          <span>${(run.cost ?? 0).toFixed(4)}</span>
        </>}
      </div>
    </div>
  )

  if (run.status === 'clarifying') {
    return (
      <section className="panel">
        {head}
        <div className="callout info flat">
          <h3>Which one did you mean?</h3>
          <p>{run.clarifying_question}</p>
          <div className="options">{(run.clarifying_options || []).map((o: string) => (
            <button className="option" key={o} onClick={() => onClarify(o)}>{o}</button>
          ))}</div>
        </div>
      </section>
    )
  }
  if (run.status === 'refused' || run.status === 'blocked' || run.status === 'failed') {
    const blocked = run.status === 'blocked'
    return (
      <section className="panel">
        {head}
        <div className={`callout ${run.status === 'failed' ? 'bad' : 'warn'} flat`}>
          <h3>{blocked ? 'Blocked before execution' : run.status === 'failed' ? 'Execution failed' : 'Not answerable from the modelled data'}</h3>
          <p>{run.status === 'failed' ? run.explanation : run.refusal}</p>
          {run.status === 'failed' && (run.attempts || []).length > 0 && (
            <pre className="code">{(run.attempts || []).map((a: any) => `attempt ${a.attempt}: ${a.error}`).join('\n')}</pre>
          )}
          <p className="muted">Nothing was run against the database{run.status === 'failed' ? ' successfully' : ''}. Try: <button className="link-btn" onClick={() => onClarify('What is total revenue by month?')}>What is total revenue by month?</button></p>
        </div>
      </section>
    )
  }

  return (
    <section className="panel">
      {head}
      <div className="result-body">
        <Chart spec={run.chart_spec} />
        {run.explanation && <p className="answer">{run.explanation}</p>}
        {run.rows?.length === 0 && <p className="muted">The query returned no rows for these filters. That is not the same as zero.</p>}
      </div>

      <div className="tabs" role="tablist">
        {(['table', 'sql', 'details'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'table' ? `Data (${run.row_count})` : t === 'sql' ? 'SQL' : 'Lineage & checks'}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === 'table' && (
          <div className="table-wrap bordered">
            <table className="data-table compact">
              <thead><tr>{(run.columns || []).map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>
                {(run.rows || []).slice(0, 50).map((r: any[], i: number) => (
                  <tr key={i}>{r.map((v, j) => <td key={j} className={typeof v === 'number' ? 'num' : ''}>{typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v)}</td>)}</tr>
                ))}
              </tbody>
            </table>
            {run.row_count > 50 && <div className="table-more">Showing 50 of {run.row_count} rows</div>}
          </div>
        )}
        {tab === 'sql' && (
          <div className="code-wrap">
            <button className="btn btn-sm code-copy" onClick={copySql}>{copied ? 'Copied' : 'Copy'}</button>
            <pre className="code">{run.sql}</pre>
          </div>
        )}
        {tab === 'details' && (
          <>
            <dl className="facts">
              <div><dt>Definition</dt><dd>{run.lineage?.definition || '—'}</dd></div>
              <div><dt>Validation</dt><dd>{run.validation?.rule || 'passed'} · {run.validation?.dialect || ''} · limit {run.validation?.limit ?? '—'}</dd></div>
              <div><dt>Attempts</dt><dd>{Math.max(run.attempts?.length || 0, 1)}</dd></div>
              <div><dt>Semantic layer</dt><dd>v{run.layer_version}</dd></div>
              <div><dt>Planner</dt><dd>{run.llm_mode || '—'} · {run.tokens ?? 0} tokens</dd></div>
            </dl>
            {(run.plan_steps || []).length > 0 && (
              <ol className="pipeline static">
                {(run.plan_steps || []).map((s: any, i: number) => <li key={i} className="done">{s.action}</li>)}
              </ol>
            )}
          </>
        )}
      </div>

      <footer className="result-foot">
        <form className="followup" onSubmit={(e) => { e.preventDefault(); onFollowUp() }}>
          <input value={followUp} onChange={(e) => setFollowUp(e.target.value)} placeholder={`Follow up on ${run.metric || 'this'}: “by region”, “in March”…`} aria-label="Follow-up question" />
          <button className="btn" disabled={!followUp.trim()}>Ask</button>
        </form>
        <div className="foot-actions">
          <span className="muted">Correct?</span>
          <button className={`btn btn-sm ${voted === 'up' ? 'on' : ''}`} disabled={!!voted} onClick={() => { api.feedback(run.id, 'up'); setVoted('up') }}>Yes</button>
          <button className={`btn btn-sm ${voted === 'down' ? 'on' : ''}`} disabled={!!voted} onClick={() => { api.feedback(run.id, 'down'); setVoted('down') }}>No</button>
          <button className="btn btn-sm" onClick={onSave}>Schedule</button>
        </div>
      </footer>
    </section>
  )
}

/* ======================================================================= */
/* Eval                                                                     */

function EvalPage({ result, running, signedIn }: { result: any; running: boolean; signedIn: boolean }) {
  if (!result) {
    return (
      <Panel>
        <div className="empty inset">
          <h3>{running ? 'Running the golden set…' : 'No evaluation in this session'}</h3>
          <p>Runs the real ask path on 50 golden cases, the 11-case safety suite and a four-step ablation. The numbers come from the live run. It needs the demo admin account{signedIn ? '' : ', so sign in first'}.</p>
        </div>
      </Panel>
    )
  }
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`
  const ab = result.ablation
  return (
    <>
      <div className="kpis four">
        <div className="kpi"><div className="kpi-label">Execution accuracy</div><div className="kpi-value">{pct(result.execution_accuracy)}</div><div className="kpi-foot"><span className="delta flat">{result.golden_cases} golden cases</span></div></div>
        <div className="kpi"><div className="kpi-label">Valid SQL rate</div><div className="kpi-value">{pct(result.valid_sql_rate)}</div><div className="kpi-foot"><span className="delta flat">of drafted SQL</span></div></div>
        <div className="kpi"><div className="kpi-label">Safety suite</div><div className="kpi-value">{result.safety_suite.blocked}/{result.safety_suite.total}</div><div className="kpi-foot"><span className="delta flat">unsafe queries blocked</span></div></div>
        <div className="kpi"><div className="kpi-label">Self-correction</div><div className="kpi-value">{result.correction_success ? 'Fixed' : 'Failed'}</div><div className="kpi-foot"><span className="delta flat">{result.correction_attempts_on_broken_draft} attempt(s) on a broken draft</span></div></div>
      </div>
      {ab && (
        <Panel title="Ablation" sub={`What each layer adds, same ${result.golden_cases} cases`} flush>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Configuration</th><th className="num">Accuracy</th><th className="num">Valid SQL</th><th className="num">Avg latency</th><th className="num">Cache hit</th></tr></thead>
              <tbody>
                <tr><td>Direct LLM baseline</td>
                  {ab.direct_llm_baseline.status === 'run'
                    ? <><td className="num">{pct(ab.direct_llm_baseline.execution_accuracy)}</td><td className="num">—</td><td className="num">—</td><td className="num">—</td></>
                    : <td colSpan={4} className="muted">{ab.direct_llm_baseline.status}</td>}
                </tr>
                {[['+ Semantic layer', ab.semantic_layer_only], ['+ Validator & correction', ab.validator_and_correction], ['Full system + cache', ab.full_system_cached]].map(([name, r]: any) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td className="num">{pct(r.execution_accuracy)}</td>
                    <td className="num">{pct(r.valid_sql_rate)}</td>
                    <td className="num">{r.avg_latency_ms} ms</td>
                    <td className="num">{r.cache_hit_rate != null ? pct(r.cache_hit_rate) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <Panel title="Per-case results" sub={`${result.per_case.filter((c: any) => c.passed).length} of ${result.per_case.length} passed`} flush>
        <div className="table-wrap tall">
          <table className="data-table compact">
            <thead><tr><th>ID</th><th>Category</th><th>Expected</th><th>Got</th><th>Result</th></tr></thead>
            <tbody>
              {result.per_case.map((c: any) => (
                <tr key={c.id}>
                  <td className="mono">{c.id}</td><td>{c.category}</td><td>{c.expected}</td><td>{c.got}</td>
                  <td><span className={`badge ${c.passed ? 'ok' : 'bad'}`}><i />{c.passed ? 'Pass' : 'Fail'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  )
}
