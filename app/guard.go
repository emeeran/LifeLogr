package app

import (
	"crypto/subtle"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

// detail writes the Python API's error body: {"detail": "…"}.
func detail(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"detail": msg})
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

// originAllowed is the Python backend's CSRF guard (main.py
// csrf_origin_guard), applied by ported mutating routes: a request whose
// Origin (else Referer) names neither a trusted loopback/Tauri origin nor
// this very server (host and port) is refused. No Origin at all (curl, a
// script) passes: such clients carry no ambient browser state to abuse.
func originAllowed(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		origin = strings.TrimSpace(r.Header.Get("Referer"))
	}
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if strings.EqualFold(u.Scheme, "tauri") {
		return true
	}
	host := strings.ToLower(u.Hostname())
	switch host {
	case "127.0.0.1", "localhost", "tauri.localhost":
		return true
	}
	// Same origin: host and port match the Host header (a missing port is
	// the origin scheme's default, which the backend never listens on).
	if host == "" {
		return false
	}
	reqHost, reqPort := r.Host, ""
	if h, p, err := net.SplitHostPort(r.Host); err == nil {
		reqHost, reqPort = h, p
	}
	if host != strings.ToLower(strings.Trim(reqHost, "[]")) {
		return false
	}
	def := 80
	if strings.EqualFold(u.Scheme, "https") {
		def = 443
	}
	port := func(s string) int {
		if n, err := strconv.Atoi(s); err == nil && n > 0 {
			return n
		}
		return def
	}
	return port(u.Port()) == port(reqPort)
}
