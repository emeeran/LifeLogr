// Lets this arm64 library run under x86 translation (emulators, some Chromebooks). On a real phone
// both functions answer exactly as the system does.
#include <dlfcn.h>
#include <errno.h>
#include <stdarg.h>

#ifndef __aarch64__
#error "lifelogr.android is arm64 only"
#endif

// Blood picks C struct layouts from the CPU the system reports. Under translation that is x86-64,
// and then every folder looks like a file and the database cannot open.
enum { PLATFORM = 15 };

unsigned long getauxval(unsigned long type) {
    if (type == PLATFORM) return (unsigned long)"aarch64";
    static unsigned long (*real)(unsigned long);
    if (!real) real = (unsigned long (*)(unsigned long))dlsym(RTLD_NEXT, "getauxval");
    return real ? real(type) : 0;
}

// Android's translator rejects the open-file-description locks the database uses (Linux 3.15+).
// Fall back to the older per-process locks, only when refused: this app is the file's one process.
enum { GETLK = 5, SETLK = 6, SETLKW = 7, OFD_GETLK = 36, OFD_SETLKW = 38 };

int fcntl(int fd, int cmd, ...) {
    va_list ap;
    va_start(ap, cmd);
    void *arg = va_arg(ap, void *);
    va_end(ap);
    static int (*real)(int, int, ...);
    if (!real) real = (int (*)(int, int, ...))dlsym(RTLD_NEXT, "fcntl");
    if (!real) { errno = ENOSYS; return -1; }
    int got = real(fd, cmd, arg);
    if (got == -1 && (errno == EINVAL || errno == ENOSYS) && cmd >= OFD_GETLK && cmd <= OFD_SETLKW)
        return real(fd, cmd - OFD_GETLK + GETLK, arg);
    return got;
}
