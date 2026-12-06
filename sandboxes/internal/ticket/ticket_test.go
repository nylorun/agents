package ticket

import (
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// rsaKeys are two 3072-bit RSA keys, made once for the package's tests.
var rsaKeys = sync.OnceValue(func() [2]*rsa.PrivateKey {
	var keys [2]*rsa.PrivateKey
	for i := range keys {
		key, err := rsa.GenerateKey(rand.Reader, MinRSABits)
		if err != nil {
			panic(err)
		}
		keys[i] = key
	}
	return keys
})

func TestSignVerify(t *testing.T) {
	_, edPrivate, _ := ed25519.GenerateKey(rand.Reader)
	_, edOther, _ := ed25519.GenerateKey(rand.Reader)
	for _, c := range []struct {
		alg            string
		private, other crypto.Signer
	}{
		{"RS384", rsaKeys()[0], rsaKeys()[1]},
		{"EdDSA", edPrivate, edOther},
	} {
		public := c.private.Public()
		now := time.Unix(1_800_000_000, 0)
		token := Sign(c.private, "sbx-a-g0", now.Add(time.Minute))
		if header, _ := lenientDecode(strings.Split(token, ".")[0]); !strings.Contains(header, `"alg":"`+c.alg+`"`) {
			t.Fatalf("%s: header %s", c.alg, header)
		}
		claims, err := Verify(token, public, now)
		if err != nil || claims.Subject != "sbx-a-g0" {
			t.Fatalf("%s: verify: %v %+v", c.alg, err, claims)
		}
		if _, err := Verify(token, public, now.Add(2*time.Minute)); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s: an expired ticket held: %v", c.alg, err)
		}
		if _, err := Verify(token, c.other.Public(), now); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s: another key's ticket held: %v", c.alg, err)
		}
		parts := strings.Split(token, ".")
		if _, err := Verify(parts[0]+"."+parts[1]+"x."+parts[2], public, now); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s: a changed payload held: %v", c.alg, err)
		}
	}
	// The key decides the algorithm: an EdDSA ticket against an RSA key, and the reverse.
	now := time.Unix(1_800_000_000, 0)
	if _, err := Verify(Sign(edPrivate, "sbx-a-g0", now.Add(time.Minute)), rsaKeys()[0].Public(), now); !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "alg") {
		t.Fatalf("an EdDSA ticket held against an RSA key: %v", err)
	}
	if _, err := Verify(Sign(rsaKeys()[0], "sbx-a-g0", now.Add(time.Minute)), edPrivate.Public(), now); !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "alg") {
		t.Fatalf("an RS384 ticket held against an Ed25519 key: %v", err)
	}
}

func lenientDecode(s string) (string, error) { return string(lenientBase64URL(s)), nil }

func writePEM(t *testing.T, kind string, der []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ticket.key")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadPrivate(t *testing.T) {
	_, edPrivate, _ := ed25519.GenerateKey(rand.Reader)
	edDER, _ := x509.MarshalPKCS8PrivateKey(edPrivate)
	rsaDER, _ := x509.MarshalPKCS8PrivateKey(rsaKeys()[0])
	for name, c := range map[string]struct {
		path string
		want crypto.Signer
	}{
		"Ed25519 PKCS #8": {writePEM(t, "PRIVATE KEY", edDER), edPrivate},
		"RSA PKCS #8":     {writePEM(t, "PRIVATE KEY", rsaDER), rsaKeys()[0]},
		// Helm's genPrivateKey "rsa" writes PKCS #1.
		"RSA PKCS #1": {writePEM(t, "RSA PRIVATE KEY", x509.MarshalPKCS1PrivateKey(rsaKeys()[0])), rsaKeys()[0]},
	} {
		loaded, err := LoadPrivate(c.path)
		if err != nil {
			t.Fatalf("%s: load: %v", name, err)
		}
		if !loaded.Public().(interface{ Equal(crypto.PublicKey) bool }).Equal(c.want.Public()) {
			t.Fatalf("%s: another key", name)
		}
		pub, err := PublicPEM(loaded)
		if err != nil || !strings.Contains(pub, "BEGIN PUBLIC KEY") {
			t.Fatalf("%s: public: %v %q", name, err, pub)
		}
		if parsed, err := ParsePublic(pub); err != nil || Algorithm(parsed) != Algorithm(c.want.Public()) {
			t.Fatalf("%s: parse public: %v", name, err)
		}
	}
}

func TestSmallOrOtherKeysAreRefused(t *testing.T) {
	small, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := LoadPrivate(writePEM(t, "RSA PRIVATE KEY", x509.MarshalPKCS1PrivateKey(small))); err == nil || !strings.Contains(err.Error(), "too small") {
		t.Fatalf("a 2048-bit RSA key loaded: %v", err)
	}
	der, _ := x509.MarshalPKIXPublicKey(&small.PublicKey)
	if _, err := ParsePublic(string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))); err == nil {
		t.Fatal("a 2048-bit RSA public key parsed")
	}
	if Algorithm(&small.PublicKey) != "RS384" || Algorithm("nope") != "" {
		t.Fatal("algorithms")
	}
}
