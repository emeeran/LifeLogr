// Command lifesuvadi runs LifeSuvadi: one binary with the API and the UI.
//
//	lifesuvadi [serve]   run the server
//	lifesuvadi version   print the version
//
// Environment (the names the Python backend uses):
//
//	BIND_HOST            address to listen on (default 127.0.0.1)
//	BIND_PORT            port to listen on (default 8000)
//	LIFELOGR_DATA_DIR    data directory holding lifelogr.db (else DATA_DIR,
//	                     else $XDG_DATA_HOME/lifelogr)
//	API_TOKEN            optional bearer token required on /api/*
//	LIFELOGR_LEGACY_URL  the Python backend that still serves the routes not
//	                     ported to Go (default http://127.0.0.1:18765;
//	                     "off" to run without it)
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/emeeran/lifelogr/app"
)

// version is set at build time: -ldflags "-X main.version=v1.2.3".
var version = "dev"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		args = []string{"serve"}
	}
	switch args[0] {
	case "serve":
		return serve()
	case "version", "-version", "--version":
		fmt.Println(version)
		return nil
	case "help", "-h", "-help", "--help":
		fmt.Println("usage: lifesuvadi [serve] | version   (configured by environment variables)")
		return nil
	}
	return fmt.Errorf("unknown command %q (want serve or version)", args[0])
}

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

// dataDir resolves the data directory: LIFELOGR_DATA_DIR, DATA_DIR, then
// the XDG default.
func dataDir() (string, error) {
	for _, name := range []string{"LIFELOGR_DATA_DIR", "DATA_DIR"} {
		if v := os.Getenv(name); v != "" {
			return v, nil
		}
	}
	if v := os.Getenv("XDG_DATA_HOME"); v != "" {
		return filepath.Join(v, "lifelogr"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".local", "share", "lifelogr"), nil
}

func serve() error {
	port, err := strconv.Atoi(env("BIND_PORT", "8000"))
	if err != nil || port <= 0 || port > 65535 {
		return fmt.Errorf("BIND_PORT must be a port number, got %q", os.Getenv("BIND_PORT"))
	}
	var legacy *url.URL
	if raw := env("LIFELOGR_LEGACY_URL", "http://127.0.0.1:18765"); raw != "off" {
		legacy, err = url.Parse(raw)
		if err != nil || legacy.Host == "" {
			return fmt.Errorf("LIFELOGR_LEGACY_URL must be a URL or \"off\", got %q", raw)
		}
	}
	dir, err := dataDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	db, err := app.OpenDB(filepath.Join(dir, "lifelogr.db"))
	if err != nil {
		return err
	}
	defer db.Close()

	a := app.New(app.Options{DB: db, Legacy: legacy, Token: os.Getenv("API_TOKEN"), Port: port})
	addr := net.JoinHostPort(env("BIND_HOST", "127.0.0.1"), strconv.Itoa(port))
	srv := &http.Server{
		Addr:              addr,
		Handler:           a,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	slog.Info("LifeSuvadi is running on http://"+addr, "version", version, "data", dir, "legacy", env("LIFELOGR_LEGACY_URL", "http://127.0.0.1:18765"))

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	a.MarkShuttingDown()
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdown); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
