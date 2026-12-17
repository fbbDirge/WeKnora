import { del, get, post, put } from '@/utils/request'

export type KnowledgeBasePermission = 'viewer' | 'editor' | 'admin'
export type KnowledgeBaseDefaultPermission = 'none' | 'viewer' | 'editor'

export interface PermissionGroupInput {
  name: string
  member_ids: string[]
  knowledge_bases: { knowledge_base_id: string; permission: KnowledgeBasePermission }[]
}

export interface PermissionGroup extends PermissionGroupInput {
  id: string
}

export interface WorkspacePermissionPolicy {
  isolation_enabled: boolean
  explicit: boolean
}

export interface KnowledgeBaseMemberGrant {
  user_id: string
  permission: KnowledgeBasePermission
}

export interface KnowledgeBaseGroupGrant {
  group_id: string
  permission: KnowledgeBasePermission
}

export interface KnowledgeBasePermissionPolicy {
  knowledge_base_id: string
  default_permission: KnowledgeBaseDefaultPermission
  member_grants: KnowledgeBaseMemberGrant[]
}

export interface KnowledgeBasePermissionInput {
  default_permission: KnowledgeBaseDefaultPermission
  group_grants: KnowledgeBaseGroupGrant[]
  member_grants: KnowledgeBaseMemberGrant[]
}

export interface WorkspacePermissionOverview {
  policy: WorkspacePermissionPolicy
  groups: PermissionGroup[]
  knowledge_base_policies: KnowledgeBasePermissionPolicy[]
}

function groupPath(tenantId: number) {
  return `/api/v1/tenants/${tenantId}/permission-groups`
}

function policyBasePath(tenantId: number) {
  return `/api/v1/tenants/${tenantId}/permissions`
}

export function listPermissionGroups(tenantId: number) {
  return get<{ data: PermissionGroup[] }>(groupPath(tenantId))
}

export function getWorkspacePermissionOverview(tenantId: number) {
  return get<{ data: WorkspacePermissionOverview }>(`${policyBasePath(tenantId)}/overview`)
}

export function setWorkspacePermissionPolicy(tenantId: number, isolationEnabled: boolean) {
  return put<{ data: WorkspacePermissionPolicy }>(`${policyBasePath(tenantId)}/policy`, {
    isolation_enabled: isolationEnabled,
  })
}

export function saveKnowledgeBasePermissionPolicy(
  tenantId: number,
  kbId: string,
  input: KnowledgeBasePermissionInput,
) {
  return put<{ data: KnowledgeBasePermissionPolicy }>(
    `${policyBasePath(tenantId)}/knowledge-bases/${encodeURIComponent(kbId)}`,
    input,
  )
}

export function setKnowledgeBaseDefaultPermission(
  tenantId: number,
  kbId: string,
  defaultPermission: KnowledgeBaseDefaultPermission,
) {
  return put(`${policyBasePath(tenantId)}/knowledge-bases/${encodeURIComponent(kbId)}/default`, {
    default_permission: defaultPermission,
  })
}

export function setMemberPermissionGroups(
  tenantId: number,
  userId: string,
  groupIds: string[],
) {
  return put(`${policyBasePath(tenantId)}/members/${encodeURIComponent(userId)}/groups`, {
    group_ids: groupIds,
  })
}

export function savePermissionGroup(tenantId: number, input: PermissionGroupInput, id?: string) {
  const path = groupPath(tenantId)
  return id
    ? put<{ data: PermissionGroup }>(`${path}/${encodeURIComponent(id)}`, input)
    : post<{ data: PermissionGroup }>(path, input)
}

export function deletePermissionGroup(tenantId: number, id: string) {
  return del(`${groupPath(tenantId)}/${encodeURIComponent(id)}`)
}
