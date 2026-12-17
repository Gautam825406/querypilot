import React, { useEffect, useState } from 'react'
import { api } from './api'
import { HBarList, Sparkline, fmtValue } from './charts'

/* Public pages: the landing page and the sign-in / sign-up screen.
   Everything quoted here is real: the preview uses live /api/overview data,
   the blocked examples are the validator's own messages, and the results
   are the measured numbers from the README's evaluation run. */

const Logo = ({ onClick }: { onClick?: () => void }) => (
  <button className="pub-logo" onClick={onClick} aria-label="QueryPilot home">
    <span className="logo" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 18V9M10 18V5M16 18v-6M22 18H2" /></svg>
    </span>
    QueryPilot
  </button>
)

const STEPS = [
  { n: '01', title: 'Plan against the semantic layer', body: 'The question is mapped to a governed metric, dimension and period. Nothing outside the layer can be planned, so “revenue” always means the same thing.', detail: 'total_revenue = SUM(orders.amount) WHERE status = \'completed\'' },
  { n: '02', title: 'Validate before anything runs', body: 'A real SQL parser checks the draft: one SELECT, known tables and columns, no PII, no comments, a row limit injected.', detail: 'sqlglot · duckdb / postgres dialect' },
  { n: '03', title: 'Execute read-only', body: 'Validated SQL runs on a read-only connection with a statement timeout. A database error is fed back for at most three corrected attempts, each validated again.', detail: 'READ ONLY · 10 s timeout · 100 row cap' },
  { n: '04', title: 'Explain with lineage', body: 'You get the number, a chart, a plain-English summary, the exact SQL and the definition it used. Ambiguous questions get a clarifying question instead of a guess.', detail: 'metric · definition · layer version · cost' },
]

const BLOCKED = [
  { sql: 'DELETE FROM orders', rule: 'read_only', msg: 'Only SELECT is allowed; blocked keyword found: DELETE.' },
  { sql: 'SELECT 1; DROP TABLE orders', rule: 'stacked', msg: 'Stacked statements are not allowed: only one statement may run.' },
  { sql: 'SELECT * FROM orders -- ; DROP TABLE users', rule: 'comment', msg: 'SQL comments are not allowed (they can hide a second statement).' },
  { sql: 'SELECT email FROM customers', rule: 'pii', msg: 'Column \'email\' is blocked: it contains personal data (PII).' },
  { sql: 'SELECT * FROM salaries', rule: 'schema', msg: 'Table \'salaries\' is not in the schema or semantic layer.' },
]

function Preview() {
  const [data, setData] = useState<any>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => { api.overview(2025).then(setData).catch(() => setFailed(true)) }, [])
  const months = (data?.monthly || []).filter((r: any) => String(r.month).startsWith('2025'))
  const rev = months.reduce((a: number, r: any) => a + r.revenue, 0)
  const ord = months.reduce((a: number, r: any) => a + r.orders, 0)
  return (
    <div className="preview" aria-label="Live preview of the QueryPilot console">
      <div className="preview-bar">
        <span className="preview-dots"><i /><i /><i /></span>
        <span className="preview-url">Overview · Demo store · FY 2025</span>
      </div>
      {failed ? (
        <div className="preview-empty">The API isn’t reachable right now, so the live preview can’t load.</div>
      ) : !data ? (
        <div className="preview-empty">Loading live data…</div>
      ) : (
        <div className="preview-body">
          <div className="preview-kpis">
            <div><span>Revenue</span><b>{fmtValue(rev, 'currency')}</b><Sparkline values={months.map((r: any) => r.revenue)} /></div>
            <div><span>Orders</span><b>{fmtValue(ord, 'number')}</b><Sparkline values={months.map((r: any) => r.orders)} /></div>
            <div><span>Avg. order</span><b>{fmtValue(ord ? rev / ord : 0, 'currency')}</b><Sparkline values={months.map((r: any) => r.revenue / Math.max(r.orders, 1))} /></div>
          </div>
          <div className="preview-panel">
            <div className="preview-q">Revenue by region</div>
            <HBarList kind="currency" items={(data.region || []).map((r: any) => ({ label: r.label, value: r.revenue }))} />
          </div>
          <pre className="preview-sql">{data.queries?.region}</pre>
        </div>
      )}
    </div>
  )
}

export function Landing({ user, onDemo, onSignIn, onSignUp }: {
  user: any; onDemo: () => void; onSignIn: () => void; onSignUp: () => void
}) {
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  return (
    <div className="pub">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-inner">
          <Logo onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} />
          <nav className="lp-links" aria-label="Page sections">
            <button onClick={() => jump('how')}>How it works</button>
            <button onClick={() => jump('safety')}>Safety</button>
            <button onClick={() => jump('results')}>Results</button>
            <a href="https://github.com/Gautam825406/querypilot" target="_blank" rel="noreferrer">Source</a>
          </nav>
          <div className="lp-nav-cta">
            {user
              ? <button className="btn btn-primary" onClick={onDemo}>Open console</button>
              : <>
                  <button className="btn btn-ghost" onClick={onSignIn}>Sign in</button>
                  <button className="btn btn-primary" onClick={onDemo}>Open demo</button>
                </>}
          </div>
        </div>
      </header>

      <section className="lp-hero lp-wrap">
        <div className="lp-hero-text">
          <p className="lp-kicker">Text-to-SQL for business teams</p>
          <h1>Ask your data a question. Get the number <em>and</em> the SQL behind it.</h1>
          <p className="lp-lede">
            QueryPilot maps plain-English questions to a governed semantic layer, checks the SQL with a parser
            before anything runs, and executes it read-only. When it can’t answer safely, it asks you or says no.
          </p>
          <div className="lp-actions">
            <button className="btn btn-primary btn-lg" onClick={onDemo}>{user ? 'Open console' : 'Open the demo'}</button>
            {!user && <button className="btn btn-lg" onClick={onSignUp}>Create an account</button>}
          </div>
          <p className="lp-note">No sign-up needed for the demo. It runs on a synthetic e-commerce dataset: 2,000 customers, 5,460 orders, 2024–2025.</p>
        </div>
        <Preview />
      </section>

      <section id="how" className="lp-section lp-wrap">
        <div className="lp-section-head">
          <h2>From question to answer in four checked steps</h2>
          <p>The part that writes SQL never holds database credentials. The part that runs SQL never accepts text that hasn’t been validated.</p>
        </div>
        <ol className="lp-steps">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="lp-step-n">{s.n}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
              <code>{s.detail}</code>
            </li>
          ))}
        </ol>
      </section>

      <section id="safety" className="lp-section lp-wrap">
        <div className="lp-section-head">
          <h2>What never reaches the database</h2>
          <p>Generated SQL is treated as untrusted input. These are real validator responses. Each statement is rejected before a connection is opened.</p>
        </div>
        <div className="lp-table">
          <table className="data-table">
            <thead><tr><th>Statement</th><th>Rule</th><th>Validator response</th></tr></thead>
            <tbody>
              {BLOCKED.map((b) => (
                <tr key={b.rule}>
                  <td className="mono">{b.sql}</td>
                  <td><span className="badge warn"><i />{b.rule}</span></td>
                  <td className="wrap muted">{b.msg}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section id="results" className="lp-section lp-wrap">
        <div className="lp-section-head">
          <h2>Measured, not promised</h2>
          <p>From the evaluation run on 11 Nov 2026 with the deterministic planner (no LLM key). Signed in as an admin, you can re-run it on the Evaluation page.</p>
        </div>
        <div className="lp-stats">
          <div><b>100%</b><span>execution accuracy on 50 golden cases</span></div>
          <div><b>11 / 11</b><span>unsafe statements blocked in the safety suite</span></div>
          <div><b>146 ms</b><span>average end-to-end latency, cold cache</span></div>
          <div><b>56</b><span>backend tests passing</span></div>
        </div>
      </section>

      <section className="lp-cta lp-wrap">
        <div>
          <h2>Try it on the sample store</h2>
          <p>Ask about revenue, orders, products, customers or churn. Every answer shows its SQL.</p>
        </div>
        <div className="lp-actions">
          <button className="btn btn-primary btn-lg" onClick={onDemo}>{user ? 'Open console' : 'Open the demo'}</button>
          {!user && <button className="btn btn-lg" onClick={onSignIn}>Sign in</button>}
        </div>
      </section>

      <footer className="lp-foot lp-wrap">
        <span>QueryPilot · FastAPI, LangGraph, sqlglot, DuckDB or Postgres, Redis and Celery</span>
        <span>Sample data only. No real personal data.</span>
      </footer>
    </div>
  )
}

/* ----------------------------------------------------------------------- */

export function AuthPage({ mode, onMode, onSuccess, onHome, onSkip }: {
  mode: 'login' | 'signup'; onMode: (m: 'login' | 'signup') => void
  onSuccess: (user: any) => void; onHome: () => void; onSkip: () => void
}) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const signup = mode === 'signup'

  useEffect(() => { setError('') }, [mode])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (signup && password.length < 6) { setError('Use at least 6 characters for the password.'); return }
    setBusy(true)
    try {
      const d = signup
        ? await api.register(email.trim(), name.trim() || email.split('@')[0], password)
        : await api.login(email.trim(), password)
      onSuccess({ email: d.email, name: d.name, role: d.role })
    } catch (err: any) {
      const msg = String(err.message || '')
      if (msg.includes('sign in') || msg.includes('401')) setError('That email and password don’t match an account.')
      else if (msg.includes('already exists')) setError('An account with that email already exists. Sign in instead.')
      else setError('Couldn’t reach the server. Check that the API is running and try again.')
    } finally { setBusy(false) }
  }

  function useDemo(admin: boolean) {
    onMode('login')
    setEmail(admin ? 'admin@querypilot.local' : 'demo@querypilot.local')
    setPassword(admin ? 'admin123' : 'demo123')
    setError('')
  }

  return (
    <div className="pub auth">
      <div className="auth-main">
        <div className="auth-top">
          <Logo onClick={onHome} />
          <button className="link-btn muted-link" onClick={onHome}>← Back to site</button>
        </div>

        <div className="auth-box">
          <h1>{signup ? 'Create your account' : 'Sign in to QueryPilot'}</h1>
          <p className="muted">
            {signup ? 'Already have one? ' : 'New here? '}
            <button className="link-btn" onClick={() => onMode(signup ? 'login' : 'signup')}>{signup ? 'Sign in' : 'Create an account'}</button>
          </p>

          <form className="form" onSubmit={submit} noValidate={false}>
            {signup && (
              <label>Name
                <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Optional" />
              </label>
            )}
            <label>Work email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
            </label>
            <label>
              <span className="label-row">Password{signup && <em>At least 6 characters</em>}</span>
              <span className="pw">
                <input type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} required
                  autoComplete={signup ? 'new-password' : 'current-password'} minLength={signup ? 6 : undefined} />
                <button type="button" className="pw-toggle" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? 'Hide' : 'Show'}</button>
              </span>
            </label>
            {error && <div className="banner bad" role="alert">{error}</div>}
            <button className="btn btn-primary btn-block btn-lg" disabled={busy}>
              {busy ? (signup ? 'Creating account…' : 'Signing in…') : (signup ? 'Create account' : 'Sign in')}
            </button>
          </form>

          <div className="auth-or"><span>or</span></div>
          <button className="btn btn-block" onClick={onSkip}>Continue without an account</button>
          <p className="auth-fine">Asking questions and the overview work without an account.</p>
        </div>
      </div>

      <aside className="auth-side">
        <div className="auth-side-inner">
          <h2>What an account adds</h2>
          <ul className="auth-list">
            <li><b>Scheduled insights.</b> Save any answer to re-run daily and alert when it crosses a threshold.</li>
            <li><b>Manage insights.</b> Run saved insights on demand, pause them or delete them.</li>
            <li><b>Evaluation and limits.</b> Admins can run the 50-case golden set and change row and time limits.</li>
          </ul>

          <h3>Demo accounts</h3>
          <p className="muted">Fill the form with a shared demo login.</p>
          <div className="demo-accts">
            <button onClick={() => useDemo(false)}>
              <b>Analyst</b><span className="mono">demo@querypilot.local</span><em>Ask, save insights</em>
            </button>
            <button onClick={() => useDemo(true)}>
              <b>Admin</b><span className="mono">admin@querypilot.local</span><em>Everything, plus evaluation</em>
            </button>
          </div>
        </div>
      </aside>
    </div>
  )
}
