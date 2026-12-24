// Package app is LifeSuvadi's server on groot-go. It is app-owned:
// `go run ./.groot sync` never touches it.
//
// The Python backend is being ported route by route (docs/MIGRATION.md).
// Until that is done this server is the front door for both:
//
//	guards   loopback Host check, optional API_TOKEN       (guard.go)
//	native   the /api/v1 routes already ported to Go       (tags.go)
//	legacy   every other /api/*, /static/* request is forwarded to the
//	         Python backend, same paths and JSON           (legacy.go)
//	probes   /health, /ready                               (groot/core/server)
//	UI       the React app embedded from web/dist            (groot/core/spa)
//
// Ported routes keep the Python API's wire contract (bare JSON bodies,
// {"detail": …} errors), not groot's {success, data} envelope: the web UI
// and the phone depend on it.
package app

import (
	"database/sql"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/emeeran/lifelogr/groot/core/api"
	"github.com/emeeran/lifelogr/groot/core/config"
	"github.com/emeeran/lifelogr/groot/core/server"
	"github.com/emeeran/lifelogr/groot/core/spa"
	"github.com/emeeran/lifelogr/web"
)

// Name is the app's display name.
const Name = "LifeSuvadi"

// Options are everything New needs. Tests build them directly.
type Options struct {
	// DB is the LifeSuvadi database (DATA_DIR/lifelogr.db), shared with the
	// Python backend while it still serves the unported routes.
	DB *sql.DB
	// Legacy is the Python backend's base URL; nil: unported routes answer 404.
	Legacy *url.URL
	// Token is API_TOKEN: when set, every /api/* call must carry it.
	Token string
	// Port is the port the server listens on (the UI's own origin).
	Port int
	// Dist is the built UI; nil: the one embedded in the binary.
	Dist fs.FS
	// Now is the clock; nil: time.Now.
	Now func() time.Time
	// Wrap wraps the whole handler (request logging).
	Wrap []func(http.Handler) http.Handler
}

// App is the running app.
type App struct {
	*server.App
}

// New builds the app.
func New(o Options) *App {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Dist == nil {
		o.Dist = web.Dist()
	}
	// native records which patterns Go answers, so the front door can tell a
	// ported route from one that still belongs to the Python backend.
	native := http.NewServeMux()
	tags := &Tags{DB: o.DB}

	wrap := append([]func(http.Handler) http.Handler{}, o.Wrap...)
	wrap = append(wrap, hostGuard, tokenGuard(o.Token), legacy(o.Legacy, native))

	return &App{App: server.New(server.Options{
		Env:      config.Env{Mode: "production", Port: o.Port},
		Now:      o.Now,
		Wrap:     wrap,
		Fallback: spa.Handler(o.Dist, spa.Options{Name: Name}),
		Routes: func(rt *api.Router) {
			tags.Register(&routes{rt: rt, native: native})
		},
	})}
}

// routes registers a ported route on the server and marks it native.
type routes struct {
	rt     *api.Router
	native *http.ServeMux
}

// Get registers a GET route under /api/v1.
func (r *routes) Get(p string, h api.HandlerFunc) {
	r.rt.Get(p, func(w http.ResponseWriter, req *http.Request) error {
		if err := h(w, req); err != nil {
			slog.ErrorContext(req.Context(), "request failed", "method", req.Method, "path", req.URL.Path, "err", err)
			detail(w, http.StatusInternalServerError, "Internal server error")
		}
		return nil
	})
	r.native.Handle("GET "+r.rt.Prefix()+p, http.NotFoundHandler())
}
