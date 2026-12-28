// Package auth implements single-user login: Argon2id password hashing,
// JWT (1 week) with DB-backed session revocation, and sliding-window
// login rate limiting (5/min, 20/5min per user+IP).
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/gofrs/uuid/v5"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/argon2"

	"github.com/ernestoyoofi/caelia/internal/store"
)

const (
	TokenTTL    = 7 * 24 * time.Hour
	argonTime   = 3
	argonMemory = 64 * 1024
	argonThreads = 2
	argonKeyLen = 32
	argonSaltLn = 16
)

func HashPassword(pw string) (string, error) {
	salt := make([]byte, argonSaltLn)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	h := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	enc := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		argonMemory, argonTime, argonThreads,
		enc.EncodeToString(salt), enc.EncodeToString(h)), nil
}

func VerifyPassword(pw, stored string) bool {
	var m, t uint32
	var p uint8
	var saltB64, hashB64 string
	var salt, want []byte
	enc := base64.RawStdEncoding
	if _, err := fmt.Sscanf(stored, "$argon2id$v=19$m=%d,t=%d,p=%d$", &m, &t, &p); err != nil {
		return false
	}
	parts := 0
	for i := 0; i < len(stored); i++ {
		if stored[i] == '$' {
			parts++
		}
	}
	_ = parts
	// parse via explicit split
	a, b, ok := splitHash(stored)
	if !ok {
		return false
	}
	salt, err1 := enc.DecodeString(a)
	want, err2 := enc.DecodeString(b)
	if err1 != nil || err2 != nil {
		return false
	}
	saltB64, hashB64 = a, b
	_ = saltB64
	_ = hashB64
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	if len(got) != len(want) {
		return false
	}
	diff := byte(0)
	for i := range got {
		diff |= got[i] ^ want[i]
	}
	return diff == 0
}

func splitHash(s string) (salt, hash string, ok bool) {
	// $argon2id$v=19$m=..,t=..,p=..$<salt>$<hash>
	last := -1
	for i := len(s) - 1; i >= 0; i-- {
		if s[i] == '$' {
			if last == -1 {
				last = i
			} else {
				return s[i+1 : last], s[last+1:], true
			}
		}
	}
	return "", "", false
}

type Service struct {
	store        *store.Store
	secret       []byte
	setupKeyHash [32]byte // sha256 of the first-run setup key
}

// New creates the service. setupKey comes from the environment
// (CAELIA_SETUP_KEY); when empty a random key is generated for this boot
// and returned so main can print it once in the server log. The key is
// only ever compared by hash and stops working once the single user is
// created through the setup endpoint.
func New(st *store.Store, secret []byte, setupKey string) (*Service, string) {
	generated := ""
	if setupKey == "" {
		b := make([]byte, 24)
		_, _ = rand.Read(b)
		generated = hex.EncodeToString(b)
		setupKey = generated
	}
	return &Service{store: st, secret: secret, setupKeyHash: sha256.Sum256([]byte(setupKey))}, generated
}

// SetupNeeded reports whether the first-run setup still has to happen.
func (a *Service) SetupNeeded() bool { return !a.store.HasAnyUser() }

var ErrSetupDone = errors.New("setup already completed")

// Setup creates the single user when (and only when) no user exists yet and
// the caller presents the setup key. Attempts are rate-limited by the caller.
func (a *Service) Setup(username, password, key string) error {
	if !a.SetupNeeded() {
		return ErrSetupDone
	}
	got := sha256.Sum256([]byte(key))
	if subtle.ConstantTimeCompare(got[:], a.setupKeyHash[:]) != 1 {
		return ErrBadCredentials
	}
	if len(username) < 3 {
		return errors.New("username must be at least 3 characters")
	}
	if len(password) < 8 {
		return errors.New("password must be at least 8 characters")
	}
	h, err := HashPassword(password)
	if err != nil {
		return err
	}
	return a.store.SetUser(username, h)
}

func (a *Service) RateLimited(username, ip string, now time.Time) bool {
	if a.store.LoginAttemptsSince(username, ip, now.Add(-time.Minute)) >= 5 {
		return true
	}
	if a.store.LoginAttemptsSince(username, ip, now.Add(-5*time.Minute)) >= 20 {
		return true
	}
	return false
}

var ErrBadCredentials = errors.New("invalid username or password")
var ErrRateLimited = errors.New("too many login attempts, try again later")

func (a *Service) Login(username, password, ip string) (token string, exp time.Time, err error) {
	now := time.Now().UTC()
	if a.RateLimited(username, ip, now) {
		return "", time.Time{}, ErrRateLimited
	}
	hash := a.store.UserHash(username)
	if hash == "" || !VerifyPassword(password, hash) {
		a.store.RecordLoginAttempt(username, ip)
		return "", time.Time{}, ErrBadCredentials
	}
	exp = now.Add(TokenTTL)
	jti := uuid.Must(uuid.NewV7()).String()
	claims := jwt.MapClaims{"sub": username, "jti": jti, "exp": exp.Unix(), "iat": now.Unix()}
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	token, err = tok.SignedString(a.secret)
	if err != nil {
		return "", time.Time{}, err
	}
	if err := a.store.AddSession(jti, username, exp); err != nil {
		return "", time.Time{}, err
	}
	return token, exp, nil
}

type Claims struct {
	Username string
	JTI      string
}

// Parse validates signature, expiry and DB session (revocation on logout).
func (a *Service) Parse(token string) (*Claims, error) {
	tok, err := jwt.Parse(token, func(t *jwt.Token) (any, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method")
		}
		return a.secret, nil
	})
	if err != nil || !tok.Valid {
		return nil, fmt.Errorf("invalid token")
	}
	mc, ok := tok.Claims.(jwt.MapClaims)
	if !ok {
		return nil, fmt.Errorf("invalid claims")
	}
	jti, _ := mc["jti"].(string)
	if jti == "" || !a.store.SessionValid(jti) {
		return nil, fmt.Errorf("session revoked or expired")
	}
	sub, _ := mc["sub"].(string)
	return &Claims{Username: sub, JTI: jti}, nil
}

func (a *Service) Logout(jti string) error { return a.store.RevokeSession(jti) }

// EnsureUser seeds the single user from env when no user exists yet.
func (a *Service) EnsureUser(username, password string) error {
	if a.store.UserHash(username) != "" {
		return nil
	}
	h, err := HashPassword(password)
	if err != nil {
		return err
	}
	return a.store.SetUser(username, h)
}
