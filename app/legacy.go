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

// legacy forwards every backend request Go has not ported yet to the Python
// backend at target, unchanged. native holds the ported patterns. With a
// nil target nothing is forwarded and unported routes fall through to the
// server's own 404.
func legacy(target *url.URL, native *http.ServeMux) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if target == nil {
			return next
		}
		proxy := &httputil.ReverseProxy{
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
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isLegacyPath(r.URL.Path) {
				if _, pattern := native.Handler(r); pattern == "" {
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
