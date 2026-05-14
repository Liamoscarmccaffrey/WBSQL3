#ifndef _STUB_MATH_H
#define _STUB_MATH_H

double sqrt(double);
double pow(double, double);
double exp(double);
double log(double);
double log10(double);
double log2(double);
double sin(double);
double cos(double);
double tan(double);
double asin(double);
double acos(double);
double atan(double);
double atan2(double, double);
double sinh(double);
double cosh(double);
double tanh(double);
double acosh(double);
double asinh(double);
double atanh(double);
double expm1(double);
double log1p(double);
double floor(double);
double ceil(double);
double fmod(double, double);
double fabs(double);
double trunc(double);
double round(double);
double hypot(double, double);
double cbrt(double);
double rint(double);

int    isnan(double);
int    isinf(double);
int    isfinite(double);

#define M_PI 3.14159265358979323846
#define M_E  2.71828182845904523536

#define NAN      __builtin_nan("")
#define INFINITY __builtin_inff()
#define HUGE_VAL __builtin_huge_val()

#endif
