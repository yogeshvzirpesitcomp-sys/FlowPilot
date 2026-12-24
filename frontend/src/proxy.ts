import { NextResponse, type NextRequest } from 'next/server';

/**
 * Routing convenience only, based on a non-secret hint cookie. Every permission check
 * happens in the API.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const signedIn = request.cookies.has('fp_session');
  const isAuthPage = pathname === '/login' || pathname === '/signup';
  if (!signedIn && !isAuthPage) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', pathname + search);
    return NextResponse.redirect(login);
  }
  if (signedIn && isAuthPage && !request.nextUrl.searchParams.has('next')) {
    return NextResponse.redirect(new URL('/websites', request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/websites/:path*', '/billing/:path*', '/admin/:path*', '/login', '/signup'],
};
