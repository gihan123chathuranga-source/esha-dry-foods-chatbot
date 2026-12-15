export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function disabled(): Response {
  return Response.json(
    { error: 'Meta Cloud API webhooks are disabled; the QR-only Web.js adapter is not configured.' },
    { status: 410 }
  );
}

export function GET() {
  return disabled();
}

export function POST() {
  return disabled();
}
