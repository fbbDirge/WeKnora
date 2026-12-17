export interface DSHConnection {
  issuer: string
  audience: string
  enterprise_code: string
  app_code: string
  public_key_pem: string
  enabled: boolean
  owner_activation_allowed?: boolean
}

export function newDSHConnection(): DSHConnection {
  return {
    issuer: '', audience: '', enterprise_code: '', app_code: 'DSH', public_key_pem: '',
    enabled: false, owner_activation_allowed: true,
  }
}

export function normalizeDSHConnection(source: DSHConnection): DSHConnection {
  return {
    issuer: source.issuer.trim(), audience: source.audience.trim(),
    enterprise_code: source.enterprise_code.trim(), app_code: source.app_code.trim(),
    public_key_pem: source.public_key_pem.trim(), enabled: source.enabled,
    // Older clients still use this field to display the activation button.
    owner_activation_allowed: true,
  }
}

export function validDSHConnection(source: DSHConnection): boolean {
  const value = normalizeDSHConnection(source)
  return !!(value.issuer && value.audience && value.enterprise_code && value.app_code &&
    /^-----BEGIN PUBLIC KEY-----\s+[A-Za-z0-9+/=\s]+\s+-----END PUBLIC KEY-----$/.test(value.public_key_pem))
}

export function changesDSHIdentity(current: DSHConnection, next: DSHConnection): boolean {
  const fields = ['issuer', 'audience', 'enterprise_code', 'app_code'] as const
  return fields.some(field => current[field] !== next[field].trim())
}
