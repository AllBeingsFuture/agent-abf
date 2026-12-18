import { ui, uiLabel, locale } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Github, LoaderCircle, Lock, RefreshCw, Search, Star, X } from 'lucide-react'
import './githubRepos.css'

type RepoPage = { items: { repo: string; description: string; private: boolean; stars: number }[]; hasMore: boolean }
type Tab = 'mine' | 'search' | 'direct'
const tabs: Record<Tab, string> = { mine: '我的仓库', search: '全站搜索', direct: '按地址克隆' }
const errorMessage = (error: unknown) => String(error).replace(/^.*?Error: (?:Error: )?/, '')
  .replace(/^Error invoking remote method .*?Error: /, '')

export function GitHubRepos({ onOpen }: { onOpen: (projectId: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [login, setLogin] = useState('')
  const [authError, setAuthError] = useState('')
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('mine')
  const [loading, setLoading] = useState(false)
  const [cloning, setCloning] = useState('')
  const [results, setResults] = useState<RepoPage>()
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [direct, setDirect] = useState('')
  const version = useRef(0)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  async function refresh(loadMine = false) {
    const id = ++version.current
    setLoading(true)
    setResults(undefined)
    setError('')
    setAuthError('')
    try {
      const result = await window.relay.call<{ login: string }>('githubRepos', { action: 'status' })
      if (id !== version.current) return
      setLogin(result.login)
      if (loadMine) void load('mine', 1)
    } catch (e) {
      if (id === version.current) { setLogin(''); setAuthError(errorMessage(e)) }
    } finally {
      if (id === version.current) setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    return () => { version.current++ }
  }, [])

  async function load(action: 'mine' | 'search', next: number) {
    const id = ++version.current
    setLoading(true)
    setResults(undefined)
    setError('')
    try {
      const result = await window.relay.call<RepoPage>('githubRepos', { action, page: next, query })
      if (id !== version.current) return
      setResults(result)
      setPage(next)
      list.current?.scrollTo(0, 0)
    } catch (e) {
      if (id === version.current) setError(errorMessage(e))
    } finally {
      if (id === version.current) setLoading(false)
    }
  }

  function choose(next: Tab) {
    version.current++
    setTab(next)
    setResults(undefined)
    setLoading(false)
    setError('')
    if (next === 'mine') void load('mine', 1)
    else requestAnimationFrame(() => input.current?.focus())
  }

  async function clone(value: string) {
    if (cloning || !value.trim()) return
    setCloning(value)
    setError('')
    try {
      const repo = await window.relay.call<string>('githubRepos', { action: 'resolve', repo: value })
      const project = await window.relay.call<string | null>('githubClone', { repo })
      if (project) {
        dialog.current?.close()
        onOpen(project)
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setCloning('')
    }
  }

  return <>
    <button className="ghCloneTrigger" aria-label={ui('克隆仓库')} title={login ? ui('克隆仓库 · @') + login : authError || ui('克隆仓库')}
      onClick={() => { dialog.current?.showModal(); setTab('mine'); void refresh(true) }}>
      <Github size={15} />{ui('克隆仓库')}
      {login && <span>@{login}</span>}
    </button>
    {createPortal(<dialog ref={dialog} className="ghRepoPicker" aria-label={ui('克隆 GitHub 仓库')}
      onKeyDown={e => e.stopPropagation()} onCancel={e => { if (cloning) e.preventDefault() }}
      onClose={() => { version.current++; setLoading(false); setQuery(''); setDirect(''); setResults(undefined) }}>
      <div className="row">
        <Github size={21} /><h2>{ui('克隆 GitHub 仓库')}</h2><span className="spacer" />
        {login && <span className="ghViewer" title={login}>@{login}</span>}
        <button title={ui('刷新 GitHub 账号')} disabled={!!cloning || loading} onClick={() => { setTab('mine'); void refresh(true) }}>
          <RefreshCw size={16} />
        </button>
        <button title={ui('关闭')} disabled={!!cloning} onClick={() => dialog.current?.close()}><X size={18} /></button>
      </div>
      {authError ? <div className="ghCenter" role="alert">{authError}</div> : <>
        <div className="ghSource row">
          {(Object.keys(tabs) as Tab[]).map(key =>
            <button key={key} aria-pressed={key === tab} disabled={!!cloning || !login}
              onClick={() => choose(key)}>{uiLabel(tabs[key])}</button>)}
        </div>
        {tab !== 'mine' && <form className="row" onSubmit={e => {
          e.preventDefault()
          if (tab === 'direct') void clone(direct)
          else if (query.trim()) void load('search', 1)
        }}>
          <input ref={input} aria-label={tab === 'direct' ? ui('仓库名称或地址') : ui('搜索 GitHub 仓库')}
            placeholder={tab === 'direct' ? ui('owner/name 或 https://github.com/owner/name') : ui('仓库名称、关键词或 GitHub 搜索条件')}
            maxLength={256} disabled={!!cloning} spellCheck={false}
            value={tab === 'direct' ? direct : query}
            onChange={e => {
              setError('')
              if (tab === 'direct') setDirect(e.target.value)
              else {
                version.current++
                setResults(undefined)
                setLoading(false)
                setQuery(e.target.value)
              }
            }}/>
          <button className="primary" disabled={!!cloning || loading || !(tab === 'direct' ? direct : query).trim()}>
            {tab === 'direct' ? ui('克隆并打开') : <><Search />{ui('搜索')}</>}
          </button>
        </form>}
        {error && <div className="error" role="alert">{error}</div>}
        {loading && <div className="ghCenter row"><LoaderCircle size={16} className="spin" />{ui('正在读取…')}</div>}
        {results && <>
          <div className="ghResults" ref={list}>
            {!results.items.length && <div className="ghCenter">{ui('没有找到仓库')}</div>}
            {results.items.map(item => <div className="row ghResult" key={item.repo}>
              <div className="spacer">
                <div className="row"><strong title={item.repo}>{item.repo}</strong>
                  {item.private && <Lock aria-label={ui('私有仓库')} size={13} />}
                  <span className="inline"><Star size={12} />{item.stars.toLocaleString(locale())}</span>
                </div>
                {item.description && <p title={item.description}>{item.description}</p>}
              </div>
              <button className="secondary" disabled={!!cloning} onClick={() => clone(item.repo)}>{ui('克隆并打开')}</button>
            </div>)}
          </div>
          {(page > 1 || results.hasMore) && <div className="row ghPages">
            <button disabled={!!cloning || page === 1} onClick={() => load(tab === 'mine' ? 'mine' : 'search', page - 1)}>{ui('上一页')}</button>
            {ui('第')} {page} {ui('页')}
            <button disabled={!!cloning || !results.hasMore} onClick={() => load(tab === 'mine' ? 'mine' : 'search', page + 1)}>{ui('下一页')}</button>
          </div>}
        </>}
      </>}
      {cloning ? <div className="row ghHelp" role="status"><LoaderCircle className="spin" size={15} />{ui('正在克隆')} {cloning}…</div>
        : <div className="ghHelp">{ui('选择父目录后创建同名文件夹。仅克隆可信仓库，默认不下载子模块。')}</div>}
    </dialog>, document.body)}
  </>
}
