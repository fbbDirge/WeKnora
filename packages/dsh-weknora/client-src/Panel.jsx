import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { zh } from './messages.js'

const PANEL_HEADER = { 'X-DSH-Weknora-Panel': '1' }

function hostBase() {
  const login = typeof document !== 'undefined'
    ? document.querySelector('link[rel="dsh-enterprise-session"]')?.href
    : ''
  const base = login ? new URL('../', login) : new URL('.', document.baseURI)
  return base.origin === window.location.origin ? base.href : new URL('/', window.location.origin).href
}

async function apiGet(path, params = {}, signal) {
  const url = new URL(path.replace(/^\//, ''), hostBase())
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== '') url.searchParams.set(k, String(v))
  }
  const response = await fetch(url, {
    method: 'GET',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(payload?.error || `HTTP ${response.status}`)
  }
  return payload
}

async function apiMutate(method, path, body, signal) {
  const url = new URL(path.replace(/^\//, ''), hostBase())
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...PANEL_HEADER,
    },
    body: JSON.stringify(body ?? {}),
    signal,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const err = new Error(payload?.error || `HTTP ${response.status}`)
    err.status = response.status
    throw err
  }
  return payload
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(new Error(`读取文件 ${file.name} 失败`))
    reader.readAsDataURL(file)
  })
}

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw.slice(0, 16)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function docDisplayTitle(doc) {
  return doc?.title?.trim() || doc?.file_name?.trim() || doc?.id || '未命名文档'
}

function parseStatusBadge(status, t) {
  switch (status) {
    case 'completed':
      return { text: t('statusCompleted'), cls: 'wkn-badge wkn-badge-ok' }
    case 'processing':
      return { text: t('statusProcessing'), cls: 'wkn-badge wkn-badge-info' }
    case 'pending':
      return { text: t('statusPending'), cls: 'wkn-badge wkn-badge-info' }
    case 'draft':
      return { text: t('statusDraft'), cls: 'wkn-badge wkn-badge-warn' }
    case 'failed':
      return { text: t('statusFailed'), cls: 'wkn-badge wkn-badge-err' }
    default:
      return { text: status || '—', cls: 'wkn-badge' }
  }
}

function docTypeLabel(type, t) {
  if (type === 'manual') return t('typeManual')
  if (type === 'url') return t('typeUrl')
  return t('typeFile')
}

function BookIcon({ size = 18 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 4.5c3-.8 5.8-.3 8 1.6 2.2-1.9 5-2.4 8-1.6v14c-3-.8-5.8-.3-8 1.5-2.2-1.8-5-2.3-8-1.5z M12 6.1V20" />
  </svg>
}

export function WeKnoraPanel({ t: rawT }) {
  const t = useCallback(key => (typeof rawT === 'function' ? rawT(key) : zh[key] ?? key), [rawT])

  // Knowledge bases
  const [kbs, setKbs] = useState([])
  const [kbLoading, setKbLoading] = useState(true)
  const [kbError, setKbError] = useState('')
  const [authMode, setAuthMode] = useState('')
  const [maxUploadBytes, setMaxUploadBytes] = useState(50 * 1024 * 1024)
  const [selectedKbId, setSelectedKbId] = useState('')
  const viewRef = useRef(null)
  const listRef = useRef(null)

  // Document list state
  const [docs, setDocs] = useState([])
  const [docsTotal, setDocsTotal] = useState(0)
  const [docsPage, setDocsPage] = useState(1)
  const [docsLoading, setDocsLoading] = useState(false)
  const [docsError, setDocsError] = useState('')
  const [filterKeyword, setFilterKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [sortBy, setSortBy] = useState('created_at')
  const [sortOrder, setSortOrder] = useState('desc')
  const docPageSize = 20

  // Selected document detail & chunks
  const [selectedDocId, setSelectedDocId] = useState('')
  const [detail, setDetail] = useState(null) // { document, manualContent, chunks, totalChunks, page, pageSize }
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [chunkPage, setChunkPage] = useState(1)
  const [detailTab, setDetailTab] = useState('chunks') // 'editor' | 'chunks'
  const chunkPageSize = 25

  // Metadata inline edit
  const [editingMeta, setEditingMeta] = useState(false)
  const [metaTitle, setMetaTitle] = useState('')
  const [metaDesc, setMetaDesc] = useState('')
  const [metaSaving, setMetaSaving] = useState(false)

  // Manual Markdown editor state
  const [manualTitle, setManualTitle] = useState('')
  const [manualContent, setManualContent] = useState('')
  const [manualStatus, setManualStatus] = useState('publish')
  const [manualDirty, setManualDirty] = useState(false)
  const [manualSaving, setManualSaving] = useState(false)

  // Chunk inline edit & delete confirmation
  const [editingChunkId, setEditingChunkId] = useState('')
  const [editingChunkText, setEditingChunkText] = useState('')
  const [chunkBusyId, setChunkBusyId] = useState('')
  const [confirmDeleteChunkId, setConfirmDeleteChunkId] = useState('')

  // Document actions state
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState(false)
  const [docActionBusy, setDocActionBusy] = useState(false)

  // Upload state
  const fileInputRef = useRef(null)
  const [uploading, setUploading] = useState(false)
  const [dragActive, setDragActive] = useState(false)

  // Global cross-KB search state
  const [searchInput, setSearchInput] = useState('')
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchResult, setSearchResult] = useState(null) // { query, results, documents }

  // Modals
  const [modal, setModal] = useState(null) // 'manual' | 'url' | null
  const [newManualTitle, setNewManualTitle] = useState('')
  const [newManualContent, setNewManualContent] = useState('')
  const [newManualStatus, setNewManualStatus] = useState('publish')
  const [newUrl, setNewUrl] = useState('')
  const [newUrlTitle, setNewUrlTitle] = useState('')
  const [modalBusy, setModalBusy] = useState(false)
  const [modalError, setModalError] = useState('')

  // Notice banner
  const [notice, setNotice] = useState(null) // { kind: 'ok'|'err'|'info', text: string }
  const showNotice = useCallback((kind, text) => {
    setNotice({ kind, text })
  }, [])

  const selectedKb = useMemo(() => kbs.find(kb => kb.id === selectedKbId) || null, [kbs, selectedKbId])

  function closeDetail() {
    // An earlier request must not re-open a document after leaving its page.
    detailReqRef.current++
    setSelectedDocId('')
    setDetail(null)
    setDetailLoading(false)
    setDetailError('')
  }

  function selectKnowledgeBase(id) {
    setSelectedKbId(id)
    setDocsPage(1)
    setSearchResult(null)
    closeDetail()
  }

  useEffect(() => {
    // Keep the list position when reading a document and returning to it.
    if (viewRef.current) viewRef.current.scrollTop = 0
    if (listRef.current) listRef.current.scrollTop = 0
  }, [docsPage, selectedKbId, searchResult])

  // Load knowledge bases
  const loadKbs = useCallback(async () => {
    setKbLoading(true)
    setKbError('')
    try {
      const data = await apiGet('/weknora-panel/api/knowledge-bases')
      const list = Array.isArray(data.knowledgeBases) ? data.knowledgeBases : []
      setKbs(list)
      setAuthMode(data.authMode || '')
      if (typeof data.maxUploadBytes === 'number' && data.maxUploadBytes > 0) {
        setMaxUploadBytes(data.maxUploadBytes)
      }
      setSelectedKbId(prev => (prev && list.some(kb => kb.id === prev) ? prev : (list[0]?.id || '')))
    } catch (error) {
      setKbError(error instanceof Error ? error.message : t('kbLoadFailed'))
    } finally {
      setKbLoading(false)
    }
  }, [t])

  useEffect(() => { void loadKbs() }, [loadKbs])

  // Load documents for selected KB
  const docsReqRef = useRef(0)
  const loadDocs = useCallback(async (opts = {}) => {
    const kbId = opts.kbId ?? selectedKbId
    if (!kbId) {
      setDocs([])
      setDocsTotal(0)
      return
    }
    const seq = ++docsReqRef.current
    setDocsLoading(true)
    setDocsError('')
    try {
      const data = await apiGet('/weknora-panel/api/documents', {
        kb_id: kbId,
        page: opts.page ?? docsPage,
        page_size: docPageSize,
        keyword: opts.keyword ?? appliedKeyword,
        parse_status: opts.parseStatus ?? filterStatus,
        sort_by: opts.sortBy ?? sortBy,
        sort_order: opts.sortOrder ?? sortOrder,
      })
      if (docsReqRef.current !== seq) return
      setDocs(Array.isArray(data.documents) ? data.documents : [])
      setDocsTotal(typeof data.total === 'number' ? data.total : 0)
    } catch (error) {
      if (docsReqRef.current !== seq) return
      setDocsError(error instanceof Error ? error.message : '加载文档列表失败')
    } finally {
      if (docsReqRef.current === seq) setDocsLoading(false)
    }
  }, [selectedKbId, docsPage, appliedKeyword, filterStatus, sortBy, sortOrder])

  useEffect(() => {
    if (selectedKbId) void loadDocs()
  }, [selectedKbId, docsPage, appliedKeyword, filterStatus, sortBy, sortOrder, loadDocs])

  // Debounce document filter keyword
  useEffect(() => {
    const timer = setTimeout(() => {
      setDocsPage(1)
      setAppliedKeyword(filterKeyword.trim())
    }, 280)
    return () => clearTimeout(timer)
  }, [filterKeyword])

  // Load selected document detail + chunks
  const detailReqRef = useRef(0)
  const loadDetail = useCallback(async (docId, page = 1, resetEditor = true) => {
    if (!docId) {
      setDetail(null)
      return
    }
    const seq = ++detailReqRef.current
    setDetailLoading(true)
    setDetailError('')
    try {
      const data = await apiGet('/weknora-panel/api/document', {
        id: docId,
        page,
        page_size: chunkPageSize,
      })
      if (detailReqRef.current !== seq) return
      setDetail(data)
      if (resetEditor) {
        const doc = data.document || {}
        setMetaTitle(docDisplayTitle(doc))
        setMetaDesc(doc.description || '')
        setEditingMeta(false)
        setConfirmDeleteDoc(false)
        setEditingChunkId('')
        setConfirmDeleteChunkId('')
        if (doc.type === 'manual') {
          setManualTitle(docDisplayTitle(doc))
          const fallbackChunks = Array.isArray(data.chunks)
            ? data.chunks.map(c => c.content || '').filter(Boolean).join('\n\n')
            : ''
          setManualContent(typeof data.manualContent === 'string' ? data.manualContent : fallbackChunks)
          setManualStatus(doc.parse_status === 'draft' ? 'draft' : 'publish')
          setManualDirty(false)
          setDetailTab('editor')
        } else {
          setDetailTab('chunks')
        }
      }
    } catch (error) {
      if (detailReqRef.current !== seq) return
      setDetailError(error instanceof Error ? error.message : '读取文档详情失败')
    } finally {
      if (detailReqRef.current === seq) setDetailLoading(false)
    }
  }, [])

  const openDocument = useCallback((docId, kbIdHint) => {
    if (kbIdHint && kbIdHint !== selectedKbId && kbs.some(kb => kb.id === kbIdHint)) {
      setSelectedKbId(kbIdHint)
      setDocsPage(1)
    }
    setSelectedDocId(docId)
    setChunkPage(1)
    void loadDetail(docId, 1, true)
  }, [kbs, selectedKbId, loadDetail])

  // Upload files (from file picker or drag-and-drop)
  const uploadFileList = useCallback(async fileList => {
    const files = Array.from(fileList || [])
    if (!files.length) return
    if (!selectedKbId) {
      showNotice('err', t('noKbSelected'))
      return
    }
    setUploading(true)
    let okCount = 0
    const failed = []
    let lastDocId = ''
    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]
        if (file.size > maxUploadBytes) {
          failed.push(`${file.name}（${t('fileTooLarge')} ${Math.round(maxUploadBytes / (1024 * 1024))} MB）`)
          continue
        }
        showNotice('info', `${t('uploadingFiles')} (${i + 1}/${files.length}) ${file.name}`)
        try {
          const base64 = await fileToBase64(file)
          const res = await apiMutate('POST', '/weknora-panel/api/upload', {
            kb_id: selectedKbId,
            filename: file.name,
            base64,
          })
          okCount += 1
          if (res?.document?.id) lastDocId = res.document.id
        } catch (error) {
          failed.push(`${file.name}（${error instanceof Error ? error.message : '失败'}）`)
        }
      }
      if (okCount > 0) {
        setDocsPage(1)
        await loadDocs({ page: 1 })
        void loadKbs()
        if (lastDocId) openDocument(lastDocId)
      }
      if (failed.length === 0) {
        showNotice('ok', `${t('uploadDoneSummary')} ${okCount} 个文件，WeKnora 正在解析索引。`)
      } else if (okCount > 0) {
        showNotice('err', `${t('uploadDoneSummary')} ${okCount} 个；${t('uploadFailedSummary')}：${failed.join('；')}`)
      } else {
        showNotice('err', `${t('uploadFailedSummary')}：${failed.join('；')}`)
      }
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }, [selectedKbId, maxUploadBytes, loadDocs, loadKbs, openDocument, showNotice, t])

  // Global search handler
  async function handleGlobalSearch(event) {
    event.preventDefault()
    const query = searchInput.trim()
    if (!query) {
      setSearchResult(null)
      return
    }
    setSearchBusy(true)
    try {
      const data = await apiMutate('POST', '/weknora-panel/api/search', { query })
      setSearchResult(data)
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '检索失败')
    } finally {
      setSearchBusy(false)
    }
  }

  // Create manual document modal submit
  async function handleCreateManual(event) {
    event.preventDefault()
    if (!selectedKbId) { setModalError(t('noKbSelected')); return }
    setModalBusy(true)
    setModalError('')
    try {
      const res = await apiMutate('POST', '/weknora-panel/api/manual', {
        kb_id: selectedKbId,
        title: newManualTitle.trim(),
        content: newManualContent,
        status: newManualStatus,
      })
      setModal(null)
      setNewManualTitle('')
      setNewManualContent('')
      setNewManualStatus('publish')
      showNotice('ok', t('manualCreated'))
      setDocsPage(1)
      await loadDocs({ page: 1 })
      void loadKbs()
      if (res?.document?.id) openDocument(res.document.id)
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '创建文档失败')
    } finally {
      setModalBusy(false)
    }
  }

  // Import URL modal submit
  async function handleImportUrl(event) {
    event.preventDefault()
    if (!selectedKbId) { setModalError(t('noKbSelected')); return }
    setModalBusy(true)
    setModalError('')
    try {
      const res = await apiMutate('POST', '/weknora-panel/api/url', {
        kb_id: selectedKbId,
        url: newUrl.trim(),
        title: newUrlTitle.trim() || undefined,
      })
      setModal(null)
      setNewUrl('')
      setNewUrlTitle('')
      showNotice('ok', t('urlImported'))
      setDocsPage(1)
      await loadDocs({ page: 1 })
      void loadKbs()
      if (res?.document?.id) openDocument(res.document.id)
    } catch (error) {
      setModalError(error instanceof Error ? error.message : '导入网页失败')
    } finally {
      setModalBusy(false)
    }
  }

  // Save document metadata
  async function handleSaveMeta(event) {
    event.preventDefault()
    if (!selectedDocId) return
    setMetaSaving(true)
    try {
      await apiMutate('PUT', '/weknora-panel/api/document/update', {
        knowledge_id: selectedDocId,
        title: metaTitle.trim(),
        description: metaDesc,
      })
      setEditingMeta(false)
      showNotice('ok', t('docSaved'))
      await Promise.all([loadDetail(selectedDocId, chunkPage, true), loadDocs()])
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '保存信息失败')
    } finally {
      setMetaSaving(false)
    }
  }

  // Save manual Markdown document
  async function handleSaveManual(event) {
    event.preventDefault()
    if (!selectedDocId) return
    setManualSaving(true)
    try {
      await apiMutate('PUT', '/weknora-panel/api/manual/update', {
        knowledge_id: selectedDocId,
        title: manualTitle.trim(),
        content: manualContent,
        status: manualStatus,
      })
      setManualDirty(false)
      showNotice('ok', t('manualSaved'))
      await Promise.all([loadDetail(selectedDocId, chunkPage, true), loadDocs()])
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '保存在线文档失败')
    } finally {
      setManualSaving(false)
    }
  }

  // Reparse document
  async function handleReparseDoc() {
    if (!selectedDocId) return
    setDocActionBusy(true)
    try {
      await apiMutate('POST', '/weknora-panel/api/document/reparse', { knowledge_id: selectedDocId })
      showNotice('ok', t('docReparseStarted'))
      await Promise.all([loadDetail(selectedDocId, chunkPage, false), loadDocs()])
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '重新解析失败')
    } finally {
      setDocActionBusy(false)
    }
  }

  // Delete document
  async function handleDeleteDoc() {
    if (!selectedDocId) return
    setDocActionBusy(true)
    try {
      await apiMutate('POST', '/weknora-panel/api/document/delete', { knowledge_id: selectedDocId })
      setSelectedDocId('')
      setDetail(null)
      setConfirmDeleteDoc(false)
      showNotice('ok', t('docDeleted'))
      await loadDocs()
      void loadKbs()
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '删除文档失败')
    } finally {
      setDocActionBusy(false)
    }
  }

  // Save chunk text edit
  async function handleSaveChunk(chunk) {
    if (!selectedDocId || !chunk?.id) return
    setChunkBusyId(chunk.id)
    try {
      await apiMutate('PUT', '/weknora-panel/api/chunk/update', {
        knowledge_id: selectedDocId,
        chunk_id: chunk.id,
        content: editingChunkText,
        expected_revision: typeof chunk.content_revision === 'number' ? chunk.content_revision : undefined,
      })
      setEditingChunkId('')
      showNotice('ok', t('chunkSaved'))
      await loadDetail(selectedDocId, chunkPage, false)
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '保存分块失败')
    } finally {
      setChunkBusyId('')
    }
  }

  // Toggle chunk enabled/disabled
  async function handleToggleChunk(chunk) {
    if (!selectedDocId || !chunk?.id) return
    const nextEnabled = chunk.is_enabled === false
    setChunkBusyId(chunk.id)
    try {
      await apiMutate('PUT', '/weknora-panel/api/chunk/update', {
        knowledge_id: selectedDocId,
        chunk_id: chunk.id,
        is_enabled: nextEnabled,
      })
      showNotice('ok', nextEnabled ? t('chunkToggledOn') : t('chunkToggledOff'))
      await loadDetail(selectedDocId, chunkPage, false)
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '切换分块状态失败')
    } finally {
      setChunkBusyId('')
    }
  }

  // Delete chunk
  async function handleDeleteChunk(chunkId) {
    if (!selectedDocId || !chunkId) return
    setChunkBusyId(chunkId)
    try {
      await apiMutate('POST', '/weknora-panel/api/chunk/delete', {
        knowledge_id: selectedDocId,
        chunk_id: chunkId,
      })
      setConfirmDeleteChunkId('')
      showNotice('ok', t('chunkDeleted'))
      await loadDetail(selectedDocId, chunkPage, false)
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : '删除分块失败')
    } finally {
      setChunkBusyId('')
    }
  }

  const totalDocPages = Math.max(1, Math.ceil(docsTotal / docPageSize))
  const totalChunkPages = Math.max(1, Math.ceil((detail?.totalChunks || 0) / chunkPageSize))
  const activeDoc = detail?.document || null
  const isManualDoc = activeDoc?.type === 'manual'

  return (
    <div className="wkn-panel">
      {/* Hidden multi-file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={event => { void uploadFileList(event.target.files) }}
      />

      <div className={`wkn-view${selectedDocId && !kbError ? ' has-detail' : ''}`} ref={viewRef}>
        {/* Top Header */}
        <header className="wkn-panel-header">
          <div className="wkn-header-left">
            <div className="wkn-header-icon"><BookIcon size={19} /></div>
            <div className="wkn-header-titles">
              <div className="wkn-header-title-row">
                <h1>{t('panelTitle')}</h1>
                {authMode && (
                  <span className="wkn-badge">
                    {authMode === 'enterprise-session' ? t('enterpriseMode') : t('apiKeyMode')}
                  </span>
                )}
              </div>
              <p className="wkn-header-sub">{t('panelSubtitle')}</p>
            </div>
            <span className="wkn-upload-limit">
              <span>{t('fileLimit')}</span>
              <span>{Math.round(maxUploadBytes / (1024 * 1024))} MB</span>
            </span>
          </div>

          <form className="wkn-header-search" onSubmit={handleGlobalSearch}>
            <input
              className="wkn-p-input"
              type="search"
              aria-label={t('searchPlaceholder')}
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder={t('searchPlaceholder')}
            />
            <button className="wkn-p-btn" type="submit" disabled={searchBusy || !searchInput.trim()}>
              {t('searchButton')}
            </button>
          </form>

          <label className="wkn-kb-picker">
            <span>{t('panelNav')} ({kbs.length})</span>
            <select
              className="wkn-p-select"
              aria-label={t('kbListTitle')}
              value={selectedKbId}
              onChange={event => selectKnowledgeBase(event.target.value)}
              disabled={!kbs.length}
            >
              {!kbs.length && <option value="">{kbLoading ? t('loading') : t('kbEmpty')}</option>}
              {kbs.map(kb => (
                <option key={kb.id} value={kb.id}>
                  {kb.name || kb.id}{typeof kb.knowledge_count === 'number' ? ` · ${kb.knowledge_count} ${t('kbCountSuffix')}` : ''}
                </option>
              ))}
            </select>
          </label>

          <div className="wkn-header-actions">
            <button
              className="wkn-p-btn wkn-p-btn-primary"
              type="button"
              disabled={!selectedKbId || uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading ? t('uploadingFiles') : t('uploadFiles')}
            </button>
            <button
              className="wkn-p-btn"
              type="button"
              disabled={!selectedKbId}
              onClick={() => { setModal('manual'); setModalError('') }}
            >
              {t('newManual')}
            </button>
            <button
              className="wkn-p-btn"
              type="button"
              disabled={!selectedKbId}
              onClick={() => { setModal('url'); setModalError('') }}
            >
              {t('importUrl')}
            </button>
            <button
              className="wkn-p-btn"
              type="button"
              disabled={kbLoading || docsLoading}
              onClick={() => {
                void loadKbs()
                if (selectedKbId) void loadDocs()
                if (selectedDocId) void loadDetail(selectedDocId, chunkPage, false)
              }}
            >
              {t('kbRefresh')}
            </button>
          </div>
        </header>

        {/* Notice Banner */}
        {notice && (
          <div className={`wkn-banner wkn-banner-${notice.kind}`} role={notice.kind === 'err' ? 'alert' : 'status'}>
            <span>{notice.text}</span>
            <button className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-ghost" type="button" aria-label={t('close')} onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        )}

        {/* Main Workspace */}
        {kbError ? (
          <div className="wkn-empty">
            <div className="wkn-error-box">{kbError}</div>
            <button className="wkn-p-btn" type="button" onClick={() => { void loadKbs() }}>
              {t('retry')}
            </button>
          </div>
        ) : (
          <div className="wkn-workbench">
            {/* Left Knowledge Base Rail */}
            <aside className="wkn-kb-rail">
              <div className="wkn-rail-head">
                <span>{t('kbListTitle')}</span>
                <span>{kbs.length}</span>
              </div>
              <div className="wkn-kb-list">
                {kbLoading && kbs.length === 0 ? (
                  <div className="wkn-empty">{t('loading')}</div>
                ) : kbs.length === 0 ? (
                  <div className="wkn-empty">{t('kbEmpty')}</div>
                ) : kbs.map(kb => (
                  <button
                    key={kb.id}
                    type="button"
                    className={`wkn-kb-item${kb.id === selectedKbId ? ' active' : ''}`}
                    aria-pressed={kb.id === selectedKbId}
                    onClick={() => selectKnowledgeBase(kb.id)}
                  >
                    <div className="wkn-kb-item-top">
                      <span className="wkn-kb-name" title={kb.name || kb.id}>{kb.name || kb.id}</span>
                      {typeof kb.knowledge_count === 'number' && (
                        <span className="wkn-badge">{kb.knowledge_count}</span>
                      )}
                    </div>
                    {kb.description && <span className="wkn-kb-desc" title={kb.description}>{kb.description}</span>}
                  </button>
                ))}
              </div>
              <div className="wkn-rail-foot">
                {t('uploadLimitHint')} {Math.round(maxUploadBytes / (1024 * 1024))} MB
              </div>
            </aside>

            {/* Center Document List OR Search Results Pane */}
            <section
              className="wkn-doc-pane"
              onDragOver={event => {
                if (!selectedKbId) return
                event.preventDefault()
                if (!dragActive) setDragActive(true)
              }}
              onDragLeave={event => {
                if (event.currentTarget.contains(event.relatedTarget)) return
                setDragActive(false)
              }}
              onDrop={event => {
                event.preventDefault()
                setDragActive(false)
                if (event.dataTransfer?.files?.length) {
                  void uploadFileList(event.dataTransfer.files)
                }
              }}
            >
              {dragActive && (
                <div className="wkn-drop-overlay">
                  <span>{t('dropToUpload')}</span>
                  {selectedKb?.name && <span className="wkn-badge wkn-badge-info">{selectedKb.name}</span>}
                </div>
              )}

              {searchResult ? (
                <>
                  <div className="wkn-search-head">
                    <strong>{t('searchTitle')}：“{searchResult.query}”</strong>
                    <button
                      className="wkn-p-btn wkn-p-btn-sm"
                      type="button"
                      onClick={() => { setSearchResult(null); setSearchInput('') }}
                    >
                      {t('searchClear')}
                    </button>
                  </div>
                  <div className="wkn-doc-scroll" ref={listRef}>
                    {(!searchResult.documents?.length && !searchResult.results?.length) ? (
                      <div className="wkn-empty">{t('searchEmpty')}</div>
                    ) : (
                      <>
                        {searchResult.documents?.length > 0 && (
                          <>
                            <div className="wkn-search-section-title">
                              {t('searchDocsHeading')} ({searchResult.documents.length})
                            </div>
                            {searchResult.documents.map(doc => (
                              <button
                                key={doc.id}
                                type="button"
                                className={`wkn-doc-card${selectedDocId === doc.id ? ' active' : ''}`}
                                onClick={() => openDocument(doc.id, doc.knowledge_base_id)}
                              >
                                <div className="wkn-doc-card-head">
                                  <span className="wkn-doc-title">{docDisplayTitle(doc)}</span>
                                  <span className="wkn-badge">{docTypeLabel(doc.type, t)}</span>
                                </div>
                                {doc.file_name && doc.file_name !== doc.title && (
                                  <div className="wkn-doc-meta"><span>{doc.file_name}</span></div>
                                )}
                              </button>
                            ))}
                          </>
                        )}

                        {searchResult.results?.length > 0 && (
                          <>
                            <div className="wkn-search-section-title">
                              {t('searchChunksHeading')} ({searchResult.results.length})
                            </div>
                            {searchResult.results.map((hit, idx) => (
                              <button
                                key={`${hit.chunk_id || hit.id || idx}`}
                                type="button"
                                className={`wkn-doc-card${selectedDocId === hit.knowledge_id ? ' active' : ''}`}
                                onClick={() => hit.knowledge_id && openDocument(hit.knowledge_id, hit.knowledge_base_id)}
                              >
                                <div className="wkn-doc-card-head">
                                  <span className="wkn-doc-title">{hit.knowledge_title || hit.knowledge_filename || hit.knowledge_id}</span>
                                  {typeof hit.score === 'number' && (
                                    <span className="wkn-badge wkn-badge-info">
                                      {t('searchScore')} {(hit.score * 100).toFixed(0)}%
                                    </span>
                                  )}
                                </div>
                                <div className="wkn-doc-desc">{hit.content}</div>
                              </button>
                            ))}
                          </>
                        )}
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="wkn-doc-toolbar">
                    <input
                      className="wkn-p-input wkn-filter-input"
                      type="search"
                      aria-label={t('filterKeyword')}
                      value={filterKeyword}
                      onChange={e => setFilterKeyword(e.target.value)}
                      placeholder={t('filterKeyword')}
                    />
                    <select
                      className="wkn-p-select"
                      aria-label={t('filterStatus')}
                      value={filterStatus}
                      onChange={e => { setFilterStatus(e.target.value); setDocsPage(1) }}
                    >
                      <option value="">{t('statusAll')}</option>
                      <option value="completed">{t('statusCompleted')}</option>
                      <option value="processing">{t('statusProcessing')}</option>
                      <option value="draft">{t('statusDraft')}</option>
                      <option value="failed">{t('statusFailed')}</option>
                    </select>
                    <select
                      className="wkn-p-select"
                      aria-label={t('sortLabel')}
                      value={`${sortBy}:${sortOrder}`}
                      onChange={e => {
                        const [by, ord] = e.target.value.split(':')
                        setSortBy(by)
                        setSortOrder(ord)
                        setDocsPage(1)
                      }}
                    >
                      <option value="created_at:desc">{t('sortCreated')} ↓</option>
                      <option value="updated_at:desc">{t('sortUpdated')} ↓</option>
                      <option value="file_name:asc">{t('sortName')} A-Z</option>
                    </select>
                  </div>

                  <div className="wkn-doc-scroll" ref={listRef}>
                    {docsError ? (
                      <div className="wkn-error-box">{docsError}</div>
                    ) : docsLoading && docs.length === 0 ? (
                      <div className="wkn-empty">{t('docsLoading')}</div>
                    ) : docs.length === 0 ? (
                      <div className="wkn-empty">
                        {appliedKeyword || filterStatus ? t('docsEmptyFilter') : t('docsEmpty')}
                      </div>
                    ) : docs.map(doc => {
                      const badge = parseStatusBadge(doc.parse_status, t)
                      const title = docDisplayTitle(doc)
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          className={`wkn-doc-card${selectedDocId === doc.id ? ' active' : ''}`}
                          onClick={() => openDocument(doc.id)}
                        >
                          <div className="wkn-doc-card-head">
                            <span className="wkn-doc-title">{title}</span>
                            <div className="wkn-doc-badges">
                              <span className="wkn-badge">{docTypeLabel(doc.type, t)}</span>
                              <span className={badge.cls}>{badge.text}</span>
                            </div>
                          </div>
                          {doc.description && <div className="wkn-doc-desc">{doc.description}</div>}
                          <div className="wkn-doc-meta">
                            {doc.file_name && doc.file_name !== title && <span className="wkn-doc-filename">{doc.file_name}</span>}
                            {doc.file_size ? <span>{formatBytes(doc.file_size)}</span> : null}
                            {doc.updated_at || doc.created_at ? (
                              <span>{formatDate(doc.updated_at || doc.created_at)}</span>
                            ) : null}
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  <div className="wkn-pager">
                    <span>{t('pageSummary')} {docsTotal} {t('docsUnit')} · {docsPage} / {totalDocPages}</span>
                    <div className="wkn-pager-btns">
                      <button
                        className="wkn-p-btn wkn-p-btn-sm"
                        type="button"
                        disabled={docsPage <= 1 || docsLoading}
                        onClick={() => setDocsPage(p => Math.max(1, p - 1))}
                      >
                        {t('prevPage')}
                      </button>
                      <button
                        className="wkn-p-btn wkn-p-btn-sm"
                        type="button"
                        disabled={docsPage >= totalDocPages || docsLoading}
                        onClick={() => setDocsPage(p => Math.min(totalDocPages, p + 1))}
                      >
                        {t('nextPage')}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* Right Detail & Editor Pane */}
            {selectedDocId && (
              <aside className="wkn-detail-pane" key={selectedDocId}>
                <div className="wkn-detail-nav">
                  <button className="wkn-p-btn wkn-p-btn-ghost" type="button" onClick={closeDetail}>
                    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="m15 5-7 7 7 7" />
                    </svg>
                    {t('searchClear')}
                  </button>
                </div>
                {detailLoading && !activeDoc ? (
                  <div className="wkn-empty">{t('docLoading')}</div>
                ) : detailError && !activeDoc ? (
                  <div className="wkn-empty">
                    <div className="wkn-error-box">{detailError}</div>
                    <button className="wkn-p-btn wkn-p-btn-sm" type="button" onClick={() => void loadDetail(selectedDocId, chunkPage, true)}>
                      {t('retry')}
                    </button>
                  </div>
                ) : activeDoc ? (
                  <>
                    <div className="wkn-detail-head">
                      <div className="wkn-detail-title-row">
                        <h2>{docDisplayTitle(activeDoc)}</h2>
                        <button
                          className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-ghost"
                          type="button"
                          title={t('close')}
                          aria-label={t('close')}
                          onClick={closeDetail}
                        >
                          ×
                        </button>
                      </div>

                      <div className="wkn-doc-meta">
                        <span className="wkn-badge">{docTypeLabel(activeDoc.type, t)}</span>
                        <span className={parseStatusBadge(activeDoc.parse_status, t).cls}>
                          {parseStatusBadge(activeDoc.parse_status, t).text}
                        </span>
                        {activeDoc.file_size ? <span>{t('sizeLabel')}: {formatBytes(activeDoc.file_size)}</span> : null}
                        {activeDoc.updated_at ? <span>{t('updatedLabel')}: {formatDate(activeDoc.updated_at)}</span> : null}
                      </div>

                      {activeDoc.source && (
                        <div className="wkn-doc-meta">
                          <span>{t('sourceLabel')}: {activeDoc.source}</span>
                        </div>
                      )}

                      {activeDoc.parse_status === 'failed' && activeDoc.error_message && (
                        <div className="wkn-error-box">{activeDoc.error_message}</div>
                      )}

                      <div className="wkn-detail-actions">
                        <button
                          className="wkn-p-btn wkn-p-btn-sm"
                          type="button"
                          onClick={() => {
                            setMetaTitle(docDisplayTitle(activeDoc))
                            setMetaDesc(activeDoc.description || '')
                            setEditingMeta(v => !v)
                          }}
                        >
                          {t('docMetaEdit')}
                        </button>
                        <button
                          className="wkn-p-btn wkn-p-btn-sm"
                          type="button"
                          disabled={docActionBusy}
                          onClick={() => { void handleReparseDoc() }}
                        >
                          {t('docReparse')}
                        </button>
                        {!confirmDeleteDoc ? (
                          <button
                            className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-danger"
                            type="button"
                            disabled={docActionBusy}
                            onClick={() => setConfirmDeleteDoc(true)}
                          >
                            {t('docDelete')}
                          </button>
                        ) : (
                          <>
                            <button
                              className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-danger-solid"
                              type="button"
                              disabled={docActionBusy}
                              onClick={() => { void handleDeleteDoc() }}
                            >
                              {docActionBusy ? t('docDeleting') : t('docDeleteConfirm')}
                            </button>
                            <button
                              className="wkn-p-btn wkn-p-btn-sm"
                              type="button"
                              disabled={docActionBusy}
                              onClick={() => setConfirmDeleteDoc(false)}
                            >
                              {t('cancel')}
                            </button>
                          </>
                        )}
                      </div>

                      {editingMeta && (
                        <form className="wkn-meta-editor" onSubmit={handleSaveMeta}>
                          <label>
                            {t('docTitleLabel')}
                            <input
                              className="wkn-p-input"
                              type="text"
                              required
                              value={metaTitle}
                              onChange={e => setMetaTitle(e.target.value)}
                            />
                          </label>
                          <label>
                            {t('docDescLabel')}
                            <textarea
                              className="wkn-p-textarea"
                              rows={2}
                              value={metaDesc}
                              onChange={e => setMetaDesc(e.target.value)}
                              placeholder={t('docDescPlaceholder')}
                            />
                          </label>
                          <div className="wkn-detail-actions">
                            <button className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-primary" type="submit" disabled={metaSaving}>
                              {metaSaving ? t('saving') : t('save')}
                            </button>
                            <button className="wkn-p-btn wkn-p-btn-sm" type="button" onClick={() => setEditingMeta(false)}>
                              {t('cancel')}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>

                    {/* Tabs: Manual full-text editor + Chunk manager */}
                    <div className="wkn-tabs">
                      {isManualDoc && (
                        <button
                          type="button"
                          className={`wkn-tab${detailTab === 'editor' ? ' active' : ''}`}
                          onClick={() => setDetailTab('editor')}
                        >
                          {t('tabEditor')}
                        </button>
                      )}
                      <button
                        type="button"
                        className={`wkn-tab${detailTab === 'chunks' ? ' active' : ''}`}
                        onClick={() => setDetailTab('chunks')}
                      >
                        {t('tabChunks')} ({detail?.totalChunks ?? 0})
                      </button>
                    </div>

                    <div className="wkn-detail-body">
                      {detailTab === 'editor' && isManualDoc ? (
                        <form className="wkn-manual-form" onSubmit={handleSaveManual}>
                          <input
                            className="wkn-p-input"
                            type="text"
                            required
                            value={manualTitle}
                            onChange={e => { setManualTitle(e.target.value); setManualDirty(true) }}
                            placeholder={t('manualTitlePlaceholder')}
                          />
                          <textarea
                            className="wkn-p-textarea"
                            required
                            value={manualContent}
                            onChange={e => { setManualContent(e.target.value); setManualDirty(true) }}
                            placeholder={t('manualContentPlaceholder')}
                          />
                          <div className="wkn-manual-bar">
                            <select
                              className="wkn-p-select"
                              style={{ width: 'auto' }}
                              value={manualStatus}
                              onChange={e => { setManualStatus(e.target.value); setManualDirty(true) }}
                            >
                              <option value="publish">{t('manualStatusPublish')}</option>
                              <option value="draft">{t('manualStatusDraft')}</option>
                            </select>
                            <div className="wkn-detail-actions">
                              {manualDirty && <span className="wkn-badge wkn-badge-warn">{t('manualUnsavedHint')}</span>}
                              <button
                                className="wkn-p-btn wkn-p-btn-sm"
                                type="button"
                                disabled={!manualDirty || manualSaving}
                                onClick={() => void loadDetail(selectedDocId, chunkPage, true)}
                              >
                                {t('manualReset')}
                              </button>
                              <button
                                className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-primary"
                                type="submit"
                                disabled={manualSaving || !manualTitle.trim() || !manualContent.trim()}
                              >
                                {manualSaving ? t('manualSaving') : t('manualSave')}
                              </button>
                            </div>
                          </div>
                        </form>
                      ) : (
                        <>
                          {(!detail?.chunks || detail.chunks.length === 0) ? (
                            <div className="wkn-empty">{t('chunkEmpty')}</div>
                          ) : detail.chunks.map((chunk, idx) => {
                            const isEditing = editingChunkId === chunk.id
                            const isBusy = chunkBusyId === chunk.id
                            const enabled = chunk.is_enabled !== false
                            return (
                              <div key={chunk.id || idx} className={`wkn-chunk-card${enabled ? '' : ' disabled'}`}>
                                <div className="wkn-chunk-head">
                                  <div className="wkn-chunk-meta">
                                    <strong>#{typeof chunk.chunk_index === 'number' ? chunk.chunk_index : idx}</strong>
                                    {typeof chunk.content_revision === 'number' && <span>v{chunk.content_revision}</span>}
                                    <span className={`wkn-badge ${enabled ? 'wkn-badge-ok' : 'wkn-badge-warn'}`}>
                                      {enabled ? t('chunkEnabled') : t('chunkDisabled')}
                                    </span>
                                  </div>
                                  <div className="wkn-chunk-actions">
                                    {!isEditing && (
                                      <button
                                        className="wkn-p-btn wkn-p-btn-sm"
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setEditingChunkId(chunk.id)
                                          setEditingChunkText(chunk.content || '')
                                          setConfirmDeleteChunkId('')
                                        }}
                                      >
                                        {t('chunkEdit')}
                                      </button>
                                    )}
                                    <button
                                      className="wkn-p-btn wkn-p-btn-sm"
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => { void handleToggleChunk(chunk) }}
                                    >
                                      {enabled ? t('chunkDisable') : t('chunkEnable')}
                                    </button>
                                    {confirmDeleteChunkId !== chunk.id ? (
                                      <button
                                        className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-danger"
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => setConfirmDeleteChunkId(chunk.id)}
                                      >
                                        {t('chunkDelete')}
                                      </button>
                                    ) : (
                                      <>
                                        <button
                                          className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-danger-solid"
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => { void handleDeleteChunk(chunk.id) }}
                                        >
                                          {t('chunkDeleteConfirm')}
                                        </button>
                                        <button
                                          className="wkn-p-btn wkn-p-btn-sm"
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => setConfirmDeleteChunkId('')}
                                        >
                                          {t('cancel')}
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </div>

                                {isEditing ? (
                                  <>
                                    <textarea
                                      className="wkn-p-textarea"
                                      rows={5}
                                      value={editingChunkText}
                                      onChange={e => setEditingChunkText(e.target.value)}
                                    />
                                    <div className="wkn-detail-actions">
                                      <button
                                        className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-primary"
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => { void handleSaveChunk(chunk) }}
                                      >
                                        {isBusy ? t('saving') : t('chunkSave')}
                                      </button>
                                      <button
                                        className="wkn-p-btn wkn-p-btn-sm"
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => setEditingChunkId('')}
                                      >
                                        {t('cancel')}
                                      </button>
                                    </div>
                                  </>
                                ) : (
                                  <p className="wkn-chunk-content">{chunk.content}</p>
                                )}
                              </div>
                            )
                          })}

                          {totalChunkPages > 1 && (
                            <div className="wkn-pager" style={{ paddingInline: 0 }}>
                              <span>{t('pageSummary')} {detail?.totalChunks ?? 0} {t('chunksUnit')} · {chunkPage} / {totalChunkPages}</span>
                              <div className="wkn-pager-btns">
                                <button
                                  className="wkn-p-btn wkn-p-btn-sm"
                                  type="button"
                                  disabled={chunkPage <= 1 || detailLoading}
                                  onClick={() => {
                                    const next = Math.max(1, chunkPage - 1)
                                    setChunkPage(next)
                                    void loadDetail(selectedDocId, next, false)
                                  }}
                                >
                                  {t('prevPage')}
                                </button>
                                <button
                                  className="wkn-p-btn wkn-p-btn-sm"
                                  type="button"
                                  disabled={chunkPage >= totalChunkPages || detailLoading}
                                  onClick={() => {
                                    const next = Math.min(totalChunkPages, chunkPage + 1)
                                    setChunkPage(next)
                                    void loadDetail(selectedDocId, next, false)
                                  }}
                                >
                                  {t('nextPage')}
                                </button>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </>
                ) : null}
              </aside>
            )}
          </div>
        )}
      </div>

      {/* Modal: Create Manual Markdown Document */}
      {modal === 'manual' && (
        <div className="wkn-modal-backdrop" onClick={() => !modalBusy && setModal(null)}>
          <form className="wkn-modal" onClick={e => e.stopPropagation()} onSubmit={handleCreateManual}>
            <div className="wkn-modal-head">
              <h3>{t('newManual')} · {selectedKb?.name || selectedKbId}</h3>
              <button className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-ghost" type="button" onClick={() => !modalBusy && setModal(null)}>
                ×
              </button>
            </div>
            {modalError && <div className="wkn-error-box">{modalError}</div>}
            <label className="wkn-modal-field">
              {t('docTitleLabel')}
              <input
                className="wkn-p-input"
                type="text"
                required
                autoFocus
                value={newManualTitle}
                onChange={e => setNewManualTitle(e.target.value)}
                placeholder={t('manualTitlePlaceholder')}
              />
            </label>
            <label className="wkn-modal-field">
              {t('manualContentLabel')}
              <textarea
                className="wkn-p-textarea"
                rows={10}
                required
                value={newManualContent}
                onChange={e => setNewManualContent(e.target.value)}
                placeholder={t('manualContentPlaceholder')}
              />
            </label>
            <label className="wkn-modal-field">
              <select
                className="wkn-p-select"
                value={newManualStatus}
                onChange={e => setNewManualStatus(e.target.value)}
              >
                <option value="publish">{t('manualStatusPublish')}</option>
                <option value="draft">{t('manualStatusDraft')}</option>
              </select>
            </label>
            <div className="wkn-modal-foot">
              <button className="wkn-p-btn" type="button" disabled={modalBusy} onClick={() => setModal(null)}>
                {t('cancel')}
              </button>
              <button
                className="wkn-p-btn wkn-p-btn-primary"
                type="submit"
                disabled={modalBusy || !newManualTitle.trim() || !newManualContent.trim()}
              >
                {modalBusy ? t('creating') : t('create')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Import URL */}
      {modal === 'url' && (
        <div className="wkn-modal-backdrop" onClick={() => !modalBusy && setModal(null)}>
          <form className="wkn-modal" onClick={e => e.stopPropagation()} onSubmit={handleImportUrl}>
            <div className="wkn-modal-head">
              <h3>{t('importUrl')} · {selectedKb?.name || selectedKbId}</h3>
              <button className="wkn-p-btn wkn-p-btn-sm wkn-p-btn-ghost" type="button" onClick={() => !modalBusy && setModal(null)}>
                ×
              </button>
            </div>
            {modalError && <div className="wkn-error-box">{modalError}</div>}
            <label className="wkn-modal-field">
              {t('urlInputLabel')}
              <input
                className="wkn-p-input"
                type="url"
                required
                autoFocus
                value={newUrl}
                onChange={e => setNewUrl(e.target.value)}
                placeholder={t('urlInputPlaceholder')}
              />
            </label>
            <label className="wkn-modal-field">
              {t('urlTitleLabel')}
              <input
                className="wkn-p-input"
                type="text"
                value={newUrlTitle}
                onChange={e => setNewUrlTitle(e.target.value)}
                placeholder={t('urlTitlePlaceholder')}
              />
            </label>
            <div className="wkn-modal-foot">
              <button className="wkn-p-btn" type="button" disabled={modalBusy} onClick={() => setModal(null)}>
                {t('cancel')}
              </button>
              <button
                className="wkn-p-btn wkn-p-btn-primary"
                type="submit"
                disabled={modalBusy || !newUrl.trim()}
              >
                {modalBusy ? t('urlImporting') : t('urlImportSubmit')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
