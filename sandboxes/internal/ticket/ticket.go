// Package ticket reads and checks computer tickets: compact JWS tokens core signs, with
// `aud: "nylorun-computer"`, `sub` the sandbox's name and `exp` in seconds. The algorithm follows
// the ticket key: an RSA key (at least 3072 bits) signs RS384 (RSASSA-PKCS1-v1_5 with SHA-384),
// and an Ed25519 key (one an install kept from before) signs EdDSA. A ticket whose `alg` isn't the
// key's is refused. The sandbox gateway checks them, and the computer's engine checks them again
// with the public key its template carries.
package ticket

import (
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha512"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// Audience is every ticket's `aud`.
const Audience = "nylorun-computer"

// MinRSABits is the smallest RSA ticket key accepted.
const MinRSABits = 3072

// Claims are a ticket's payload.
type Claims struct {
	Audience string `json:"aud"`
	Subject  string `json:"sub"`
	Expires  int64  `json:"exp"`
}

// Algorithm is the JWS `alg` tickets carry for public key: "RS384" for RSA, "EdDSA" for Ed25519,
// and "" for any other key.
func Algorithm(public crypto.PublicKey) string {
	switch public.(type) {
	case *rsa.PublicKey:
		return "RS384"
	case ed25519.PublicKey:
		return "EdDSA"
	}
	return ""
}

// CheckKey refuses a public key tickets can't be checked with: neither RSA of at least
// MinRSABits nor Ed25519.
func CheckKey(public crypto.PublicKey) error {
	switch key := public.(type) {
	case *rsa.PublicKey:
		if key.N.BitLen() < MinRSABits {
			return fmt.Errorf("an RSA key of %d bits is too small: use at least %d", key.N.BitLen(), MinRSABits)
		}
		return nil
	case ed25519.PublicKey:
		if len(key) != ed25519.PublicKeySize {
			return errors.New("not an Ed25519 key")
		}
		return nil
	}
	return fmt.Errorf("a %T is not a ticket key: use RSA (at least %d bits) or Ed25519", public, MinRSABits)
}

// ParsePublic reads a ticket key's public half, SPKI PEM: RSA or Ed25519.
func ParsePublic(text string) (crypto.PublicKey, error) {
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return nil, errors.New("not PEM")
	}
	key, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	if err := CheckKey(key); err != nil {
		return nil, err
	}
	return key, nil
}

// LoadPrivate reads the ticket key: PEM, PKCS #8 (RSA or Ed25519) or PKCS #1 (RSA, as Helm's
// genPrivateKey writes it).
func LoadPrivate(path string) (crypto.Signer, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read the computer ticket key: %w", err)
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, fmt.Errorf("%s is not PEM", path)
	}
	var key any
	if block.Type == "RSA PRIVATE KEY" {
		key, err = x509.ParsePKCS1PrivateKey(block.Bytes)
	} else {
		key, err = x509.ParsePKCS8PrivateKey(block.Bytes)
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	signer, ok := key.(crypto.Signer)
	if !ok {
		return nil, fmt.Errorf("%s is not an RSA or Ed25519 key", path)
	}
	if err := CheckKey(signer.Public()); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return signer, nil
}

// PublicPEM is the key's public half as SPKI PEM.
func PublicPEM(private crypto.Signer) (string, error) {
	der, err := x509.MarshalPKIXPublicKey(private.Public())
	if err != nil {
		return "", err
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})), nil
}

// SignInput signs a JWS signing input with private, in the algorithm its key type names.
func SignInput(private crypto.Signer, input string) ([]byte, error) {
	switch private.Public().(type) {
	case *rsa.PublicKey:
		digest := sha512.Sum384([]byte(input))
		return private.Sign(rand.Reader, digest[:], crypto.SHA384)
	case ed25519.PublicKey:
		return private.Sign(rand.Reader, []byte(input), crypto.Hash(0))
	}
	return nil, fmt.Errorf("a %T is not a ticket key", private.Public())
}

// Sign makes a ticket (for tests and tools; core signs the real ones).
func Sign(private crypto.Signer, subject string, expires time.Time) string {
	enc := base64.RawURLEncoding
	header := enc.EncodeToString([]byte(`{"alg":"` + Algorithm(private.Public()) + `","typ":"JWT"}`))
	body, _ := json.Marshal(Claims{Audience: Audience, Subject: subject, Expires: expires.Unix()})
	input := header + "." + enc.EncodeToString(body)
	sig, _ := SignInput(private, input)
	return input + "." + enc.EncodeToString(sig)
}

// verifyInput checks a JWS signature over input with public, in the algorithm its key type names.
func verifyInput(public crypto.PublicKey, input string, sig []byte) bool {
	switch key := public.(type) {
	case *rsa.PublicKey:
		digest := sha512.Sum384([]byte(input))
		return rsa.VerifyPKCS1v15(key, crypto.SHA384, digest[:], sig) == nil
	case ed25519.PublicKey:
		return len(key) == ed25519.PublicKeySize && ed25519.Verify(key, []byte(input), sig)
	}
	return false
}

// ErrInvalid is any ticket that doesn't hold.
var ErrInvalid = errors.New("invalid ticket")

// Verify checks a ticket's signature, audience and expiry, and returns its claims.
func Verify(token string, public crypto.PublicKey, now time.Time) (Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return Claims{}, fmt.Errorf("%w: not a compact JWS", ErrInvalid)
	}
	enc := base64.RawURLEncoding
	headerRaw, err := enc.DecodeString(parts[0])
	if err != nil {
		return Claims{}, fmt.Errorf("%w: header", ErrInvalid)
	}
	var header struct {
		Alg string `json:"alg"`
	}
	alg := Algorithm(public)
	if json.Unmarshal(headerRaw, &header) != nil || alg == "" || header.Alg != alg {
		return Claims{}, fmt.Errorf("%w: alg is not %s", ErrInvalid, alg)
	}
	sig, err := enc.DecodeString(parts[2])
	if err != nil || !verifyInput(public, parts[0]+"."+parts[1], sig) {
		return Claims{}, fmt.Errorf("%w: signature", ErrInvalid)
	}
	bodyRaw, err := enc.DecodeString(parts[1])
	if err != nil {
		return Claims{}, fmt.Errorf("%w: payload", ErrInvalid)
	}
	var c Claims
	if err := json.Unmarshal(bodyRaw, &c); err != nil {
		return Claims{}, fmt.Errorf("%w: payload", ErrInvalid)
	}
	if c.Audience != Audience {
		return Claims{}, fmt.Errorf("%w: audience", ErrInvalid)
	}
	if c.Subject == "" {
		return Claims{}, fmt.Errorf("%w: no subject", ErrInvalid)
	}
	if now.Unix() >= c.Expires {
		return Claims{}, fmt.Errorf("%w: expired", ErrInvalid)
	}
	return c, nil
}

// Check is the computer's own check of a ticket, as the engine's `checkTicket`
// (runtime/server/src/harness/computer.ts) does it, for the computer agent to answer the same:
// "" when the ticket holds for the computer named subject, or why it doesn't, in the engine's
// words: "no ticket", "malformed", "alg", "signature", "audience", "subject" or "expired". It
// decodes base64url as leniently as Node does, and takes `exp` as any JSON number, compared with
// the time in milliseconds.
func Check(token string, public crypto.PublicKey, subject string, now time.Time) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "no ticket"
	}
	var header any
	if json.Unmarshal(lenientBase64URL(parts[0]), &header) != nil {
		return "malformed"
	}
	switch h := header.(type) {
	case nil:
		return "malformed" // JSON null: the engine fails reading its alg
	case map[string]any:
		if alg, _ := h["alg"].(string); alg == "" || alg != Algorithm(public) {
			return "alg"
		}
	default:
		return "alg"
	}
	if !verifyInput(public, parts[0]+"."+parts[1], lenientBase64URL(parts[2])) {
		return "signature"
	}
	var payload any
	if json.Unmarshal(lenientBase64URL(parts[1]), &payload) != nil || payload == nil {
		return "malformed"
	}
	claims, ok := payload.(map[string]any)
	if !ok {
		return "audience"
	}
	if aud, _ := claims["aud"].(string); aud != Audience {
		return "audience"
	}
	if sub, isString := claims["sub"].(string); !isString || sub != subject {
		return "subject"
	}
	exp, isNumber := claims["exp"].(float64)
	if !isNumber || float64(now.UnixMilli())/1000 >= exp {
		return "expired"
	}
	return ""
}

// lenientBase64URL decodes as Node's Buffer.from(s, "base64url") does: either alphabet, anything
// else skipped, decoding stopped at padding, and a lone trailing character dropped.
func lenientBase64URL(s string) []byte {
	clean := make([]byte, 0, len(s))
	for i := 0; i < len(s) && s[i] != '='; i++ {
		switch c := s[i]; {
		case c == '+':
			clean = append(clean, '-')
		case c == '/':
			clean = append(clean, '_')
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '-', c == '_':
			clean = append(clean, c)
		}
	}
	if len(clean)%4 == 1 {
		clean = clean[:len(clean)-1]
	}
	out, _ := base64.RawURLEncoding.DecodeString(string(clean))
	return out
}
