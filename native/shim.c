// shim.c — libc + VFS implementation for a freestanding wasm32 SQLite build.
//
// Provides:
//   - tiny libc (memcpy, memmove, memset, memcmp, strlen, strcmp, strncmp)
//   - bump-arena malloc/free/realloc backed by linear memory
//   - a SQLite VFS ("js") that forwards every I/O call to JS imports
//
// Imports (must be supplied by the JS host under module "env"):
//   js_log(int level, const char* msg, int len)
//   js_now_ms(void)                      -> double  (ms since unix epoch)
//   js_random(void* buf, int n)
//   js_file_open(const char* path, int len, int flags) -> int fd (>=0) or -1
//   js_file_close(int fd) -> int
//   js_file_read(int fd, void* buf, int n, long long off) -> int bytes_read
//   js_file_write(int fd, const void* buf, int n, long long off) -> int rc
//   js_file_truncate(int fd, long long size) -> int rc
//   js_file_sync(int fd) -> int rc
//   js_file_size(int fd) -> long long
//   js_file_access(const char* path, int len, int flags) -> int (0 = no, 1 = yes)
//   js_file_delete(const char* path, int len) -> int rc

#include <stddef.h>
#include <stdint.h>

#include "sqlite3.h"

// --- imports ---------------------------------------------------------------
#define IMPORT __attribute__((import_module("env")))

IMPORT void  js_log(int level, const char* msg, int len);
IMPORT double js_now_ms(void);
IMPORT void  js_random(void* buf, int n);
IMPORT int   js_file_open(const char* path, int len, int flags);
IMPORT int   js_file_close(int fd);
IMPORT int   js_file_read(int fd, void* buf, int n, long long off);
IMPORT int   js_file_write(int fd, const void* buf, int n, long long off);
IMPORT int   js_file_truncate(int fd, long long size);
IMPORT int   js_file_sync(int fd);
IMPORT long long js_file_size(int fd);
IMPORT int   js_file_access(const char* path, int len, int flags);
IMPORT int   js_file_delete(const char* path, int len);

// --- minimal libc ----------------------------------------------------------
void* memcpy(void* dst, const void* src, size_t n) {
  unsigned char* d = dst; const unsigned char* s = src;
  while (n--) *d++ = *s++;
  return dst;
}
void* memmove(void* dst, const void* src, size_t n) {
  unsigned char* d = dst; const unsigned char* s = src;
  if (d == s || n == 0) return dst;
  if (d < s) { while (n--) *d++ = *s++; }
  else { d += n; s += n; while (n--) *--d = *--s; }
  return dst;
}
void* memset(void* dst, int c, size_t n) {
  unsigned char* d = dst;
  while (n--) *d++ = (unsigned char)c;
  return dst;
}
int memcmp(const void* a, const void* b, size_t n) {
  const unsigned char *p = a, *q = b;
  while (n--) { if (*p != *q) return *p - *q; ++p; ++q; }
  return 0;
}
size_t strlen(const char* s) { const char* p = s; while (*p) ++p; return p - s; }
int strcmp(const char* a, const char* b) {
  while (*a && *a == *b) { ++a; ++b; }
  return (unsigned char)*a - (unsigned char)*b;
}
int strncmp(const char* a, const char* b, size_t n) {
  while (n && *a && *a == *b) { ++a; ++b; --n; }
  if (!n) return 0;
  return (unsigned char)*a - (unsigned char)*b;
}
char* strchr(const char* s, int c) {
  while (*s) { if (*s == (char)c) return (char*)s; ++s; }
  return c == 0 ? (char*)s : 0;
}
char* strrchr(const char* s, int c) {
  const char* last = 0;
  while (*s) { if (*s == (char)c) last = s; ++s; }
  if (c == 0) return (char*)s;
  return (char*)last;
}
void* memchr(const void* s, int c, size_t n) {
  const unsigned char* p = s;
  while (n--) { if (*p == (unsigned char)c) return (void*)p; ++p; }
  return 0;
}
size_t strspn(const char* s, const char* accept) {
  size_t i = 0;
  for (; s[i]; ++i) {
    const char* a = accept;
    for (; *a; ++a) if (s[i] == *a) break;
    if (!*a) return i;
  }
  return i;
}
size_t strcspn(const char* s, const char* reject) {
  size_t i = 0;
  for (; s[i]; ++i) {
    for (const char* r = reject; *r; ++r) if (s[i] == *r) return i;
  }
  return i;
}

// --- math (forward to clang/llvm builtins) --------------------------------
double sqrt(double x)            { return __builtin_sqrt(x); }
double trunc(double x)           { return __builtin_trunc(x); }
double floor(double x)           { return __builtin_floor(x); }
double ceil(double x)            { return __builtin_ceil(x); }
double fabs(double x)            { return __builtin_fabs(x); }
double fmod(double x, double y)  { return __builtin_fmod(x, y); }
double round(double x)           { return __builtin_round(x); }
double rint(double x)            { return __builtin_rint(x); }
double exp(double x)             { return __builtin_exp(x); }
double log(double x)             { return __builtin_log(x); }
double log10(double x)           { return __builtin_log10(x); }
double log2(double x)            { return __builtin_log2(x); }
double pow(double x, double y)   { return __builtin_pow(x, y); }
double sin(double x)             { return __builtin_sin(x); }
double cos(double x)             { return __builtin_cos(x); }
double tan(double x)             { return __builtin_tan(x); }
double asin(double x)            { return __builtin_asin(x); }
double acos(double x)            { return __builtin_acos(x); }
double atan(double x)            { return __builtin_atan(x); }
double atan2(double y, double x) { return __builtin_atan2(y, x); }
double sinh(double x)            { return __builtin_sinh(x); }
double cosh(double x)            { return __builtin_cosh(x); }
double tanh(double x)            { return __builtin_tanh(x); }
double asinh(double x)           { return __builtin_asinh(x); }
double acosh(double x)           { return __builtin_acosh(x); }
double atanh(double x)           { return __builtin_atanh(x); }
double hypot(double x, double y) { return __builtin_hypot(x, y); }
double cbrt(double x)            { return __builtin_cbrt(x); }
double expm1(double x)           { return __builtin_expm1(x); }
double log1p(double x)           { return __builtin_log1p(x); }

// --- localtime (epoch -> UTC tm; SQLite only uses field offsets) ----------
// SQLite's localtime is only called for `julianday('now', 'localtime')`-style
// conversions. We return UTC since we have no timezone db.
#include <time.h>
static struct tm tm_buf;
struct tm* localtime(const time_t* t) {
  long secs = (long)*t;
  long days = secs / 86400;
  long rem = secs - days * 86400;
  if (rem < 0) { rem += 86400; --days; }
  tm_buf.tm_hour = (int)(rem / 3600);
  tm_buf.tm_min  = (int)((rem % 3600) / 60);
  tm_buf.tm_sec  = (int)(rem % 60);
  tm_buf.tm_wday = (int)((days + 4) % 7);  // 1970-01-01 was Thursday
  // Walk to y/m/d (proleptic Gregorian).
  int y = 1970;
  for (;;) {
    int leap = (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0));
    int dy = leap ? 366 : 365;
    if (days < dy) break;
    days -= dy; ++y;
  }
  int leap = (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0));
  static const int mdays_normal[] = {31,28,31,30,31,30,31,31,30,31,30,31};
  static const int mdays_leap[]   = {31,29,31,30,31,30,31,31,30,31,30,31};
  const int* mdays = leap ? mdays_leap : mdays_normal;
  int m = 0;
  while (days >= mdays[m]) { days -= mdays[m]; ++m; }
  tm_buf.tm_year = y - 1900;
  tm_buf.tm_mon  = m;
  tm_buf.tm_mday = (int)days + 1;
  tm_buf.tm_yday = 0;
  tm_buf.tm_isdst = 0;
  return &tm_buf;
}

// --- bump arena allocator --------------------------------------------------
// Linear memory layout: [static data | __heap_base ... grows up]
// We satisfy malloc out of pages allocated linearly; free is best-effort
// (we keep a free list of recently-freed chunks of the same size).

extern unsigned char __heap_base;
static uintptr_t arena_ptr = 0;

// Tiny free list keyed by size bucket. Most SQLite allocs are <= a few KB.
typedef struct freenode { struct freenode* next; size_t size; } freenode_t;
static freenode_t* freelist = 0;

static inline uintptr_t align_up(uintptr_t p, uintptr_t a) { return (p + a - 1) & ~(a - 1); }

void* malloc(size_t n) {
  if (!arena_ptr) arena_ptr = align_up((uintptr_t)&__heap_base, 16);
  if (n == 0) n = 1;
  n = align_up(n + sizeof(size_t), 16);

  // try freelist
  freenode_t** prev = &freelist;
  for (freenode_t* node = freelist; node; node = node->next) {
    if (node->size >= n) {
      *prev = node->next;
      size_t* hdr = (size_t*)node;
      *hdr = node->size;
      return (void*)(hdr + 1);
    }
    prev = &node->next;
  }

  size_t* hdr = (size_t*)arena_ptr;
  arena_ptr += n;
  *hdr = n;
  return (void*)(hdr + 1);
}

void free(void* p) {
  if (!p) return;
  size_t* hdr = ((size_t*)p) - 1;
  freenode_t* node = (freenode_t*)hdr;
  node->size = *hdr;
  node->next = freelist;
  freelist = node;
}

void* realloc(void* p, size_t n) {
  if (!p) return malloc(n);
  size_t* hdr = ((size_t*)p) - 1;
  size_t old = *hdr - sizeof(size_t);
  if (n <= old) return p;
  void* q = malloc(n);
  if (!q) return 0;
  memcpy(q, p, old);
  free(p);
  return q;
}

// SQLite asks for these via its own zMalloc/zFree config; we route them here.

// --- VFS -------------------------------------------------------------------
typedef struct JsFile {
  sqlite3_file base;
  int fd;
} JsFile;

static int jsClose(sqlite3_file* f) {
  JsFile* p = (JsFile*)f;
  return js_file_close(p->fd) == 0 ? SQLITE_OK : SQLITE_IOERR_CLOSE;
}
static int jsRead(sqlite3_file* f, void* buf, int n, sqlite3_int64 off) {
  JsFile* p = (JsFile*)f;
  int got = js_file_read(p->fd, buf, n, off);
  if (got == n) return SQLITE_OK;
  if (got < 0) return SQLITE_IOERR_READ;
  // Short read: zero the tail (per SQLite contract).
  memset((unsigned char*)buf + got, 0, n - got);
  return SQLITE_IOERR_SHORT_READ;
}
static int jsWrite(sqlite3_file* f, const void* buf, int n, sqlite3_int64 off) {
  JsFile* p = (JsFile*)f;
  return js_file_write(p->fd, buf, n, off) == 0 ? SQLITE_OK : SQLITE_IOERR_WRITE;
}
static int jsTruncate(sqlite3_file* f, sqlite3_int64 size) {
  JsFile* p = (JsFile*)f;
  return js_file_truncate(p->fd, size) == 0 ? SQLITE_OK : SQLITE_IOERR_TRUNCATE;
}
static int jsSync(sqlite3_file* f, int flags) {
  (void)flags;
  JsFile* p = (JsFile*)f;
  return js_file_sync(p->fd) == 0 ? SQLITE_OK : SQLITE_IOERR_FSYNC;
}
static int jsFileSize(sqlite3_file* f, sqlite3_int64* outSize) {
  JsFile* p = (JsFile*)f;
  long long s = js_file_size(p->fd);
  if (s < 0) return SQLITE_IOERR_FSTAT;
  *outSize = s;
  return SQLITE_OK;
}
static int jsLock(sqlite3_file* f, int lock)   { (void)f; (void)lock; return SQLITE_OK; }
static int jsUnlock(sqlite3_file* f, int lock) { (void)f; (void)lock; return SQLITE_OK; }
static int jsCheckReservedLock(sqlite3_file* f, int* out) { (void)f; *out = 0; return SQLITE_OK; }
static int jsFileControl(sqlite3_file* f, int op, void* arg) { (void)f; (void)op; (void)arg; return SQLITE_NOTFOUND; }
static int jsSectorSize(sqlite3_file* f) { (void)f; return 4096; }
static int jsDeviceCharacteristics(sqlite3_file* f) { (void)f; return 0; }

static const sqlite3_io_methods jsIoMethods = {
  1, jsClose, jsRead, jsWrite, jsTruncate, jsSync, jsFileSize,
  jsLock, jsUnlock, jsCheckReservedLock, jsFileControl, jsSectorSize, jsDeviceCharacteristics
};

static int jsOpen(sqlite3_vfs* vfs, const char* zName, sqlite3_file* file, int flags, int* outFlags) {
  (void)vfs;
  JsFile* p = (JsFile*)file;
  int len = zName ? (int)strlen(zName) : 0;
  int fd = js_file_open(zName, len, flags);
  if (fd < 0) return SQLITE_CANTOPEN;
  p->base.pMethods = &jsIoMethods;
  p->fd = fd;
  if (outFlags) *outFlags = flags;
  return SQLITE_OK;
}
static int jsDelete(sqlite3_vfs* vfs, const char* zName, int syncDir) {
  (void)vfs; (void)syncDir;
  int len = (int)strlen(zName);
  return js_file_delete(zName, len) == 0 ? SQLITE_OK : SQLITE_IOERR_DELETE;
}
static int jsAccess(sqlite3_vfs* vfs, const char* zName, int flags, int* out) {
  (void)vfs;
  int len = (int)strlen(zName);
  *out = js_file_access(zName, len, flags);
  return SQLITE_OK;
}
static int jsFullPathname(sqlite3_vfs* vfs, const char* zName, int nOut, char* zOut) {
  (void)vfs;
  int n = (int)strlen(zName);
  if (n >= nOut) n = nOut - 1;
  memcpy(zOut, zName, n);
  zOut[n] = 0;
  return SQLITE_OK;
}
static int jsRandomness(sqlite3_vfs* vfs, int n, char* zOut) { (void)vfs; js_random(zOut, n); return n; }
static int jsSleep(sqlite3_vfs* vfs, int micros) { (void)vfs; (void)micros; return 0; }
static int jsCurrentTimeInt64(sqlite3_vfs* vfs, sqlite3_int64* out) {
  (void)vfs;
  // SQLite wants julian-day * 86400000.
  double ms = js_now_ms();
  // unix epoch in julian days: 2440587.5
  *out = (sqlite3_int64)(ms + 2440587.5 * 86400000.0);
  return SQLITE_OK;
}
static int jsCurrentTime(sqlite3_vfs* vfs, double* out) {
  sqlite3_int64 i;
  jsCurrentTimeInt64(vfs, &i);
  *out = (double)i / 86400000.0;
  return SQLITE_OK;
}

static sqlite3_vfs jsVfs = {
  2,                          // iVersion
  sizeof(JsFile),             // szOsFile
  512,                        // mxPathname
  0,                          // pNext
  "js",                       // zName
  0,                          // pAppData
  jsOpen, jsDelete, jsAccess, jsFullPathname,
  0, 0, 0, 0,                 // dlopen/dlerror/dlsym/dlclose — unused
  jsRandomness, jsSleep, jsCurrentTime, 0,
  jsCurrentTimeInt64, 0, 0, 0
};

// --- 128-bit softfloat shims (binary128 ↔ binary64) -----------------------
// SQLite, despite -DLONGDOUBLE_TYPE=double, still has a few code paths that
// produce long-double conversions via the printf machinery. We need just
// enough compiler-rt symbols to satisfy the linker. Implementation: build
// the 128-bit value by hand so we never re-enter __extenddftf2.
//
// On wasm32, `long double` is binary128: 1 sign bit, 15 exponent, 112
// fraction. We treat it as a packed pair { uint64_t lo, hi } and do all
// conversions through unsigned __int128 / memcpy.

#include <stdint.h>

typedef long double f128;
typedef struct { uint64_t lo, hi; } u128_pair;

static inline f128 bits_to_f128(uint64_t lo, uint64_t hi) {
  u128_pair p = { lo, hi };
  f128 out;
  __builtin_memcpy(&out, &p, 16);
  return out;
}
static inline u128_pair f128_to_bits(f128 a) {
  u128_pair p;
  __builtin_memcpy(&p, &a, 16);
  return p;
}
static inline uint64_t f64_bits(double a) {
  uint64_t b; __builtin_memcpy(&b, &a, 8); return b;
}
static inline double bits_to_f64(uint64_t b) {
  double a; __builtin_memcpy(&a, &b, 8); return a;
}

// double -> long double: re-bias exponent (1023 → 16383), shift mantissa.
f128 __extenddftf2(double a) {
  uint64_t x = f64_bits(a);
  uint64_t sign = (x >> 63) & 1;
  uint64_t exp64 = (x >> 52) & 0x7ff;
  uint64_t mant = x & 0xfffffffffffffULL; // 52 bits
  uint64_t exp128;
  if (exp64 == 0x7ff) exp128 = 0x7fff;
  else if (exp64 == 0) exp128 = 0;
  else exp128 = exp64 - 1023 + 16383;
  // Top 48 bits of 112-bit mantissa = top 48 bits of mant (mant<<48 zeros bottom 4 bits of original)
  uint64_t hi = (sign << 63) | (exp128 << 48) | (mant >> 4);
  uint64_t lo = mant << 60; // bottom 4 mantissa bits go to top of lo, rest zero
  return bits_to_f128(lo, hi);
}

// long double -> double: re-bias exponent, truncate mantissa (round-to-zero).
double __trunctfdf2(f128 a) {
  u128_pair p = f128_to_bits(a);
  uint64_t sign = (p.hi >> 63) & 1;
  uint64_t exp128 = (p.hi >> 48) & 0x7fff;
  uint64_t mant_hi = p.hi & 0xffffffffffffULL; // 48 bits
  uint64_t exp64;
  if (exp128 == 0x7fff) exp64 = 0x7ff;
  else if (exp128 == 0) exp64 = 0;
  else if (exp128 < 16383 - 1022) exp64 = 0;        // underflow -> zero
  else if (exp128 > 16383 + 1023) exp64 = 0x7ff;     // overflow -> inf
  else exp64 = exp128 - 16383 + 1023;
  uint64_t mant52 = mant_hi << 4 | (p.lo >> 60);     // top 52 bits of 112-bit
  uint64_t out = (sign << 63) | (exp64 << 52) | mant52;
  return bits_to_f64(out);
}

// Comparisons. SQLite only uses the result sign.
int __getf2(f128 a, f128 b) { double da = __trunctfdf2(a), db = __trunctfdf2(b); return da == db ? 0 : (da < db ? -1 : 1); }
int __lttf2(f128 a, f128 b) { return __getf2(a, b); }
int __gttf2(f128 a, f128 b) { return __getf2(a, b); }
int __netf2(f128 a, f128 b) { double da = __trunctfdf2(a), db = __trunctfdf2(b); return da != db; }
int __eqtf2(f128 a, f128 b) { double da = __trunctfdf2(a), db = __trunctfdf2(b); return da != db; }

// Arithmetic via double round-trip.
f128 __multf3(f128 a, f128 b) { return __extenddftf2(__trunctfdf2(a) * __trunctfdf2(b)); }
f128 __addtf3(f128 a, f128 b) { return __extenddftf2(__trunctfdf2(a) + __trunctfdf2(b)); }

// Integer conversions.
unsigned long long __fixunstfdi(f128 a)        { return (unsigned long long)__trunctfdf2(a); }
f128 __floatunditf(unsigned long long a)       { return __extenddftf2((double)a); }
f128 __floatditf(long long a)                  { return __extenddftf2((double)a); }

// SQLite calls this from sqlite3_initialize when SQLITE_OS_OTHER=1.
int sqlite3_os_init(void) {
  return sqlite3_vfs_register(&jsVfs, 1);
}
int sqlite3_os_end(void) { return SQLITE_OK; }
