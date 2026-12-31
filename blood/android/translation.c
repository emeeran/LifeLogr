// Lets this arm64 library run under x86 translation (emulators, some Chromebooks). On a real phone
// both functions answer exactly as the system does.
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <sys/types.h>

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
enum { GETLK = 5, OFD_GETLK = 36, OFD_SETLKW = 38 };

// Only some commands take a third argument, and it is a number for some and a pointer for others.
// Reading one that was not passed is undefined, so each kind is handled on its own.
int fcntl(int fd, int cmd, ...) {
    static int (*real)(int, int, ...);
    if (!real) real = (int (*)(int, int, ...))dlsym(RTLD_NEXT, "fcntl");
    if (!real) { errno = ENOSYS; return -1; }
    va_list ap;
    switch (cmd) {
    case F_GETFD: case F_GETFL: case F_GETOWN: case F_GETSIG: case F_GETLEASE: case F_GETPIPE_SZ: case F_GET_SEALS:
        return real(fd, cmd);
    case F_DUPFD: case F_DUPFD_CLOEXEC: case F_SETFD: case F_SETFL: case F_SETOWN: case F_SETSIG:
    case F_SETLEASE: case F_NOTIFY: case F_SETPIPE_SZ: case F_ADD_SEALS: {
        va_start(ap, cmd);
        int number = va_arg(ap, int);
        va_end(ap);
        return real(fd, cmd, number);
    }
    default: break;
    }
    // Locks and everything else that takes a pointer.
    va_start(ap, cmd);
    void *arg = va_arg(ap, void *);
    va_end(ap);
    int got = real(fd, cmd, arg);
    if (got == -1 && (errno == EINVAL || errno == ENOSYS) && cmd >= OFD_GETLK && cmd <= OFD_SETLKW)
        return real(fd, cmd - OFD_GETLK + GETLK, arg);
    return got;
}

// Android has this only from version 14, and older ones may kill an app that tries the system call.
// Refusing makes the copy fall back to plain reads and writes.
ssize_t copy_file_range(int in, off64_t *in_at, int out, off64_t *out_at, size_t len, unsigned int flags) {
    (void)in; (void)in_at; (void)out; (void)out_at; (void)len; (void)flags;
    errno = ENOSYS;
    return -1;
}
