package handler

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"

	apprepo "github.com/Tencent/WeKnora/internal/application/repository"
	"github.com/Tencent/WeKnora/internal/application/service"
	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/types"
)

const (
	maxDSHSyncEmployees = 500
	maxDSHSyncBodyBytes = 2 * 1024 * 1024
)

// DSHSyncEmployee represents one employee record returned by dsh-market-admin
// or pasted from the DSH admin portal export.
type DSHSyncEmployee struct {
	ID         string `json:"id"`
	UserID     int    `json:"userId"`
	Account    string `json:"account"`
	Name       string `json:"name"`
	Role       string `json:"role"`
	Enabled    *bool  `json:"enabled"`
	Department string `json:"department,omitempty"`
}

func (e DSHSyncEmployee) subject() string {
	if s := strings.TrimSpace(e.ID); s != "" {
		return s
	}
	if e.UserID > 0 {
		return strconv.Itoa(e.UserID)
	}
	return ""
}

func (e DSHSyncEmployee) isEnabled() bool {
	if e.Enabled == nil {
		return true
	}
	return *e.Enabled
}

type dshSyncPreviewInput struct {
	Mode        string            `json:"mode"`
	Account     string            `json:"account"`
	Password    string            `json:"password"`
	Departments []string          `json:"departments"`
	Employees   []DSHSyncEmployee `json:"employees"`
}

type DSHSyncPreviewItem struct {
	Subject         string `json:"subject"`
	UserIDNum       int    `json:"user_id_num"`
	Account         string `json:"account"`
	Name            string `json:"name"`
	EnterpriseRole  string `json:"enterprise_role"`
	Department      string `json:"department,omitempty"`
	Enabled         bool   `json:"enabled"`
	Status          string `json:"status"` // already_bound | bind_existing_member | add_existing_user | create_and_bind | disabled | inactive_user
	TargetEmail     string `json:"target_email"`
	MatchedUserID   string `json:"matched_user_id,omitempty"`
	MatchedUsername string `json:"matched_username,omitempty"`
	MatchedEmail    string `json:"matched_email,omitempty"`
}

type DSHSyncPreviewSummary struct {
	Total              int `json:"total"`
	AlreadyBound       int `json:"already_bound"`
	BindExistingMember int `json:"bind_existing_member"`
	AddExistingUser    int `json:"add_existing_user"`
	CreateAndBind      int `json:"create_and_bind"`
	Disabled           int `json:"disabled"`
}

type DSHSyncPreviewResult struct {
	Revision       uint64                `json:"revision"`
	EnterpriseCode string                `json:"enterprise_code"`
	AppCode        string                `json:"app_code"`
	Departments    []string              `json:"departments"`
	Items          []DSHSyncPreviewItem  `json:"items"`
	Summary        DSHSyncPreviewSummary `json:"summary"`
}

type dshSyncApplyItem struct {
	Subject        string `json:"subject"`
	Account        string `json:"account"`
	Name           string `json:"name"`
	EnterpriseRole string `json:"enterprise_role"`
	Department     string `json:"department,omitempty"`
	MatchedUserID  string `json:"matched_user_id"`
}

type dshSyncApplyInput struct {
	Revision        *uint64            `json:"revision"`
	DefaultRole     string             `json:"default_role"`
	MapAdminRole    bool               `json:"map_admin_role"`
	SyncDepartments bool               `json:"sync_departments"`
	Departments     []string           `json:"departments"`
	Items           []dshSyncApplyItem `json:"items"`
}

type DSHSyncApplyResult struct {
	State             *types.DSHConnectionState `json:"state"`
	CreatedUsers      int                       `json:"created_users"`
	AddedMembers      int                       `json:"added_members"`
	BoundMappings     int                       `json:"bound_mappings"`
	SyncedDepartments int                       `json:"synced_departments"`
	Skipped           int                       `json:"skipped"`
}

func (h *DSHConnectionHandler) httpClientForSync() *http.Client {
	if h.syncClient != nil {
		return h.syncClient
	}
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	for _, envName := range []string{"WEKNORA_DSH_CA_FILE", "NODE_EXTRA_CA_CERTS"} {
		if caPath := strings.TrimSpace(os.Getenv(envName)); caPath != "" {
			if pemBytes, readErr := os.ReadFile(caPath); readErr == nil {
				pool.AppendCertsFromPEM(pemBytes)
			}
		}
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{
		MinVersion: tls.VersionTLS12,
		RootCAs:    pool,
	}
	return &http.Client{
		Timeout:   15 * time.Second,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (h *DSHConnectionHandler) loginRemoteDSHAdmin(
	ctx context.Context,
	conn *types.DSHConnection,
	account, password string,
) (string, error) {
	client := h.httpClientForSync()
	base := strings.TrimRight(conn.Issuer, "/")

	loginPayload, err := json.Marshal(map[string]string{
		"enterpriseCode": conn.EnterpriseCode,
		"appCode":        conn.AppCode,
		"account":        account,
		"password":       password,
	})
	if err != nil {
		return "", err
	}
	loginReq, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/enterprise/login", bytes.NewReader(loginPayload))
	if err != nil {
		return "", apperrors.NewValidationError("invalid DSH issuer URL")
	}
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("Accept", "application/json")

	loginResp, err := client.Do(loginReq)
	if err != nil {
		return "", apperrors.NewBadRequestError("无法连接 DSH 企业身份服务（请确认网络连通与 CA 证书配置，或改用 JSON 导入导出方式）")
	}
	defer loginResp.Body.Close()
	loginBytes, _ := io.ReadAll(io.LimitReader(loginResp.Body, maxDSHSyncBodyBytes))
	if loginResp.StatusCode != http.StatusOK {
		var errBody struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(loginBytes, &errBody)
		if errBody.Error != "" {
			return "", apperrors.NewBadRequestError("DSH 企业登录失败：" + errBody.Error)
		}
		return "", apperrors.NewBadRequestError(fmt.Sprintf("DSH 企业登录失败（HTTP %d）", loginResp.StatusCode))
	}

	var loginData struct {
		AccessToken string `json:"accessToken"`
		User        struct {
			Role string `json:"role"`
		} `json:"user"`
	}
	if err := json.Unmarshal(loginBytes, &loginData); err != nil || strings.TrimSpace(loginData.AccessToken) == "" {
		return "", apperrors.NewBadRequestError("DSH 企业登录响应格式无效")
	}
	if loginData.User.Role != "admin" {
		return "", apperrors.NewForbiddenError("请使用该企业的「企业管理员」账号执行同步（普通员工无权读写全员名册）")
	}
	return loginData.AccessToken, nil
}

func (h *DSHConnectionHandler) fetchRemoteDSHEmployees(
	ctx context.Context,
	conn *types.DSHConnection,
	account, password string,
) ([]DSHSyncEmployee, []string, error) {
	accessToken, err := h.loginRemoteDSHAdmin(ctx, conn, account, password)
	if err != nil {
		return nil, nil, err
	}
	client := h.httpClientForSync()
	base := strings.TrimRight(conn.Issuer, "/")

	// Pull the enterprise employee roster using the short-lived admin session token.
	listReq, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/enterprise/employees", nil)
	if err != nil {
		return nil, nil, apperrors.NewValidationError("invalid DSH issuer URL")
	}
	listReq.Header.Set("Authorization", "Bearer "+accessToken)
	listReq.Header.Set("Accept", "application/json")

	listResp, err := client.Do(listReq)
	if err != nil {
		return nil, nil, apperrors.NewBadRequestError("拉取 DSH 企业员工名单失败，请检查网络连接")
	}
	defer listResp.Body.Close()
	listBytes, _ := io.ReadAll(io.LimitReader(listResp.Body, maxDSHSyncBodyBytes))
	if listResp.StatusCode != http.StatusOK {
		var errBody struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(listBytes, &errBody)
		if errBody.Error != "" {
			return nil, nil, apperrors.NewBadRequestError("拉取员工名单失败：" + errBody.Error)
		}
		return nil, nil, apperrors.NewBadRequestError(fmt.Sprintf("拉取员工名单失败（HTTP %d）", listResp.StatusCode))
	}

	var listData struct {
		Departments []string          `json:"departments"`
		Employees   []DSHSyncEmployee `json:"employees"`
	}
	if err := json.Unmarshal(listBytes, &listData); err != nil {
		return nil, nil, apperrors.NewBadRequestError("DSH 员工名单响应格式无效")
	}
	return listData.Employees, listData.Departments, nil
}

func isLookupNotFound(err error) bool {
	return errors.Is(err, apprepo.ErrUserNotFound) || errors.Is(err, gorm.ErrRecordNotFound)
}

func looksLikeEmail(raw string) bool {
	s := strings.TrimSpace(raw)
	if len(s) < 5 || len(s) > 254 || strings.ContainsAny(s, " \t\r\n") {
		return false
	}
	parts := strings.Split(s, "@")
	return len(parts) == 2 && parts[0] != "" && strings.Contains(parts[1], ".") && !strings.HasPrefix(parts[1], ".") && !strings.HasSuffix(parts[1], ".")
}

func sanitizeSlug(raw string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), ".-_")
	if out == "" {
		sum := sha256.Sum256([]byte(raw))
		return "u" + hex.EncodeToString(sum[:6])
	}
	if len(out) > 48 {
		out = out[:48]
	}
	return out
}

func deriveDSHSyncEmail(account, enterpriseCode, subject string) string {
	trimmed := strings.TrimSpace(account)
	if looksLikeEmail(trimmed) {
		return strings.ToLower(trimmed)
	}
	local := sanitizeSlug(trimmed)
	if local == "" {
		local = "emp-" + sanitizeSlug(subject)
	}
	domain := sanitizeSlug(enterpriseCode)
	if domain == "" {
		domain = "enterprise"
	}
	return fmt.Sprintf("%s@%s.dsh.local", local, domain)
}

func normalizeSyncEmployees(raw []DSHSyncEmployee) ([]DSHSyncEmployee, error) {
	if len(raw) > maxDSHSyncEmployees {
		return nil, apperrors.NewValidationError(fmt.Sprintf("单次最多同步 %d 名员工", maxDSHSyncEmployees))
	}
	seen := make(map[string]bool, len(raw))
	out := make([]DSHSyncEmployee, 0, len(raw))
	for _, item := range raw {
		sub := item.subject()
		acct := strings.TrimSpace(item.Account)
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = acct
		}
		if !types.ValidDSHIdentifier(sub, 256) || !types.ValidDSHIdentifier(acct, 320) || !types.ValidDSHIdentifier(name, 128) {
			return nil, apperrors.NewValidationError("员工同步数据包含无效的 ID、账号或姓名")
		}
		if seen[sub] {
			continue
		}
		seen[sub] = true
		role := item.Role
		if role != "admin" {
			role = "employee"
		}
		enabled := item.isEnabled()
		dept := strings.TrimSpace(item.Department)
		if len([]rune(dept)) > 128 {
			dept = string([]rune(dept)[:128])
		}
		out = append(out, DSHSyncEmployee{
			ID:         sub,
			UserID:     item.UserID,
			Account:    acct,
			Name:       name,
			Role:       role,
			Enabled:    &enabled,
			Department: dept,
		})
	}
	return out, nil
}

// SyncPreview fetches (or parses) the DSH enterprise employee roster and matches
// every employee against existing workspace members and WeKnora users without mutating DB state.
func (h *DSHConnectionHandler) SyncPreview(c *gin.Context) {
	if h.users == nil || h.members == nil || h.connections == nil {
		c.Error(apperrors.NewInternalServerError("DSH employee sync is unavailable"))
		return
	}
	var input dshSyncPreviewInput
	if err := c.ShouldBindJSON(&input); err != nil {
		c.Error(apperrors.NewValidationError("请求参数格式无效"))
		return
	}
	ctx := c.Request.Context()
	tenantID := types.CallerFromContext(ctx).TenantID
	state, err := h.connections.State(ctx, tenantID)
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	if state.Connection == nil {
		c.Error(apperrors.NewBadRequestError("请先配置企业身份来源后再同步员工"))
		return
	}

	mode := strings.TrimSpace(input.Mode)
	if mode == "" {
		mode = "remote"
	}
	var rawEmployees []DSHSyncEmployee
	var rawDepartments []string
	switch mode {
	case "remote":
		account := strings.TrimSpace(input.Account)
		if account == "" || input.Password == "" {
			c.Error(apperrors.NewValidationError("请输入该企业的管理员账号和密码"))
			return
		}
		rawEmployees, rawDepartments, err = h.fetchRemoteDSHEmployees(ctx, state.Connection, account, input.Password)
		if err != nil {
			c.Error(err)
			return
		}
	case "json":
		if len(input.Employees) == 0 {
			c.Error(apperrors.NewValidationError("请提供至少一名企业员工的同步数据"))
			return
		}
		rawEmployees = input.Employees
		rawDepartments = input.Departments
	default:
		c.Error(apperrors.NewValidationError("不支持的同步模式"))
		return
	}

	employees, err := normalizeSyncEmployees(rawEmployees)
	if err != nil {
		c.Error(err)
		return
	}

	// Load current active workspace members and their User profiles in one batch.
	memberRows, err := h.members.ListByTenant(ctx, tenantID)
	if err != nil {
		c.Error(apperrors.NewInternalServerError("无法读取当前空间成员列表"))
		return
	}
	activeUserIDs := make([]string, 0, len(memberRows))
	for _, m := range memberRows {
		if m.Status == types.TenantMemberStatusActive {
			activeUserIDs = append(activeUserIDs, m.UserID)
		}
	}
	memberUsers, err := h.users.GetUsersByIDs(ctx, activeUserIDs)
	if err != nil {
		c.Error(apperrors.NewInternalServerError("无法读取成员用户信息"))
		return
	}

	boundBySubject := make(map[string]string, len(state.Mappings))
	boundByUserID := make(map[string]string, len(state.Mappings))
	for _, m := range state.Mappings {
		boundBySubject[m.Subject] = m.UserID
		boundByUserID[m.UserID] = m.Subject
	}

	// Build exact match indices for unbound active workspace members.
	byEmail := make(map[string]*types.User, len(memberUsers))
	byUsername := make(map[string]*types.User, len(memberUsers))
	ambiguousUsername := make(map[string]bool)
	for _, u := range memberUsers {
		if u == nil || !u.IsActive || boundByUserID[u.ID] != "" {
			continue
		}
		if em := strings.ToLower(strings.TrimSpace(u.Email)); em != "" {
			byEmail[em] = u
		}
		if un := strings.ToLower(strings.TrimSpace(u.Username)); un != "" {
			if _, exists := byUsername[un]; exists {
				ambiguousUsername[un] = true
			} else {
				byUsername[un] = u
			}
		}
	}

	claimedMembers := make(map[string]bool)
	items := make([]DSHSyncPreviewItem, 0, len(employees))
	summary := DSHSyncPreviewSummary{Total: len(employees)}

	for _, emp := range employees {
		sub := emp.subject()
		targetEmail := deriveDSHSyncEmail(emp.Account, state.Connection.EnterpriseCode, sub)
		item := DSHSyncPreviewItem{
			Subject:        sub,
			UserIDNum:      emp.UserID,
			Account:        emp.Account,
			Name:           emp.Name,
			EnterpriseRole: emp.Role,
			Department:     emp.Department,
			Enabled:        emp.isEnabled(),
			TargetEmail:    targetEmail,
		}

		if existingUID, bound := boundBySubject[sub]; bound {
			item.Status = "already_bound"
			item.MatchedUserID = existingUID
			if u := memberUsers[existingUID]; u != nil {
				item.MatchedUsername = u.Username
				item.MatchedEmail = u.Email
			}
			summary.AlreadyBound++
			items = append(items, item)
			continue
		}

		if !emp.isEnabled() {
			item.Status = "disabled"
			summary.Disabled++
			items = append(items, item)
			continue
		}

		// Try matching an unbound active member in this workspace.
		var matched *types.User
		if u := byEmail[strings.ToLower(emp.Account)]; u != nil && !claimedMembers[u.ID] {
			matched = u
		} else if u := byEmail[targetEmail]; u != nil && !claimedMembers[u.ID] {
			matched = u
		} else if key := strings.ToLower(emp.Account); !ambiguousUsername[key] && byUsername[key] != nil && !claimedMembers[byUsername[key].ID] {
			matched = byUsername[key]
		} else if key := strings.ToLower(emp.Name); !ambiguousUsername[key] && byUsername[key] != nil && !claimedMembers[byUsername[key].ID] {
			matched = byUsername[key]
		}

		if matched != nil {
			claimedMembers[matched.ID] = true
			item.Status = "bind_existing_member"
			item.MatchedUserID = matched.ID
			item.MatchedUsername = matched.Username
			item.MatchedEmail = matched.Email
			summary.BindExistingMember++
			items = append(items, item)
			continue
		}

		// Not in this workspace yet — check if a global WeKnora user exists by email.
		existingUser, lookupErr := h.users.GetUserByEmail(ctx, targetEmail)
		if lookupErr != nil && !isLookupNotFound(lookupErr) {
			c.Error(apperrors.NewInternalServerError("查询已有用户失败"))
			return
		}
		if existingUser != nil {
			if !existingUser.IsActive {
				item.Status = "inactive_user"
				item.MatchedUserID = existingUser.ID
				item.MatchedUsername = existingUser.Username
				item.MatchedEmail = existingUser.Email
				summary.Disabled++
			} else if boundByUserID[existingUser.ID] != "" || claimedMembers[existingUser.ID] {
				item.Status = "disabled"
				summary.Disabled++
			} else {
				claimedMembers[existingUser.ID] = true
				item.Status = "add_existing_user"
				item.MatchedUserID = existingUser.ID
				item.MatchedUsername = existingUser.Username
				item.MatchedEmail = existingUser.Email
				summary.AddExistingUser++
			}
			items = append(items, item)
			continue
		}

		item.Status = "create_and_bind"
		summary.CreateAndBind++
		items = append(items, item)
	}

	deptSet := make(map[string]bool)
	for _, rawDept := range rawDepartments {
		if d := strings.TrimSpace(rawDept); d != "" && len([]rune(d)) <= 128 {
			deptSet[d] = true
		}
	}
	for _, emp := range employees {
		if emp.Department != "" {
			deptSet[emp.Department] = true
		}
	}
	departments := make([]string, 0, len(deptSet))
	for d := range deptSet {
		departments = append(departments, d)
	}
	sort.Strings(departments)

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": DSHSyncPreviewResult{
			Revision:       state.Revision,
			EnterpriseCode: state.Connection.EnterpriseCode,
			AppCode:        state.Connection.AppCode,
			Departments:    departments,
			Items:          items,
			Summary:        summary,
		},
	})
}

func pickUniqueDSHUsername(ctx context.Context, userRepo interface {
	GetUserByUsername(context.Context, string) (*types.User, error)
}, name, account, subject string) (string, error) {
	base := strings.TrimSpace(name)
	if base == "" {
		base = strings.TrimSpace(account)
	}
	if len([]rune(base)) > 80 {
		base = string([]rune(base)[:80])
	}
	candidates := []string{base}
	if acct := strings.TrimSpace(account); acct != "" && acct != base {
		candidates = append(candidates, fmt.Sprintf("%s (%s)", base, acct))
	}
	candidates = append(candidates, fmt.Sprintf("%s-%s", base, subject))
	for i := 2; i <= 20; i++ {
		candidates = append(candidates, fmt.Sprintf("%s-%s-%d", base, subject, i))
	}
	for _, cand := range candidates {
		if len(cand) > 100 {
			cand = cand[:100]
		}
		u, err := userRepo.GetUserByUsername(ctx, cand)
		if isLookupNotFound(err) || (err == nil && u == nil) {
			return cand, nil
		}
		if err != nil {
			return "", err
		}
	}
	return fmt.Sprintf("dsh-%s-%s", sanitizeSlug(subject), uuid.NewString()[:8]), nil
}

func randomDSHPasswordHash() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	secret := base64.RawURLEncoding.EncodeToString(raw)
	hash, err := bcrypt.GenerateFromPassword([]byte(secret), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}

// SyncApply executes the confirmed sync items: creates missing WeKnora accounts,
// joins them to the active workspace, and persists all subject-to-user mappings atomically.
func (h *DSHConnectionHandler) SyncApply(c *gin.Context) {
	if h.users == nil || h.members == nil || h.connections == nil {
		c.Error(apperrors.NewInternalServerError("DSH employee sync is unavailable"))
		return
	}
	var input dshSyncApplyInput
	if err := c.ShouldBindJSON(&input); err != nil || input.Revision == nil {
		c.Error(apperrors.NewValidationError("请求参数缺少 revision 或 items"))
		return
	}
	if len(input.Items) == 0 && (!input.SyncDepartments || len(input.Departments) == 0) {
		c.Error(apperrors.NewValidationError(fmt.Sprintf("请选择 1 至 %d 名员工进行同步", maxDSHSyncEmployees)))
		return
	}
	if len(input.Items) > maxDSHSyncEmployees {
		c.Error(apperrors.NewValidationError(fmt.Sprintf("单次最多同步 %d 名员工", maxDSHSyncEmployees)))
		return
	}

	defaultRole := types.TenantRole(strings.TrimSpace(input.DefaultRole))
	if defaultRole == "" {
		defaultRole = types.TenantRoleContributor
	}
	if defaultRole != types.TenantRoleViewer && defaultRole != types.TenantRoleContributor && defaultRole != types.TenantRoleAdmin {
		c.Error(apperrors.NewValidationError("默认空间角色仅支持 viewer、contributor 或 admin"))
		return
	}

	ctx := c.Request.Context()
	caller := types.CallerFromContext(ctx)
	tenantID := caller.TenantID
	actorID := caller.UserID

	state, err := h.connections.State(ctx, tenantID)
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	if state.Connection == nil {
		c.Error(apperrors.NewBadRequestError("请先配置企业身份来源后再同步员工"))
		return
	}
	if state.Revision != *input.Revision {
		recordDSHConnectionError(c, types.ErrDSHConnectionConflict)
		return
	}

	bySubject := make(map[string]string, len(state.Mappings)+len(input.Items))
	byUserID := make(map[string]string, len(state.Mappings)+len(input.Items))
	for _, m := range state.Mappings {
		bySubject[m.Subject] = m.UserID
		byUserID[m.UserID] = m.Subject
	}

	var createdUsers, addedMembers, boundMappings, skipped int
	deptMembers := make(map[string][]string)
	managedUserIDs := make([]string, 0, len(input.Items))
	if input.SyncDepartments {
		for _, rawDept := range input.Departments {
			if d := strings.TrimSpace(rawDept); d != "" && len([]rune(d)) <= 128 {
				if _, ok := deptMembers[d]; !ok {
					deptMembers[d] = []string{}
				}
			}
		}
	}
	recordDept := func(userID, department string) {
		if !input.SyncDepartments || userID == "" {
			return
		}
		managedUserIDs = append(managedUserIDs, userID)
		if d := strings.TrimSpace(department); d != "" && len([]rune(d)) <= 128 {
			deptMembers[d] = append(deptMembers[d], userID)
		}
	}

	for _, item := range input.Items {
		sub := strings.TrimSpace(item.Subject)
		acct := strings.TrimSpace(item.Account)
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = acct
		}
		if !types.ValidDSHIdentifier(sub, 256) || !types.ValidDSHIdentifier(acct, 320) || !types.ValidDSHIdentifier(name, 128) {
			c.Error(apperrors.NewValidationError("同步项包含无效的员工 ID、账号或姓名"))
			return
		}
		if existingUID := bySubject[sub]; existingUID != "" {
			recordDept(existingUID, item.Department)
			skipped++
			continue
		}

		role := defaultRole
		if input.MapAdminRole && item.EnterpriseRole == "admin" {
			role = types.TenantRoleAdmin
		}

		var targetUser *types.User
		if uid := strings.TrimSpace(item.MatchedUserID); uid != "" {
			u, getErr := h.users.GetUserByID(ctx, uid)
			if getErr != nil {
				if isLookupNotFound(getErr) {
					c.Error(apperrors.NewValidationError("目标用户不存在，请重新拉取预览"))
					return
				}
				c.Error(apperrors.NewInternalServerError("读取目标用户失败"))
				return
			}
			if !u.IsActive {
				skipped++
				continue
			}
			targetUser = u
		} else {
			targetEmail := deriveDSHSyncEmail(acct, state.Connection.EnterpriseCode, sub)
			u, getErr := h.users.GetUserByEmail(ctx, targetEmail)
			if getErr != nil && !isLookupNotFound(getErr) {
				c.Error(apperrors.NewInternalServerError("查询用户失败"))
				return
			}
			if u != nil {
				if !u.IsActive {
					skipped++
					continue
				}
				targetUser = u
			} else {
				username, nameErr := pickUniqueDSHUsername(ctx, h.users, name, acct, sub)
				if nameErr != nil {
					c.Error(apperrors.NewInternalServerError("分配用户名失败"))
					return
				}
				passHash, hashErr := randomDSHPasswordHash()
				if hashErr != nil {
					c.Error(apperrors.NewInternalServerError("生成账号凭据失败"))
					return
				}
				now := time.Now()
				oidcOnly := true
				newUser := &types.User{
					ID:           uuid.NewString(),
					Username:     username,
					Email:        targetEmail,
					PasswordHash: passHash,
					TenantID:     tenantID,
					IsActive:     true,
					Preferences:  types.UserPreferences{OidcOnlyLogin: &oidcOnly},
					CreatedAt:    now,
					UpdatedAt:    now,
				}
				if createErr := h.users.CreateUser(ctx, newUser); createErr != nil {
					c.Error(apperrors.NewInternalServerError("创建同步用户失败：" + createErr.Error()))
					return
				}
				createdUsers++
				targetUser = newUser
			}
		}

		if existingSub := byUserID[targetUser.ID]; existingSub != "" {
			if existingSub == sub {
				skipped++
				continue
			}
			c.Error(apperrors.NewConflictError(fmt.Sprintf("成员 %s 已绑定到员工 ID「%s」", targetUser.Username, existingSub)))
			return
		}

		// Ensure the resolved user is an active member of this workspace.
		membership, memErr := h.members.GetMembership(ctx, targetUser.ID, tenantID)
		if memErr != nil {
			c.Error(apperrors.NewInternalServerError("检查空间成员失败"))
			return
		}
		if membership == nil {
			if _, addErr := h.members.AddMember(ctx, targetUser.ID, tenantID, role, &actorID); addErr != nil && !errors.Is(addErr, service.ErrMembershipAlreadyExists) {
				c.Error(apperrors.NewInternalServerError("加入空间成员失败：" + addErr.Error()))
				return
			}
			addedMembers++
		}

		bySubject[sub] = targetUser.ID
		byUserID[targetUser.ID] = sub
		boundMappings++
		recordDept(targetUser.ID, item.Department)
	}

	updatedState := state
	if boundMappings > 0 {
		nextMappings := make([]types.DSHMemberMapping, 0, len(bySubject))
		for sub, uid := range bySubject {
			nextMappings = append(nextMappings, types.DSHMemberMapping{Subject: sub, UserID: uid})
		}
		sort.Slice(nextMappings, func(i, j int) bool { return nextMappings[i].Subject < nextMappings[j].Subject })

		updatedState, err = h.connections.SaveMappings(ctx, tenantID, *input.Revision, nextMappings)
		if err != nil {
			recordDSHConnectionError(c, err)
			return
		}
	}

	syncedDepartments := 0
	if input.SyncDepartments && h.groups != nil && len(deptMembers) > 0 {
		syncedDepartments, err = h.groups.SyncDepartmentMembers(ctx, tenantID, deptMembers, managedUserIDs)
		if err != nil {
			c.Error(apperrors.NewInternalServerError("同步 DSH 部门到权限组失败：" + err.Error()))
			return
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": DSHSyncApplyResult{
			State:             updatedState,
			CreatedUsers:      createdUsers,
			AddedMembers:      addedMembers,
			BoundMappings:     boundMappings,
			SyncedDepartments: syncedDepartments,
			Skipped:           skipped,
		},
	})
}

type DSHExportMember struct {
	UserID      string   `json:"user_id"`
	Account     string   `json:"account"`
	Name        string   `json:"name"`
	Email       string   `json:"email"`
	Role        string   `json:"role"`
	Department  string   `json:"department"`
	Departments []string `json:"departments"`
	DSHSubject  string   `json:"dsh_subject,omitempty"`
}

type DSHExportRoster struct {
	Revision       uint64            `json:"revision"`
	EnterpriseCode string            `json:"enterprise_code"`
	AppCode        string            `json:"app_code"`
	Departments    []string          `json:"departments"`
	Members        []DSHExportMember `json:"members"`
}

type dshPushInput struct {
	Revision        *uint64  `json:"revision"`
	Account         string   `json:"account"`
	Password        string   `json:"password"`
	DefaultPassword string   `json:"default_password"`
	MapAdminRole    bool     `json:"map_admin_role"`
	SyncDepartments bool     `json:"sync_departments"`
	UserIDs         []string `json:"user_ids"`
}

type DSHPushItem struct {
	WeKnoraUserID   string `json:"weknora_user_id"`
	DSHSubject      string `json:"dsh_subject"`
	DSHUserID       int    `json:"dsh_user_id"`
	Account         string `json:"account"`
	Name            string `json:"name"`
	Role            string `json:"role"`
	Department      string `json:"department,omitempty"`
	Action          string `json:"action"` // created | matched
	InitialPassword string `json:"initial_password,omitempty"`
}

type DSHPushResult struct {
	State             *types.DSHConnectionState `json:"state"`
	CreatedInDSH      int                       `json:"created_in_dsh"`
	MatchedInDSH      int                       `json:"matched_in_dsh"`
	BoundMappings     int                       `json:"bound_mappings"`
	SyncedDepartments int                       `json:"synced_departments"`
	Items             []DSHPushItem             `json:"items"`
}

func (h *DSHConnectionHandler) buildWorkspaceExportRoster(
	ctx context.Context,
	tenantID uint64,
	state *types.DSHConnectionState,
) (*DSHExportRoster, error) {
	memberRows, err := h.members.ListByTenant(ctx, tenantID)
	if err != nil {
		return nil, apperrors.NewInternalServerError("无法读取当前空间成员列表")
	}
	activeMembers := make([]*types.TenantMember, 0, len(memberRows))
	activeUserIDs := make([]string, 0, len(memberRows))
	for _, m := range memberRows {
		if m != nil && m.Status == types.TenantMemberStatusActive {
			activeMembers = append(activeMembers, m)
			activeUserIDs = append(activeUserIDs, m.UserID)
		}
	}
	userMap, err := h.users.GetUsersByIDs(ctx, activeUserIDs)
	if err != nil {
		return nil, apperrors.NewInternalServerError("无法读取成员用户信息")
	}

	subjectByUser := make(map[string]string, len(state.Mappings))
	for _, m := range state.Mappings {
		subjectByUser[m.UserID] = m.Subject
	}

	deptsByUser := make(map[string][]string)
	deptNames := make([]string, 0)
	if h.groups != nil {
		groups, gErr := h.groups.List(ctx, tenantID)
		if gErr != nil {
			return nil, apperrors.NewInternalServerError("无法读取当前空间部门列表")
		}
		for _, g := range groups {
			deptNames = append(deptNames, g.Name)
			for _, uid := range g.MemberIDs {
				deptsByUser[uid] = append(deptsByUser[uid], g.Name)
			}
		}
	}
	sort.Strings(deptNames)

	members := make([]DSHExportMember, 0, len(activeMembers))
	for _, m := range activeMembers {
		u := userMap[m.UserID]
		if u == nil || !u.IsActive {
			continue
		}
		account := strings.TrimSpace(u.Email)
		if account == "" {
			account = strings.TrimSpace(u.Username)
		}
		if account == "" {
			continue
		}
		name := strings.TrimSpace(u.Username)
		if name == "" {
			name = account
		}
		userDepts := deptsByUser[u.ID]
		sort.Strings(userDepts)
		primaryDept := ""
		if len(userDepts) > 0 {
			primaryDept = userDepts[0]
		}
		members = append(members, DSHExportMember{
			UserID:      u.ID,
			Account:     account,
			Name:        name,
			Email:       strings.TrimSpace(u.Email),
			Role:        string(m.Role),
			Department:  primaryDept,
			Departments: userDepts,
			DSHSubject:  subjectByUser[u.ID],
		})
	}
	sort.Slice(members, func(i, j int) bool { return members[i].Account < members[j].Account })

	enterpriseCode, appCode := "", ""
	if state.Connection != nil {
		enterpriseCode = state.Connection.EnterpriseCode
		appCode = state.Connection.AppCode
	}
	return &DSHExportRoster{
		Revision:       state.Revision,
		EnterpriseCode: enterpriseCode,
		AppCode:        appCode,
		Departments:    deptNames,
		Members:        members,
	}, nil
}

// ExportWorkspaceRoster returns the active workspace members, their departments,
// and existing DSH bindings for pushing or exporting to dsh-market-admin.
func (h *DSHConnectionHandler) ExportWorkspaceRoster(c *gin.Context) {
	if h.users == nil || h.members == nil || h.connections == nil {
		c.Error(apperrors.NewInternalServerError("DSH employee sync is unavailable"))
		return
	}
	ctx := c.Request.Context()
	tenantID := types.CallerFromContext(ctx).TenantID
	state, err := h.connections.State(ctx, tenantID)
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	roster, err := h.buildWorkspaceExportRoster(ctx, tenantID, state)
	if err != nil {
		c.Error(err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": roster})
}

// PushToDSH pushes selected WeKnora members and departments to the configured
// dsh-market-admin enterprise and binds the returned DSH employee subjects back
// into this workspace atomically.
func (h *DSHConnectionHandler) PushToDSH(c *gin.Context) {
	if h.users == nil || h.members == nil || h.connections == nil {
		c.Error(apperrors.NewInternalServerError("DSH employee sync is unavailable"))
		return
	}
	var input dshPushInput
	if err := c.ShouldBindJSON(&input); err != nil || input.Revision == nil {
		c.Error(apperrors.NewValidationError("请求参数缺少 revision"))
		return
	}
	account := strings.TrimSpace(input.Account)
	if account == "" || input.Password == "" {
		c.Error(apperrors.NewValidationError("请输入该企业的管理员账号和密码"))
		return
	}
	if input.DefaultPassword != "" && (len(input.DefaultPassword) < 8 || len(input.DefaultPassword) > 4096) {
		c.Error(apperrors.NewValidationError("统一初始密码需为 8 到 4096 个字符（或留空自动生成）"))
		return
	}

	ctx := c.Request.Context()
	tenantID := types.CallerFromContext(ctx).TenantID
	state, err := h.connections.State(ctx, tenantID)
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	if state.Connection == nil {
		c.Error(apperrors.NewBadRequestError("请先配置企业身份来源后再同步到 DSH"))
		return
	}
	if state.Revision != *input.Revision {
		recordDSHConnectionError(c, types.ErrDSHConnectionConflict)
		return
	}

	roster, err := h.buildWorkspaceExportRoster(ctx, tenantID, state)
	if err != nil {
		c.Error(err)
		return
	}

	selectedSet := make(map[string]bool, len(input.UserIDs))
	for _, uid := range input.UserIDs {
		if uid = strings.TrimSpace(uid); uid != "" {
			selectedSet[uid] = true
		}
	}
	type remotePushMember struct {
		UserID     string `json:"userId"`
		Account    string `json:"account"`
		Name       string `json:"name"`
		Role       string `json:"role"`
		Department string `json:"department"`
		DSHSubject string `json:"dshSubject,omitempty"`
	}
	pushMembers := make([]remotePushMember, 0, len(roster.Members))
	for _, m := range roster.Members {
		if len(selectedSet) > 0 && !selectedSet[m.UserID] {
			continue
		}
		dshRole := "employee"
		if input.MapAdminRole && (m.Role == string(types.TenantRoleOwner) || m.Role == string(types.TenantRoleAdmin)) {
			dshRole = "admin"
		}
		pushMembers = append(pushMembers, remotePushMember{
			UserID:     m.UserID,
			Account:    m.Account,
			Name:       m.Name,
			Role:       dshRole,
			Department: m.Department,
			DSHSubject: m.DSHSubject,
		})
	}
	if len(pushMembers) == 0 && (!input.SyncDepartments || len(roster.Departments) == 0) {
		c.Error(apperrors.NewValidationError("请至少选择一名成员或一个部门进行推送"))
		return
	}
	if len(pushMembers) > 200 {
		c.Error(apperrors.NewValidationError("单次最多推送 200 名成员"))
		return
	}

	accessToken, err := h.loginRemoteDSHAdmin(ctx, state.Connection, account, input.Password)
	if err != nil {
		c.Error(err)
		return
	}

	pushDepts := []string{}
	if input.SyncDepartments {
		pushDepts = roster.Departments
	}
	reqPayload, err := json.Marshal(map[string]any{
		"members":         pushMembers,
		"departments":     pushDepts,
		"defaultPassword": input.DefaultPassword,
		"syncDepartments": input.SyncDepartments,
	})
	if err != nil {
		c.Error(apperrors.NewInternalServerError("构造同步请求失败"))
		return
	}

	base := strings.TrimRight(state.Connection.Issuer, "/")
	pushReq, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/enterprise/employees/sync", bytes.NewReader(reqPayload))
	if err != nil {
		c.Error(apperrors.NewValidationError("invalid DSH issuer URL"))
		return
	}
	pushReq.Header.Set("Authorization", "Bearer "+accessToken)
	pushReq.Header.Set("Content-Type", "application/json")
	pushReq.Header.Set("Accept", "application/json")

	pushResp, err := h.httpClientForSync().Do(pushReq)
	if err != nil {
		c.Error(apperrors.NewBadRequestError("推送人员与部门到 DSH 失败，请检查网络连通性"))
		return
	}
	defer pushResp.Body.Close()
	respBytes, _ := io.ReadAll(io.LimitReader(pushResp.Body, maxDSHSyncBodyBytes))
	if pushResp.StatusCode != http.StatusOK {
		var errBody struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(respBytes, &errBody)
		if errBody.Error != "" {
			c.Error(apperrors.NewBadRequestError("DSH 同步失败：" + errBody.Error))
			return
		}
		c.Error(apperrors.NewBadRequestError(fmt.Sprintf("DSH 同步失败（HTTP %d）", pushResp.StatusCode)))
		return
	}

	var remoteResp struct {
		Created           int `json:"created"`
		Matched           int `json:"matched"`
		SyncedDepartments int `json:"syncedDepartments"`
		Synced            []struct {
			WeKnoraUserID   string `json:"weknoraUserId"`
			DSHSubject      string `json:"dshSubject"`
			DSHUserID       int    `json:"dshUserId"`
			Account         string `json:"account"`
			Name            string `json:"name"`
			Role            string `json:"role"`
			Department      string `json:"department"`
			Action          string `json:"action"`
			InitialPassword string `json:"initialPassword"`
		} `json:"synced"`
	}
	if err := json.Unmarshal(respBytes, &remoteResp); err != nil {
		c.Error(apperrors.NewBadRequestError("DSH 同步响应格式无效"))
		return
	}

	bySubject := make(map[string]string, len(state.Mappings)+len(remoteResp.Synced))
	byUserID := make(map[string]string, len(state.Mappings)+len(remoteResp.Synced))
	for _, m := range state.Mappings {
		bySubject[m.Subject] = m.UserID
		byUserID[m.UserID] = m.Subject
	}

	items := make([]DSHPushItem, 0, len(remoteResp.Synced))
	boundMappings := 0
	for _, row := range remoteResp.Synced {
		items = append(items, DSHPushItem{
			WeKnoraUserID:   row.WeKnoraUserID,
			DSHSubject:      row.DSHSubject,
			DSHUserID:       row.DSHUserID,
			Account:         row.Account,
			Name:            row.Name,
			Role:            row.Role,
			Department:      row.Department,
			Action:          row.Action,
			InitialPassword: row.InitialPassword,
		})
		if row.WeKnoraUserID == "" || row.DSHSubject == "" {
			continue
		}
		if existingUID := bySubject[row.DSHSubject]; existingUID != "" && existingUID != row.WeKnoraUserID {
			continue
		}
		if existingSub := byUserID[row.WeKnoraUserID]; existingSub != "" {
			continue
		}
		bySubject[row.DSHSubject] = row.WeKnoraUserID
		byUserID[row.WeKnoraUserID] = row.DSHSubject
		boundMappings++
	}

	updatedState := state
	if boundMappings > 0 {
		nextMappings := make([]types.DSHMemberMapping, 0, len(bySubject))
		for sub, uid := range bySubject {
			nextMappings = append(nextMappings, types.DSHMemberMapping{Subject: sub, UserID: uid})
		}
		sort.Slice(nextMappings, func(i, j int) bool { return nextMappings[i].Subject < nextMappings[j].Subject })
		updatedState, err = h.connections.SaveMappings(ctx, tenantID, *input.Revision, nextMappings)
		if err != nil {
			recordDSHConnectionError(c, err)
			return
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": DSHPushResult{
			State:             updatedState,
			CreatedInDSH:      remoteResp.Created,
			MatchedInDSH:      remoteResp.Matched,
			BoundMappings:     boundMappings,
			SyncedDepartments: remoteResp.SyncedDepartments,
			Items:             items,
		},
	})
}
