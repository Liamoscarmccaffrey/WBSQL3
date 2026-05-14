// shim.c — minimal libc for argon2 on wasm32 (freestanding).
//
// argon2 needs:
//   - memcpy, memmove, memset, memcmp
//   - strlen
//   - malloc/free
// That's it. No I/O, no threads (we build with ARGON2_NO_THREADS), no math.

#include <stddef.h>
#include <stdint.h>

// --- libc primitives ------------------------------------------------------
void* memcpy(void* dst, const void* src, size_t n) {
  unsigned char* d = dst; const unsigned char* s = src;
  while (n--) *d++ = *s++;
  return dst;
}
void* memmove(void* dst, const void* src, size_t n) {
  unsigned char* d = dst; const unsigned char* s = src;
  if (d == s || n == 0) return dst;
  if (d < s) { while (n--) *d++ = *s++; }
  else       { d += n; s += n; while (n--) *--d = *--s; }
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
size_t strlen(const char* s) {
  const char* p = s; while (*p) ++p; return p - s;
}
int strncmp(const char* a, const char* b, size_t n) {
  while (n && *a && *a == *b) { ++a; ++b; --n; }
  if (!n) return 0;
  return (unsigned char)*a - (unsigned char)*b;
}

// --- bump-arena malloc ----------------------------------------------------
// argon2 makes one large allocation (m_cost KiB), uses it, frees it. A bump
// arena with best-effort free-list reuse is plenty.

extern unsigned char __heap_base;
static uintptr_t arena_ptr = 0;

typedef struct freenode { struct freenode* next; size_t size; } freenode_t;
static freenode_t* freelist = 0;

static inline uintptr_t align_up(uintptr_t p, uintptr_t a) {
  return (p + a - 1) & ~(a - 1);
}

#define WASM_PAGE 65536

static void ensure_capacity(uintptr_t need_end) {
  // Current linear-memory size in bytes = pages * 64 KiB.
  size_t cur_pages = __builtin_wasm_memory_size(0);
  size_t cur_bytes = cur_pages * WASM_PAGE;
  if (need_end <= cur_bytes) return;
  size_t need_pages = (need_end - cur_bytes + WASM_PAGE - 1) / WASM_PAGE;
  __builtin_wasm_memory_grow(0, need_pages);
}

void* malloc(size_t n) {
  if (!arena_ptr) arena_ptr = align_up((uintptr_t)&__heap_base, 16);
  if (n == 0) n = 1;
  n = align_up(n + sizeof(size_t), 16);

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

  ensure_capacity(arena_ptr + n);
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
void* calloc(size_t n, size_t sz) {
  size_t total = n * sz;
  void* p = malloc(total);
  if (p) memset(p, 0, total);
  return p;
}
