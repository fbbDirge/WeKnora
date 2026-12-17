import { get, post, put } from '@/utils/request'
import type { DSHConnection } from './dsh-source'

export type { DSHConnection } from './dsh-source'
export { changesDSHIdentity, newDSHConnection, normalizeDSHConnection, validDSHConnection } from './dsh-source'

export interface DSHMemberMapping {
  subject: string
  user_id: string
}

export interface DSHConnectionState {
  revision: number
  connection: DSHConnection | null
  mappings: DSHMemberMapping[]
}

export interface DSHSyncEmployeeInput {
  id?: string
  userId?: number
  account: string
  name?: string
  role?: string
  department?: string
  enabled?: boolean
}

export type DSHSyncItemStatus =
  | 'already_bound'
  | 'bind_existing_member'
  | 'add_existing_user'
  | 'create_and_bind'
  | 'disabled'
  | 'inactive_user'

export interface DSHSyncPreviewItem {
  subject: string
  user_id_num: number
  account: string
  name: string
  enterprise_role: string
  department?: string
  enabled: boolean
  status: DSHSyncItemStatus
  target_email: string
  matched_user_id?: string
  matched_username?: string
  matched_email?: string
}

export interface DSHSyncPreviewSummary {
  total: number
  already_bound: number
  bind_existing_member: number
  add_existing_user: number
  create_and_bind: number
  disabled: number
}

export interface DSHSyncPreviewResult {
  revision: number
  enterprise_code: string
  app_code: string
  departments?: string[]
  items: DSHSyncPreviewItem[]
  summary: DSHSyncPreviewSummary
}

export interface DSHSyncApplyItem {
  subject: string
  account: string
  name: string
  enterprise_role: string
  department?: string
  matched_user_id?: string
}

export interface DSHSyncApplyResult {
  state: DSHConnectionState
  created_users: number
  added_members: number
  bound_mappings: number
  synced_departments?: number
  skipped: number
}

export interface DSHExportMember {
  user_id: string
  account: string
  name: string
  email: string
  role: string
  department: string
  departments: string[]
  dsh_subject?: string
}

export interface DSHExportRoster {
  revision: number
  enterprise_code: string
  app_code: string
  departments: string[]
  members: DSHExportMember[]
}

export interface DSHPushItem {
  weknora_user_id: string
  dsh_subject: string
  dsh_user_id: number
  account: string
  name: string
  role: string
  department?: string
  action: 'created' | 'matched'
  initial_password?: string
}

export interface DSHPushResult {
  state: DSHConnectionState
  created_in_dsh: number
  matched_in_dsh: number
  bound_mappings: number
  synced_departments: number
  items: DSHPushItem[]
}

type Response = { success: true; data: DSHConnectionState }
type SyncPreviewResponse = { success: true; data: DSHSyncPreviewResult }
type SyncApplyResponse = { success: true; data: DSHSyncApplyResult }
type ExportRosterResponse = { success: true; data: DSHExportRoster }
type PushResultResponse = { success: true; data: DSHPushResult }

function connectionPath(tenantId: number) {
  return `/api/v1/tenants/${tenantId}/dsh-connection`
}

export function getDSHConnection(tenantId: number) {
  return get<Response>(connectionPath(tenantId))
}

export function saveDSHConnection(tenantId: number, revision: number, connection: DSHConnection) {
  return put<Response>(connectionPath(tenantId), { revision, connection })
}

export function setDSHActivation(tenantId: number, revision: number, enabled: boolean) {
  return put<Response>(`${connectionPath(tenantId)}/activation`, { revision, enabled })
}

export function saveDSHMappings(tenantId: number, revision: number, mappings: DSHMemberMapping[]) {
  return put<Response>(`${connectionPath(tenantId)}/mappings`, { revision, mappings })
}

export function previewDSHSync(
  tenantId: number,
  payload:
    | { mode: 'remote'; account: string; password: string }
    | { mode: 'json'; employees: DSHSyncEmployeeInput[]; departments?: string[] },
) {
  return post<SyncPreviewResponse>(`${connectionPath(tenantId)}/sync/preview`, payload)
}

export function applyDSHSync(
  tenantId: number,
  payload: {
    revision: number
    default_role: 'viewer' | 'contributor' | 'admin'
    map_admin_role: boolean
    sync_departments?: boolean
    departments?: string[]
    items: DSHSyncApplyItem[]
  },
) {
  return post<SyncApplyResponse>(`${connectionPath(tenantId)}/sync/apply`, payload)
}

export function exportDSHWorkspaceRoster(tenantId: number) {
  return get<ExportRosterResponse>(`${connectionPath(tenantId)}/export`)
}

export function pushToDSH(
  tenantId: number,
  payload: {
    revision: number
    account: string
    password: string
    default_password?: string
    map_admin_role: boolean
    sync_departments: boolean
    user_ids: string[]
  },
) {
  return post<PushResultResponse>(`${connectionPath(tenantId)}/push`, payload)
}
