// Package tlsprofile is the TLS profile every TLS endpoint of the sandboxes service uses, server
// or client: TLS 1.2 or newer, key exchange by the hybrid post-quantum groups SecP384r1MLKEM1024
// and X25519MLKEM768 or by classical P-384 only, and on TLS 1.2 only the ECDHE AES-256-GCM-SHA384
// suites. Go ignores the order of both lists and picks in its own order, which puts the hybrid
// groups before P-384; TLS 1.3 suites can't be chosen in Go.
// The gateway's client hop to atenet-router also offers X25519 (see internal/gateway).
package tlsprofile

import "crypto/tls"

// CurvePreferences are the key exchange groups.
var CurvePreferences = []tls.CurveID{tls.SecP384r1MLKEM1024, tls.X25519MLKEM768, tls.CurveP384}

// CipherSuites are the TLS 1.2 suites.
var CipherSuites = []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384}

// Apply sets the profile on c and returns it: the minimum version, the groups and the TLS 1.2
// suites. A higher MinVersion already set is kept.
func Apply(c *tls.Config) *tls.Config {
	if c.MinVersion < tls.VersionTLS12 {
		c.MinVersion = tls.VersionTLS12
	}
	c.CurvePreferences = append([]tls.CurveID(nil), CurvePreferences...)
	c.CipherSuites = append([]uint16(nil), CipherSuites...)
	return c
}
