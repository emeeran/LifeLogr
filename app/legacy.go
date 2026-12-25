package app

import (
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
)

// legacyPrefixes are the paths the Python backend serves besides the UI.
var legacyPrefixes = []string{"/api/", "/static/"}

// newLegacyProxy forwards a request to the Python backend at target,
// unchanged; nil target: nil proxy.
func newLegacyProxy(target *url.URL) http.Handler {
	if target == nil {
		return nil
	}
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			// Keep the browser's Host: the backend's own Host and
			// same-origin checks compare it with Origin.
			pr.Out.Host = pr.In.Host
		},
		// Streamed AI replies and download progress must not be buffered.
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			slog.Warn("legacy backend unreachable", "method", r.Method, "path", r.URL.Path, "err", err)
			detail(w, http.StatusBadGateway, "LifeSuvadi backend is not reachable")
		},
	}
}

// legacy forwards every backend request Go has not ported yet to the Python
// backend (proxy), unchanged. native holds the ported patterns. With a nil
// proxy nothing is forwarded and unported routes fall through to the
// server's own 404.
func legacy(proxy http.Handler, native *http.ServeMux) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if proxy == nil {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isLegacyPath(r.URL.Path) {
				// A GET pattern also matches HEAD in Go; FastAPI answers HEAD
				// with 405, so HEAD stays Python's.
				if _, pattern := native.Handler(r); pattern == "" || r.Method == http.MethodHead {
					proxy.ServeHTTP(w, r)
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isLegacyPath(p string) bool {
	for _, prefix := range legacyPrefixes {
		if strings.HasPrefix(p, prefix) {
			return true
		}
	}
	return false
}
