#ifndef _STUB_ASSERT_H
#define _STUB_ASSERT_H
#ifdef NDEBUG
#define assert(x) ((void)0)
#else
extern void __assert_fail(void) __attribute__((noreturn));
#define assert(x) ((x) ? (void)0 : __assert_fail())
#endif
#endif
