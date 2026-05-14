#ifndef _STUB_STDLIB_H
#define _STUB_STDLIB_H
#include <stddef.h>

void* malloc(size_t);
void  free(void*);
void* realloc(void*, size_t);
void* calloc(size_t, size_t);

// alloca → use clang builtin so SQLITE_USE_ALLOCA path works.
#define alloca(n) __builtin_alloca(n)

int   atoi(const char*);
long  atol(const char*);
long long atoll(const char*);
double atof(const char*);
long  strtol(const char* s, char** end, int base);
unsigned long strtoul(const char* s, char** end, int base);
long long strtoll(const char* s, char** end, int base);
unsigned long long strtoull(const char* s, char** end, int base);
double strtod(const char* s, char** end);

void  qsort(void* base, size_t n, size_t sz, int (*cmp)(const void*, const void*));
void  abort(void) __attribute__((noreturn));
void  exit(int) __attribute__((noreturn));

#define RAND_MAX 0x7fffffff
int   rand(void);
void  srand(unsigned);

extern char** environ;
char* getenv(const char* name);

#endif
