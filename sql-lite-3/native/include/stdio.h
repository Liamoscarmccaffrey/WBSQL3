// Minimal stdio.h stub for freestanding wasm32 SQLite build.
// SQLite includes <stdio.h> unconditionally, but with our build flags the
// only stdio functions it actually *uses* are snprintf/vsnprintf (which we
// provide in shim.c) plus a few FILE-pointer forms that get compiled out.
#ifndef _STUB_STDIO_H
#define _STUB_STDIO_H
#include <stdarg.h>
#include <stddef.h>

typedef struct __FILE FILE;
extern FILE* stdin;
extern FILE* stdout;
extern FILE* stderr;

int snprintf(char* s, size_t n, const char* fmt, ...);
int vsnprintf(char* s, size_t n, const char* fmt, va_list ap);
int sprintf(char* s, const char* fmt, ...);

// Forward declarations only — linker will fail if these are actually called,
// which is what we want (means our omit-flags weren't enough).
int fprintf(FILE* f, const char* fmt, ...);
int printf(const char* fmt, ...);
int fputs(const char* s, FILE* f);
int fflush(FILE* f);
int fclose(FILE* f);
FILE* fopen(const char* path, const char* mode);
size_t fread(void* ptr, size_t sz, size_t n, FILE* f);
size_t fwrite(const void* ptr, size_t sz, size_t n, FILE* f);
int fseek(FILE* f, long off, int whence);
long ftell(FILE* f);
int fileno(FILE* f);
int getc(FILE* f);
int putc(int c, FILE* f);

#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2
#define EOF (-1)

#endif
