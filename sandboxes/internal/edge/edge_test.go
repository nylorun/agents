package edge

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/tls"
	"crypto/x509"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nylorun/agents/sandboxes/internal/tlsprofile"
)

func TestProxySetsTheUpstreamHost(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Host+" "+r.URL.Path)
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	front := httptest.NewTLSServer(Proxy(target, slog.New(slog.DiscardHandler)))
	defer front.Close()
	res, err := front.Client().Get(front.URL + "/nylorun/harness/v1/host/join")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if string(body) != target.Host+" /nylorun/harness/v1/host/join" {
		t.Fatalf("upstream saw %q", body)
	}
}

func TestProxyPassesUpgrades(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			http.Error(w, "no upgrade", 400)
			return
		}
		conn, rw, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
		_ = rw.Flush()
		line, _ := rw.ReadString('\n')
		_, _ = rw.WriteString("echo " + line)
		_ = rw.Flush()
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	front := httptest.NewServer(Proxy(target, slog.New(slog.DiscardHandler)))
	defer front.Close()
	conn, err := net.Dial("tcp", strings.TrimPrefix(front.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, _ = io.WriteString(conn, "GET /nylorun/harness/v1 HTTP/1.1\r\nHost: edge\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	reader := bufio.NewReader(conn)
	status, _ := reader.ReadString('\n')
	if !strings.Contains(status, "101") {
		t.Fatalf("status %q", status)
	}
	for {
		line, err := reader.ReadString('\n')
		if err != nil || line == "\r\n" {
			break
		}
	}
	_, _ = io.WriteString(conn, "hello\n")
	echoed, _ := reader.ReadString('\n')
	if echoed != "echo hello\n" {
		t.Fatalf("echoed %q", echoed)
	}
}

func TestWriteCertChainsToItsCA(t *testing.T) {
	dir := t.TempDir()
	if err := WriteCert(dir, "edge.shop.nylorun.internal", time.Now()); err != nil {
		t.Fatal(err)
	}
	cert, err := tls.LoadX509KeyPair(filepath.Join(dir, "edge.crt"), filepath.Join(dir, "edge.key"))
	if err != nil {
		t.Fatal(err)
	}
	caPEM, _ := os.ReadFile(filepath.Join(dir, "edge-ca.pem"))
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		t.Fatal("no CA")
	}
	leaf, _ := x509.ParseCertificate(cert.Certificate[0])
	if _, err := leaf.Verify(x509.VerifyOptions{DNSName: "edge.shop.nylorun.internal", Roots: pool}); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(filepath.Join(dir, "edge.key")); info.Mode().Perm() != 0o600 {
		t.Fatalf("key mode %v", info.Mode())
	}
	ca, _ := x509.ParseCertificate(cert.Certificate[1])
	for _, c := range []*x509.Certificate{leaf, ca} {
		key, ok := c.PublicKey.(*ecdsa.PublicKey)
		if !ok || key.Curve != elliptic.P384() || c.SignatureAlgorithm != x509.ECDSAWithSHA384 {
			t.Fatalf("%s: %T %v", c.Subject.CommonName, c.PublicKey, c.SignatureAlgorithm)
		}
	}
}

// The edge's TLS profile against clients: a hybrid post-quantum group with a client that offers
// one (Go picks among the profile's groups in its own order: X25519MLKEM768 between two Go
// endpoints, SecP384r1MLKEM1024 with a client that offers that one), P-384 with a classical one,
// and no handshake with a client offering none of them.
func TestTheEdgeNegotiatesAPostQuantumGroup(t *testing.T) {
	dir := t.TempDir()
	if err := WriteCert(dir, "edge.shop.nylorun.internal", time.Now()); err != nil {
		t.Fatal(err)
	}
	cert, err := tls.LoadX509KeyPair(filepath.Join(dir, "edge.crt"), filepath.Join(dir, "edge.key"))
	if err != nil {
		t.Fatal(err)
	}
	caPEM, _ := os.ReadFile(filepath.Join(dir, "edge-ca.pem"))
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(caPEM)
	ln, err := tls.Listen("tcp", "127.0.0.1:0", tlsprofile.Apply(&tls.Config{Certificates: []tls.Certificate{cert}}))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func() { _ = conn.(*tls.Conn).Handshake(); _ = conn.Close() }()
		}
	}()
	dial := func(client *tls.Config) (tls.ConnectionState, error) {
		client.RootCAs, client.ServerName = pool, "edge.shop.nylorun.internal"
		conn, err := tls.Dial("tcp", ln.Addr().String(), client)
		if err != nil {
			return tls.ConnectionState{}, err
		}
		defer conn.Close()
		return conn.ConnectionState(), nil
	}
	state, err := dial(tlsprofile.Apply(&tls.Config{}))
	if err != nil || (state.CurveID != tls.X25519MLKEM768 && state.CurveID != tls.SecP384r1MLKEM1024) || state.Version != tls.VersionTLS13 {
		t.Fatalf("the profile: %v %v %x", err, state.CurveID, state.Version)
	}
	state, err = dial(&tls.Config{CurvePreferences: []tls.CurveID{tls.SecP384r1MLKEM1024, tls.CurveP384}})
	if err != nil || state.CurveID != tls.SecP384r1MLKEM1024 {
		t.Fatalf("a SecP384r1MLKEM1024 client: %v %v", err, state.CurveID)
	}
	state, err = dial(&tls.Config{CurvePreferences: []tls.CurveID{tls.CurveP384}})
	if err != nil || state.CurveID != tls.CurveP384 {
		t.Fatalf("a classical client: %v %v", err, state.CurveID)
	}
	state, err = dial(&tls.Config{MaxVersion: tls.VersionTLS12, CipherSuites: []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384}, CurvePreferences: []tls.CurveID{tls.CurveP384}})
	if err != nil || state.CipherSuite != tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 {
		t.Fatalf("a TLS 1.2 client: %v %v", err, tls.CipherSuiteName(state.CipherSuite))
	}
	if _, err := dial(&tls.Config{CurvePreferences: []tls.CurveID{tls.X25519}}); err == nil {
		t.Fatal("an X25519-only client negotiated")
	}
	if _, err := dial(&tls.Config{MaxVersion: tls.VersionTLS12, CipherSuites: []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256}}); err == nil {
		t.Fatal("an AES-128 TLS 1.2 client negotiated")
	}
}
