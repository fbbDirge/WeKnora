package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	apprepo "github.com/Tencent/WeKnora/internal/application/repository"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type syncTestConnRepo struct {
	interfaces.DSHConnectionRepository
	state types.DSHConnectionState
}

func (r *syncTestConnRepo) State(_ context.Context, _ uint64) (*types.DSHConnectionState, error) {
	cp := r.state
	cp.Mappings = append([]types.DSHMemberMapping(nil), r.state.Mappings...)
	return &cp, nil
}

func (r *syncTestConnRepo) SaveMappings(_ context.Context, _ uint64, revision uint64, mappings []types.DSHMemberMapping) (*types.DSHConnectionState, error) {
	if revision != r.state.Revision {
		return nil, types.ErrDSHConnectionConflict
	}
	r.state.Revision++
	r.state.Mappings = append([]types.DSHMemberMapping(nil), mappings...)
	return r.State(context.Background(), 0)
}

type syncTestMemberSvc struct {
	interfaces.TenantMemberService
	rows map[string]*types.TenantMember
}

func (s *syncTestMemberSvc) ListByTenant(_ context.Context, _ uint64) ([]*types.TenantMember, error) {
	out := make([]*types.TenantMember, 0, len(s.rows))
	for _, m := range s.rows {
		out = append(out, m)
	}
	return out, nil
}

func (s *syncTestMemberSvc) GetMembership(_ context.Context, userID string, _ uint64) (*types.TenantMember, error) {
	return s.rows[userID], nil
}

func (s *syncTestMemberSvc) AddMember(_ context.Context, userID string, tenantID uint64, role types.TenantRole, _ *string) (*types.TenantMember, error) {
	m := &types.TenantMember{UserID: userID, TenantID: tenantID, Role: role, Status: types.TenantMemberStatusActive}
	s.rows[userID] = m
	return m, nil
}

type syncTestUserRepo struct {
	interfaces.UserRepository
	byID map[string]*types.User
}

func (r *syncTestUserRepo) CreateUser(_ context.Context, user *types.User) error {
	r.byID[user.ID] = user
	return nil
}

func (r *syncTestUserRepo) GetUserByID(_ context.Context, id string) (*types.User, error) {
	if u, ok := r.byID[id]; ok {
		return u, nil
	}
	return nil, apprepo.ErrUserNotFound
}

func (r *syncTestUserRepo) GetUsersByIDs(_ context.Context, ids []string) (map[string]*types.User, error) {
	out := make(map[string]*types.User, len(ids))
	for _, id := range ids {
		if u, ok := r.byID[id]; ok {
			out[id] = u
		}
	}
	return out, nil
}

func (r *syncTestUserRepo) GetUserByEmail(_ context.Context, email string) (*types.User, error) {
	for _, u := range r.byID {
		if strings.EqualFold(u.Email, email) {
			return u, nil
		}
	}
	return nil, apprepo.ErrUserNotFound
}

func (r *syncTestUserRepo) GetUserByUsername(_ context.Context, username string) (*types.User, error) {
	for _, u := range r.byID {
		if strings.EqualFold(u.Username, username) {
			return u, nil
		}
	}
	return nil, apprepo.ErrUserNotFound
}

type syncTestGroupRepo struct {
	interfaces.PermissionGroupRepository
	groups       []types.PermissionGroup
	syncedDepts  map[string][]string
	managedUsers []string
}

func (r *syncTestGroupRepo) List(_ context.Context, _ uint64) ([]types.PermissionGroup, error) {
	return r.groups, nil
}

func (r *syncTestGroupRepo) SyncDepartmentMembers(_ context.Context, _ uint64, depts map[string][]string, managed []string) (int, error) {
	r.syncedDepts = depts
	r.managedUsers = managed
	return len(depts), nil
}

func TestDSHEmployeeSyncPreviewAndApply(t *testing.T) {
	enabledTrue, enabledFalse := true, false
	mockDSH := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/enterprise/login":
			var req map[string]string
			require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
			if req["account"] == "staff" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"accessToken": "staff-token",
					"user":        map[string]any{"role": "employee"},
				})
				return
			}
			require.Equal(t, "jxcrm", req["enterpriseCode"])
			require.Equal(t, "DSH", req["appCode"])
			_ = json.NewEncoder(w).Encode(map[string]any{
				"accessToken": "admin-token",
				"user":        map[string]any{"role": "admin"},
			})
		case "/api/enterprise/employees":
			require.Equal(t, "Bearer admin-token", r.Header.Get("Authorization"))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"departments": []string{"产品部", "研发部", "设计部"},
				"employees": []DSHSyncEmployee{
					{ID: "1", UserID: 1, Account: "one@example.test", Name: "One", Role: "admin", Department: "产品部", Enabled: &enabledTrue},
					{ID: "2", UserID: 2, Account: "two@example.test", Name: "Two", Role: "employee", Department: "设计部", Enabled: &enabledTrue},
					{ID: "3", UserID: 3, Account: "global@example.test", Name: "GlobalUser", Role: "admin", Department: "产品部", Enabled: &enabledTrue},
					{ID: "4", UserID: 4, Account: "lin.wei", Name: "林伟", Role: "employee", Department: "设计部", Enabled: &enabledTrue},
					{ID: "5", UserID: 5, Account: "off@example.test", Name: "Off", Role: "employee", Department: "研发部", Enabled: &enabledFalse},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mockDSH.Close()

	connRepo := &syncTestConnRepo{
		state: types.DSHConnectionState{
			Revision: 2,
			Connection: &types.DSHConnection{
				DSHIssuer: types.DSHIssuer{
					Issuer:         mockDSH.URL,
					Audience:       "https://kb.example/api/v1",
					EnterpriseCode: "jxcrm",
					AppCode:        "DSH",
				},
				Enabled: true,
			},
			Mappings: []types.DSHMemberMapping{{Subject: "1", UserID: "u-one"}},
		},
	}
	userRepo := &syncTestUserRepo{
		byID: map[string]*types.User{
			"u-one":    {ID: "u-one", Username: "One", Email: "one@example.test", IsActive: true},
			"u-two":    {ID: "u-two", Username: "Two", Email: "two@example.test", IsActive: true},
			"u-global": {ID: "u-global", Username: "GlobalUser", Email: "global@example.test", IsActive: true},
		},
	}
	memberSvc := &syncTestMemberSvc{
		rows: map[string]*types.TenantMember{
			"u-one": {UserID: "u-one", TenantID: 5, Role: types.TenantRoleOwner, Status: types.TenantMemberStatusActive},
			"u-two": {UserID: "u-two", TenantID: 5, Role: types.TenantRoleContributor, Status: types.TenantMemberStatusActive},
		},
	}

	groupRepo := &syncTestGroupRepo{}
	h := NewDSHConnectionHandler(connRepo, memberSvc, userRepo, groupRepo)
	h.syncClient = mockDSH.Client()

	router := gin.New()
	router.Use(errorCapture())
	router.POST("/sync/preview", h.SyncPreview)
	router.POST("/sync/apply", h.SyncApply)

	call := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		ctx := types.WithCaller(req.Context(), types.Caller{TenantID: 5, UserID: "u-one", Role: types.TenantRoleOwner})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req.WithContext(ctx))
		return rec
	}

	// Non-admin DSH account is rejected
	rec := call("/sync/preview", `{"mode":"remote","account":"staff","password":"secret"}`)
	require.Equal(t, http.StatusForbidden, rec.Code)

	// Enterprise admin preview succeeds and classifies all 5 rows accurately
	rec = call("/sync/preview", `{"mode":"remote","account":"boss","password":"secret"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var previewResp struct {
		Success bool                 `json:"success"`
		Data    DSHSyncPreviewResult `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &previewResp))
	require.Equal(t, 5, previewResp.Data.Summary.Total)
	require.Equal(t, 1, previewResp.Data.Summary.AlreadyBound)
	require.Equal(t, 1, previewResp.Data.Summary.BindExistingMember)
	require.Equal(t, 1, previewResp.Data.Summary.AddExistingUser)
	require.Equal(t, 1, previewResp.Data.Summary.CreateAndBind)
	require.Equal(t, 1, previewResp.Data.Summary.Disabled)
	require.Equal(t, []string{"产品部", "研发部", "设计部"}, previewResp.Data.Departments)

	// Apply the 3 actionable items + already-bound item for department sync
	var applyItems []dshSyncApplyItem
	for _, it := range previewResp.Data.Items {
		if it.Status == "bind_existing_member" || it.Status == "add_existing_user" || it.Status == "create_and_bind" || it.Status == "already_bound" {
			applyItems = append(applyItems, dshSyncApplyItem{
				Subject:        it.Subject,
				Account:        it.Account,
				Name:           it.Name,
				EnterpriseRole: it.EnterpriseRole,
				Department:     it.Department,
				MatchedUserID:  it.MatchedUserID,
			})
		}
	}
	applyBody, err := json.Marshal(map[string]any{
		"revision":         previewResp.Data.Revision,
		"default_role":     "contributor",
		"map_admin_role":   true,
		"sync_departments": true,
		"departments":      previewResp.Data.Departments,
		"items":            applyItems,
	})
	require.NoError(t, err)
	rec = call("/sync/apply", string(applyBody))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var applyResp struct {
		Success bool               `json:"success"`
		Data    DSHSyncApplyResult `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &applyResp))
	require.Equal(t, 1, applyResp.Data.CreatedUsers)
	require.Equal(t, 2, applyResp.Data.AddedMembers)
	require.Equal(t, 3, applyResp.Data.BoundMappings)
	require.Equal(t, 3, applyResp.Data.SyncedDepartments)
	require.Contains(t, groupRepo.syncedDepts["产品部"], "u-one")
	require.Contains(t, groupRepo.syncedDepts["产品部"], "u-global")
	require.Contains(t, groupRepo.syncedDepts["设计部"], "u-two")
	require.Empty(t, groupRepo.syncedDepts["研发部"])
	require.Equal(t, uint64(3), applyResp.Data.State.Revision)
	require.Len(t, applyResp.Data.State.Mappings, 4)
	// Global user with enterprise role=admin was mapped to TenantRoleAdmin
	require.Equal(t, types.TenantRoleAdmin, memberSvc.rows["u-global"].Role)
	// Newly provisioned employee got deterministic enterprise email & contributor role
	var newUID string
	for _, m := range applyResp.Data.State.Mappings {
		if m.Subject == "4" {
			newUID = m.UserID
		}
	}
	require.NotEmpty(t, newUID)
	require.Equal(t, "lin.wei@jxcrm.dsh.local", userRepo.byID[newUID].Email)
	require.Equal(t, "林伟", userRepo.byID[newUID].Username)
	require.Equal(t, types.TenantRoleContributor, memberSvc.rows[newUID].Role)

	// Offline JSON mode preview also works cleanly
	rec = call("/sync/preview", `{"mode":"json","employees":[{"id":"6","userId":6,"account":"zhao@example.test","name":"赵敏","role":"employee"}]}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

func TestDSHExportRosterAndPushToDSH(t *testing.T) {
	var receivedSync map[string]any
	mockDSH := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/enterprise/login":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"accessToken": "admin-token",
				"user":        map[string]any{"role": "admin"},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/enterprise/employees/sync":
			require.Equal(t, "Bearer admin-token", r.Header.Get("Authorization"))
			require.NoError(t, json.NewDecoder(r.Body).Decode(&receivedSync))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"created":           1,
				"matched":           1,
				"syncedDepartments": 2,
				"synced": []map[string]any{
					{"weknoraUserId": "u-one", "dshSubject": "1", "dshUserId": 1, "account": "one@example.test", "name": "One", "role": "admin", "department": "产品部", "action": "matched"},
					{"weknoraUserId": "u-two", "dshSubject": "2", "dshUserId": 2, "account": "two@example.test", "name": "Two", "role": "employee", "department": "设计部", "action": "created", "initialPassword": "GeneratedPassword123"},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mockDSH.Close()

	connRepo := &syncTestConnRepo{
		state: types.DSHConnectionState{
			Revision: 5,
			Connection: &types.DSHConnection{
				DSHIssuer: types.DSHIssuer{
					Issuer:         mockDSH.URL,
					Audience:       "https://kb.example/api/v1",
					EnterpriseCode: "jxcrm",
					AppCode:        "DSH",
				},
				Enabled: true,
			},
			Mappings: []types.DSHMemberMapping{{Subject: "1", UserID: "u-one"}},
		},
	}
	userRepo := &syncTestUserRepo{
		byID: map[string]*types.User{
			"u-one": {ID: "u-one", Username: "One", Email: "one@example.test", IsActive: true},
			"u-two": {ID: "u-two", Username: "Two", Email: "two@example.test", IsActive: true},
		},
	}
	memberSvc := &syncTestMemberSvc{
		rows: map[string]*types.TenantMember{
			"u-one": {UserID: "u-one", TenantID: 5, Role: types.TenantRoleOwner, Status: types.TenantMemberStatusActive},
			"u-two": {UserID: "u-two", TenantID: 5, Role: types.TenantRoleContributor, Status: types.TenantMemberStatusActive},
		},
	}
	groupRepo := &syncTestGroupRepo{
		groups: []types.PermissionGroup{
			{ID: "g1", PermissionGroupInput: types.PermissionGroupInput{Name: "产品部", MemberIDs: []string{"u-one"}}},
			{ID: "g2", PermissionGroupInput: types.PermissionGroupInput{Name: "设计部", MemberIDs: []string{"u-two"}}},
		},
	}

	h := NewDSHConnectionHandler(connRepo, memberSvc, userRepo, groupRepo)
	h.syncClient = mockDSH.Client()

	router := gin.New()
	router.Use(errorCapture())
	router.GET("/export", h.ExportWorkspaceRoster)
	router.POST("/push", h.PushToDSH)

	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		ctx := types.WithCaller(req.Context(), types.Caller{TenantID: 5, UserID: "u-one", Role: types.TenantRoleOwner})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req.WithContext(ctx))
		return rec
	}

	// 1. Export roster includes active members, their primary departments, and existing DSH bindings.
	rec := call(http.MethodGet, "/export", "")
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var exportResp struct {
		Success bool            `json:"success"`
		Data    DSHExportRoster `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &exportResp))
	require.Equal(t, []string{"产品部", "设计部"}, exportResp.Data.Departments)
	require.Len(t, exportResp.Data.Members, 2)
	require.Equal(t, "设计部", exportResp.Data.Members[1].Department)
	require.Equal(t, "1", exportResp.Data.Members[0].DSHSubject)

	// 2. Push to DSH creates missing employee, syncs departments, and binds returned subject back to WeKnora.
	rec = call(http.MethodPost, "/push", `{"revision":5,"account":"boss","password":"secret","map_admin_role":true,"sync_departments":true,"user_ids":["u-one","u-two"]}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var pushResp struct {
		Success bool          `json:"success"`
		Data    DSHPushResult `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &pushResp))
	require.Equal(t, 1, pushResp.Data.CreatedInDSH)
	require.Equal(t, 1, pushResp.Data.MatchedInDSH)
	require.Equal(t, 1, pushResp.Data.BoundMappings)
	require.Equal(t, 2, pushResp.Data.SyncedDepartments)
	require.Equal(t, uint64(6), pushResp.Data.State.Revision)
	require.Len(t, pushResp.Data.State.Mappings, 2)
	require.NotNil(t, receivedSync)
}
