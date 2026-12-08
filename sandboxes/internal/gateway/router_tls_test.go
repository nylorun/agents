package gateway

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// pki is a CA, a serving certificate for router.test and a client credential file, as the
// gateway's projected volumes hold them.
type pki struct {
	server     tls.Certificate
	clientCAs  *x509.CertPool
	caFile     string
	credential string
}

func newPKI(t *testing.T) pki {
	t.Helper()
	dir := t.TempDir()
	caKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	caTemplate := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test CA"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), IsCA: true,
		BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, caTemplate, caTemplate, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	ca, _ := x509.ParseCertificate(caDER)
	issue := func(serial int64, usage x509.ExtKeyUsage, dns []string) ([]byte, *ecdsa.PrivateKey) {
		key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		template := &x509.Certificate{SerialNumber: big.NewInt(serial), Subject: pkix.Name{CommonName: "leaf"},
			NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), DNSNames: dns,
			KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{usage}}
		der, err := x509.CreateCertificate(rand.Reader, template, ca, &key.PublicKey, caKey)
		if err != nil {
			t.Fatal(err)
		}
		return der, key
	}
	serverDER, serverKey := issue(2, x509.ExtKeyUsageServerAuth, []string{"router.test"})
	clientDER, clientKey := issue(3, x509.ExtKeyUsageClientAuth, nil)
	keyPEM := func(k *ecdsa.PrivateKey) []byte {
		der, _ := x509.MarshalECPrivateKey(k)
		return pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der})
	}
	certPEM := func(der []byte) []byte { return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}) }
	p := pki{caFile: filepath.Join(dir, "ca.pem"), credential: filepath.Join(dir, "credential.pem")}
	if err := os.WriteFile(p.caFile, certPEM(caDER), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p.credential, append(certPEM(clientDER), keyPEM(clientKey)...), 0o600); err != nil {
		t.Fatal(err)
	}
	p.server, err = tls.X509KeyPair(certPEM(serverDER), keyPEM(serverKey))
	if err != nil {
		t.Fatal(err)
	}
	p.clientCAs = x509.NewCertPool()
	p.clientCAs.AddCert(ca)
	return p
}

// tlsRouter is a router that offers only curves, asks for a client certificate, answers 200 to
// CONNECT and records the group each handshake agreed on.
func tlsRouter(t *testing.T, p pki, curves []tls.CurveID) (string, chan tls.CurveID) {
	t.Helper()
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{p.server},
		ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: p.clientCAs, CurvePreferences: curves})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	groups := make(chan tls.CurveID, 4)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer func() { _ = conn.Close() }()
				tc := conn.(*tls.Conn)
				if tc.Handshake() != nil {
					return
				}
				groups <- tc.ConnectionState().CurveID
				if _, err := http.ReadRequest(bufio.NewReader(conn)); err != nil {
					return
				}
				_, _ = conn.Write([]byte("HTTP/1.1 200 OK\r\n\r\n"))
			}()
		}
	}()
	return ln.Addr().String(), groups
}

func dialRouter(t *testing.T, p pki, address string) (net.Conn, error) {
	t.Helper()
	r := Router{Address: address, ServerName: "router.test", CredentialFile: p.credential, CAFile: p.caFile}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return r.dial(ctx, sbx, "127.0.0.1:8080")
}

// atenet-router's listener, set by Substrate over xDS, offers X25519 and P-256 only: the router
// hop must still connect, or no sandbox starts.
func TestTheRouterDialConnectsToARouterWithoutPostQuantumGroups(t *testing.T) {
	p := newPKI(t)
	address, groups := tlsRouter(t, p, []tls.CurveID{tls.X25519, tls.CurveP256})
	conn, err := dialRouter(t, p, address)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	_ = conn.Close()
	if got := <-groups; got != tls.X25519 {
		t.Fatalf("group %v, want X25519", got)
	}
}

func TestTheRouterDialPrefersAPostQuantumGroup(t *testing.T) {
	p := newPKI(t)
	address, groups := tlsRouter(t, p, []tls.CurveID{tls.X25519, tls.X25519MLKEM768})
	conn, err := dialRouter(t, p, address)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	_ = conn.Close()
	if got := <-groups; got != tls.X25519MLKEM768 {
		t.Fatalf("group %v, want X25519MLKEM768", got)
	}
}
