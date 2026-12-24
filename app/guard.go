package app

import (
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// detail writes the Python API's error body: {"detail": "…"}.
func detail(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"detail": msg})
}

// trustedHost reports whether a Host header names the loopback: localhost,
// *.localhost (RFC 6761) or a loopback address literal. A name that merely
// resolves to 127.0.0.1 is a DNS-rebinding risk and is refused.
func trustedHost(hostport string) bool {
	host := strings.TrimSpace(hostport)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.ToLower(strings.Trim(host, "[]"))
	if host == "" {
		return false
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	addr, err := netip.ParseAddr(host)
	return err == nil && addr.IsLoopback()
}

// hostGuard refuses requests whose Host header is not the loopback: the
// server is single-user and bound to 127.0.0.1.
func hostGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !trustedHost(r.Host) {
			slog.Warn("rejected request with untrusted Host header", "method", r.Method, "path", r.URL.Path)
			detail(w, http.StatusForbidden, "Untrusted Host header")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// tokenGuard is the optional shared-token gate: when token is set, every
// /api/* call must send it as a bearer token.
func tokenGuard(token string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if token == "" {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				auth := r.Header.Get("Authorization")
				provided := ""
				if len(auth) >= 7 && strings.EqualFold(auth[:7], "bearer ") {
					provided = strings.TrimSpace(auth[7:])
				}
				if subtle.ConstantTimeCompare([]byte(provided), []byte(token)) != 1 {
					detail(w, http.StatusUnauthorized, "Invalid or missing token")
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}
