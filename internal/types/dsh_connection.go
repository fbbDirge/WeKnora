package types

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	ErrInvalidDSHConnection  = errors.New("invalid DSH connection")
	ErrDSHConnectionConflict = errors.New("the connection changed or is already assigned to another workspace")
)

type DSHIssuer struct {
	Issuer         string `json:"issuer"`
	Audience       string `json:"audience"`
	EnterpriseCode string `json:"enterprise_code"`
	AppCode        string `json:"app_code"`
}

type DSHConnection struct {
	DSHIssuer    `gorm:"embedded"`
	PublicKeyPEM string `json:"public_key_pem" gorm:"column:public_key_pem"`
	Enabled      bool   `json:"enabled"`
	// Kept in the API for clients predating owner-managed identity sources.
	OwnerActivationAllowed bool `json:"owner_activation_allowed"`
}

type DSHMemberMapping struct {
	Subject string `json:"subject"`
	UserID  string `json:"user_id"`
}

type DSHConnectionState struct {
	Revision   uint64             `json:"revision"`
	Connection *DSHConnection     `json:"connection"`
	Mappings   []DSHMemberMapping `json:"mappings"`
}

// DSHGrantTarget is read in one database snapshot, so a mapping and signing
// key can never be combined from different revisions of a trust connection.
type DSHGrantTarget struct {
	DSHConnection `gorm:"embedded"`
	TenantID      uint64
	MemberID      uint64
	UserID        string
}

func ParseDSHPublicKey(value string) (ed25519.PublicKey, error) {
	keyPEM := strings.TrimSpace(value)
	block, rest := pem.Decode([]byte(keyPEM))
	if !strings.HasPrefix(keyPEM, "-----BEGIN PUBLIC KEY-----") || block == nil || block.Type != "PUBLIC KEY" || len(block.Headers) != 0 || strings.TrimSpace(string(rest)) != "" {
		return nil, fmt.Errorf("%w: expected an Ed25519 public key in PEM format", ErrInvalidDSHConnection)
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	key, ok := parsed.(ed25519.PublicKey)
	if err != nil || !ok {
		return nil, fmt.Errorf("%w: expected an Ed25519 public key", ErrInvalidDSHConnection)
	}
	return key, nil
}

func ValidDSHIdentifier(value string, max int) bool {
	return value != "" && len(value) <= max && utf8.ValidString(value) && strings.TrimSpace(value) == value && strings.IndexFunc(value, unicode.IsControl) < 0
}

func (v DSHConnection) Validate() error {
	for _, s := range []string{v.Issuer, v.Audience} {
		u, err := url.Parse(s)
		if !ValidDSHIdentifier(s, 1024) || err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.Contains(s, "#") ||
			(u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()))) {
			return fmt.Errorf("%w: issuer and audience must use HTTPS or loopback HTTP", ErrInvalidDSHConnection)
		}
	}
	if !strings.HasSuffix(v.Audience, "/api/v1") || !ValidDSHIdentifier(v.EnterpriseCode, 128) || !ValidDSHIdentifier(v.AppCode, 128) || len(v.PublicKeyPEM) > 4096 {
		return fmt.Errorf("%w: expected an API root ending in /api/v1, enterprise code, application code and public key", ErrInvalidDSHConnection)
	}
	_, err := ParseDSHPublicKey(v.PublicKeyPEM)
	return err
}
