import { getServerSession } from 'next-auth';

export async function requireUser() {
  const session = await getServerSession();
  if (!session?.user) throw new Error('unauthorized');
  return session.user as { id: string };
}
