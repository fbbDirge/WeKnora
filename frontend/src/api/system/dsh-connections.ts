import { get, put } from '@/utils/request'
import type { DSHConnection } from '@/api/tenant/dsh-connection'

export interface DSHWorkspace {
  id: number
  name: string
}

export interface DSHRegistration {
  revision: number
  connection: DSHConnection | null
  mapping_count: number
}

type Response<T> = { success: true, data: T }
const path = '/api/v1/system/admin/dsh-connections'

export function findDSHWorkspaces(keyword: string) {
  return get<Response<DSHWorkspace[]>>(`${path}/workspaces`, { params: { keyword } })
}

export function getDSHRegistration(id: number) {
  return get<Response<DSHRegistration>>(`${path}/${id}`)
}

export function saveDSHRegistration(id: number, revision: number, connection: DSHConnection) {
  return put<Response<DSHRegistration>>(`${path}/${id}`, { revision, connection })
}
