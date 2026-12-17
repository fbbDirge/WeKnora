/** Mount on the enterprise identity service, after its ordinary session verification. */
import { createPrivateKey, KeyObject, randomUUID, sign } from 'node:crypto'

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

export function createWeknoraGrantIssuer({ issuer, baseUrl, enterpriseCode, appCode, privateKey }) {
  const signingKey = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey)
  if (signingKey.type !== 'private' || signingKey.asymmetricKeyType !== 'ed25519') throw new Error('需要 Ed25519 私钥')
  if (![issuer, baseUrl, enterpriseCode, appCode].every(value => typeof value === 'string' && value.trim() === value && value.length > 0)) {
    throw new Error('签发方、WeKnora 地址、企业和应用编码都必须配置')
  }
  const api = new URL(baseUrl)
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(api.hostname)
  if (api.href !== baseUrl || !api.pathname.endsWith('/api/v1') || api.username || api.password || api.search || api.hash ||
      !(api.protocol === 'https:' || (api.protocol === 'http:' && local))) throw new Error('需要可信的完整 WeKnora API 根地址')

  return function issue(verifiedSession, request) {
    const subject = verifiedSession?.user?.id
    if (request?.audience !== 'weknora' || request.baseUrl !== baseUrl || !subject || typeof subject !== 'string' ||
        verifiedSession.tenant?.code !== enterpriseCode || verifiedSession.appCode !== appCode ||
        !Number.isSafeInteger(verifiedSession.expiresAt)) throw new Error('企业会话或目标服务无效')
    const now = Math.floor(Date.now() / 1000)
    const expires = Math.min(now + 300, Math.floor(verifiedSession.expiresAt / 1000))
    if (expires <= now) throw new Error('企业会话已过期')
    const header = encode({ alg: 'EdDSA', typ: 'JWT' })
    const payload = encode({ iss: issuer, aud: baseUrl, sub: subject, iat: now, exp: expires,
      app_code: appCode, enterprise_code: enterpriseCode, jti: randomUUID() })
    const signed = header + '.' + payload
    return { audience: 'weknora', baseUrl, enterpriseCode, appCode, userId: subject,
      accessToken: 'dsh1.' + signed + '.' + sign(null, Buffer.from(signed), signingKey).toString('base64url'),
      expiresAt: expires * 1000 }
  }
}
