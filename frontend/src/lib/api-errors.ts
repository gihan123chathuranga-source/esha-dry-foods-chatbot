import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { ZodError, type ZodType } from 'zod';

export function validationError(error: ZodError) {
  return NextResponse.json(
    { error: 'Invalid input', details: error.flatten() },
    { status: 400 }
  );
}

export async function parseJson<T>(
  request: Request,
  schema: ZodType<T>
): Promise<{ data: T } | { response: NextResponse }> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 16 * 1024) {
    return { response: NextResponse.json({ error: 'Request body is too large' }, { status: 413 }) };
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { response: NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }) };
  }

  const result = schema.safeParse(body);
  if (!result.success) {
    return { response: validationError(result.error) };
  }
  return { data: result.data };
}

export function apiError(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return NextResponse.json({ error: 'A record with those details already exists' }, { status: 409 });
  }

  const errorName = error instanceof Error ? error.name : 'UnknownError';
  console.error('API request failed', { errorName });
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
}
