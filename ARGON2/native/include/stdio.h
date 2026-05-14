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
int fprintf(FILE* f, const char* fmt, ...);
int printf(const char* fmt, ...);
int fputs(const char* s, FILE* f);
int fflush(FILE* f);

#define EOF (-1)
#endif
