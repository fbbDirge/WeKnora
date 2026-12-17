package middleware

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

// The deployment pins the issuer, audience and enterprise application as well as
// the mapping of issuer subjects to local workspace members. Nothing supplied by
// the DSH operator, model or browser can create or select a local user binding.
type dshGrantBinding struct {
	UserID   string `json:"userId"`
	TenantID uint64 `json:"tenantId"`
	memberID uint64
}

type dshGrantTrust struct {
	Issuer         string                     `json:"issuer"`
	Audience       string                     `json:"audience"`
	AppCode        string                     `json:"appCode"`
	EnterpriseCode string                     `json:"enterpriseCode"`
	PublicKeyPEM   string                     `json:"publicKeyPem"`
	Users          map[string]dshGrantBinding `json:"users"`
	key            ed25519.PublicKey
}

func (t *dshGrantTrust) matches(issuer types.DSHIssuer) bool {
	return t != nil && t.Issuer == issuer.Issuer && t.Audience == issuer.Audience &&
		t.AppCode == issuer.AppCode && t.EnterpriseCode == issuer.EnterpriseCode
}

// ValidateDSHWorkspaceIssuer keeps a self-service registration from claiming
// the unique namespace of another workspace using a deployment trust file.
func ValidateDSHWorkspaceIssuer(tenantID uint64, issuer types.DSHIssuer) error {
	trust, err := loadDSHGrantTrust()
	if err != nil || !trust.matches(issuer) {
		return err
	}
	if len(trust.Users) == 0 {
		return types.ErrDSHConnectionConflict
	}
	for _, binding := range trust.Users {
		if binding.TenantID != tenantID {
			return types.ErrDSHConnectionConflict
		}
	}
	return nil
}

func loadDSHGrantTrust() (*dshGrantTrust, error) {
	path := os.Getenv("WEKNORA_DSH_TRUST_FILE")
	if path == "" {
		return nil, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var trust dshGrantTrust
	if err := json.Unmarshal(raw, &trust); err != nil {
		return nil, err
	}
	if strings.TrimSpace(trust.Issuer) == "" || strings.TrimSpace(trust.Audience) == "" ||
		strings.TrimSpace(trust.AppCode) == "" || strings.TrimSpace(trust.EnterpriseCode) == "" {
		return nil, errors.New("incomplete DSH issuer configuration")
	}
	for sub, binding := range trust.Users {
		if strings.TrimSpace(sub) == "" || strings.TrimSpace(binding.UserID) == "" || binding.TenantID == 0 {
			return nil, errors.New("invalid DSH user binding")
		}
	}
	key, err := types.ParseDSHPublicKey(trust.PublicKeyPEM)
	if err != nil {
		return nil, err
	}
	trust.key = key
	return &trust, nil
}

// Detect DSH even in a second/combined Authorization header so it can never
// silently authenticate as a different Bearer or API key.
func dshGrantBearer(h http.Header) (string, bool) {
	values := h.Values("Authorization")
	for _, value := range values {
		for _, credential := range strings.Split(value, ",") {
			fields := strings.Fields(credential)
			if len(fields) < 2 || !strings.EqualFold(fields[0], "Bearer") {
				continue
			}
			signed, delegated := strings.CutPrefix(fields[1], "dsh1.")
			if !delegated {
				continue
			}
			if len(fields) != 2 || len(values) != 1 || strings.Contains(value, ",") {
				return "", true
			}
			return signed, true
		}
	}
	return "", false
}

type dshGrantClaims struct {
	jwt.RegisteredClaims
	AppCode        string `json:"app_code"`
	EnterpriseCode string `json:"enterprise_code"`
}

// Unverified claims only select a candidate trust entry. No identity is
// returned until the pinned Ed25519 key and all scoped claims are validated.
func resolveDSHGrant(ctx context.Context, managed interfaces.DSHConnectionRepository, legacy *dshGrantTrust, legacyErr error, signed string) (dshGrantBinding, error) {
	var claims dshGrantClaims
	var binding dshGrantBinding
	var fromFile bool
	var lookupErr error
	_, err := jwt.ParseWithClaims(signed, &claims, func(*jwt.Token) (any, error) {
		if len(claims.Audience) != 1 || claims.Subject == "" {
			return nil, jwt.ErrTokenInvalidClaims
		}
		issuer := types.DSHIssuer{Issuer: claims.Issuer, Audience: claims.Audience[0], EnterpriseCode: claims.EnterpriseCode, AppCode: claims.AppCode}
		if legacy.matches(issuer) {
			binding, fromFile = legacy.Users[claims.Subject]
		}
		if managed != nil {
			var target *types.DSHGrantTarget
			target, lookupErr = managed.GrantTarget(ctx, issuer, claims.Subject)
			if lookupErr != nil {
				return nil, lookupErr
			}
			// A namespace shared by legacy workspaces may already have been
			// migrated by one of them. Its registration cannot intercept another
			// workspace's explicitly assigned legacy subject or deny its access.
			if target != nil && (!fromFile || binding.TenantID == target.TenantID) {
				if target.DSHIssuer != issuer || !target.Enabled || target.TenantID == 0 || target.MemberID == 0 || target.UserID == "" {
					return nil, jwt.ErrTokenInvalidClaims
				}
				var key ed25519.PublicKey
				key, lookupErr = types.ParseDSHPublicKey(target.PublicKeyPEM)
				if lookupErr != nil {
					return nil, lookupErr
				}
				binding = dshGrantBinding{TenantID: target.TenantID, UserID: target.UserID, memberID: target.MemberID}
				fromFile = false
				return key, nil
			}
		}
		if legacyErr != nil {
			lookupErr = legacyErr
			return nil, lookupErr
		}
		if !fromFile {
			return nil, jwt.ErrTokenInvalidClaims
		}
		return legacy.key, nil
	}, jwt.WithValidMethods([]string{jwt.SigningMethodEdDSA.Alg()}), jwt.WithExpirationRequired(), jwt.WithIssuedAt(), jwt.WithStrictDecoding())
	if lookupErr != nil {
		return dshGrantBinding{}, lookupErr
	}
	if err != nil || claims.IssuedAt == nil || claims.ExpiresAt == nil || !claims.ExpiresAt.After(claims.IssuedAt.Time) || claims.ExpiresAt.Sub(claims.IssuedAt.Time) > 5*time.Minute {
		return dshGrantBinding{}, nil
	}
	if fromFile && managed != nil {
		// A workspace that moved to managed trust cannot regain an old file
		// binding by changing its registered issuer or disabling the connection.
		owned, err := managed.ManagesWorkspace(ctx, binding.TenantID)
		if err != nil || owned {
			return dshGrantBinding{}, err
		}
	}
	return binding, nil
}

func dshPluginRoute(method, fullPath string) bool {
	switch method + " " + fullPath {
	case "GET /api/v1/knowledge-bases", "POST /api/v1/knowledge-search", "GET /api/v1/knowledge/search",
		"GET /api/v1/knowledge/:id", "GET /api/v1/chunks/:knowledge_id", "POST /api/v1/sessions",
		"POST /api/v1/knowledge-chat/:session_id", "POST /api/v1/agent-chat/:session_id",
		"POST /api/v1/knowledge-bases/:id/knowledge/file",
		"GET /api/v1/knowledge-bases/:id/knowledge",
		"POST /api/v1/knowledge-bases/:id/knowledge/manual",
		"POST /api/v1/knowledge-bases/:id/knowledge/url",
		"PUT /api/v1/knowledge/manual/:id",
		"PUT /api/v1/knowledge/:id",
		"POST /api/v1/knowledge/:id/reparse",
		"DELETE /api/v1/knowledge/:id",
		"PUT /api/v1/chunks/:knowledge_id/:id",
		"DELETE /api/v1/chunks/:knowledge_id/:id":
		return true
	}
	return false
}

func authenticateDSHGrant(c *gin.Context, trust *dshGrantTrust, trustErr error, signed string,
	tenants interfaces.TenantService, users interfaces.UserService, members interfaces.TenantMemberService, managed interfaces.DSHConnectionRepository,
) bool {
	if signed == "" || len(signed) > 16384 || len(c.Request.Header.Values("X-API-Key")) != 0 ||
		len(c.Request.Header.Values("X-Tenant-ID")) != 0 {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "Invalid DSH credentials"})
		return false
	}
	if !dshPluginRoute(c.Request.Method, c.FullPath()) {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "DSH credential cannot access this operation"})
		return false
	}
	ctx := c.Request.Context()
	binding, err := resolveDSHGrant(ctx, managed, trust, trustErr, signed)
	if err != nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "DSH issuer configuration unavailable"})
		return false
	}
	if binding.UserID == "" {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "Invalid DSH credential"})
		return false
	}
	if users == nil || members == nil || tenants == nil {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "Cannot verify DSH workspace membership"})
		return false
	}
	user, err := users.GetUserByID(ctx, binding.UserID)
	if err != nil || user == nil || !user.IsActive || user.ID != binding.UserID {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Active workspace member required"})
		return false
	}
	member, err := members.GetMembership(ctx, binding.UserID, binding.TenantID)
	if err != nil || member == nil || member.UserID != binding.UserID || member.TenantID != binding.TenantID ||
		(binding.memberID != 0 && member.ID != binding.memberID) || member.Status != types.TenantMemberStatusActive || !member.Role.IsValid() {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Active workspace member required"})
		return false
	}
	tenant, err := tenants.GetTenantByID(ctx, binding.TenantID)
	if err != nil || tenant == nil || tenant.ID != binding.TenantID {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Workspace unavailable"})
		return false
	}
	// The delegate speaks for the actual person only inside this membership.
	// Never copy a server-wide privilege from the user's account into this session.
	delegated := *user
	delegated.CanAccessAllTenants, delegated.IsSystemAdmin = false, false
	applyAuthSession(c, authSession{
		User: &delegated, Principal: types.Principal{Type: types.PrincipalDSHUser, ID: user.ID},
		TenantID: binding.TenantID, Tenant: tenant, Role: member.Role, AuthSource: types.AuthSourceDSHEnterprise,
	})
	return true
}
