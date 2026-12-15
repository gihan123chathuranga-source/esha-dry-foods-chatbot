import { SignJWT, jwtVerify } from 'jose';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export interface AuthenticatedUser {
  id: number;
  username: string;
  email: string;
  role: string;
  createdAt: Date;
  lastLoginAt: Date | null;
}

export function authSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 bytes');
  }
  return secret;
}

function signingKey() {
  return new TextEncoder().encode(authSecret());
}

export async function createAuthToken(user: Pick<AuthenticatedUser, 'id' | 'username' | 'role'>) {
  return new SignJWT({ username: user.username, role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(signingKey());
}

export async function getAuthenticatedUser(request: NextRequest): Promise<AuthenticatedUser | null> {
  const authorization = request.headers.get('authorization') || '';
  if (!authorization.startsWith('Bearer ')) return null;

  const token = authorization.slice(7).trim();
  if (!token) return null;

  let subject: string;
  const key = signingKey();
  try {
    const verified = await jwtVerify(token, key, { algorithms: ['HS256'] });
    subject = verified.payload.sub || '';
  } catch {
    return null;
  }

  const id = Number(subject);
  if (!Number.isSafeInteger(id) || id < 1) return null;

  return prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      username: true,
      email: true,
      role: true,
      createdAt: true,
      lastLoginAt: true
    }
  });
}

export async function requireUser(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return {
      user: null,
      response: NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    };
  }
  return { user, response: null };
}

export function requireAdmin(user: AuthenticatedUser) {
  if (user.role !== 'admin') {
    return NextResponse.json({ error: 'Administrator privileges required' }, { status: 403 });
  }
  return null;
}
