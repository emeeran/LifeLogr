"""Starts the built server on a free port with throwaway data, for the other checks."""
import atexit, http.client, json, os, shutil, socket, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.environ.get("LIFELOGR_SERVER") or os.path.join(HERE, "..", "build", "lifelogr-server")
WEB = os.path.join(HERE, "..", "build", "web")
bad = 0


def scratch():
    d = tempfile.mkdtemp(prefix="lifelogr-check-")
    atexit.register(shutil.rmtree, d, ignore_errors=True)
    return d


def ok(name, good, got=None):
    global bad
    print("PASS" if good else "FAIL", name, "" if good else str(got)[:400])
    bad += not good


def finish():
    print("failures:", bad)
    sys.exit(bool(bad))


class Server:
    """One server process. `r` sends a request and returns (status, body)."""

    def __init__(self, data, web=WEB):
        self.data, self.web = data, web
        self.start()

    def start(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.p = subprocess.Popen([SERVER, self.data, self.web, str(self.port)], stderr=subprocess.PIPE, text=True)
        atexit.register(self.p.kill)
        for _ in range(100):
            if self.p.poll() is not None:
                sys.exit("server stopped: " + self.p.stderr.read())
            try:
                self.r("GET", "/api/v1/settings")
                return
            except OSError:
                time.sleep(0.05)
        sys.exit("server never came up")

    def stop(self):
        self.p.kill()
        self.p.wait()

    def r(self, method, path, body=None, raw=False, timeout=60, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
        c.request(method, path, body, {k.replace("_", "-"): v for k, v in headers.items()})
        x = c.getresponse()
        t = x.read()
        self.headers = dict(x.getheaders())
        if raw:
            return x.status, t
        try:
            return x.status, json.loads(t)
        except ValueError:
            return x.status, t
