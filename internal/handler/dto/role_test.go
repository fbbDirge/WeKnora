package dto

import (
	"context"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

func TestCanViewIntegrationSecretsAdminRole(t *testing.T) {
	ctx := context.WithValue(context.Background(), types.TenantRoleContextKey, types.TenantRoleAdmin)
	if !CanViewIntegrationSecrets(ctx) {
		t.Fatal("admin should view integration secrets")
	}
}

func TestCanViewIntegrationSecretsViewerDenied(t *testing.T) {
	ctx := context.WithValue(context.Background(), types.TenantRoleContextKey, types.TenantRoleViewer)
	if CanViewIntegrationSecrets(ctx) {
		t.Fatal("viewer should not view integration secrets")
	}
}

func TestCanViewIntegrationSecretsScopedAPIKeyWithManageTenantSettings(t *testing.T) {
	ctx := types.WithTenantAPIKeyScope(context.Background(), types.TenantAPIKeyScope{
		Capabilities: types.StringArray{string(types.APIKeyCapabilityManageTenantSettings)},
	})
	ctx = context.WithValue(ctx, types.TenantRoleContextKey, types.TenantRoleViewer)
	if !CanViewIntegrationSecrets(ctx) {
		t.Fatal("manage_tenant_settings API key should view integration secrets")
	}
}

func TestCanViewIntegrationSecretsScopedAPIKeyWithoutCapabilityDenied(t *testing.T) {
	ctx := types.WithTenantAPIKeyScope(context.Background(), types.TenantAPIKeyScope{
		Capabilities: types.StringArray{string(types.APIKeyCapabilityChat)},
	})
	ctx = context.WithValue(ctx, types.TenantRoleContextKey, types.TenantRoleViewer)
	if CanViewIntegrationSecrets(ctx) {
		t.Fatal("chat-only API key should not view integration secrets")
	}
}

func TestBoundKeyIntegrationSecretsRequireMemberAndKeyPermissions(t *testing.T) {
	for _, tc := range []struct {
		role       types.TenantRole
		full       bool
		capability types.APIKeyCapability
		want       bool
	}{
		{types.TenantRoleOwner, false, types.APIKeyCapabilityRetrieve, false},
		{types.TenantRoleViewer, true, "", false},
		{types.TenantRoleContributor, false, types.APIKeyCapabilityManageTenantSettings, false},
		{types.TenantRoleAdmin, false, types.APIKeyCapabilityManageTenantSettings, true},
		{types.TenantRoleOwner, true, "", true},
	} {
		ctx := context.WithValue(context.Background(), types.TenantRoleContextKey, tc.role)
		ctx = types.WithTenantAPIKeyScope(ctx, types.TenantAPIKeyScope{
			BoundUserID: "bound", FullAccess: tc.full, Capabilities: types.StringArray{string(tc.capability)},
		})
		if got := CanViewIntegrationSecrets(ctx); got != tc.want {
			t.Errorf("role=%s full=%t capability=%s: got %v, want %v", tc.role, tc.full, tc.capability, got, tc.want)
		}
		if CanViewTenantAPIKey(ctx) {
			t.Errorf("role=%s: key management requires a human session", tc.role)
		}
	}
}
