/** Web editor for the durable, host-managed MCP server directory. */

import { useEffect, useState } from 'react'
import type { IApiClient, SettingsNamespaceView } from '@gyaani/dsh-api-remotes/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@gyaani/dsh-client-ui-slots'
import css from './McpServersTab.module.css'

type Transport = 'stdio' | 'streamable-http' | 'sse'

interface Server {
  serverName: string
  label: string
  enabled: boolean
  transport: Transport
  command?: string
  args?: string[]
  cwd?: string
  credentialEnv?: Record<string, string>
  url?: string
  credentialHeaders?: Record<string, string>
  oauth?: {
    clientIdRef?: string
    clientSecretRef?: string
    scopes?: string[]
  }
  catalogId?: string
}

interface CatalogIntegration {
  id: string
  label: string
  description: string
  available: boolean
  connected: boolean
}

interface CredentialState {
  configured: boolean
  writable: boolean
}

/** Dependencies provided by the Settings registration. */
export interface McpServersTabInjected {
  api: Pick<IApiClient, 'settings' | 'credentials'>
}

export type McpServersTabProps = PropsRuntime<'settings.plugins.tab'>
  & PropsLocale<'settings.plugins'>
  & InjectFace<McpServersTabInjected>

const blank = (): Server => ({
  serverName: '', label: '', enabled: true, transport: 'stdio', command: '', args: [], cwd: '', credentialEnv: {},
})

/** Build the exact loopback OAuth callback URI used by the Web host. */
export function mcpOAuthRedirectUri(port: string): string {
  return `http://localhost${port === '' ? '' : `:${port}`}/mcp/oauth/callback`
}

/** Origin of the OAuth callback page that notifies the Settings tab. */
export function mcpOAuthCallbackOrigin(port: string): string {
  return `http://localhost${port === '' ? '' : `:${port}`}`
}

/** Open an OAuth popup while the Settings click still has browser user activation. */
export function openMcpOAuthPopup(): Window {
  const popup = window.open('', 'dsh-mcp-oauth', 'popup,width=640,height=720')
  if (popup === null) throw new Error('MCP OAuth popup is blocked')
  return popup
}

function pairs(value: Record<string, string> | undefined): string {
  return Object.entries(value ?? {}).map(([key, ref]) => `${key}=${ref}`).join('\n')
}

function parsePairs(value: string): Record<string, string> {
  const entries = value.split('\n').map(line => line.trim()).filter(Boolean).map((line) => {
    const index = line.indexOf('=')
    return index < 1 ? undefined : [line.slice(0, index).trim(), line.slice(index + 1).trim()] as const
  }).filter((entry): entry is readonly [string, string] => entry !== undefined && entry[1].length > 0)
  return Object.fromEntries(entries)
}

/** Compact, local brand mark for a catalog integration or user-managed server. */
function IntegrationLogo({ id }: { id: string }) {
  if (id === 'notion') return <span className={`${css.logo} ${css.notionLogo}`} aria-hidden="true">N</span>
  if (id === 'linear') return <span className={`${css.logo} ${css.linearLogo}`} aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 18 18 4M8 20l12-12M4 14l10-10" /></svg></span>
  if (id === 'atlassian') return <span className={`${css.logo} ${css.atlassianLogo}`} aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m12 3 8 16h-5.6L12 14.2 9.6 19H4L12 3Z" /></svg></span>
  if (id === 'slack') return <span className={`${css.logo} ${css.slackLogo}`} aria-hidden="true"><i /><i /><i /><i /></span>
  if (id === 'google-workspace' || id === 'google' || id === 'gmail') return <span className={`${css.logo} ${css.googleLogo}`} aria-hidden="true"><i /><i /><i /><i /></span>
  if (id === 'microsoft-365' || id === 'microsoft') return <span className={`${css.logo} ${css.microsoftLogo}`} aria-hidden="true"><i /><i /><i /><i /></span>
  return <span className={`${css.logo} ${css.genericLogo}`} aria-hidden="true">{id.slice(0, 1).toUpperCase()}</span>
}

function serverLabel(server: Server): string {
  return server.label || server.serverName
}

/** MCP directory editor with conservative inline creation and update controls. */
export function McpServersTab(props: McpServersTabProps) {
  const { api, t } = props
  const redirectUri = mcpOAuthRedirectUri(window.location.port)
  const callbackOrigin = mcpOAuthCallbackOrigin(window.location.port)
  const [view, setView] = useState<SettingsNamespaceView | undefined>()
  const [draft, setDraft] = useState<Server | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [activity, setActivity] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [credentials, setCredentials] = useState<Record<string, CredentialState>>({})
  const [credentialRef, setCredentialRef] = useState('')
  const [credentialValue, setCredentialValue] = useState('')
  const [catalog, setCatalog] = useState<CatalogIntegration[]>([])

  const refresh = async (): Promise<void> => {
    const response = await api.settings.describe({})
    if (!response.result.ok) throw new Error(response.result.error.message)
    setView(response.result.value.namespaces.find(namespace => namespace.ns === 'mcp'))

    try {
      const catalogResponse = await fetch('/mcp/catalog', { credentials: 'same-origin' })
      const catalogBody: unknown = await catalogResponse.json()
      const integrations = typeof catalogBody === 'object' && catalogBody !== null
        ? (catalogBody as { integrations?: unknown }).integrations
        : undefined
      if (!catalogResponse.ok || !Array.isArray(integrations)) throw new Error(t('mcpCatalogError'))
      setCatalog(integrations as CatalogIntegration[])
    } catch (reason) {
      setCatalog([])
      setError(reason instanceof Error ? reason.message : t('mcpCatalogError'))
    }
  }

  useEffect(() => {
    void refresh().catch((reason: unknown) => { setError(String(reason)) })
  }, [])
  useEffect(() => {
    const complete = (event: MessageEvent<unknown>): void => {
      if (event.origin !== callbackOrigin) return
      if ((event.data as { type?: unknown } | null)?.type !== 'dsh-mcp-oauth-complete') return
      void refresh().catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) })
    }
    window.addEventListener('message', complete)
    return () => window.removeEventListener('message', complete)
  }, [callbackOrigin])
  const value = view?.value as { servers?: unknown } | undefined
  const servers = Array.isArray(value?.servers) ? value.servers as Server[] : []
  const references = draft === undefined
    ? []
    : [
      ...Object.values(draft.transport === 'stdio' ? draft.credentialEnv ?? {} : draft.credentialHeaders ?? {}),
      ...(draft.oauth?.clientIdRef === undefined ? [] : [draft.oauth.clientIdRef]),
      ...(draft.oauth?.clientSecretRef === undefined ? [] : [draft.oauth.clientSecretRef]),
    ]

  useEffect(() => {
    if (references.length === 0) {
      setCredentials({})
      return
    }
    void api.credentials.describe({ refs: references }).then((response) => {
      if (!response.result.ok) throw new Error(response.result.error.message)
      setCredentials(response.result.value.credentials)
    }).catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) })
  }, [api, references.join('\u0000')])

  const save = async (): Promise<void> => {
    if (draft === undefined || view === undefined) return
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(draft.serverName)) {
      setError(t('mcpNameError'))
      return
    }
    const existing = servers.find(server => server.serverName === draft.serverName)
    const next = existing === undefined
      ? [...servers, draft]
      : servers.map(server => server.serverName === draft.serverName ? draft : server)
    setSaving(true)
    setError(undefined)
    try {
      const response = await api.settings.replace({ ns: 'mcp', section: { servers: next }, expectedRevision: view.revision })
      if (!response.result.ok) throw new Error(response.result.error.message)
      setView(response.result.value)
      setDraft(undefined)
      setActivity(`Saved ${draft.label || draft.serverName}. It will connect when the server is ready.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const replaceServers = async (next: Server[]): Promise<SettingsNamespaceView | undefined> => {
    if (view === undefined) return undefined
    const response = await api.settings.replace({ ns: 'mcp', section: { servers: next }, expectedRevision: view.revision })
    if (!response.result.ok) throw new Error(response.result.error.message)
    setView(response.result.value)
    return response.result.value
  }

  const remove = async (server: Server): Promise<void> => {
    if (view === undefined) return
    setSaving(true)
    setError(undefined)
    try {
      await replaceServers(servers.filter(item => item.serverName !== server.serverName))
      setActivity(`Removed ${serverLabel(server)}.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const toggle = async (server: Server): Promise<void> => {
    setSaving(true)
    setError(undefined)
    try {
      await replaceServers(servers.map(item => item.serverName === server.serverName ? { ...item, enabled: !item.enabled } : item))
      setActivity(`${serverLabel(server)} ${server.enabled ? 'disabled' : 'enabled'}.`)
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }

  const reconnect = async (server: Server): Promise<void> => {
    setSaving(true)
    setError(undefined)
    try {
      const disabled = servers.map(item => item.serverName === server.serverName ? { ...item, enabled: false } : item)
      const first = await replaceServers(disabled)
      if (first === undefined) return
      const enabled = disabled.map(item => item.serverName === server.serverName ? { ...item, enabled: true } : item)
      const response = await api.settings.replace({ ns: 'mcp', section: { servers: enabled }, expectedRevision: first.revision })
      if (!response.result.ok) throw new Error(response.result.error.message)
      setView(response.result.value)
      setActivity(`Reconnected ${serverLabel(server)}.`)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }

  const authenticate = async (server: Server): Promise<void> => {
    if (server.transport === 'stdio') return
    let popup: Window
    try {
      popup = openMcpOAuthPopup()
    } catch {
      setError(t('mcpPopupBlocked'))
      return
    }
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch('/mcp/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ serverName: server.serverName }),
      })
      const body: unknown = await response.json()
      const authorizationUrl = typeof body === 'object' && body !== null
        ? (body as { authorizationUrl?: unknown }).authorizationUrl
        : undefined
      if (!response.ok || typeof authorizationUrl !== 'string') throw new Error(t('mcpAuthenticateError'))
      popup.location.assign(authorizationUrl)
      setActivity(`Authentication opened for ${serverLabel(server)}. Complete it in the new window, then return here.`)
    } catch (reason) {
      popup.close()
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const addCatalogIntegration = async (id: string): Promise<void> => {
    setSaving(true)
    setError(undefined)
    try {
      const response = await fetch('/mcp/catalog/add', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ id }),
      })
      if (!response.ok) {
        const body: unknown = await response.json()
        const message = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
        throw new Error(typeof message === 'string' ? message : t('mcpCatalogError'))
      }
      await refresh()
      setActivity('Integration added. Authenticate it when prompted.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const setSecret = async (): Promise<void> => {
    if (credentialRef.trim() === '' || credentialValue === '') return
    setSaving(true)
    setError(undefined)
    try {
      const response = await api.credentials.set({ ref: credentialRef.trim(), value: credentialValue })
      if (!response.result.ok) throw new Error(response.result.error.message)
      setCredentialValue('')
      const status = await api.credentials.describe({ refs: [credentialRef.trim()] })
      if (!status.result.ok) throw new Error(status.result.error.message)
      const statusCredentials = status.result.value.credentials
      setCredentials(current => ({ ...current, ...statusCredentials }))
      setActivity(`Secret reference ${credentialRef.trim()} was saved.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  const set = (patch: Partial<Server>): void => { setDraft(current => current === undefined ? current : { ...current, ...patch }) }
  const setOAuth = (patch: Partial<NonNullable<Server['oauth']>>): void => {
    setDraft(current => current === undefined ? current : { ...current, oauth: { ...current.oauth, ...patch } })
  }
  const setOAuthReference = (key: 'clientIdRef' | 'clientSecretRef', value: string): void => {
    setDraft((current) => {
      if (current === undefined) return current
      if (value === '') {
        if (key === 'clientIdRef') {
          const { clientIdRef: _removed, ...rest } = current.oauth ?? {}
          return { ...current, oauth: rest }
        }
        const { clientSecretRef: _removed, ...rest } = current.oauth ?? {}
        return { ...current, oauth: rest }
      }
      return { ...current, oauth: { ...current.oauth, [key]: value } }
    })
  }
  const startEditor = (server: Server | undefined): void => {
    setDraft(server === undefined ? blank() : { ...server })
    setError(undefined)
    setActivity(server === undefined ? 'Add the connection details below.' : `Editing ${serverLabel(server)}.`)
  }
  const launch = (message: string, work: Promise<void>): void => {
    setActivity(message)
    setError(undefined)
    void work.catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) })
  }
  const editingExisting = draft !== undefined && servers.some(server => server.serverName === draft.serverName)
  return (
    <section className={css.section} aria-busy={saving}>
      <div className={css.heading}>
        <div><h3>{t('mcpTitle')}</h3><p>{t('mcpIntro')}</p></div>
        <button type="button" className={css.primary} disabled={view === undefined || saving} onClick={() => { startEditor(undefined) }}>{t('mcpAdd')}</button>
      </div>
      <div className={css.catalog}>
        <div><strong>{t('mcpCatalogTitle')}</strong><p>{t('mcpCatalogIntro')}</p></div>
        <ul className={css.catalogList}>
          {catalog.map(integration => (
            <li key={integration.id} className={css.catalogCard}>
              <IntegrationLogo id={integration.id} />
              <div className={css.catalogCopy}><strong>{integration.label}</strong><span>{integration.description}</span></div>
              <div className={css.catalogAction}>
                {integration.connected ? <span className={css.connected}>{t('mcpCatalogConnected')}</span> : integration.available
                  ? <button type="button" className={css.connectAction} disabled={saving} onClick={() => { launch(`Adding ${integration.label}…`, addCatalogIntegration(integration.id)) }}>{t('mcpCatalogAdd')}</button>
                  : <span className={css.adminRequired}>{t('mcpCatalogAdmin')}</span>}
              </div>
            </li>
          ))}
        </ul>
      </div>
      {activity === undefined ? null : <p className={css.activity} role="status" aria-live="polite">{activity}</p>}
      {error === undefined || draft !== undefined ? null : <p className={css.error} role="alert">{error}</p>}
      {servers.length === 0 && draft === undefined ? <p className={css.empty}>{t('mcpEmpty')}</p> : null}
      {draft === undefined ? null : (
        <form className={css.form} onSubmit={(event) => { event.preventDefault(); void save() }}>
          <div className={css.formHeading}>
            <div><h4>{editingExisting ? `Edit ${draft.label || draft.serverName}` : 'Add an MCP server'}</h4><p>{editingExisting ? 'Update this connection and save to apply the change.' : 'Provide the transport details, then save and connect.'}</p></div>
            <button type="button" className={css.close} onClick={() => { setDraft(undefined); setActivity('Editor closed.') }}>{t('mcpCancel')}</button>
          </div>
          <label>{t('mcpLabel')}<input value={draft.label} onChange={(event) => { set({ label: event.currentTarget.value }) }} /></label>
          <label>{t('mcpServerName')}<input value={draft.serverName} disabled={editingExisting} onChange={(event) => { set({ serverName: event.currentTarget.value }) }} /></label>
          <label>{t('mcpTransport')}<select value={draft.transport} onChange={(event) => { set({ transport: event.currentTarget.value as Transport }) }}><option value="stdio">stdio</option><option value="streamable-http">Streamable HTTP</option><option value="sse">SSE</option></select></label>
          {draft.transport === 'stdio' ? <>
            <label>{t('mcpCommand')}<input required value={draft.command ?? ''} onChange={(event) => { set({ command: event.currentTarget.value }) }} /></label>
            <label>{t('mcpArguments')}<input value={(draft.args ?? []).join(' ')} onChange={(event) => { set({ args: event.currentTarget.value.trim() === '' ? [] : event.currentTarget.value.trim().split(/\s+/) }) }} /></label>
            <label>{t('mcpWorkingDirectory')}<input value={draft.cwd ?? ''} onChange={(event) => { set({ cwd: event.currentTarget.value }) }} /></label>
            <label>{t('mcpCredentials')}<textarea value={pairs(draft.credentialEnv)} placeholder="API_TOKEN=MY_MCP_TOKEN" onChange={(event) => { set({ credentialEnv: parsePairs(event.currentTarget.value) }) }} /></label>
          </> : <>
            <label>{t('mcpUrl')}<input type="url" required value={draft.url ?? ''} onChange={(event) => { set({ url: event.currentTarget.value }) }} /></label>
            <label>{t('mcpCredentials')}<textarea value={pairs(draft.credentialHeaders)} placeholder="Authorization=MY_MCP_TOKEN" onChange={(event) => { set({ credentialHeaders: parsePairs(event.currentTarget.value) }) }} /></label>
            <label className={css.check}><input type="checkbox" checked={draft.oauth !== undefined} onChange={(event) => {
              if (event.currentTarget.checked) {
                setOAuth({ scopes: [] })
                return
              }
              setDraft((current) => {
                if (current === undefined) return current
                const { oauth: _oauth, ...withoutOAuth } = current
                return withoutOAuth
              })
            }} />{t('mcpUseOAuth')}</label>
            {draft.oauth === undefined ? null : <div className={css.oauth}>
              <label>{t('mcpOAuthClientId')}<input value={draft.oauth.clientIdRef ?? ''} placeholder="GOOGLE_MCP_CLIENT_ID" onChange={(event) => { setOAuthReference('clientIdRef', event.currentTarget.value) }} /></label>
              <label>{t('mcpOAuthClientSecret')}<input value={draft.oauth.clientSecretRef ?? ''} placeholder="GOOGLE_MCP_CLIENT_SECRET" onChange={(event) => { setOAuthReference('clientSecretRef', event.currentTarget.value) }} /></label>
              <label>{t('mcpOAuthScopes')}<input value={(draft.oauth.scopes ?? []).join(' ')} onChange={(event) => { setOAuth({ scopes: event.currentTarget.value.split(/\s+/).filter(Boolean) }) }} /></label>
              <div><strong>{t('mcpOAuthRedirectUri')}</strong><code>{redirectUri}</code></div>
              <p>{t('mcpOAuthHelp')}</p>
            </div>}
          </>}
          {references.length === 0 ? null : <div className={css.credentials}>
            <strong>{t('mcpCredentialStatus')}</strong>
            {references.map(ref => <span key={ref}>{ref}: {credentials[ref]?.configured ? t('mcpCredentialConfigured') : t('mcpCredentialMissing')} · {credentials[ref]?.writable === false ? t('mcpCredentialReadOnly') : t('mcpCredentialWritable')}</span>)}
          </div>}
          <div className={css.secret}>
            <label>{t('mcpSecretReference')}<input value={credentialRef} onChange={(event) => { setCredentialRef(event.currentTarget.value) }} /></label>
            <label>{t('mcpSecretValue')}<input type="password" value={credentialValue} onChange={(event) => { setCredentialValue(event.currentTarget.value) }} /></label>
            <button type="button" disabled={saving || credentialRef.trim() === '' || credentialValue === ''} onClick={() => { launch('Saving secret reference…', setSecret()) }}>{t('mcpSetSecret')}</button>
          </div>
          {error === undefined ? null : <p className={css.error} role="alert">{error}</p>}
          <div className={css.formActions}>
            <button type="button" onClick={() => { setDraft(undefined); setActivity('Editor closed.') }}>{t('mcpCancel')}</button>
            <button className={css.primary} disabled={saving} type="submit">{saving ? 'Saving…' : t('mcpSave')}</button>
          </div>
        </form>
      )}
      <ul className={css.list}>
        {servers.map(server => (
          <li key={server.serverName} className={css.card}>
            <div className={css.serverIdentity}><div className={css.serverTitle}><strong>{serverLabel(server)}</strong><span className={server.enabled ? css.enabled : css.disabled}>{server.enabled ? t('mcpEnabled') : t('mcpDisabled')}</span></div><code>mcp__{server.serverName}__*</code></div>
            <div className={css.actions} aria-label={`${serverLabel(server)} controls`}>
              <button type="button" className={css.edit} disabled={saving} onClick={() => { startEditor(server) }}>{t('mcpEdit')}</button>
              <button type="button" disabled={saving} onClick={() => { launch(`${server.enabled ? 'Disabling' : 'Enabling'} ${serverLabel(server)}…`, toggle(server)) }}>{server.enabled ? t('mcpDisable') : t('mcpEnable')}</button>
              {server.transport === 'stdio' ? null : <button type="button" disabled={saving} onClick={() => { launch(`Opening authentication for ${serverLabel(server)}…`, authenticate(server)) }}>{server.oauth !== undefined ? t('mcpReauthenticate') : t('mcpAuthenticate')}</button>}
              {server.enabled ? <button type="button" disabled={saving} onClick={() => { launch(`Reconnecting ${serverLabel(server)}…`, reconnect(server)) }}>{t('mcpReconnect')}</button> : null}
              <button type="button" className={css.remove} disabled={saving} onClick={() => { launch(`Removing ${serverLabel(server)}…`, remove(server)) }}>{t('mcpRemove')}</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
