import { enterpriseApiRoot } from '../src/config.ts'

/** Only read non-secret connection metadata from the DSH instance serving this page. */
export async function readEnterpriseConnection(loginPage, origin, signal) {
  if (!loginPage) return { status: 'unavailable' }
  const url = new URL('session', loginPage)
  if (url.origin !== origin) return { status: 'unavailable' }
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (!response.ok) return { status: 'unavailable' }
  const session = await response.json()
  if (session?.authenticated !== true || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now()) {
    return { status: 'signedOut' }
  }
  if (!session.weknora) return { status: 'unconfigured', expiresAt: session.expiresAt }
  return {
    status: 'resolved', baseUrl: enterpriseApiRoot(session.weknora.baseUrl),
    authorizationReady: session.weknora.authorizationReady === true, expiresAt: session.expiresAt,
  }
}
