#ifndef _STUB_STDLIB_H
#define _STUB_STDLIB_H
#include <stddef.h>

void* malloc(size_t);
void  free(void*);
void* realloc(void*, size_t);
void* calloc(size_t, size_t);
void  abort(void) __attribute__((noreturn));
void  exit(int)   __attribute__((noreturn));
#endif
